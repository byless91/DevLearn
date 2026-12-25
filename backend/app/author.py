"""Revision-checked local course drafts."""
import hashlib
import hmac
import json
import re
import sqlite3
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_serializer, model_validator

from .contracts import CheckResult, State
from .course import BUILTIN_GRAPH, ContentId, CourseResource, Manifest, SelfTest, StepId
from .exercise_runner import (
    CheckFailure,
    check_failure_http,
    execute_custom_check,
    inspect_sources,
)
from .knowledge import knowledge_pack_for
from .packs import MAX_FILE, MAX_TOTAL, Candidate, PackInfo

router = APIRouter(prefix="/api/author/drafts")


class AuthorModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DraftQuestion(AuthorModel):
    kind: Literal["short_answer", "python_code"] = "short_answer"
    prompt: str = Field(default="", max_length=1200)
    answer: str = Field(default="", max_length=2000)
    rationale: str = Field(default="", max_length=2000)
    starterCode: str = Field(default="", max_length=16_000)
    testCode: str = Field(default="", max_length=16_000)
    transferPrompt: str = Field(default="", max_length=600)
    transferPoints: str = Field(default="", max_length=1200)

    @model_validator(mode="after")
    def no_null_bytes(self):
        for value in (
            self.prompt,
            self.answer,
            self.rationale,
            self.starterCode,
            self.testCode,
            self.transferPrompt,
            self.transferPoints,
        ):
            if "\0" in value:
                raise ValueError("自测题内容不能包含空字符")
        self.transferPrompt = self.transferPrompt.strip()
        self.transferPoints = self.transferPoints.strip()
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        data = handler(self)
        if self.kind == "short_answer" and not self.starterCode and not self.testCode:
            data.pop("kind", None)
            data.pop("starterCode", None)
            data.pop("testCode", None)
        if not self.transferPrompt:
            data.pop("transferPrompt", None)
        if not self.transferPoints:
            data.pop("transferPoints", None)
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
        "prompt", "answer", "rationale", "starterCode", "testCode", "exercise",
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


class AuthorChat(AuthorModel):
    kind: Literal["chat"]
    mode: Literal["simulated", "real"] = Field(default_factory=lambda: "simulated")
    question: str = Field(min_length=1, max_length=2000)
    history: list[AuthorTurn] = Field(default_factory=list, max_length=4)


class AuthorReview(DraftRevision):
    kind: Literal["draft", "review", "add_tests", "fix_code"]
    mode: Literal["simulated", "real"] = Field(default_factory=lambda: "simulated")
    chapterId: StepId
    excerpt: str = Field(default="", max_length=4000)
    intent: str = Field(default="", max_length=500)
    exerciseKind: Literal["short_answer", "python_code"] = "short_answer"
    testError: str = Field(default="", max_length=1500)

    @model_validator(mode="after")
    def no_null_in_review(self):
        for value in (self.excerpt, self.intent, self.testError):
            if "\0" in value:
                raise ValueError("编课评审参数不能包含空字符")
        return self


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


AuthorTask = Annotated[AuthorChat | AuthorReview | AuthorChapterAssist, Field(discriminator="kind")]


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


class ReviewInput(AuthorModel):
    kind: Literal["draft", "review", "add_tests", "fix_code"]
    exerciseKind: Literal["short_answer", "python_code"] = "short_answer"
    title: str
    objective: str
    material: str
    knowledge: list[str]
    original: DraftQuestion | None = None
    intent: str
    testError: str = ""


class ReviewResult(AuthorModel):
    kind: Literal["suggestion", "insufficient", "keep"]
    feedback: str = Field(min_length=1, max_length=1000)
    quote: str | None = Field(default=None, min_length=1, max_length=500)
    exercise: SelfTest | None = None

    @model_validator(mode="after")
    def validate_shape(self):
        if (self.kind == "suggestion") != bool(self.exercise):
            raise ValueError("只有候选题应包含完整答案")
        if self.kind != "insufficient" and (not self.quote or not self.quote.strip()):
            raise ValueError("候选和保留原题均需要原文依据")
        return self


