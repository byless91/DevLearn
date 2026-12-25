"""Knowledge-node study pages: default docs, local personal overrides, and node-scoped project digests."""
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .author import extract_json_object
from .contracts import State
from .course import ContentId, CourseResource, StepId
from .knowledge import (
    RELATION_LABELS,
    EdgeKind,
    LessonLink,
    NodeId,
    NodeType,
    graph_for,
    knowledge_pack_for,
)
from .project_sources import (
    ApplyRead,
    ClearDigest,
    DigestPreview,
    ProjectDigestRemoved,
    ProjectDigestSync,
    ProjectDigestView,
    ReadKey,
    apply_read,
    cancel,
    clear_digest,
    load_project_digest,
    preview,
)

router = APIRouter(prefix="/api/knowledge/nodes")
DOCS_ROOT = Path(__file__).resolve().parents[2] / "content" / "knowledge-docs"
SLUG_RE = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
RESOURCES_COMMENT_RE = re.compile(r"^\s*<!--\s*devlearn-resources:\s*(\[[\s\S]*?\])\s*-->\s*\r?\n?")
MAX_DOC_BYTES = 32_768
SELF_CHECK_MIN_MATERIAL_CHARS = 20
MAX_NODE_DRAFT_MATERIAL = 6000
MAX_NODE_DRAFT_MARKDOWN_CHARS = 6000
MAX_NODE_DRAFT_MARKDOWN_BYTES = 24 * 1024


class NodeNeighbor(BaseModel):
    id: NodeId
    title: str
    type: NodeType
    direction: Literal["outgoing", "incoming"]
    edgeKind: EdgeKind
    edgeLabel: str
    reason: str


class PersonalNote(BaseModel):
    markdown: str
    resources: list[CourseResource]
    revision: str
    legacy: bool


class NodeStudyView(BaseModel):
    personal: PersonalNote
    packId: ContentId
    packTitle: str
    nodeId: NodeId
    title: str
    type: NodeType
    summary: str
    markdown: str
    resources: list[CourseResource]
    revision: str
    materialDigest: str
    selfCheckReady: bool
    hasOverride: bool
    hasDefault: bool
    mastered: bool = False
    updatedAt: str | None = None
    neighbors: list[NodeNeighbor]
    lessons: list[LessonLink]
    digest: ProjectDigestView | None = None


class NoteRevision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: str | None = None
    target: Literal["material", "personal"] | None = None


class NodeStudyUpdate(NoteRevision):
    markdown: str
    resources: list[CourseResource] = Field(default_factory=list, max_length=8)

    @field_validator("markdown")
    @classmethod
    def no_null_chars(cls, value: str) -> str:
        if "\0" in value:
            raise ValueError("知识点正文不能包含空字符")
        validate_note_size(value)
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


class NodeMaterialLessonRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project: ContentId
    step: StepId


class NodeMaterialDraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["simulated", "real"] = "simulated"
    lessonRefs: list[NodeMaterialLessonRef] = Field(default_factory=list, max_length=4)
    material: str = Field(default="", max_length=MAX_NODE_DRAFT_MATERIAL)
    confirmTrim: bool = False
    intent: str = Field(default="", max_length=300)

    @model_validator(mode="after")
    def validate_draft_request(self):
        if "\0" in self.material or "\0" in self.intent:
            raise ValueError("参考材料或编写侧重不能包含空字符")
        seen: set[tuple[str, str]] = set()
        deduped: list[NodeMaterialLessonRef] = []
        for ref in self.lessonRefs:
            key = (ref.project, ref.step)
            if key not in seen:
                seen.add(key)
                deduped.append(ref)
        self.lessonRefs = deduped
        return self


class NodeMaterialDraftResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["suggestion", "insufficient"]
    feedback: str = Field(min_length=1, max_length=1000)
    quote: str | None = Field(default=None, min_length=1, max_length=500)
    markdown: str = Field(default="", max_length=MAX_NODE_DRAFT_MARKDOWN_CHARS)
    gaps: list[str] = Field(default_factory=list, max_length=8)


