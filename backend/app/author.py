"""Revision-checked local course drafts."""
import hashlib
import hmac
import json
import re
import sqlite3
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_serializer, model_validator

from .contracts import State
from .course import (
    BUILTIN_GRAPH,
    EXERCISE_TEXT_LIMIT,
    ContentId,
    CourseResource,
    Manifest,
    StepId,
    normalize_legacy_exercise,
)
from .knowledge import knowledge_pack_for
from .packs import MAX_FILE, MAX_TOTAL, Candidate, PackInfo

router = APIRouter(prefix="/api/author/drafts")


class AuthorModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DraftQuestion(AuthorModel):
    prompt: str = Field(default="", max_length=EXERCISE_TEXT_LIMIT)
    answer: str = Field(default="", max_length=EXERCISE_TEXT_LIMIT)

    @model_validator(mode="before")
    @classmethod
    def _downgrade_legacy(cls, data: Any) -> Any:
        return normalize_legacy_exercise(data)

    @model_validator(mode="after")
    def no_null_bytes(self):
        for value in (self.prompt, self.answer):
            if "\0" in value:
                raise ValueError("自测题内容不能包含空字符")
        self.answer = self.answer.strip()
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        data = handler(self)
        if not self.answer:
            data.pop("answer", None)
        return data


class DraftChapter(AuthorModel):
    id: StepId
    title: str = Field(default="", max_length=80)
    objective: str = Field(default="", max_length=200)
    markdown: str = Field(default="", max_length=16000)
    knowledgeIds: list[ContentId] = Field(default_factory=list, max_length=30)
    exercise: DraftQuestion | None = None
    resources: list[CourseResource] = Field(default_factory=list, max_length=8)


