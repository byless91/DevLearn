"""Manage built-in, imported, and user-editable learning zones."""
from datetime import datetime, timezone
import json
import re
import sqlite3
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .course import BUILTIN_PROJECTS, ContentId
from .knowledge import (
    BUILTIN_GRAPH_META,
    BUILTIN_GRAPHS,
    CustomZoneDocument,
    FlexibleEdge,
    FlexibleNode,
    FlexibleSource,
    GraphView,
    ImportedKnowledge,
    ZoneKind,
    custom_zone_entry,
    graph_for,
    knowledge_pack_for,
    load_builtin_knowledge,
    resolve_knowledge_pack,
)
from .knowledge_notes import load_default_node_doc

router = APIRouter(prefix="/api/zones")
MAX_CUSTOM_ZONES = 24
SLUG_PART_RE = re.compile(r"[^a-z0-9]+")


class ZoneModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ZoneSummary(BaseModel):
    id: ContentId
    title: str
    summary: str
    version: str
    zoneKind: ZoneKind
    editable: bool
    revision: int | None = None
    nodeCount: int
    courseCount: int


class ZoneCreate(ZoneModel):
    title: str | None = Field(default=None, min_length=1, max_length=64)
    summary: str = Field(default="", max_length=240)
    cloneFrom: ContentId | None = None

    @model_validator(mode="after")
    def require_title_or_clone(self):
        if self.title is not None:
            self.title = self.title.strip()
        self.summary = self.summary.strip()
        if not self.cloneFrom and not self.title:
            raise ValueError("请填写专区名称，或选择要复制的已有专区")
        return self


class ZoneUpdate(ZoneModel):
    revision: int = Field(ge=1)
    title: str = Field(min_length=1, max_length=64)
    summary: str = Field(default="", max_length=240)
    sources: dict[str, FlexibleSource] = Field(default_factory=dict, max_length=60)
    nodes: list[FlexibleNode] = Field(min_length=1, max_length=60)
    edges: list[FlexibleEdge] = Field(default_factory=list, max_length=200)
    pruneDraftRefs: bool = False


class ZoneRemove(ZoneModel):
    revision: int = Field(ge=1)
    cascade: bool = False


class ZoneRemoved(ZoneModel):
    removed: Literal[True] = True
    id: ContentId
    removedCourseIds: list[ContentId] = Field(default_factory=list)
    removedDraftIds: list[str] = Field(default_factory=list)


def _existing_ids(db) -> set[str]:
    used = set(BUILTIN_PROJECTS) | set(BUILTIN_GRAPHS)
    used.update(row[0] for row in db.execute("SELECT id FROM installed_packs"))
    used.update(row[0] for row in db.execute("SELECT id FROM custom_zones"))
    return used


def _allocate_zone_id(db, base_text: str) -> str:
    used = _existing_ids(db)
    slug = SLUG_PART_RE.sub("-", base_text.lower()).strip("-")
    if not slug or not slug[0].isalpha():
        slug = "zone-" + (slug or uuid4().hex[:8])
    slug = slug[:30].rstrip("-") or "zone"
    if slug not in used and re.fullmatch(r"^[a-z][a-z0-9-]{0,39}$", slug):
        return slug
    for _ in range(16):
        candidate = f"{slug[:31].rstrip('-')}-{uuid4().hex[:6]}"
        if candidate not in used and re.fullmatch(r"^[a-z][a-z0-9-]{0,39}$", candidate):
            return candidate
    return "zone-" + uuid4().hex[:12]


def _course_counts(manager) -> dict[str, int]:
    counts: dict[str, int] = {}
    for entry in manager.packs.courses():
        pack_id = entry.manifest.knowledgePack
        counts[pack_id] = counts.get(pack_id, 0) + 1
    return counts


def _course_exists(manager, project_id: str) -> bool:
    try:
        manager.packs.course(project_id)
        return True
    except HTTPException as exc:
        if exc.status_code == 404:
            return False
        raise