class AuthorRunView(State):
    result: ReviewResult | None = None
    chapterAssistResult: ChapterAssistResult | None = None


class Adoption(DraftRevision):
    chapterId: StepId
    runId: str = Field(pattern=r"^[0-9a-f]{32}$")
    testsOnly: bool = False


TrialCode = Annotated[str, Field(min_length=1, max_length=16_000)]
TrialRole = Literal["starter", "reference"]


class DraftPythonInput(AuthorModel):
    chapterId: StepId
    action: Literal["single", "dual", "suggestion"]
    candidateId: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    role: TrialRole
    code: TrialCode
    testCode: TrialCode


class DraftPythonInspection(DraftPythonInput):
    scope: Literal["author"]
    draftId: ContentId
    starterCode: TrialCode | None = None


class DraftPythonTest(DraftPythonInput):
    confirmation: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


def validate_python_input(draft_id: str, body: DraftPythonInput, request: Request):
    # A new chapter can be trialed before the editor saves it.
    read_draft(request.app.state.manager.history.db, draft_id)
    if (body.action == "suggestion") != (body.candidateId is not None):
        raise HTTPException(422, "试跑动作与候选题不匹配")
    validate_trial_code(body.code, body.testCode)


def validate_trial_code(*sources: str):
    if any("\0" in text for text in sources):
        raise HTTPException(422, "代码和测试脚本不能包含空字符")
    if any(not text.strip() for text in sources):
        raise HTTPException(422, "请填写代码和测试脚本后再试跑")


def trial_confirmation(draft_id: str, body: DraftPythonInput, role: TrialRole, code: str, request: Request):
    snapshot = json.dumps([
        draft_id, body.chapterId, body.action, body.candidateId, role,
        hashlib.sha256(code.encode("utf-8")).hexdigest(),
        hashlib.sha256(body.testCode.encode("utf-8")).hexdigest(),
    ]).encode("ascii")
    return hmac.new(request.cookies["devlearn"].encode("ascii"), snapshot, "sha256").hexdigest()


async def inspect_draft_python(body: DraftPythonInspection, request: Request):
    validate_python_input(body.draftId, body, request)
    dual = body.action == "dual"
    if dual != (body.starterCode is not None) or (dual and body.role != "reference"):
        raise HTTPException(422, "双向校验必须包含参考实现和初始代码")
    codes: list[tuple[TrialRole, str]] = [(body.role, body.code)]
    if body.starterCode is not None:
        validate_trial_code(body.starterCode)
        codes.append(("starter", body.starterCode))
    report = await inspect_sources([*codes, ("tests", body.testCode)])
    if not report.syntaxErrors:
        report.confirmations = [
            trial_confirmation(body.draftId, body, role, code, request) for role, code in codes
        ]
    return report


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
        if chapter.exercise:
            required_exercise = (
                (("prompt", "填写题目说明"), ("starterCode", "填写初始代码"), ("testCode", "填写测试脚本"))
                if chapter.exercise.kind == "python_code"
                else (("prompt", "填写题干"), ("answer", "填写参考答案"))
            )
            for field, message in required_exercise:
                if not getattr(chapter.exercise, field).strip():
                    issues.append(PublicationIssue(field=field, chapterId=chapter.id, message=f"第 {index} 章 · {message}"))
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
        exercise_payload = None
        if chapter.exercise:
            if chapter.exercise.kind == "python_code":
                exercise_payload = chapter.exercise.model_dump()
            else:
                exercise_payload = {
                    "prompt": chapter.exercise.prompt,
                    "answer": chapter.exercise.answer,
                    "rationale": chapter.exercise.rationale,
                }
                if chapter.exercise.transferPrompt:
                    exercise_payload["transferPrompt"] = chapter.exercise.transferPrompt
                if chapter.exercise.transferPoints:
                    exercise_payload["transferPoints"] = chapter.exercise.transferPoints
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