class DraftDocument(AuthorModel):
    title: str = Field(default="", max_length=80)
    objective: str = Field(default="", max_length=500)
    source: str = Field(default="", max_length=300)
    rights: str = Field(default="", max_length=300)
    material: str = Field(default="", max_length=16000)
    knowledgePack: ContentId = BUILTIN_GRAPH
    knowledgeVersion: str = Field(default="1.0.0", pattern=r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")
    chapters: list[DraftChapter] = Field(min_length=1, max_length=12)
    resources: list[CourseResource] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def unique_ids(self):
        if len({chapter.id for chapter in self.chapters}) != len(self.chapters):
            raise ValueError("章节 ID 重复")
        return self


class DraftSave(AuthorModel):
    revision: int = Field(ge=1)
    document: DraftDocument


class DraftView(DraftSave):
    id: ContentId
    publishedId: ContentId | None = None


class DraftRevision(AuthorModel):
    revision: int = Field(ge=1)


class DraftChapterInit(AuthorModel):
    title: str = Field(default="", max_length=80)
    objective: str = Field(default="", max_length=200)
    markdown: str = Field(default="", max_length=16000)

    @model_validator(mode="after")
    def no_null_bytes(self):
        for value in (self.title, self.objective, self.markdown):
            if "\0" in value:
                raise ValueError("章节内容不能包含空字符")
        return self


class DraftCreate(AuthorModel):
    knowledgePack: ContentId | None = None
    title: str = Field(default="", max_length=80)
    objective: str = Field(default="", max_length=500)
    chapters: list[DraftChapterInit] | None = Field(default=None, min_length=1, max_length=12)

    @model_validator(mode="after")
    def no_null_bytes(self):
        for value in (self.title, self.objective):
            if "\0" in value:
                raise ValueError("课程标题或目标不能包含空字符")
        return self


class DraftDeleted(AuthorModel):
    deleted: Literal[True] = True
    id: ContentId


class PublicationIssue(AuthorModel):
    field: Literal[
        "title", "objective", "source", "rights", "markdown", "knowledgeIds",
        "prompt", "exercise",
    ]
    chapterId: StepId | None = None
    message: str


class PublicationPreview(AuthorModel):
    issues: list[PublicationIssue]
    token: str | None = None
    pack: PackInfo | None = None


class PublicationConfirm(DraftRevision):
    token: str = Field(pattern=r"^[0-9a-f]{64}$")


class AuthorTurn(AuthorModel):
    question: str = Field(min_length=1, max_length=2000)
    answer: str = Field(min_length=1, max_length=4000)


MAX_CHAT_MARKDOWN_CHARS = 6000
MAX_CHAT_EXERCISE_CHARS = 2000


class AuthorChatContext(AuthorModel):
    courseTitle: str = Field(default="", max_length=80)
    courseObjective: str = Field(default="", max_length=500)
    chapterOutline: list[str] = Field(default_factory=list, max_length=12)
    chapterIndex: int = Field(default=1, ge=1, le=12)
    chapterTitle: str = Field(default="", max_length=80)
    chapterObjective: str = Field(default="", max_length=200)
    chapterMarkdown: str = Field(default="", max_length=16000)
    selectionExcerpt: str = Field(default="", max_length=2000)
    exercisePrompt: str = Field(default="", max_length=4000)
    exerciseAnswer: str = Field(default="", max_length=4000)

    @model_validator(mode="after")
    def clean_chat_context(self):
        for field in (
            "courseTitle",
            "courseObjective",
            "chapterTitle",
            "chapterObjective",
            "chapterMarkdown",
            "selectionExcerpt",
            "exercisePrompt",
            "exerciseAnswer",
        ):
            if "\0" in getattr(self, field):
                raise ValueError("编课上下文不能包含空字符")
        cleaned_outline: list[str] = []
        for item in self.chapterOutline:
            if "\0" in item:
                raise ValueError("章节大纲不能包含空字符")
            text = item.strip()[:80]
            if text:
                cleaned_outline.append(text)
        self.chapterOutline = cleaned_outline
        return self


class AuthorChat(AuthorModel):
    kind: Literal["chat"]
    mode: Literal["simulated", "real"] = Field(default_factory=lambda: "simulated")
    question: str = Field(min_length=1, max_length=2000)
    history: list[AuthorTurn] = Field(default_factory=list, max_length=4)
    context: AuthorChatContext | None = None


def _crop_chat_text(text: str, max_chars: int) -> tuple[str, bool]:
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return cleaned, False
    marker = "\n\n...（正文较长，已按上限裁剪）"
    budget = max(0, max_chars - len(marker))
    candidate = cleaned[:budget]
    for sep in ("\n\n", "\n"):
        cut = candidate.rfind(sep)
        if cut >= int(budget * 0.6):
            candidate = candidate[:cut]
            break
    return candidate.rstrip() + marker, True


def prepare_chat_payload(body: AuthorChat) -> dict[str, Any]:
    payload = body.model_dump(exclude={"mode", "context"})
    if body.context is None:
        return payload
    ctx = body.context
    md, truncated = _crop_chat_text(ctx.chapterMarkdown, MAX_CHAT_MARKDOWN_CHARS)
    ex_prompt, _ = _crop_chat_text(ctx.exercisePrompt, MAX_CHAT_EXERCISE_CHARS)
    ex_answer, _ = _crop_chat_text(ctx.exerciseAnswer, MAX_CHAT_EXERCISE_CHARS)
    prepared: dict[str, Any] = {
        "courseTitle": ctx.courseTitle.strip(),
        "courseObjective": ctx.courseObjective.strip(),
        "chapterOutline": ctx.chapterOutline,
        "chapterIndex": ctx.chapterIndex,
        "chapterTitle": ctx.chapterTitle.strip(),
        "chapterObjective": ctx.chapterObjective.strip(),
        "chapterMarkdown": md,
        "markdownTruncated": truncated,
        "selectionExcerpt": ctx.selectionExcerpt.strip(),
        "exercisePrompt": ex_prompt,
        "exerciseAnswer": ex_answer,
    }
    payload["context"] = prepared
    return payload


class AuthorChapterAssist(DraftRevision):
    kind: Literal["chapter_assist"]
    mode: Literal["simulated", "real"] = Field(default_factory=lambda: "simulated")
    chapterId: StepId
    excerpt: str = Field(default="", max_length=4000)
    intent: str = Field(default="", max_length=300)

    @model_validator(mode="after")
    def no_null_in_chapter_assist(self):
        for value in (self.excerpt, self.intent):
            if "\0" in value:
                raise ValueError("章节辅助参数不能包含空字符")
        return self


AuthorTask = Annotated[AuthorChat | AuthorChapterAssist, Field(discriminator="kind")]


class ChapterAssistAvailableNode(AuthorModel):
    id: ContentId
    title: str
    type: str
    summary: str


class ChapterAssistInput(AuthorModel):
    kind: Literal["chapter_assist"] = "chapter_assist"
    title: str
    currentObjective: str
    material: str
    availableNodes: list[ChapterAssistAvailableNode]
    existingKnowledgeIds: list[ContentId]
    intent: str = ""


class ChapterAssistLink(AuthorModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    nodeId: ContentId
    title: str = Field(min_length=1, max_length=80)
    reason: str = Field(min_length=1, max_length=200)
    quote: str = Field(min_length=1, max_length=500)


class ChapterAssistMissingConcept(AuthorModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str = Field(min_length=1, max_length=64)
    reason: str = Field(min_length=1, max_length=200)


class ChapterAssistResult(AuthorModel):
    kind: Literal["suggestion", "insufficient"]
    feedback: str = Field(min_length=1, max_length=1000)
    objective: str = Field(default="", max_length=200)
    knowledgeLinks: list[ChapterAssistLink] = Field(default_factory=list, max_length=12)
    missingConcepts: list[ChapterAssistMissingConcept] = Field(default_factory=list, max_length=6)
    filteredCount: int = Field(default=0, ge=0)


class AuthorRunView(State):
    chapterAssistResult: ChapterAssistResult | None = None


def read_draft(db, draft_id):
    row = db.execute("SELECT revision,document,published_id FROM course_drafts WHERE id=?", (draft_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "草稿不存在")
    revision, document, published = row
    return DraftView(id=draft_id, revision=revision, document=DraftDocument.model_validate_json(document),
                     publishedId=published)


def validate_knowledge(manager, document):
    pack = knowledge_pack_for(manager, document.knowledgePack)
    if pack.version != document.knowledgeVersion:
        raise HTTPException(409, "知识包版本已变更，请重新选择知识包和关联")
    known = {node.id for node in pack.nodes}
    for index, chapter in enumerate(document.chapters, 1):
        if len(set(chapter.knowledgeIds)) != len(chapter.knowledgeIds) or set(chapter.knowledgeIds) - known:
            raise HTTPException(422, f"第 {index} 章的知识点重复或不存在，请编辑关联")


def current_revision(db, draft_id, revision):
    current = read_draft(db, draft_id)
    if current.revision != revision:
        raise HTTPException(409, "草稿修订已变更，请重新读取并确认")
    return current


DEFAULT_AUTHOR_SOURCE = "本机自编课程"
DEFAULT_AUTHOR_RIGHTS = "作者原创学习笔记"
DEFAULT_LINK_SOURCE = "外部学习链接自编课程（详见课程学习链接）"
DEFAULT_LINK_RIGHTS = "仅引用公开链接，笔记与自测题为学习者原创。"


def has_resources(document: DraftDocument) -> bool:
    return bool(document.resources) or any(bool(chapter.resources) for chapter in document.chapters)


def publication_issues(document):
    issues: list[PublicationIssue] = []
    if not document.title.strip():
        issues.append(PublicationIssue(field="title", message="填写课程名称"))
    for index, chapter in enumerate(document.chapters, 1):
        for field, message in (("title", "填写章节名称"), ("markdown", "补充正文")):
            if not getattr(chapter, field).strip():
                issues.append(PublicationIssue(field=field, chapterId=chapter.id, message=f"第 {index} 章 · {message}"))
        if chapter.exercise and not chapter.exercise.prompt.strip():
            issues.append(PublicationIssue(field="prompt", chapterId=chapter.id, message=f"第 {index} 章 · 填写题干"))
    return issues


def next_patch_version(version: str) -> str:
    major, minor, patch = (int(part) for part in version.split("."))
    return f"{major}.{minor}.{patch + 1}"


def _build_candidate(manager, draft, version: str) -> Candidate:
    document = draft.document
    starter = "starter/reading.txt"
    intro_lines = [document.title.strip()]
    if document.objective.strip():
        intro_lines.append(document.objective.strip())
    intro_lines.append("")
    for index, chapter in enumerate(document.chapters, 1):
        entry_line = f"{index}. {chapter.title.strip()}"
        if chapter.objective.strip():
            entry_line += f"\n{chapter.objective.strip()}"
        intro_lines.append(entry_line)
    files = {starter: document.material.strip() or "\n".join(intro_lines)}
    lessons = []
    for chapter in document.chapters:
        path = f"lessons/{chapter.id}.md"
        files[path] = chapter.markdown
        exercise_payload = chapter.exercise.model_dump() if chapter.exercise else None
        chapter_objective = chapter.objective.strip()
        feedback_text = (
            f"对照本章材料核对目标：{chapter_objective}"
            if chapter_objective
            else f"对照本章材料核对「{chapter.title.strip()}」的核心要点。"
        )
        lessons.append(dict(
            id=chapter.id,
            title=chapter.title.strip(),
            objective=chapter_objective,
            document=path,
            knowledgeIds=chapter.knowledgeIds,
            feedback=feedback_text,
            exercise=exercise_payload,
            resources=[item.model_dump() for item in chapter.resources],
        ))
    source_text = document.source.strip() or (
        DEFAULT_LINK_SOURCE if has_resources(document) else DEFAULT_AUTHOR_SOURCE
    )
    rights_text = document.rights.strip() or (
        DEFAULT_LINK_RIGHTS if has_resources(document) else DEFAULT_AUTHOR_RIGHTS
    )
    manifest = Manifest(
        id=draft.id,
        title=document.title.strip(),
        version=version,
        source=source_text,
        rights=rights_text,
        starter=starter,
        question="我应该从本章哪部分开始核对？",
        lessons=lessons,
        knowledgePack=document.knowledgePack,
        knowledgeVersion=document.knowledgeVersion,
        resources=document.resources,
    )
    files["manifest.json"] = manifest.model_dump_json(exclude_none=True)
    if any("\0" in value for value in files.values()):
        raise HTTPException(422, "课程原稿和正文不能包含空字符")
    sizes = [len(value.encode()) for value in files.values()]
    if max(sizes) > MAX_FILE or sum(sizes) > MAX_TOTAL:
        raise HTTPException(422, "课程包超过容量限制，请缩短正文、原稿或题目后重试")
    manager.packs.validate_project(files)
    snapshot = json.dumps(files, ensure_ascii=False, sort_keys=True)
    info = PackInfo(
        kind="project",
        id=manifest.id,
        title=manifest.title,
        version=manifest.version,
        source=manifest.source,
        rights=manifest.rights,
        knowledgePack=manifest.knowledgePack,
    )
    return Candidate(info, hashlib.sha256(snapshot.encode()).hexdigest(), snapshot, "")


def build_publication(manager, draft):
    validate_knowledge(manager, draft.document)
    installed = manager.packs.installed_meta(draft.id, "project")
    if installed is not None:
        installed_version, installed_digest = installed
        same = _build_candidate(manager, draft, installed_version)
        if same.digest == installed_digest:
            return same
        return _build_candidate(manager, draft, next_patch_version(installed_version))
    return _build_candidate(manager, draft, "1.0.0")


def publication_token(request, candidate, revision):
    topic = f"author-publication/{candidate.info.id}/{revision}/{candidate.digest}"
    return hmac.new(request.cookies["devlearn"].encode(), topic.encode(), "sha256").hexdigest()


FENCE = re.compile(r"```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```", re.IGNORECASE)


def extract_json_object(text: str) -> str:
    raw = text.strip()
    fenced = FENCE.search(raw)
    if fenced:
        raw = fenced.group(1).strip()
    elif not raw.startswith("{"):
        start = raw.find("{")
        end = raw.rfind("}")
        if 0 <= start < end:
            raw = raw[start : end + 1]
    return raw


def parse_ai_json_response(
    text: str,
    *,
    allowed_keys: set[str],
    invalid_kind_message: str,
) -> tuple[dict[str, Any], Literal["suggestion", "insufficient"], str]:
    raw = extract_json_object(text)
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError("模型输出不是合法 JSON") from exc
    if not isinstance(parsed, dict):
        raise ValueError("模型输出必须是 JSON 对象")
    if set(parsed.keys()) - allowed_keys:
        raise ValueError("模型输出包含未预期字段")
    kind = parsed.get("kind")
    if kind not in ("suggestion", "insufficient"):
        raise ValueError(invalid_kind_message)
    raw_feedback = parsed.get("feedback")
    if not isinstance(raw_feedback, str) or "\0" in raw_feedback:
        raise ValueError("缺少有效反馈说明")
    feedback = raw_feedback.strip()
    if not feedback or len(feedback) > 1000:
        raise ValueError("反馈说明长度无效")
    return parsed, kind, feedback


def parse_ai_gaps(parsed: dict[str, Any]) -> list[str]:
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
    return gaps


def chapter_assist_input(manager, draft_id: ContentId, body: AuthorChapterAssist) -> ChapterAssistInput:
    draft = current_revision(manager.history.db, draft_id, body.revision)
    chapter = next((entry for entry in draft.document.chapters if entry.id == body.chapterId), None)
    if chapter is None:
        raise HTTPException(404, "章节不存在")
    normalized_chapter = chapter.markdown.replace("\r\n", "\n")
    if body.excerpt and body.excerpt.replace("\r\n", "\n") not in normalized_chapter:
        raise HTTPException(422, "选区与已保存的本章正文不一致")
    material = (body.excerpt or chapter.markdown).replace("\r\n", "\n")
    if not material.strip():
        raise HTTPException(422, "请先补充并保存本章正文后再生成建议")
    if len(material) > 4000:
        raise HTTPException(422, "本章材料超过 4000 字，请在正文中选取一段后重试")
    validate_knowledge(manager, draft.document)
    pack = knowledge_pack_for(manager, draft.document.knowledgePack)
    available_nodes = [
        ChapterAssistAvailableNode(
            id=node.id,
            title=node.title,
            type=node.type,
            summary=node.summary,
        )
        for node in pack.nodes
    ]
    return ChapterAssistInput(
        kind="chapter_assist",
        title=chapter.title,
        currentObjective=chapter.objective,
        material=material,
        availableNodes=available_nodes,
        existingKnowledgeIds=list(chapter.knowledgeIds),
        intent=body.intent.strip(),
    )


def checked_chapter_assist(text: str, data: ChapterAssistInput) -> ChapterAssistResult:
    parsed, kind, feedback = parse_ai_json_response(
        text,
        allowed_keys={"kind", "feedback", "objective", "knowledgeLinks", "missingConcepts"},
        invalid_kind_message="无效的章节辅助结果类型",
    )

    if kind == "insufficient":
        return ChapterAssistResult(kind="insufficient", feedback=feedback)

    raw_objective = parsed.get("objective", "")
    if raw_objective is None:
        raw_objective = ""
    if not isinstance(raw_objective, str) or "\0" in raw_objective:
        raise ValueError("学习目标格式无效")
    objective = raw_objective.strip()
    if len(objective) > 200:
        raise ValueError("学习目标超过 200 字上限")

    raw_links = parsed.get("knowledgeLinks", [])
    if raw_links is None:
        raw_links = []
    if not isinstance(raw_links, list):
        raise ValueError("knowledgeLinks 字段必须是数组")

    raw_missing = parsed.get("missingConcepts", [])
    if raw_missing is None:
        raw_missing = []
    if not isinstance(raw_missing, list):
        raise ValueError("missingConcepts 字段必须是数组")

    normalized_material = data.material.replace("\r\n", "\n")
    nodes_by_id = {node.id: node for node in data.availableNodes}
    existing_norm_titles = {" ".join(node.title.strip().lower().split()) for node in data.availableNodes}

    accepted_links: list[ChapterAssistLink] = []
    seen_node_ids: set[str] = set()
    filtered_count = 0

    for item in raw_links:
        if not isinstance(item, dict):
            filtered_count += 1
            continue
        node_id = item.get("nodeId")
        reason = item.get("reason")
        quote = item.get("quote")
        if (
            not isinstance(node_id, str)
            or not isinstance(reason, str)
            or not isinstance(quote, str)
            or any("\0" in val for val in (node_id, reason, quote))
        ):
            filtered_count += 1
            continue
        node_id = node_id.strip()
        reason = reason.strip()
        quote = quote.strip()
        node = nodes_by_id.get(node_id)
        if (
            node is None
            or node_id in seen_node_ids
            or not reason
            or len(reason) > 200
            or not quote
            or len(quote) > 500
            or quote.replace("\r\n", "\n") not in normalized_material
            or len(accepted_links) >= 12
        ):
            filtered_count += 1
            continue
        seen_node_ids.add(node_id)
        accepted_links.append(
            ChapterAssistLink(
                nodeId=node.id,
                title=node.title,
                reason=reason,
                quote=quote,
            )
        )

    accepted_missing: list[ChapterAssistMissingConcept] = []
    seen_missing_titles: set[str] = set()
    for item in raw_missing:
        if not isinstance(item, dict):
            filtered_count += 1
            continue
        m_title = item.get("title")
        m_reason = item.get("reason")
        if (
            not isinstance(m_title, str)
            or not isinstance(m_reason, str)
            or "\0" in m_title
            or "\0" in m_reason
        ):
            filtered_count += 1
            continue
        m_title = m_title.strip()
        m_reason = m_reason.strip()
        norm_title = " ".join(m_title.lower().split())
        if (
            not m_title
            or len(m_title) > 64
            or not m_reason
            or len(m_reason) > 200
            or norm_title in seen_missing_titles
            or norm_title in existing_norm_titles
            or len(accepted_missing) >= 6
        ):
            filtered_count += 1
            continue
        seen_missing_titles.add(norm_title)
        accepted_missing.append(ChapterAssistMissingConcept(title=m_title, reason=m_reason))

    if not objective and not accepted_links and not accepted_missing:
        raise ValueError("模型未返回有效的学习目标、知识点关联或缺失概念建议")

    return ChapterAssistResult(
        kind="suggestion",
        feedback=feedback,
        objective=objective,
        knowledgeLinks=accepted_links,
        missingConcepts=accepted_missing,
        filteredCount=filtered_count,
    )


@router.get("", response_model=list[DraftView])
async def list_drafts(request: Request):
    db = request.app.state.manager.history.db
    return [read_draft(db, draft_id) for (draft_id,) in db.execute("SELECT id FROM course_drafts ORDER BY rowid DESC")]


def insert_draft(db, document):
    draft_id = "course-" + uuid4().hex
    try:
        with db:
            db.execute("INSERT INTO course_drafts VALUES(?,1,?,NULL)", (draft_id, document.model_dump_json()))
    except sqlite3.Error as exc:
        raise HTTPException(503, "草稿创建失败，请重试") from exc
    return DraftView(id=draft_id, revision=1, document=document)


def _validate_initial_draft_capacity(document: DraftDocument) -> None:
    intro_lines = [document.title.strip() or "未命名阅读课"]
    if document.objective.strip():
        intro_lines.append(document.objective.strip())
    intro_lines.append("")
    lessons = []
    lesson_sizes: list[int] = []
    for index, chapter in enumerate(document.chapters, 1):
        title = chapter.title.strip()
        if not title:
            raise HTTPException(422, f"第 {index} 章缺少章节名称")
        if not chapter.markdown.strip():
            raise HTTPException(422, f"第 {index} 章缺少正文内容")
        chapter_bytes = len(chapter.markdown.encode("utf-8"))
        if chapter_bytes > MAX_FILE:
            raise HTTPException(422, f"第 {index} 章正文超过 {MAX_FILE} 字节上限，请精简或拆分后重试")
        lesson_sizes.append(chapter_bytes)
        chapter_objective = chapter.objective.strip()
        entry_line = f"{index}. {title}"
        if chapter_objective:
            entry_line += f"\n{chapter_objective}"
        intro_lines.append(entry_line)
        feedback_text = (
            f"对照本章材料核对目标：{chapter_objective}"
            if chapter_objective
            else f"对照本章材料核对「{title}」的核心要点。"
        )
        lessons.append(dict(
            id=chapter.id,
            title=title,
            objective=chapter_objective,
            document=f"lessons/{chapter.id}.md",
            knowledgeIds=chapter.knowledgeIds,
            feedback=feedback_text,
            exercise=None,
            resources=[],
        ))
    starter_text = "\n".join(intro_lines)
    manifest = Manifest(
        id="course-" + "0" * 32,
        title=document.title.strip() or "未命名阅读课",
        version="1.0.0",
        source=DEFAULT_AUTHOR_SOURCE,
        rights=DEFAULT_AUTHOR_RIGHTS,
        starter="starter/reading.txt",
        question="我应该从本章哪部分开始核对？",
        lessons=lessons,
        knowledgePack=document.knowledgePack,
        knowledgeVersion=document.knowledgeVersion,
        resources=[],
    )
    sizes = [
        len(starter_text.encode("utf-8")),
        len(manifest.model_dump_json(exclude_none=True).encode("utf-8")),
        *lesson_sizes,
    ]
    if max(sizes) > MAX_FILE or sum(sizes) > MAX_TOTAL:
        raise HTTPException(422, "课程包超过容量限制，请精简正文或减少章节后重试")


@router.post("", response_model=DraftView)
async def create_draft(request: Request, body: DraftCreate | None = None):
    manager = request.app.state.manager
    pack_id = body.knowledgePack if body and body.knowledgePack else BUILTIN_GRAPH
    pack = knowledge_pack_for(manager, pack_id)
    if not body or body.chapters is None:
        document = DraftDocument(
            knowledgePack=pack_id,
            knowledgeVersion=pack.version,
            chapters=[DraftChapter(id="chapter-" + uuid4().hex)],
        )
        return insert_draft(manager.history.db, document)
    chapters = [
        DraftChapter(
            id="chapter-" + uuid4().hex,
            title=chapter.title.strip(),
            objective=chapter.objective.strip(),
            markdown=chapter.markdown.replace("\r\n", "\n"),
        )
        for chapter in body.chapters
    ]
    document = DraftDocument(
        title=body.title.strip(),
        objective=body.objective.strip(),
        knowledgePack=pack_id,
        knowledgeVersion=pack.version,
        chapters=chapters,
    )
    _validate_initial_draft_capacity(document)
    return insert_draft(manager.history.db, document)


@router.get("/{draft_id}", response_model=DraftView)
async def get_draft(draft_id: ContentId, request: Request):
    return read_draft(request.app.state.manager.history.db, draft_id)


@router.post("/{draft_id}", response_model=DraftView)
async def save_draft(draft_id: ContentId, body: DraftSave, request: Request):
    manager = request.app.state.manager
    db = manager.history.db
    current = read_draft(db, draft_id)
    if current.revision != body.revision:
        raise HTTPException(409, "草稿已在别处更新。当前编辑仍在，请查看最新版本")
    validate_knowledge(manager, body.document)
    try:
        with db:
            updated = db.execute("""UPDATE course_drafts SET revision=revision+1, document=?
                WHERE id=? AND revision=?""",
                (body.document.model_dump_json(), draft_id, body.revision))
            if not updated.rowcount:
                raise HTTPException(409, "草稿已在别处更新。当前编辑仍在，请查看最新版本")
    except sqlite3.Error as exc:
        raise HTTPException(503, "草稿保存失败，当前编辑仍在，请重试") from exc
    return DraftView(id=draft_id, revision=body.revision + 1, document=body.document, publishedId=current.publishedId)


@router.post("/{draft_id}/copy", response_model=DraftView)
async def copy_published(draft_id: ContentId, request: Request):
    db = request.app.state.manager.history.db
    current = read_draft(db, draft_id)
    if not current.publishedId:
        raise HTTPException(409, "课程尚未发布，请继续编辑当前草稿")
    return insert_draft(db, current.document)


@router.post("/{draft_id}/delete", response_model=DraftDeleted)
async def delete_draft(draft_id: ContentId, body: DraftRevision, request: Request):
    manager = request.app.state.manager
    db = manager.history.db
    current_revision(db, draft_id, body.revision)
    if any(
        run.author_kind
        and run.context.get("project") == draft_id
        and run.status not in ("completed", "failed", "cancelled")
        for run in manager.runs.values()
    ):
        raise HTTPException(409, "草稿有正在进行的编课任务，请先取消后再删除")
    try:
        with db:
            removed = db.execute(
                "DELETE FROM course_drafts WHERE id=? AND revision=?",
                (draft_id, body.revision),
            )
            if removed.rowcount != 1:
                raise HTTPException(409, "草稿修订已变更，请重新读取并确认")
    except sqlite3.Error as exc:
        raise HTTPException(503, "草稿删除失败，请重试") from exc
    return DraftDeleted(id=draft_id)


@router.post("/{draft_id}/publication", response_model=PublicationPreview)
async def preview_publication(draft_id: ContentId, body: DraftRevision, request: Request):
    manager = request.app.state.manager
    draft = current_revision(manager.history.db, draft_id, body.revision)
    issues = publication_issues(draft.document)
    if issues:
        return PublicationPreview(issues=issues)
    candidate = build_publication(manager, draft)
    if not draft.publishedId:
        manager.packs.existing(candidate)
    return PublicationPreview(issues=[], token=publication_token(request, candidate, draft.revision), pack=candidate.info)


@router.post("/{draft_id}/publish", response_model=DraftView)
async def publish_draft(draft_id: ContentId, body: PublicationConfirm, request: Request):
    manager = request.app.state.manager
    db = manager.history.db
    draft = current_revision(db, draft_id, body.revision)
    if publication_issues(draft.document):
        raise HTTPException(422, "课程还有发布缺项，请重新检查")
    candidate = build_publication(manager, draft)
    if not hmac.compare_digest(body.token, publication_token(request, candidate, draft.revision)):
        raise HTTPException(409, "发布确认已失效，请重新检查草稿")
    try:
        with db:
            changed = db.execute("""UPDATE course_drafts SET published_id=?
                WHERE id=? AND revision=? AND (published_id IS NULL OR published_id=?)""",
                (draft_id, draft_id, body.revision, draft_id))
            if not changed.rowcount:
                raise HTTPException(409, "草稿已更新，请重新确认发布")
            manager.packs.install_or_replace(candidate)
    except sqlite3.Error as exc:
        raise HTTPException(503, "课程发布失败，请重试") from exc
    return draft.model_copy(update={"publishedId": draft_id})


def author_run(request, draft_id, run_id):
    run = request.app.state.manager.runs.get(run_id)
    if not run or not run.author_kind or run.context["project"] != draft_id or run.owner != request.cookies.get("devlearn"):
        raise HTTPException(404, "编课任务不存在")
    return run


def _author_run_view(run) -> AuthorRunView:
    assist = run.author_result if isinstance(run.author_result, ChapterAssistResult) else None
    return AuthorRunView(**run.view(), chapterAssistResult=assist)


@router.post("/{draft_id}/tasks", response_model=AuthorRunView)
async def start_task(draft_id: ContentId, body: AuthorTask, request: Request):
    manager = request.app.state.manager
    if isinstance(body, AuthorChat):
        read_draft(manager.history.db, draft_id)
        if not body.question.strip():
            raise HTTPException(422, "请输入你想问的问题")
        payload = prepare_chat_payload(body)
        run = await manager.start_author(request.cookies["devlearn"], draft_id, "chat", 1,
                                         lambda: (payload, None), mode=body.mode)
    else:
        def prepare_assist():
            data = chapter_assist_input(manager, draft_id, body)
            return data.model_dump(), lambda text: checked_chapter_assist(text, data)

        run = await manager.start_author(request.cookies["devlearn"], draft_id, body.chapterId, body.revision,
                                         prepare_assist, mode=body.mode)
    return _author_run_view(run)


@router.get("/{draft_id}/tasks/{run_id}", response_model=AuthorRunView)
async def get_task(draft_id: ContentId, run_id: str, request: Request):
    run = author_run(request, draft_id, run_id)
    return _author_run_view(run)