def list_zones(manager) -> list[ZoneSummary]:
    db = manager.history.db
    counts = _course_counts(manager)
    items: list[ZoneSummary] = []

    for graph_id in BUILTIN_GRAPHS:
        pack, _, editable, revision, summary, _, _ = resolve_knowledge_pack(manager, graph_id)
        items.append(
            ZoneSummary(
                id=graph_id,
                title=pack.title,
                summary=summary,
                version=pack.version,
                zoneKind="builtin",
                editable=editable,
                revision=revision,
                nodeCount=len(pack.nodes),
                courseCount=counts.get(graph_id, 0),
            )
        )

    for zone_id, revision, raw in db.execute("SELECT id, revision, document FROM custom_zones ORDER BY rowid"):
        if zone_id in BUILTIN_GRAPHS:
            continue
        doc = CustomZoneDocument.model_validate_json(raw)
        items.append(
            ZoneSummary(
                id=zone_id,
                title=doc.title,
                summary=doc.summary,
                version=doc.version,
                zoneKind="custom",
                editable=True,
                revision=revision,
                nodeCount=len(doc.nodes),
                courseCount=counts.get(zone_id, 0),
            )
        )

    for pack_id, raw_snapshot in db.execute(
        "SELECT id, snapshot FROM installed_packs WHERE kind='knowledge' ORDER BY id"
    ):
        pack = ImportedKnowledge.model_validate_json(json.loads(raw_snapshot)["knowledge.json"])
        items.append(
            ZoneSummary(
                id=pack_id,
                title=pack.title,
                summary=pack.source,
                version=pack.version,
                zoneKind="imported",
                editable=False,
                revision=None,
                nodeCount=len(pack.nodes),
                courseCount=counts.get(pack_id, 0),
            )
        )
    return items


def create_zone(manager, body: ZoneCreate) -> GraphView:
    db = manager.history.db
    try:
        builtin_ids = sorted(BUILTIN_GRAPHS)
        placeholders = ",".join("?" for _ in builtin_ids)
        custom_count = db.execute(
            f"SELECT COUNT(*) FROM custom_zones WHERE id NOT IN ({placeholders})",
            tuple(builtin_ids),
        ).fetchone()[0]
        if custom_count >= MAX_CUSTOM_ZONES:
            raise HTTPException(409, f"最多创建 {MAX_CUSTOM_ZONES} 个自定义专区")
        cloned_materials: list[tuple[str, str, str]] = []
        if body.cloneFrom:
            source = knowledge_pack_for(manager, body.cloneFrom)
            default_title = f"{source.title}（我的副本）"
            if len(default_title) > 64:
                default_title = source.title[:58] + "（副本）"
            title = (body.title or default_title).strip()
            summary = body.summary or (
                BUILTIN_GRAPH_META[body.cloneFrom][2]
                if body.cloneFrom in BUILTIN_GRAPH_META
                else getattr(source, "summary", "") or getattr(source, "source", "")
            )
            nodes = []
            for node in source.nodes:
                project_id = node.projectId if node.projectId and _course_exists(manager, node.projectId) else None
                nodes.append(
                    FlexibleNode(
                        id=node.id,
                        title=node.title,
                        type=node.type,
                        summary=node.summary,
                        evidence=list(node.evidence),
                        projectId=project_id,
                    )
                )
            edges = [
                FlexibleEdge(
                    id=edge.id,
                    source=edge.source,
                    target=edge.target,
                    kind=edge.kind,
                    reason=edge.reason,
                    evidence=list(edge.evidence),
                )
                for edge in source.edges
            ]
            sources = {
                key: FlexibleSource.model_validate(value.model_dump())
                for key, value in source.sources.items()
            }
            document = CustomZoneDocument(
                version="1.0.0",
                title=title,
                summary=summary[:240],
                sources=sources,
                nodes=nodes,
                edges=edges,
            )
            zone_id = _allocate_zone_id(db, f"{body.cloneFrom}-copy")
            override_rows = {
                node_id: (raw_md, raw_res)
                for node_id, raw_md, raw_res in db.execute(
                    "SELECT node_id, markdown, resources FROM knowledge_materials WHERE pack_id=?",
                    (body.cloneFrom,),
                ).fetchall()
            }
            for node in document.nodes:
                if node.id in override_rows:
                    raw_md, raw_res = override_rows[node.id]
                    parsed_res = json.loads(raw_res) if raw_res else []
                    if raw_md.strip() or parsed_res:
                        cloned_materials.append((node.id, raw_md, raw_res))
                else:
                    default_md, default_res = load_default_node_doc(body.cloneFrom, node.id)
                    if default_md is not None and (default_md.strip() or default_res):
                        encoded_res = json.dumps(
                            [item.model_dump() for item in default_res],
                            ensure_ascii=False,
                        )
                        cloned_materials.append((node.id, default_md, encoded_res))
        else:
            title = (body.title or "").strip()
            summary = body.summary.strip()
            root_summary = summary[:200] if summary else f"{title} 的核心知识领域与学习主线。"
            document = CustomZoneDocument(
                version="1.0.0",
                title=title,
                summary=summary,
                sources={},
                nodes=[
                    FlexibleNode(
                        id="root",
                        title=title,
                        type="domain",
                        summary=root_summary,
                        evidence=[],
                        projectId=None,
                    )
                ],
                edges=[],
            )
            zone_id = _allocate_zone_id(db, title)
        cloned_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        with db:
            db.execute(
                "INSERT INTO custom_zones VALUES(?,1,?)",
                (zone_id, document.model_dump_json()),
            )
            if body.cloneFrom:
                db.execute(
                    "INSERT INTO knowledge_notes SELECT ?,node_id,markdown,resources,updated_at,legacy "
                    "FROM knowledge_notes WHERE pack_id=?", (zone_id, body.cloneFrom),
                )
            for node_id, raw_md, raw_res in cloned_materials:
                db.execute(
                    "INSERT INTO knowledge_materials VALUES(?,?,?,?,?)",
                    (zone_id, node_id, raw_md, raw_res, cloned_at),
                )
    except HTTPException:
        raise
    except sqlite3.Error as exc:
        raise HTTPException(503, "专区创建失败，请重试") from exc
    return graph_for(manager, zone_id)