def _has_exercise_content(exercise: DraftQuestion | None) -> bool:
    if exercise is None:
        return False
    return any(
        value.strip()
        for value in (
            exercise.prompt,
            exercise.answer,
            exercise.rationale,
            exercise.starterCode,
            exercise.testCode,
            exercise.transferPrompt,
            exercise.transferPoints,
        )
    )


def review_input(manager, draft_id, body):
    draft = current_revision(manager.history.db, draft_id, body.revision)
    chapter = next((entry for entry in draft.document.chapters if entry.id == body.chapterId), None)
    if chapter is None:
        raise HTTPException(404, "章节不存在")
    if body.excerpt and body.excerpt not in chapter.markdown:
        raise HTTPException(422, "选区与已保存的本章正文不一致")
    material = body.excerpt or chapter.markdown
    if len(material) > 4000:
        raise HTTPException(422, "本章材料超过 4000 字，请在正文中选取一段后重试")
    if body.kind in ("review", "add_tests", "fix_code") and not chapter.exercise:
        raise HTTPException(422, "请先手写并保存题目，再请 Agent 审题或优化")
    if body.kind == "review" and chapter.exercise and chapter.exercise.kind != body.exerciseKind:
        raise HTTPException(422, "审题题型与已保存题目类型不一致")
    if body.kind in ("add_tests", "fix_code"):
        if body.exerciseKind != "python_code" or not chapter.exercise or chapter.exercise.kind != "python_code":
            raise HTTPException(422, "补边界测试与修复代码题仅支持 Python 代码题")
    if body.kind == "fix_code" and not body.testError.strip():
        raise HTTPException(422, "请先附带最近一次试跑报错，再请 Agent 修复代码题")
    validate_knowledge(manager, draft.document)
    knowledge = knowledge_pack_for(manager, draft.document.knowledgePack)
    names = {node.id: node.title for node in knowledge.nodes}
    original = None if (body.kind == "draft" and not _has_exercise_content(chapter.exercise)) else chapter.exercise
    return ReviewInput(
        kind=body.kind,
        exerciseKind=body.exerciseKind,
        title=chapter.title,
        objective=chapter.objective,
        material=material,
        knowledge=[names[id] for id in chapter.knowledgeIds],
        original=original,
        intent=body.intent,
        testError=body.testError.strip() if body.kind == "fix_code" else "",
    )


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


def checked_review(text, data):
    raw = extract_json_object(text)
    result = ReviewResult.model_validate_json(raw)
    normalized_material = data.material.replace("\r\n", "\n")
    if result.quote and result.quote.replace("\r\n", "\n") not in normalized_material:
        raise ValueError("出题依据不存在于所选原文")
    if result.exercise and result.exercise.kind != data.exerciseKind:
        raise ValueError("返回题型与请求题型不一致")
    if result.kind == "keep" and (data.kind != "review" or not data.original):
        raise ValueError("没有原题可保留")
    return result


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
    raw = extract_json_object(text)
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError("模型输出不是合法 JSON") from exc
    if not isinstance(parsed, dict):
        raise ValueError("模型输出必须是 JSON 对象")
    allowed_keys = {"kind", "feedback", "objective", "knowledgeLinks", "missingConcepts"}
    if set(parsed.keys()) - allowed_keys:
        raise ValueError("模型输出包含未预期字段")

    kind = parsed.get("kind")
    if kind not in ("suggestion", "insufficient"):
        raise ValueError("无效的章节辅助结果类型")

    raw_feedback = parsed.get("feedback")
    if not isinstance(raw_feedback, str) or "\0" in raw_feedback:
        raise ValueError("缺少有效反馈说明")
    feedback = raw_feedback.strip()
    if not feedback or len(feedback) > 1000:
        raise ValueError("反馈说明长度无效")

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


@router.post("/{draft_id}/prepare-review", response_model=ReviewInput)
async def prepare_review(draft_id: ContentId, body: AuthorReview, request: Request):
    return review_input(request.app.state.manager, draft_id, body)


