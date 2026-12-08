"""Knowledge-node study pages: default docs, local personal overrides, and node-scoped project digests."""
import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .course import ContentId, CourseResource
from .knowledge import EdgeKind, LessonLink, NodeId, NodeType, RELATION_LABELS, graph_for
from .project_sources import (
    ProjectDigestRemoved,
    ProjectDigestSync,
    ProjectDigestView,
    load_project_digest,
    save_project_digest,
    sync_github_project,
    sync_local_project,
)

router = APIRouter(prefix="/api/knowledge/nodes")
DOCS_ROOT = Path(__file__).resolve().parents[2] / "content" / "knowledge-docs"
SLUG_RE = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
RESOURCES_COMMENT_RE = re.compile(r"^\s*<!--\s*devlearn-resources:\s*(\[[\s\S]*?\])\s*-->\s*\r?\n?")
MAX_DOC_BYTES = 32_768


class NodeNeighbor(BaseModel):
    id: NodeId
    title: str
    type: NodeType
    direction: Literal["outgoing", "incoming"]
    edgeKind: EdgeKind
    edgeLabel: str
    reason: str


class NodeStudyView(BaseModel):
    packId: ContentId
    packTitle: str
    nodeId: NodeId
    title: str
    type: NodeType
    summary: str
    markdown: str
    resources: list[CourseResource]
    hasOverride: bool
    hasDefault: bool
    mastered: bool = False
    updatedAt: str | None = None
    neighbors: list[NodeNeighbor]
    lessons: list[LessonLink]
    digest: ProjectDigestView | None = None


class NodeStudyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    markdown: str = Field(max_length=32_000)
    resources: list[CourseResource] = Field(default_factory=list, max_length=8)

    @field_validator("markdown")
    @classmethod
    def no_null_chars(cls, value: str) -> str:
        if "\0" in value:
            raise ValueError("知识点正文不能包含空字符")
        if len(value.encode("utf-8")) > MAX_DOC_BYTES:
            raise ValueError("知识点正文不能超过 32 KiB")
        return value