def _validate_builtin_incremental_update(zone_id: str, document: CustomZoneDocument):
    base_pack = load_builtin_knowledge(zone_id)
    expected_summary = BUILTIN_GRAPH_META[zone_id][2]
    if document.title != base_pack.title or document.summary != expected_summary:
        raise HTTPException(409, "内置专区的名称与简介不可修改")

    locked_nodes = {node.id: node for node in base_pack.nodes}
    doc_nodes = {node.id: node for node in document.nodes}
    for node_id, base_node in locked_nodes.items():
        candidate = doc_nodes.get(node_id)
        if candidate is None or (
            candidate.title != base_node.title
            or candidate.type != base_node.type
            or candidate.summary != base_node.summary
            or candidate.projectId != base_node.projectId
            or list(candidate.evidence) != list(base_node.evidence)
        ):
            raise HTTPException(409, "内置知识点不可删除或修改")

    referenced_base_sources = {
        key for node in base_pack.nodes for key in node.evidence
    } | {
        key for edge in base_pack.edges for key in edge.evidence
    }
    for src_key in referenced_base_sources:
        base_src = base_pack.sources.get(src_key)
        if base_src is None:
            continue
        candidate_src = document.sources.get(src_key)
        expected_src = FlexibleSource.model_validate(base_src.model_dump())
        if candidate_src is None or candidate_src.model_dump() != expected_src.model_dump():
            raise HTTPException(409, "内置知识点不可删除或修改")

    locked_edges = {edge.id: edge for edge in base_pack.edges}
    doc_edges = {edge.id: edge for edge in document.edges}
    for edge_id, base_edge in locked_edges.items():
        candidate = doc_edges.get(edge_id)
        if candidate is None or (
            candidate.source != base_edge.source
            or candidate.target != base_edge.target
            or candidate.kind != base_edge.kind
            or candidate.reason != base_edge.reason
            or list(candidate.evidence) != list(base_edge.evidence)
        ):
            raise HTTPException(409, "内置知识关系不可删除或修改")

    for edge in document.edges:
        if edge.id not in locked_edges and edge.source in locked_nodes and edge.target in locked_nodes:
            raise HTTPException(409, "内置知识点之间不可新增或更改关系，请至少关联一个新增知识点")

    return base_pack


