"""Read knowledge graphs and manage local personal tags."""
from datetime import date
from pathlib import Path
import sqlite3
from typing import Annotated, Literal
from unicodedata import category, normalize
from urllib.parse import urlsplit

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .contracts import RelationSnapshot
from .course import (
    BUILTIN_GRAPH,
    BUILTIN_PROJECT,
    CONTENT_DIR,
    ContentId,
    Course,
    Manifest,
    StepId,
    validate_https_url,
)

KNOWLEDGE_DIR = CONTENT_DIR / "knowledge-packs"
PACK_PATH = KNOWLEDGE_DIR / "agent-development.json"
BUILTIN_GRAPHS = {
    "agent-development": KNOWLEDGE_DIR / "agent-development.json",
    "vibe-coding": KNOWLEDGE_DIR / "vibe-coding.json",
}
BUILTIN_GRAPH_META: dict[str, tuple[int, list[str], str]] = {
    "agent-development": (
        20,
        [BUILTIN_PROJECT],
        "围绕 Agent Loop、消息状态、异步工具调用与运行轨迹构建 Agent 工程能力。",
    ),
    "vibe-coding": (
        12,
        ["vibe-coding-starter"],
        "围绕规格驱动、上下文工程、Diff 审查与自动化护栏建立稳健的 AI 协作开发工作流。",
    ),
}
RELATION_LABELS = {
    "contains": "包含",
    "requires": "依赖",
    "uses": "使用",
    "implements": "实现",
    "extends": "扩展",
    "alternative_to": "可替代",
    "teaches": "教授",
    "related_to": "关联",
}
NodeId = Annotated[str, Field(pattern=r"^[a-z][a-z0-9-]{0,39}$")]
NodeType = Literal["domain", "concept", "framework", "library", "architecture", "pattern", "tool", "project"]
EdgeKind = Literal["contains", "requires", "uses", "implements", "extends", "alternative_to", "teaches", "related_to"]
ZoneKind = Literal["builtin", "custom", "imported"]


class Source(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=160)
    url: str = Field(max_length=512)
    version: str = Field(min_length=1, max_length=100)
    verifiedAt: date
    rights: str = Field(min_length=1, max_length=160)

    @field_validator("url")
    @classmethod
    def safe_source(cls, value):
        parsed = urlsplit(value)
        if (
            parsed.scheme != "https"
            or parsed.netloc != "github.com"
            or not parsed.path.startswith("/")
            or "\\" in value
            or any(character.isspace() or ord(character) < 32 for character in value)
        ):
            raise ValueError("知识来源必须是明确的 GitHub HTTPS 引证")
        return value


