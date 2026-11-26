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
from .course import BUILTIN_GRAPH, BUILTIN_PROJECT, ContentId, Course, StepId

PACK_PATH = Path(__file__).resolve().parents[2] / "content/knowledge-packs/agent-development.json"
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


class Node(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: NodeId
    title: str = Field(min_length=1, max_length=64)
    type: Literal["domain", "concept", "framework", "library", "architecture", "pattern", "tool", "project"]
    summary: str = Field(min_length=1, max_length=200)
    evidence: list[str] = Field(min_length=1, max_length=4)
    projectId: ContentId | None = None


class Edge(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(max_length=100)
    source: str
    target: str
    kind: Literal["contains", "requires", "uses", "implements", "extends", "alternative_to", "teaches", "related_to"]
    reason: str = Field(min_length=1, max_length=200)
    evidence: list[str] = Field(min_length=1, max_length=4)


class RelationRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=100)
    graphVersion: str = Field(max_length=32)
    graphId: ContentId | None = None


class KnowledgePack(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str = Field(pattern=r"^\d+\.\d+\.\d+$")
    title: str = Field(min_length=1, max_length=64)
    sources: dict[str, Source] = Field(min_length=1, max_length=60)
    nodes: list[Node] = Field(min_length=1, max_length=30)
    edges: list[Edge] = Field(min_length=1, max_length=120)

    @model_validator(mode="after")
    def valid_graph(self):
        ids = {node.id for node in self.nodes}
        if len(ids) != len(self.nodes):
            raise ValueError("知识节点 ID 重复")
        if any(node.projectId for node in self.nodes if node.type != "project"):
            raise ValueError("仅项目节点可绑定课程")
        edges = set()
        for edge in self.edges:
            if edge.source not in ids or edge.target not in ids or edge.source == edge.target:
                raise ValueError(f"无效关系端点：{edge.id}")
            expected = f"{edge.source}.{edge.kind}.{edge.target}"
            if edge.id != expected or expected in edges:
                raise ValueError(f"重复或不规范的关系 ID：{edge.id}")
            edges.add(expected)
        for item in [*self.nodes, *self.edges]:
            if len(set(item.evidence)) != len(item.evidence) or set(item.evidence) - self.sources.keys():
                raise ValueError(f"知识来源无效：{item.id}")
        return self


class LessonLink(BaseModel):
    id: StepId
    title: str
    project: str
    projectTitle: str
    packVersion: str


class GraphView(KnowledgePack):
    packId: str
    lessons: dict[str, list[LessonLink]]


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


def graph_view(pack_id: str, pack: KnowledgePack, courses: list[Course]):
    links: dict[str, list[LessonLink]] = {node.id: [] for node in pack.nodes}
    for course in courses:
        project = course.manifest.id
        bound_nodes = {node.id for node in pack.nodes if node.projectId == project}
        for lesson in course.lessons:
            link = LessonLink(id=lesson.id, title=lesson.title, project=project,
                              projectTitle=course.manifest.title, packVersion=course.manifest.version)
            local = course.manifest.knowledgePack == pack_id and course.manifest.knowledgeVersion == pack.version
            node_ids = set(lesson.knowledgeIds) if local else set()
            if node_ids - links.keys():
                raise ValueError(f"课程知识引用不存在：{sorted(node_ids - links.keys())[0]}")
            node_ids.update(bound_nodes)
            for node_id in node_ids:
                links[node_id].append(link)
    fields = pack.model_dump(include=set(KnowledgePack.model_fields))
    return GraphView(**fields, packId=pack_id, lessons=links)


def load_knowledge(course: Course) -> GraphView:
    with PACK_PATH.open("rb") as stream:
        data = stream.read(65_537)
    if len(data) > 65_536:
        raise ValueError("知识包超过大小限制")
    pack = KnowledgePack.model_validate_json(data)
    if len(pack.nodes) < 20 or [n.projectId for n in pack.nodes if n.type == "project"] != [BUILTIN_PROJECT]:
        raise ValueError("内置图谱不符合 Mini Agent 发布清单")
    return graph_view(BUILTIN_GRAPH, pack, [course])


def knowledge_pack_for(manager, pack_id):
    try:
        if pack_id == BUILTIN_GRAPH and manager.knowledge is None:
            manager.knowledge = load_knowledge(manager.course)
        return manager.knowledge if pack_id == BUILTIN_GRAPH else manager.packs.knowledge(pack_id)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "知识图谱暂不可用，请检查已安装内容后重试") from exc


def graph_for(manager, pack_id=BUILTIN_GRAPH) -> GraphView:
    try:
        return graph_view(pack_id, knowledge_pack_for(manager, pack_id), list(manager.packs.courses()))
    except (OSError, ValueError) as exc:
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
                group.append(TaggedNode(packId=pack_id, packVersion=version, packTitle=pack.title,
                                        nodeId=node_id, nodeTitle=node.title))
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
            history.change_knowledge_tag(body.name, body.packId, body.packVersion, body.nodeId,
                                         add=body.action == "add")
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
        ],
    )