class NodeStudyAppend(BaseModel):
    model_config = ConfigDict(extra="forbid")

    markdown: str = Field(min_length=1, max_length=16_000)
    heading: str | None = Field(default=None, max_length=80)

    @field_validator("markdown")
    @classmethod
    def valid_markdown(cls, value: str) -> str:
        if "\0" in value:
            raise ValueError("笔记内容不能包含空字符")
        if not value.strip():
            raise ValueError("笔记内容不能为空白")
        return value

    @field_validator("heading")
    @classmethod
    def valid_heading(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if "\0" in cleaned or "\n" in cleaned or "\r" in cleaned:
            raise ValueError("笔记标题格式无效")
        return cleaned


class NodeMasteryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mastered: bool


def node_digest_scope(pack_id: str, node_id: str) -> str:
    return f"node:{pack_id}:{node_id}"


def _infer_resource_kind(url: str) -> Literal["github", "video", "doc"]:
    host = (urlsplit(url).hostname or "").lower()
    if host in {"github.com", "www.github.com"}:
        return "github"
    if host in {"youtube.com", "www.youtube.com", "youtu.be", "bilibili.com", "www.bilibili.com", "vimeo.com"}:
        return "video"
    return "doc"


def load_default_node_doc(pack_id: str, node_id: str) -> tuple[str | None, list[CourseResource]]:
    if not SLUG_RE.fullmatch(pack_id) or not SLUG_RE.fullmatch(node_id):
        return None, []
    root = DOCS_ROOT.resolve()
    candidate = (root / pack_id / f"{node_id}.md").resolve()
    if not candidate.is_relative_to(root) or not candidate.is_file():
        return None, []
    try:
        raw = candidate.read_bytes()
    except OSError:
        return None, []
    if len(raw) > MAX_DOC_BYTES or b"\0" in raw:
        return None, []
    text = raw.decode("utf-8-sig").replace("\r\n", "\n")
    resources: list[CourseResource] = []
    match = RESOURCES_COMMENT_RE.match(text)
    if match:
        try:
            parsed = json.loads(match.group(1))
            if isinstance(parsed, list):
                resources = [CourseResource.model_validate(item) for item in parsed[:8]]
            text = text[match.end():]
        except (ValueError, TypeError):
            resources = []
    return text.strip(), resources


def _fallback_node_doc(graph, node) -> tuple[str, list[CourseResource]]:
    lines = [
        "## 核心要点",
        "",
        node.summary,
    ]
    resources: list[CourseResource] = []
    evidence_lines: list[str] = []
    for source_key in node.evidence:
        source = graph.sources.get(source_key)
        if source is None:
            continue
        evidence_lines.append(f"- [{source.title}]({source.url})（{source.version}）")
        if len(resources) < 4:
            try:
                resources.append(
                    CourseResource(
                        title=source.title[:80],
                        url=source.url,
                        kind=_infer_resource_kind(source.url),
                        note=f"来源版本：{source.version}"[:240],
                    )
                )
            except ValueError:
                pass
    if evidence_lines:
        lines.extend(["", "## 参考引证", "", *evidence_lines])
    lines.extend([
        "",
        "## 学习建议",
        "",
        "你可以点击右上角「编辑内容」补充个人笔记与学习链接，或在下方同步参考项目代码后直接向右侧 AI 导师提问。",
    ])
    return "\n".join(lines), resources


def _require_node(manager, pack_id: str, node_id: str):
    graph = graph_for(manager, pack_id)
    node = next((entry for entry in graph.nodes if entry.id == node_id), None)
    if node is None:
        raise HTTPException(404, "知识点不存在")
    return graph, node


def resolve_node_study(manager, pack_id: str, node_id: str) -> tuple[NodeStudyView, dict | None]:
    graph, node = _require_node(manager, pack_id, node_id)
    db = manager.history.db
    default_md, default_resources = load_default_node_doc(pack_id, node_id)
    has_default = default_md is not None

    row = db.execute(
        "SELECT markdown, resources, updated_at FROM knowledge_notes WHERE pack_id=? AND node_id=?",
        (pack_id, node_id),
    ).fetchone()
    if row is not None:
        raw_md, raw_res, updated_at = row
        markdown = raw_md
        resources = [CourseResource.model_validate(item) for item in json.loads(raw_res)]
        has_override = True
    else:
        updated_at = None
        has_override = False
        if default_md is not None:
            markdown, resources = default_md, default_resources
        else:
            markdown, resources = _fallback_node_doc(graph, node)

    nodes_by_id = {entry.id: entry for entry in graph.nodes}
    neighbors: list[NodeNeighbor] = []
    for edge in graph.edges:
        if edge.source == node_id and edge.target in nodes_by_id:
            target = nodes_by_id[edge.target]
            neighbors.append(
                NodeNeighbor(
                    id=target.id,
                    title=target.title,
                    type=target.type,
                    direction="outgoing",
                    edgeKind=edge.kind,
                    edgeLabel=RELATION_LABELS[edge.kind],
                    reason=edge.reason,
                )
            )
        elif edge.target == node_id and edge.source in nodes_by_id:
            source = nodes_by_id[edge.source]
            neighbors.append(
                NodeNeighbor(
                    id=source.id,
                    title=source.title,
                    type=source.type,
                    direction="incoming",
                    edgeKind=edge.kind,
                    edgeLabel=RELATION_LABELS[edge.kind],
                    reason=edge.reason,
                )
            )

    loaded_digest = load_project_digest(db, node_digest_scope(pack_id, node_id))
    digest_view = loaded_digest[0] if loaded_digest else None
    digest_payload = loaded_digest[1] if loaded_digest else None

    view = NodeStudyView(
        packId=pack_id,
        packTitle=graph.title,
        nodeId=node.id,
        title=node.title,
        type=node.type,
        summary=node.summary,
        markdown=markdown,
        resources=resources,
        hasOverride=has_override,
        hasDefault=has_default,
        mastered=manager.history.is_node_mastered(pack_id, node_id),
        updatedAt=updated_at,
        neighbors=neighbors,
        lessons=graph.lessons.get(node.id, []),
        digest=digest_view,
    )
    return view, digest_payload


@router.get("/{pack_id}/{node_id}", response_model=NodeStudyView)
async def get_node_study(pack_id: ContentId, node_id: NodeId, request: Request):
    view, _ = resolve_node_study(request.app.state.manager, pack_id, node_id)
    return view


@router.put("/{pack_id}/{node_id}", response_model=NodeStudyView)
async def save_node_study(pack_id: ContentId, node_id: NodeId, body: NodeStudyUpdate, request: Request):
    manager = request.app.state.manager
    _require_node(manager, pack_id, node_id)
    updated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    encoded_resources = json.dumps([item.model_dump() for item in body.resources], ensure_ascii=False)
    try:
        with manager.history.db:
            manager.history.db.execute(
                """INSERT INTO knowledge_notes VALUES(?,?,?,?,?)
                ON CONFLICT(pack_id, node_id) DO UPDATE SET
                    markdown=excluded.markdown,
                    resources=excluded.resources,
                    updated_at=excluded.updated_at""",
                (pack_id, node_id, body.markdown, encoded_resources, updated_at),
            )
    except sqlite3.Error as exc:
        raise HTTPException(503, "保存知识点内容失败，请重试") from exc
    view, _ = resolve_node_study(manager, pack_id, node_id)
    return view


@router.post("/{pack_id}/{node_id}/append", response_model=NodeStudyView)
async def append_node_study(pack_id: ContentId, node_id: NodeId, body: NodeStudyAppend, request: Request):
    manager = request.app.state.manager
    current_view, _ = resolve_node_study(manager, pack_id, node_id)
    stamp = datetime.now().astimezone().strftime("%m-%d %H:%M")
    section_heading = body.heading or f"导师要点（{stamp}）"
    base = current_view.markdown.rstrip()
    snippet = body.markdown.strip()
    addition = f"### {section_heading}\n\n{snippet}"
    combined = f"{base}\n\n---\n\n{addition}" if base else addition
    if len(combined.encode("utf-8")) > MAX_DOC_BYTES:
        raise HTTPException(
            422,
            "追加后将超过 32 KiB 知识点正文上限，请先精简该知识点笔记后再保存",
        )
    updated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    encoded_resources = json.dumps([item.model_dump() for item in current_view.resources], ensure_ascii=False)
    try:
        with manager.history.db:
            manager.history.db.execute(
                """INSERT INTO knowledge_notes VALUES(?,?,?,?,?)
                ON CONFLICT(pack_id, node_id) DO UPDATE SET
                    markdown=excluded.markdown,
                    resources=excluded.resources,
                    updated_at=excluded.updated_at""",
                (pack_id, node_id, combined, encoded_resources, updated_at),
            )
    except sqlite3.Error as exc:
        raise HTTPException(503, "保存知识点笔记失败，请重试") from exc
    view, _ = resolve_node_study(manager, pack_id, node_id)
    return view


@router.post("/{pack_id}/{node_id}/mastery", response_model=NodeStudyView)
async def set_node_mastery(
    pack_id: ContentId,
    node_id: NodeId,
    body: NodeMasteryUpdate,
    request: Request,
):
    manager = request.app.state.manager
    _require_node(manager, pack_id, node_id)
    try:
        manager.history.set_node_mastery(pack_id, node_id, mastered=body.mastered)
    except sqlite3.Error as exc:
        raise HTTPException(503, "更新知识点已学状态失败，请重试") from exc
    view, _ = resolve_node_study(manager, pack_id, node_id)
    return view


@router.delete("/{pack_id}/{node_id}", response_model=NodeStudyView)
async def reset_node_study(pack_id: ContentId, node_id: NodeId, request: Request):
    manager = request.app.state.manager
    _require_node(manager, pack_id, node_id)
    try:
        with manager.history.db:
            manager.history.db.execute(
                "DELETE FROM knowledge_notes WHERE pack_id=? AND node_id=?",
                (pack_id, node_id),
            )
    except sqlite3.Error as exc:
        raise HTTPException(503, "恢复默认知识点内容失败，请重试") from exc
    view, _ = resolve_node_study(manager, pack_id, node_id)
    return view


@router.get("/{pack_id}/{node_id}/digest", response_model=ProjectDigestView | None)
async def get_node_digest(pack_id: ContentId, node_id: NodeId, request: Request):
    manager = request.app.state.manager
    _require_node(manager, pack_id, node_id)
    loaded = load_project_digest(manager.history.db, node_digest_scope(pack_id, node_id))
    return loaded[0] if loaded else None


@router.post("/{pack_id}/{node_id}/digest/sync", response_model=ProjectDigestView)
async def sync_node_digest(pack_id: ContentId, node_id: NodeId, body: ProjectDigestSync, request: Request):
    manager = request.app.state.manager
    _require_node(manager, pack_id, node_id)
    if body.kind == "github":
        source_ref, tree, files = await asyncio.to_thread(sync_github_project, body.target, body.excludePaths)
    else:
        source_ref, tree, files = await asyncio.to_thread(sync_local_project, body.target, body.excludePaths)
    return save_project_digest(
        manager.history.db,
        node_digest_scope(pack_id, node_id),
        body.kind,
        source_ref,
        tree,
        files,
    )


@router.delete("/{pack_id}/{node_id}/digest", response_model=ProjectDigestRemoved)
async def delete_node_digest(pack_id: ContentId, node_id: NodeId, request: Request):
    manager = request.app.state.manager
    _require_node(manager, pack_id, node_id)
    scope = node_digest_scope(pack_id, node_id)
    try:
        with manager.history.db:
            manager.history.db.execute("DELETE FROM project_digests WHERE scope=?", (scope,))
    except sqlite3.Error as exc:
        raise HTTPException(503, "清除知识点项目摘要失败，请重试") from exc
    return ProjectDigestRemoved()