class FlexibleSource(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str = Field(min_length=1, max_length=160)
    url: str = Field(max_length=512)
    version: str = Field(default="自定义", min_length=1, max_length=100)
    verifiedAt: date = Field(default_factory=date.today)
    rights: str = Field(default="用户自建引证", min_length=1, max_length=160)

    @field_validator("url")
    @classmethod
    def safe_url(cls, value: str) -> str:
        return validate_https_url(value, "知识来源必须是合法的 HTTPS 链接")


class Node(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: NodeId
    title: str = Field(min_length=1, max_length=64)
    type: NodeType
    summary: str = Field(min_length=1, max_length=200)
    evidence: list[str] = Field(min_length=1, max_length=4)
    projectId: ContentId | None = None


class FlexibleNode(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: NodeId
    title: str = Field(min_length=1, max_length=64)
    type: NodeType
    summary: str = Field(min_length=1, max_length=200)
    evidence: list[str] = Field(default_factory=list, max_length=4)
    projectId: ContentId | None = None


class Edge(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(max_length=100)
    source: str
    target: str
    kind: EdgeKind
    reason: str = Field(min_length=1, max_length=200)
    evidence: list[str] = Field(min_length=1, max_length=4)


class FlexibleEdge(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str = Field(max_length=100)
    source: NodeId
    target: NodeId
    kind: EdgeKind
    reason: str = Field(min_length=1, max_length=200)
    evidence: list[str] = Field(default_factory=list, max_length=4)


class RelationRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=100)
    graphVersion: str = Field(max_length=32)
    graphId: ContentId | None = None


def _validate_graph_structure(nodes, edges, sources):
    ids = {node.id for node in nodes}
    if len(ids) != len(nodes):
        raise ValueError("知识节点 ID 重复")
    if any(node.projectId for node in nodes if node.type != "project"):
        raise ValueError("仅项目节点可绑定课程")
    seen_edges = set()
    for edge in edges:
        if edge.source not in ids or edge.target not in ids or edge.source == edge.target:
            raise ValueError(f"无效关系端点：{edge.id}")
        expected = f"{edge.source}.{edge.kind}.{edge.target}"
        if edge.id != expected or expected in seen_edges:
            raise ValueError(f"重复或不规范的关系 ID：{edge.id}")
        seen_edges.add(expected)
    for item in [*nodes, *edges]:
        if len(set(item.evidence)) != len(item.evidence) or set(item.evidence) - sources.keys():
            raise ValueError(f"知识来源无效：{item.id}")


class KnowledgePack(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str = Field(pattern=r"^\d+\.\d+\.\d+$")
    title: str = Field(min_length=1, max_length=64)
    sources: dict[str, Source] = Field(min_length=1, max_length=60)
    nodes: list[Node] = Field(min_length=1, max_length=30)
    edges: list[Edge] = Field(min_length=1, max_length=120)

    @model_validator(mode="after")
    def valid_graph(self):
        _validate_graph_structure(self.nodes, self.edges, self.sources)
        return self


class CustomZoneDocument(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    version: str = Field(default="1.0.0", pattern=r"^\d+\.\d+\.\d+$")
    title: str = Field(min_length=1, max_length=64)
    summary: str = Field(default="", max_length=240)
    sources: dict[str, FlexibleSource] = Field(default_factory=dict, max_length=60)
    nodes: list[FlexibleNode] = Field(min_length=1, max_length=60)
    edges: list[FlexibleEdge] = Field(default_factory=list, max_length=200)

    @model_validator(mode="after")
    def valid_graph(self):
        _validate_graph_structure(self.nodes, self.edges, self.sources)
        return self


class LessonLink(BaseModel):
    id: StepId
    title: str
    project: str
    projectTitle: str
    packVersion: str
    completed: bool = False


class GraphView(BaseModel):
    version: str
    title: str
    summary: str = ""
    sources: dict[str, FlexibleSource]
    nodes: list[FlexibleNode]
    edges: list[FlexibleEdge]
    packId: str
    lessons: dict[str, list[LessonLink]]
    editable: bool = False
    revision: int | None = None
    zoneKind: ZoneKind = "builtin"
    notedNodeIds: list[str] = Field(default_factory=list)
    masteredNodeIds: list[NodeId] = Field(default_factory=list)
    courseMasteredNodeIds: list[NodeId] = Field(default_factory=list)
    lockedNodeIds: list[str] = Field(default_factory=list)
    lockedEdgeIds: list[str] = Field(default_factory=list)


class ImportedKnowledge(KnowledgePack):
    id: ContentId
    source: str = Field(min_length=1, max_length=300)
    rights: str = Field(min_length=1, max_length=300)


class TagChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    packId: ContentId
    packVersion: str = Field(max_length=32, pattern=r"^\d+\.\d+\.\d+$")
    nodeId: NodeId
    name: str = Field(min_length=1, max_length=24)
    action: Literal["add", "remove"]

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        if not isinstance(value, str):
            return value
        name = normalize("NFC", value.strip())
        if any(category(character) in {"Cc", "Cs"} for character in name):
            raise ValueError("标签不能包含控制字符")
        return name


class TaggedNode(BaseModel):
    packId: str
    packVersion: str
    packTitle: str
    nodeId: str
    nodeTitle: str


class TagGroup(BaseModel):
    name: str
    nodes: list[TaggedNode]


def graph_view(
    pack_id: str,
    pack: KnowledgePack | CustomZoneDocument,
    courses: list[Manifest],
    *,
    completed: set[tuple[str, str]] | None = None,
    editable: bool = False,
    revision: int | None = None,
    zone_kind: ZoneKind = "builtin",
    summary: str = "",
    noted_node_ids: list[str] | None = None,
    mastered_node_ids: list[str] | None = None,
    locked_node_ids: list[str] | None = None,
    locked_edge_ids: list[str] | None = None,
) -> GraphView:
    links: dict[str, list[LessonLink]] = {node.id: [] for node in pack.nodes}
    completed_set = completed or set()
    for course in courses:
        project = course.id
        bound_nodes = {node.id for node in pack.nodes if node.projectId == project}
        for lesson in course.lessons:
            link = LessonLink(
                id=lesson.id,
                title=lesson.title,
                project=project,
                projectTitle=course.title,
                packVersion=course.version,
                completed=(project, lesson.id) in completed_set,
            )
            local = course.knowledgePack == pack_id and course.knowledgeVersion == pack.version
            node_ids = set(lesson.knowledgeIds) if local else set()
            if node_ids - links.keys():
                raise ValueError(f"课程知识引用不存在：{sorted(node_ids - links.keys())[0]}")
            node_ids.update(bound_nodes)
            for node_id in node_ids:
                links[node_id].append(link)
    raw_sources = {key: value.model_dump() for key, value in pack.sources.items()}
    raw_nodes = [node.model_dump() for node in pack.nodes]
    raw_edges = [edge.model_dump() for edge in pack.edges]
    resolved_summary = summary or getattr(pack, "summary", "")
    valid_node_ids = links.keys()
    valid_edge_ids = {edge.id for edge in pack.edges}
    noted = sorted({node_id for node_id in (noted_node_ids or []) if node_id in valid_node_ids})
    mastered = sorted({node_id for node_id in (mastered_node_ids or []) if node_id in valid_node_ids})
    locked_nodes = [node_id for node_id in (locked_node_ids or []) if node_id in valid_node_ids]
    locked_edges = [edge_id for edge_id in (locked_edge_ids or []) if edge_id in valid_edge_ids]
    return GraphView(
        version=pack.version,
        title=pack.title,
        summary=resolved_summary,
        sources=raw_sources,
        nodes=raw_nodes,
        edges=raw_edges,
        packId=pack_id,
        lessons=links,
        editable=editable,
        revision=revision,
        zoneKind=zone_kind,
        notedNodeIds=noted,
        masteredNodeIds=mastered,
        courseMasteredNodeIds=sorted(
            node_id for node_id, lessons in links.items()
            if lessons and completed and all((link.project, link.id) in completed for link in lessons)
        ),
        lockedNodeIds=locked_nodes,
        lockedEdgeIds=locked_edges,
    )


def load_builtin_knowledge(pack_id: str = BUILTIN_GRAPH) -> KnowledgePack:
    path = PACK_PATH if pack_id == BUILTIN_GRAPH else BUILTIN_GRAPHS[pack_id]
    with path.open("rb") as stream:
        data = stream.read(65_537)
    if len(data) > 65_536:
        raise ValueError("知识包超过大小限制")
    pack = KnowledgePack.model_validate_json(data)
    min_nodes, expected_projects, _ = BUILTIN_GRAPH_META[pack_id]
    if len(pack.nodes) < min_nodes or [n.projectId for n in pack.nodes if n.type == "project"] != expected_projects:
        raise ValueError(f"内置图谱 {pack_id} 不符合发布清单")
    return pack


def load_knowledge(course: Course) -> GraphView:
    pack = load_builtin_knowledge(BUILTIN_GRAPH)
    return graph_view(
        BUILTIN_GRAPH,
        pack,
        [course.manifest],
        editable=True,
        revision=1,
        zone_kind="builtin",
        summary=BUILTIN_GRAPH_META[BUILTIN_GRAPH][2],
        locked_node_ids=[node.id for node in pack.nodes],
        locked_edge_ids=[edge.id for edge in pack.edges],
    )


def custom_zone_entry(db, pack_id: str) -> tuple[CustomZoneDocument, int] | None:
    row = db.execute("SELECT revision, document FROM custom_zones WHERE id=?", (pack_id,)).fetchone()
    if row is None:
        return None
    revision, raw = row
    return CustomZoneDocument.model_validate_json(raw), revision


def merge_builtin_with_overlay(
    pack_id: str,
    base_pack: KnowledgePack,
    overlay: CustomZoneDocument | None,
) -> KnowledgePack | CustomZoneDocument:
    if overlay is None:
        return base_pack
    base_node_ids = {node.id for node in base_pack.nodes}
    base_edge_ids = {edge.id for edge in base_pack.edges}
    merged_sources: dict[str, FlexibleSource] = {
        key: FlexibleSource.model_validate(value.model_dump())
        for key, value in base_pack.sources.items()
    }
    for key, value in overlay.sources.items():
        if key not in merged_sources:
            merged_sources[key] = value
    merged_nodes = [
        FlexibleNode.model_validate(node.model_dump())
        for node in base_pack.nodes
    ]
    merged_nodes.extend(node for node in overlay.nodes if node.id not in base_node_ids)
    merged_edges = [
        FlexibleEdge.model_validate(edge.model_dump())
        for edge in base_pack.edges
    ]
    merged_edges.extend(
        edge
        for edge in overlay.edges
        if edge.id not in base_edge_ids
        and not (edge.source in base_node_ids and edge.target in base_node_ids)
    )
    return CustomZoneDocument(
        version=base_pack.version,
        title=base_pack.title,
        summary=BUILTIN_GRAPH_META[pack_id][2],
        sources=merged_sources,
        nodes=merged_nodes,
        edges=merged_edges,
    )


def resolve_knowledge_pack(manager, pack_id: str):
    if pack_id in BUILTIN_GRAPHS:
        cache = getattr(manager, "knowledge_cache", None)
        if cache is None:
            cache = {}
            manager.knowledge_cache = cache
        if pack_id in cache:
            base_pack = cache[pack_id]
        else:
            base_pack = load_builtin_knowledge(pack_id)
            cache[pack_id] = base_pack
        locked_node_ids = [node.id for node in base_pack.nodes]
        locked_edge_ids = [edge.id for edge in base_pack.edges]
        overlay = custom_zone_entry(manager.history.db, pack_id)
        if overlay is not None:
            overlay_doc, revision = overlay
            merged = merge_builtin_with_overlay(pack_id, base_pack, overlay_doc)
        else:
            merged = base_pack
            revision = 1
        return merged, "builtin", True, revision, BUILTIN_GRAPH_META[pack_id][2], locked_node_ids, locked_edge_ids
    custom = custom_zone_entry(manager.history.db, pack_id)
    if custom is not None:
        doc, revision = custom
        return doc, "custom", True, revision, doc.summary, [], []
    imported = manager.packs.knowledge(pack_id)
    return imported, "imported", False, None, imported.source, [], []


def knowledge_pack_for(manager, pack_id):
    try:
        pack, _, _, _, _, _, _ = resolve_knowledge_pack(manager, pack_id)
        return pack
    except HTTPException:
        raise
    except (OSError, ValueError, sqlite3.Error) as exc:
        raise HTTPException(503, "知识图谱暂不可用，请检查已安装内容后重试") from exc


def graph_for(manager, pack_id=BUILTIN_GRAPH) -> GraphView:
    try:
        pack, zone_kind, editable, revision, summary, locked_node_ids, locked_edge_ids = resolve_knowledge_pack(
            manager, pack_id
        )
        manifests = list(manager.packs.course_manifests())
        return graph_view(
            pack_id,
            pack,
            manifests,
            completed=manager.history.completed_lessons(manifests),
            editable=editable,
            revision=revision,
            zone_kind=zone_kind,
            summary=summary,
            noted_node_ids=manager.history.noted_nodes(pack_id),
            mastered_node_ids=manager.history.mastered_nodes(pack_id),
            locked_node_ids=locked_node_ids,
            locked_edge_ids=locked_edge_ids,
        )
    except HTTPException:
        raise
    except (OSError, ValueError, sqlite3.Error) as exc:
        raise HTTPException(503, "知识图谱暂不可用，请检查已安装内容后重试") from exc


def tags_for(manager) -> list[TagGroup]:
    packs = {}
    groups = {}
    try:
        for name, pack_id, version, node_id in manager.history.knowledge_tags():
            if pack_id not in packs:
                try:
                    packs[pack_id] = knowledge_pack_for(manager, pack_id)
                except HTTPException as exc:
                    if exc.status_code != 404:
                        raise
                    packs[pack_id] = None
            pack = packs[pack_id]
            if pack is None or pack.version != version:
                continue
            node = next((node for node in pack.nodes if node.id == node_id), None)
            if node is not None:
                group = groups.setdefault(name, [])
                group.append(
                    TaggedNode(
                        packId=pack_id,
                        packVersion=version,
                        packTitle=pack.title,
                        nodeId=node_id,
                        nodeTitle=node.title,
                    )
                )
    except sqlite3.Error as exc:
        raise HTTPException(503, "暂时无法读取标签，请重试") from exc
    return [TagGroup(name=name, nodes=nodes) for name, nodes in groups.items()]


def change_tag(manager, body: TagChange) -> list[TagGroup]:
    try:
        pack = knowledge_pack_for(manager, body.packId)
        if pack.version != body.packVersion:
            raise HTTPException(409, "知识包版本已变更，请重新加载图谱")
        if all(node.id != body.nodeId for node in pack.nodes):
            raise HTTPException(404, "该知识点不存在")
        history = manager.history
        with history.db:
            history.change_knowledge_tag(
                body.name,
                body.packId,
                body.packVersion,
                body.nodeId,
                add=body.action == "add",
            )
            return tags_for(manager)
    except sqlite3.Error as exc:
        raise HTTPException(503, "暂时无法保存标签，请重试") from exc


def relation_for(manager, ref: RelationRef) -> RelationSnapshot:
    graph = graph_for(manager, ref.graphId or BUILTIN_GRAPH)
    if ref.graphVersion != graph.version:
        raise HTTPException(409, "知识包版本已更新，请重新加载图谱")
    edge = next((edge for edge in graph.edges if edge.id == ref.id), None)
    if edge is None:
        raise HTTPException(404, "该知识关系不存在")
    titles = {node.id: node.title for node in graph.nodes}
    return RelationSnapshot(
        id=edge.id,
        graphVersion=graph.version,
        graphId=ref.graphId,
        source={"id": edge.source, "title": titles[edge.source]},
        target={"id": edge.target, "title": titles[edge.target]},
        kind=edge.kind,
        label=RELATION_LABELS[edge.kind],
        reason=edge.reason,
        citations=[
            graph.sources[source].model_dump(include={"title", "url", "version"})
            for source in edge.evidence
            if source in graph.sources
        ],
    )