def author_run(request, draft_id, run_id):
    run = request.app.state.manager.runs.get(run_id)
    if not run or not run.author_kind or run.context["project"] != draft_id or run.owner != request.cookies.get("devlearn"):
        raise HTTPException(404, "编课任务不存在")
    return run


def _author_run_view(run) -> AuthorRunView:
    if isinstance(run.author_result, ChapterAssistResult):
        return AuthorRunView(**run.view(), chapterAssistResult=run.author_result)
    return AuthorRunView(**run.view(), result=run.author_result)


@router.post("/{draft_id}/tasks", response_model=AuthorRunView)
async def start_task(draft_id: ContentId, body: AuthorTask, request: Request):
    manager = request.app.state.manager
    if isinstance(body, AuthorChat):
        read_draft(manager.history.db, draft_id)
        if not body.question.strip():
            raise HTTPException(422, "请输入你想问的问题")
        payload = body.model_dump(exclude={"mode"})
        run = await manager.start_author(request.cookies["devlearn"], draft_id, "chat", 1,
                                         lambda: (payload, None), mode=body.mode)
    elif isinstance(body, AuthorChapterAssist):
        def prepare_assist():
            data = chapter_assist_input(manager, draft_id, body)
            return data.model_dump(), lambda text: checked_chapter_assist(text, data)

        run = await manager.start_author(request.cookies["devlearn"], draft_id, body.chapterId, body.revision,
                                         prepare_assist, mode=body.mode)
    else:
        def prepare():
            data = review_input(manager, draft_id, body)
            return data.model_dump(), lambda text: checked_review(text, data)

        run = await manager.start_author(request.cookies["devlearn"], draft_id, body.chapterId, body.revision,
                                         prepare, mode=body.mode)
    return _author_run_view(run)


@router.get("/{draft_id}/tasks/{run_id}", response_model=AuthorRunView)
async def get_task(draft_id: ContentId, run_id: str, request: Request):
    run = author_run(request, draft_id, run_id)
    return _author_run_view(run)


@router.post("/{draft_id}/adopt", response_model=DraftView)
async def adopt_review(draft_id: ContentId, body: Adoption, request: Request):
    manager = request.app.state.manager
    run = author_run(request, draft_id, body.runId)
    current = current_revision(manager.history.db, draft_id, body.revision)
    result = run.author_result
    if (run.status != "completed" or not isinstance(result, ReviewResult) or not result.exercise
            or run.context["step"] != body.chapterId or run.context["version"] != body.revision):
        raise HTTPException(409, "建议与当前章节或草稿修订不符，请重新拟题")
    document = current.document
    for chapter in document.chapters:
        if chapter.id == body.chapterId:
            if body.testsOnly:
                if (
                    not chapter.exercise
                    or chapter.exercise.kind != "python_code"
                    or result.exercise.kind != "python_code"
                ):
                    raise HTTPException(422, "仅采纳测试脚本只适用于 Python 代码题")
                chapter.exercise = chapter.exercise.model_copy(
                    update={"testCode": result.exercise.testCode}
                )
            else:
                chapter.exercise = DraftQuestion.model_validate(result.exercise.model_dump())
            return await save_draft(draft_id, DraftSave(revision=body.revision, document=document), request)
    raise HTTPException(404, "章节不存在")


@router.post("/{draft_id}/test-python", response_model=CheckResult)
async def test_draft_python(draft_id: ContentId, body: DraftPythonTest, request: Request):
    manager = request.app.state.manager
    validate_python_input(draft_id, body, request)
    expected = trial_confirmation(draft_id, body, body.role, body.code, request)
    if not body.confirmation or not hmac.compare_digest(body.confirmation, expected):
        raise HTTPException(409, "试跑内容已变化或缺少确认，请重新预检。")
    try:
        async with manager.page_check_semaphore:
            return await execute_custom_check(body.code.encode("utf-8"), body.testCode.encode("utf-8"))
    except CheckFailure as exc:
        raise check_failure_http(exc) from exc