class NodeMaterialDraftRunView(State):
    result: NodeMaterialDraftResult | None = None


class NodeMaterialDraftInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["node_material"] = "node_material"
    packTitle: str
    nodeTitle: str
    nodeType: NodeType
    nodeSummary: str
    neighbors: list[dict]
    material: str
    intent: str = ""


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


def note_revision(markdown: str, resources: list[CourseResource], overridden: bool = True) -> str:
    content = [markdown, [item.model_dump() for item in resources], overridden]
    return hashlib.sha256(json.dumps(content, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def node_material_digest(title: str, summary: str, saved_material: str) -> str:
    payload = [title, summary, saved_material]
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def is_self_check_material_sufficient(saved_material: str) -> bool:
    return len(re.sub(r"\s+", "", saved_material or "")) >= SELF_CHECK_MIN_MATERIAL_CHARS


def saved_node_material(view: NodeStudyView) -> str:
    return view.markdown if (view.hasOverride or view.hasDefault) else ""


def validate_note_size(markdown: str) -> None:
    limits = []
    if len(markdown) > 32_000:
        limits.append("32000 字符")
    if len(markdown.encode("utf-8")) > MAX_DOC_BYTES:
        limits.append("UTF-8 32 KiB")
    if limits:
        raise HTTPException(422, "正文超过" + "和".join(limits) + "上限，请精简后再保存。")


def require_revision(current: NodeStudyView | PersonalNote, revision: str | None) -> None:
    if not revision:
        raise HTTPException(409, "缺少编辑版本，请复制当前输入并刷新页面。")
    if current.revision != revision:
        raise HTTPException(409, "内容已更新。请先复制当前输入，再重新载入最新内容。")


def resolve_node_study(manager, pack_id: str, node_id: str) -> tuple[NodeStudyView, dict | None]:
    graph, node = _require_node(manager, pack_id, node_id)
    db = manager.history.db
    default_md, default_resources = load_default_node_doc(pack_id, node_id)
    has_default = default_md is not None

    personal_row = db.execute(
        "SELECT markdown,resources,legacy FROM knowledge_notes WHERE pack_id=? AND node_id=?",
        (pack_id, node_id),
    ).fetchone()
    text, links, legacy = personal_row or ("", "[]", False)
    private_links = [CourseResource.model_validate(item) for item in json.loads(links)]
    personal = PersonalNote(markdown=text, resources=private_links, legacy=bool(legacy),
                            revision=note_revision(text, private_links, personal_row is not None))
    row = db.execute(
        "SELECT markdown, resources, updated_at FROM knowledge_materials WHERE pack_id=? AND node_id=?",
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

    saved_material = markdown if (has_override or has_default) else ""
    view = NodeStudyView(
        personal=personal,
        packId=pack_id,
        packTitle=graph.title,
        nodeId=node.id,
        title=node.title,
        type=node.type,
        summary=node.summary,
        markdown=markdown,
        resources=resources,
        revision=note_revision(markdown, resources, has_override),
        materialDigest=node_material_digest(node.title, node.summary, saved_material),
        selfCheckReady=is_self_check_material_sufficient(saved_material),
        hasOverride=has_override,
        hasDefault=has_default,
        mastered=node_id in graph.masteredNodeIds,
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


def write_note(manager, pack_id: str, node_id: str, body: NodeStudyUpdate | NodeStudyAppend | NoteRevision):
    db = manager.history.db
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            current, _ = resolve_node_study(manager, pack_id, node_id)
            if isinstance(body, NoteRevision):
                if not body.target:
                    raise HTTPException(409, "请复制输入并刷新页面，再选择编辑教材或我的笔记。")
                require_revision(current.personal if body.target == "personal" else current, body.revision)
            if isinstance(body, NodeStudyAppend):
                stamp = datetime.now().astimezone().strftime("%m-%d %H:%M")
                section = body.heading or f"导师要点（{stamp}）"
                base = current.personal.markdown.rstrip()
                addition = f"### {section}\n\n{body.markdown.strip()}"
                markdown = f"{base}\n\n---\n\n{addition}" if base else addition
                validate_note_size(markdown)
                resources = current.personal.resources
            elif isinstance(body, NodeStudyUpdate):
                markdown, resources = body.markdown, body.resources
            else:
                if body.target != "material":
                    raise HTTPException(422, "恢复默认仅适用于教材。")
                db.execute("DELETE FROM knowledge_materials WHERE pack_id=? AND node_id=?", (pack_id, node_id))
                return resolve_node_study(manager, pack_id, node_id)[0]
            updated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
            encoded_resources = json.dumps([item.model_dump() for item in resources], ensure_ascii=False)
            if isinstance(body, NodeStudyAppend) or body.target == "personal":
                if not markdown and not resources:
                    db.execute("DELETE FROM knowledge_notes WHERE pack_id=? AND node_id=?", (pack_id, node_id))
                else:
                    db.execute("INSERT OR REPLACE INTO knowledge_notes VALUES(?,?,?,?,?,?)",
                               (pack_id, node_id, markdown, encoded_resources, updated_at,
                                int(current.personal.legacy and isinstance(body, NodeStudyAppend))))
            else:
                db.execute("INSERT OR REPLACE INTO knowledge_materials VALUES(?,?,?,?,?)",
                           (pack_id, node_id, markdown, encoded_resources, updated_at))
            return resolve_node_study(manager, pack_id, node_id)[0]
    except sqlite3.Error as exc:
        raise HTTPException(503, "更新知识点内容失败，请重试") from exc


@router.put("/{pack_id}/{node_id}", response_model=NodeStudyView)
async def save_node_study(pack_id: ContentId, node_id: NodeId, body: NodeStudyUpdate, request: Request):
    return write_note(request.app.state.manager, pack_id, node_id, body)


@router.post("/{pack_id}/{node_id}/append", response_model=NodeStudyView)
async def append_node_study(pack_id: ContentId, node_id: NodeId, body: NodeStudyAppend, request: Request):
    return write_note(request.app.state.manager, pack_id, node_id, body)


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
async def reset_node_study(pack_id: ContentId, node_id: NodeId, request: Request, body: NoteRevision | None = None):
    return write_note(request.app.state.manager, pack_id, node_id, body or NoteRevision())


@router.get("/{pack_id}/{node_id}/digest", response_model=ProjectDigestView | None)
async def get_node_digest(pack_id: ContentId, node_id: NodeId, request: Request):
    manager = request.app.state.manager
    _require_node(manager, pack_id, node_id)
    loaded = load_project_digest(manager.history.db, node_digest_scope(pack_id, node_id))
    return loaded[0] if loaded else None


@router.post("/{pack_id}/{node_id}/digest/preview", response_model=DigestPreview)
async def preview_node(pack_id: ContentId, node_id: NodeId, body: ProjectDigestSync, request: Request):
    graph, _ = _require_node(request.app.state.manager, pack_id, node_id)
    return await preview(request, node_digest_scope(pack_id, node_id), graph.version, body)


@router.post("/{pack_id}/{node_id}/digest/cancel", response_model=ProjectDigestRemoved)
async def cancel_node(pack_id: ContentId, node_id: NodeId, body: ReadKey, request: Request):
    return cancel(request, node_digest_scope(pack_id, node_id), body)


@router.post("/{pack_id}/{node_id}/digest/apply", response_model=ProjectDigestView)
async def apply_node(pack_id: ContentId, node_id: NodeId, body: ApplyRead, request: Request):
    graph, _ = _require_node(request.app.state.manager, pack_id, node_id)
    return apply_read(request, node_digest_scope(pack_id, node_id), graph.version, body)


@router.delete("/{pack_id}/{node_id}/digest", response_model=ProjectDigestRemoved)
async def delete_node_digest(pack_id: ContentId, node_id: NodeId, request: Request, body: ClearDigest):
    _require_node(request.app.state.manager, pack_id, node_id)
    return clear_digest(request, node_digest_scope(pack_id, node_id), body)


def node_material_draft_input(
    manager,
    pack_id: ContentId,
    node_id: NodeId,
    body: NodeMaterialDraftRequest,
) -> NodeMaterialDraftInput:
    from .zones import _assemble_extract_material, _raw_extract_material_length

    # Resolve pack structure directly without querying knowledge_notes / node_mastery / progress.
    pack = knowledge_pack_for(manager, pack_id)
    node = next((entry for entry in pack.nodes if entry.id == node_id), None)
    if node is None:
        raise HTTPException(404, "知识点不存在")
    sections: list[str] = []

    # Whitelist selected courses/steps strictly belonging to pack_id and linked to node_id; NEVER read knowledge_notes.
    for ref in body.lessonRefs:
        try:
            course = manager.packs.course(ref.project)
        except HTTPException as exc:
            if exc.status_code == 404:
                raise HTTPException(422, f"所选课程 {ref.project} 不存在") from exc
            raise
        if course.manifest.knowledgePack != pack_id:
            raise HTTPException(422, f"课程 {ref.project} 不属于当前专区")
        lesson = next((entry for entry in course.lessons if entry.id == ref.step), None)
        if lesson is None:
            raise HTTPException(422, f"章节 {ref.step} 不存在于课程 {ref.project}")
        bound_project = node.projectId == course.manifest.id
        linked_lesson = (
            course.manifest.knowledgeVersion == pack.version
            and node_id in lesson.knowledgeIds
        )
        if not (bound_project or linked_lesson):
            raise HTTPException(
                422,
                f"章节 {ref.step} 未关联当前知识点或课程知识包版本与当前专区不一致",
            )
        lines = [f"# 课程：{course.manifest.title} · 章节：{lesson.title}"]
        if lesson.objective.strip():
            lines.append(f"章节目标：{lesson.objective.strip()}")
        lesson_md = lesson.markdown.replace("\r\n", "\n").strip()
        if lesson_md:
            lines.append(lesson_md)
        sections.append("\n\n".join(lines))

    pasted = body.material.replace("\r\n", "\n").strip()
    if pasted:
        sections.append(pasted)

    raw_len = _raw_extract_material_length(sections)
    if raw_len == 0:
        raise HTTPException(422, "请至少勾选一节本专区关联章节，或粘贴一段参考材料")
    if raw_len > MAX_NODE_DRAFT_MATERIAL and not body.confirmTrim:
        raise HTTPException(
            422,
            f"当前所选参考材料合计约 {raw_len:,} 字，超过 {MAX_NODE_DRAFT_MATERIAL:,} 字上限；请减少勾选章节、精简粘贴材料，或勾选确认按各来源均衡截取至 {MAX_NODE_DRAFT_MATERIAL:,} 字后再发送。",
        )

    assembled = _assemble_extract_material(sections, MAX_NODE_DRAFT_MATERIAL)
    if not assembled:
        raise HTTPException(422, "请至少勾选一节本专区关联章节，或粘贴一段参考材料")

    nodes_by_id = {entry.id: entry for entry in pack.nodes}
    neighbors: list[dict] = []
    for edge in pack.edges:
        if len(neighbors) >= 12:
            break
        if edge.source == node_id and edge.target in nodes_by_id:
            neighbors.append({
                "direction": "outgoing",
                "edgeLabel": RELATION_LABELS[edge.kind],
                "title": nodes_by_id[edge.target].title,
            })
        elif edge.target == node_id and edge.source in nodes_by_id:
            neighbors.append({
                "direction": "incoming",
                "edgeLabel": RELATION_LABELS[edge.kind],
                "title": nodes_by_id[edge.source].title,
            })

    return NodeMaterialDraftInput(
        kind="node_material",
        packTitle=pack.title,
        nodeTitle=node.title,
        nodeType=node.type,
        nodeSummary=node.summary,
        neighbors=neighbors,
        material=assembled,
        intent=body.intent.strip(),
    )


def checked_node_material(text: str, data: NodeMaterialDraftInput) -> NodeMaterialDraftResult:
    raw = extract_json_object(text)
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError("模型输出不是合法 JSON") from exc
    if not isinstance(parsed, dict):
        raise ValueError("模型输出必须是 JSON 对象")
    allowed_keys = {"kind", "feedback", "quote", "markdown", "gaps"}
    if set(parsed.keys()) - allowed_keys:
        raise ValueError("模型输出包含未预期字段")

    kind = parsed.get("kind")
    if kind not in ("suggestion", "insufficient"):
        raise ValueError("无效的微课起草结果类型")

    raw_feedback = parsed.get("feedback")
    if not isinstance(raw_feedback, str) or "\0" in raw_feedback:
        raise ValueError("缺少有效反馈说明")
    feedback = raw_feedback.strip()
    if not feedback or len(feedback) > 1000:
        raise ValueError("反馈说明长度无效")

    raw_gaps = parsed.get("gaps", [])
    if raw_gaps is None:
        raw_gaps = []
    if not isinstance(raw_gaps, list):
        raise ValueError("gaps 字段必须是数组")
    gaps: list[str] = []
    for item in raw_gaps:
        if isinstance(item, str) and "\0" not in item:
            cleaned_gap = item.strip()
            if cleaned_gap and len(gaps) < 8:
                gaps.append(cleaned_gap[:240])

    if kind == "insufficient":
        return NodeMaterialDraftResult(
            kind="insufficient",
            feedback=feedback,
            quote=None,
            markdown="",
            gaps=gaps,
        )

    raw_quote = parsed.get("quote")
    if not isinstance(raw_quote, str) or "\0" in raw_quote:
        raise ValueError("缺少有效原文依据")
    quote = raw_quote.strip()
    if not quote or len(quote) > 500:
        raise ValueError("原文依据长度无效")
    normalized_material = data.material.replace("\r\n", "\n")
    if quote.replace("\r\n", "\n") not in normalized_material:
        raise ValueError("原文依据不存在于所提供的参考材料")

    raw_markdown = parsed.get("markdown")
    if not isinstance(raw_markdown, str) or "\0" in raw_markdown:
        raise ValueError("缺少有效微课 Markdown 正文")
    markdown = raw_markdown.replace("\r\n", "\n").strip()
    if (
        not markdown
        or len(markdown) > MAX_NODE_DRAFT_MARKDOWN_CHARS
        or len(markdown.encode("utf-8")) > MAX_NODE_DRAFT_MARKDOWN_BYTES
    ):
        raise ValueError("微课正文为空或超过容量上限")

    return NodeMaterialDraftResult(
        kind="suggestion",
        feedback=feedback,
        quote=quote,
        markdown=markdown,
        gaps=gaps,
    )


def _node_material_run(request: Request, pack_id: ContentId, node_id: NodeId, run_id: str):
    run = request.app.state.manager.runs.get(run_id)
    if (
        not run
        or run.author_kind != "node_material"
        or run.context.get("project") != node_digest_scope(pack_id, node_id)
        or run.owner != request.cookies.get("devlearn")
    ):
        raise HTTPException(404, "微课起草任务不存在")
    return run


@router.post("/{pack_id}/{node_id}/ai/draft-material", response_model=NodeMaterialDraftRunView)
async def start_node_material_draft(
    pack_id: ContentId,
    node_id: NodeId,
    body: NodeMaterialDraftRequest,
    request: Request,
):
    manager = request.app.state.manager

    def prepare():
        data = node_material_draft_input(manager, pack_id, node_id, body)
        return data.model_dump(), lambda text: checked_node_material(text, data)

    run = await manager.start_author(
        request.cookies["devlearn"],
        node_digest_scope(pack_id, node_id),
        "node_material",
        1,
        prepare,
        mode=body.mode,
    )
    return NodeMaterialDraftRunView(**run.view(), result=run.author_result)


@router.get("/{pack_id}/{node_id}/ai/tasks/{run_id}", response_model=NodeMaterialDraftRunView)
async def get_node_material_draft_task(
    pack_id: ContentId,
    node_id: NodeId,
    run_id: str,
    request: Request,
):
    run = _node_material_run(request, pack_id, node_id, run_id)
    return NodeMaterialDraftRunView(**run.view(), result=run.author_result)