def update_zone(manager, zone_id: ContentId, body: ZoneUpdate) -> GraphView:
    db = manager.history.db
    is_builtin = zone_id in BUILTIN_GRAPHS
    if not is_builtin and db.execute("SELECT 1 FROM installed_packs WHERE kind='knowledge' AND id=?", (zone_id,)).fetchone():
        raise HTTPException(409, "已导入知识包不可直接编辑，请先复制为我的专区")

    base_pack = None
    doc_version = "1.0.0"
    if is_builtin:
        try:
            base_pack = load_builtin_knowledge(zone_id)
            doc_version = base_pack.version
        except (OSError, ValueError) as exc:
            raise HTTPException(503, "知识图谱暂不可用，请检查已安装内容后重试") from exc

    try:
        document = CustomZoneDocument(
            version=doc_version,
            title=body.title,
            summary=body.summary,
            sources=body.sources,
            nodes=body.nodes,
            edges=body.edges,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc

    for node in document.nodes:
        if node.projectId is not None and not _course_exists(manager, node.projectId):
            raise HTTPException(422, f"节点「{node.title}」绑定的课程 {node.projectId} 不存在")

    if is_builtin:
        _validate_builtin_incremental_update(zone_id, document)

    try:
        with db:
            entry = custom_zone_entry(db, zone_id)
            if is_builtin:
                if entry is None:
                    existing_doc, current_rev = base_pack, 1
                else:
                    existing_doc, current_rev = entry
            else:
                if entry is None:
                    raise HTTPException(404, "自定义专区不存在")
                existing_doc, current_rev = entry

            if current_rev != body.revision:
                raise HTTPException(409, "专区图谱已在别处更新，请刷新后重试")

            old_ids = {node.id for node in existing_doc.nodes}
            new_ids = {node.id for node in document.nodes}
            removed_ids = old_ids - new_ids

            if removed_ids:
                blocking_courses: list[str] = []
                for course in manager.packs.courses():
                    if course.manifest.knowledgePack != zone_id:
                        continue
                    if any(set(lesson.knowledgeIds) & removed_ids for lesson in course.lessons):
                        blocking_courses.append(course.manifest.title)
                if blocking_courses:
                    names = "、".join(blocking_courses)
                    raise HTTPException(409, f"无法删除仍被已发布课程引用的知识点（关联课程：{names}）")

                affected_drafts: list[tuple[str, int, dict, str]] = []
                for draft_id, draft_rev, raw_doc in db.execute(
                    "SELECT id, revision, document FROM course_drafts"
                ).fetchall():
                    parsed = json.loads(raw_doc)
                    if parsed.get("knowledgePack") != zone_id:
                        continue
                    chapters = parsed.get("chapters", [])
                    if any(set(ch.get("knowledgeIds", [])) & removed_ids for ch in chapters):
                        affected_drafts.append((draft_id, draft_rev, parsed, parsed.get("title") or "未命名草稿"))

                if affected_drafts and not body.pruneDraftRefs:
                    names = "、".join(item[3] for item in affected_drafts)
                    raise HTTPException(
                        409,
                        f"以下未发布草稿引用了待删除知识点（{names}），请确认清理草稿引用后再保存",
                    )

                for draft_id, draft_rev, parsed, _ in affected_drafts:
                    for chapter in parsed.get("chapters", []):
                        chapter["knowledgeIds"] = [
                            kid for kid in chapter.get("knowledgeIds", []) if kid not in removed_ids
                        ]
                    db.execute(
                        "UPDATE course_drafts SET revision=revision+1, document=? WHERE id=? AND revision=?",
                        (json.dumps(parsed, ensure_ascii=False), draft_id, draft_rev),
                    )

                placeholders = ",".join("?" for _ in removed_ids)
                sorted_removed = sorted(removed_ids)
                db.execute(
                    f"DELETE FROM knowledge_tags WHERE pack_id=? AND node_id IN ({placeholders})",
                    (zone_id, *sorted_removed),
                )
                db.execute(
                    f"DELETE FROM knowledge_materials WHERE pack_id=? AND node_id IN ({placeholders})",
                    (zone_id, *sorted_removed),
                )
                db.execute(
                    f"DELETE FROM knowledge_notes WHERE pack_id=? AND node_id IN ({placeholders})",
                    (zone_id, *sorted_removed),
                )
                db.execute(
                    f"DELETE FROM node_mastery WHERE pack_id=? AND node_id IN ({placeholders})",
                    (zone_id, *sorted_removed),
                )
                digest_scopes = [f"node:{zone_id}:{nid}" for nid in sorted_removed]
                db.execute(
                    f"DELETE FROM project_digests WHERE scope IN ({placeholders})",
                    tuple(digest_scopes),
                )

            if is_builtin and entry is None:
                try:
                    db.execute(
                        "INSERT INTO custom_zones VALUES(?,2,?)",
                        (zone_id, document.model_dump_json()),
                    )
                except sqlite3.IntegrityError as exc:
                    raise HTTPException(409, "专区图谱已在别处更新，请刷新后重试") from exc
            else:
                updated = db.execute(
                    "UPDATE custom_zones SET revision=revision+1, document=? WHERE id=? AND revision=?",
                    (document.model_dump_json(), zone_id, body.revision),
                )
                if updated.rowcount != 1:
                    raise HTTPException(409, "专区图谱已在别处更新，请刷新后重试")
    except HTTPException:
        raise
    except sqlite3.Error as exc:
        raise HTTPException(503, "专区图谱保存失败，请重试") from exc

    return graph_for(manager, zone_id)


def remove_zone(manager, zone_id: ContentId, body: ZoneRemove) -> ZoneRemoved:
    if zone_id in BUILTIN_GRAPHS:
        raise HTTPException(409, "内置专区不可删除")
    db = manager.history.db
    removed_course_ids: list[str] = []
    removed_draft_ids: list[str] = []
    try:
        with db:
            row = db.execute("SELECT revision FROM custom_zones WHERE id=?", (zone_id,)).fetchone()
            if row is None:
                raise HTTPException(404, "自定义专区不存在")
            if row[0] != body.revision:
                raise HTTPException(409, "专区修订已变更，请刷新后重试")

            if not body.cascade:
                for course in manager.packs.courses():
                    if course.manifest.knowledgePack == zone_id:
                        raise HTTPException(409, f"仍有课程「{course.manifest.title}」归属该专区，请先移除相关课程")
                for (raw_doc,) in db.execute("SELECT document FROM course_drafts").fetchall():
                    parsed = json.loads(raw_doc)
                    if parsed.get("knowledgePack") == zone_id:
                        name = parsed.get("title") or "未命名草稿"
                        raise HTTPException(409, f"仍有阅读课草稿「{name}」归属该专区，请先删除草稿或切换专区")
            else:
                for pack_id, raw_snapshot in db.execute(
                    "SELECT id, snapshot FROM installed_packs WHERE kind='project' ORDER BY id"
                ).fetchall():
                    if pack_id in BUILTIN_PROJECTS:
                        continue
                    manifest = json.loads(json.loads(raw_snapshot)["manifest.json"])
                    if manifest.get("knowledgePack") == zone_id:
                        removed_course_ids.append(pack_id)
                for draft_id, raw_doc in db.execute(
                    "SELECT id, document FROM course_drafts ORDER BY rowid"
                ).fetchall():
                    parsed = json.loads(raw_doc)
                    if parsed.get("knowledgePack") == zone_id:
                        removed_draft_ids.append(draft_id)

            removed = db.execute(
                "DELETE FROM custom_zones WHERE id=? AND revision=?",
                (zone_id, body.revision),
            )
            if removed.rowcount != 1:
                raise HTTPException(409, "专区修订已变更，请刷新后重试")

            for cid in removed_course_ids:
                db.execute("DELETE FROM installed_packs WHERE id=? AND kind='project'", (cid,))
                db.execute("UPDATE course_drafts SET published_id=NULL WHERE published_id=?", (cid,))
                db.execute("DELETE FROM project_digests WHERE scope IN (?, ?)", (cid, f"course:{cid}"))
            for did in removed_draft_ids:
                db.execute("DELETE FROM course_drafts WHERE id=?", (did,))

            db.execute("DELETE FROM knowledge_tags WHERE pack_id=?", (zone_id,))
            db.execute("DELETE FROM knowledge_notes WHERE pack_id=?", (zone_id,))
            db.execute("DELETE FROM knowledge_materials WHERE pack_id=?", (zone_id,))
            db.execute("DELETE FROM node_mastery WHERE pack_id=?", (zone_id,))
            db.execute("DELETE FROM project_digests WHERE scope LIKE ?", (f"node:{zone_id}:%",))
    except HTTPException:
        raise
    except sqlite3.Error as exc:
        raise HTTPException(503, "专区删除失败，请重试") from exc
    if removed_course_ids:
        removed_set = set(removed_course_ids)
        manager.packs.confirmed = {
            key: entry for key, entry in manager.packs.confirmed.items()
            if not (entry[0].kind == "project" and entry[0].id in removed_set)
        }
    manager.cleanup_sessions()
    return ZoneRemoved(
        id=zone_id,
        removedCourseIds=removed_course_ids,
        removedDraftIds=removed_draft_ids,
    )


@router.get("", response_model=list[ZoneSummary])
async def get_zones(request: Request):
    return list_zones(request.app.state.manager)


@router.post("", response_model=GraphView)
async def post_zone(body: ZoneCreate, request: Request):
    return create_zone(request.app.state.manager, body)


@router.put("/{zone_id}", response_model=GraphView)
async def put_zone(zone_id: ContentId, body: ZoneUpdate, request: Request):
    return update_zone(request.app.state.manager, zone_id, body)


@router.post("/{zone_id}/remove", response_model=ZoneRemoved)
async def delete_zone(zone_id: ContentId, body: ZoneRemove, request: Request):
    return remove_zone(request.app.state.manager, zone_id, body)
