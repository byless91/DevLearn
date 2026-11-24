"""Read and validate the bundled Agent development graph."""
from datetime import date
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .contracts import RelationSnapshot
from .course import Course, StepId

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

    id: str = Field(pattern=r"^[a-z][a-z0-9-]{0,39}$")
    title: str = Field(min_length=1, max_length=64)
    type: Literal["domain", "concept", "framework", "library", "architecture", "pattern", "tool", "project"]
    summary: str = Field(min_length=1, max_length=200)
    evidence: list[str] = Field(min_length=1, max_length=4)
    projectId: Literal["mini-agent"] | None = None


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


class KnowledgePack(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str = Field(pattern=r"^\d+\.\d+\.\d+$")
    title: str = Field(min_length=1, max_length=64)
    sources: dict[str, Source]
    nodes: list[Node] = Field(min_length=20, max_length=30)
    edges: list[Edge] = Field(min_length=1, max_length=120)

    @model_validator(mode="after")
    def valid_graph(self):
        ids = {node.id for node in self.nodes}
        if len(ids) != len(self.nodes):
            raise ValueError("知识节点 ID 重复")
        projects = [node for node in self.nodes if node.type == "project"]
        if len(projects) != 1 or projects[0].projectId != "mini-agent":
            raise ValueError("知识包必须绑定唯一的 Mini Agent 项目节点")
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


class GraphView(KnowledgePack):
    lessons: dict[str, list[LessonLink]]


def load_knowledge(course: Course) -> GraphView:
    with PACK_PATH.open("rb") as stream:
        data = stream.read(65_537)
    if len(data) > 65_536:
        raise ValueError("知识包超过大小限制")
    pack = KnowledgePack.model_validate_json(data)
    links: dict[str, list[LessonLink]] = {node.id: [] for node in pack.nodes}
    for lesson in course.lessons:
        for node_id in lesson.knowledgeIds:
            if node_id not in links:
                raise ValueError(f"课程知识引用不存在：{node_id}")
            links[node_id].append(LessonLink(id=lesson.id, title=lesson.title))
    project = next(node for node in pack.nodes if node.type == "project")
    links[project.id] = [LessonLink(id=step.id, title=step.title) for step in course.lessons]
    return GraphView(**pack.model_dump(), lessons=links)


def graph_for(manager) -> GraphView:
    if manager.knowledge is None:
        try:
            manager.knowledge = load_knowledge(manager.course)
        except (OSError, ValueError) as exc:
            raise HTTPException(503, "知识图谱暂不可用，请检查内置知识包后重试") from exc
    return manager.knowledge


def relation_for(manager, ref: RelationRef) -> RelationSnapshot:
    graph = graph_for(manager)
    if ref.graphVersion != graph.version:
        raise HTTPException(409, "知识包版本已更新，请重新加载图谱")
    edge = next((edge for edge in graph.edges if edge.id == ref.id), None)
    if edge is None:
        raise HTTPException(404, "该知识关系不存在")
    titles = {node.id: node.title for node in graph.nodes}
    return RelationSnapshot(
        id=edge.id,
        graphVersion=graph.version,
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
