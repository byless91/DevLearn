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
from .exercise_runner import CheckFailure, check_failure_http, execute_custom_check
from .knowledge import knowledge_pack_for
from .packs import Candidate, MAX_FILE, MAX_TOTAL, PackInfo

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

    @model_validator(mode="after")
    def no_null_bytes(self):
        for value in (self.prompt, self.answer, self.rationale, self.starterCode, self.testCode):
            if "\0" in value:
                raise ValueError("自测题内容不能包含空字符")
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        data = handler(self)
        if self.kind == "short_answer" and not self.starterCode and not self.testCode:
            data.pop("kind", None)
            data.pop("starterCode", None)
            data.pop("testCode", None)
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


class DraftCreate(AuthorModel):
    knowledgePack: ContentId | None = None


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
    kind: Literal["draft", "review"]
    mode: Literal["simulated", "real"] = Field(default_factory=lambda: "simulated")
    chapterId: StepId
    excerpt: str = Field(default="", max_length=4000)
    intent: str = Field(default="", max_length=500)


AuthorTask = Annotated[AuthorChat | AuthorReview, Field(discriminator="kind")]


class ReviewInput(AuthorModel):
    kind: Literal["draft", "review"]
    title: str
    objective: str
    material: str
    knowledge: list[str]
    original: DraftQuestion | None = None
    intent: str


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


class Adoption(DraftRevision):
    chapterId: StepId
    runId: str = Field(pattern=r"^[0-9a-f]{32}$")


class DraftPythonTest(AuthorModel):
    code: str = Field(min_length=1, max_length=16_000)
    testCode: str = Field(min_length=1, max_length=16_000)
    trustedCustomTest: bool = False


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


DEFAULT_LINK_SOURCE = "外部学习链接自编课程（详见课程学习链接）"
DEFAULT_LINK_RIGHTS = "仅引用公开链接，笔记与自测题为学习者原创。"


def has_resources(document: DraftDocument) -> bool:
    return bool(document.resources) or any(bool(chapter.resources) for chapter in document.chapters)


def publication_issues(document):
    required_meta = (
        ("title", "填写课程名称"),
        ("objective", "填写课程目标"),
    ) + (() if has_resources(document) else (
        ("source", "填写内容来源"),
        ("rights", "填写使用说明"),
    ))
    issues = [
        PublicationIssue(field=field, message=message)
        for field, message in required_meta
        if not getattr(document, field).strip()
    ]
    for index, chapter in enumerate(document.chapters, 1):
        for field, message in (("title", "填写章节名称"), ("objective", "填写学习目标"),
                               ("markdown", "补充正文"), ("knowledgeIds", "关联知识点")):
            value = getattr(chapter, field)
            if not (value.strip() if isinstance(value, str) else value):
                issues.append(PublicationIssue(field=field, chapterId=chapter.id, message=f"第 {index} 章 · {message}"))
        if chapter.exercise:
            required_exercise = (
                (("prompt", "填写题目说明"), ("starterCode", "填写初始代码"), ("testCode", "填写测试脚本"))
                if chapter.exercise.kind == "python_code"
                else (("prompt", "填写题干"), ("answer", "填写参考答案"), ("rationale", "填写判断依据"))
            )
            for field, message in required_exercise:
                if not getattr(chapter.exercise, field).strip():
                    issues.append(PublicationIssue(field=field, chapterId=chapter.id, message=f"第 {index} 章 · {message}"))
    if not any(chapter.exercise for chapter in document.chapters):
        issues.append(PublicationIssue(field="exercise", chapterId=document.chapters[0].id,
                                       message="课程至少需要一道完整的自测题"))
    return issues


def next_patch_version(version: str) -> str:
    major, minor, patch = (int(part) for part in version.split("."))
    return f"{major}.{minor}.{patch + 1}"


def _build_candidate(manager, draft, version: str) -> Candidate:
    document = draft.document
    starter = "starter/reading.txt"
    intro = [document.title.strip(), document.objective.strip(), "", *(
        f"{index}. {chapter.title.strip()}\n{chapter.objective.strip()}"
        for index, chapter in enumerate(document.chapters, 1)
    )]
    files = {starter: document.material.strip() or "\n".join(intro)}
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
        lessons.append(dict(
            id=chapter.id,
            title=chapter.title.strip(),
            objective=chapter.objective.strip(),
            document=path,
            knowledgeIds=chapter.knowledgeIds,
            feedback=f"对照本章材料核对目标：{chapter.objective.strip()}",
            exercise=exercise_payload,
            resources=[item.model_dump() for item in chapter.resources],
        ))
    source_text = document.source.strip() or (DEFAULT_LINK_SOURCE if has_resources(document) else "")
    rights_text = document.rights.strip() or (DEFAULT_LINK_RIGHTS if has_resources(document) else "")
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
    if body.kind == "review" and not chapter.exercise:
        raise HTTPException(422, "请先手写并保存题目，再请 Agent 审题")
    validate_knowledge(manager, draft.document)
    knowledge = knowledge_pack_for(manager, draft.document.knowledgePack)
    names = {node.id: node.title for node in knowledge.nodes}
    return ReviewInput(kind=body.kind, title=chapter.title, objective=chapter.objective,
                       material=material, knowledge=[names[id] for id in chapter.knowledgeIds],
                       original=chapter.exercise, intent=body.intent)


FENCE = re.compile(r"```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```", re.IGNORECASE)


def checked_review(text, data):
    raw = text.strip()
    fenced = FENCE.fullmatch(raw)
    if fenced:
        raw = fenced.group(1).strip()
    result = ReviewResult.model_validate_json(raw)
    if result.quote and result.quote not in data.material:
        raise ValueError("出题依据不存在于所选原文")
    if result.kind == "keep" and (data.kind != "review" or not data.original):
        raise ValueError("没有原题可保留")
    return result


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


@router.post("", response_model=DraftView)
async def create_draft(request: Request, body: DraftCreate | None = None):
    manager = request.app.state.manager
    pack_id = body.knowledgePack if body and body.knowledgePack else BUILTIN_GRAPH
    pack = knowledge_pack_for(manager, pack_id)
    document = DraftDocument(
        knowledgePack=pack_id,
        knowledgeVersion=pack.version,
        chapters=[DraftChapter(id="chapter-" + uuid4().hex)],
    )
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
    else:
        def prepare():
            data = review_input(manager, draft_id, body)
            return data.model_dump(), lambda text: checked_review(text, data)

        run = await manager.start_author(request.cookies["devlearn"], draft_id, body.chapterId, body.revision,
                                         prepare, mode=body.mode)
    return AuthorRunView(**run.view(), result=run.author_result)


@router.get("/{draft_id}/tasks/{run_id}", response_model=AuthorRunView)
async def get_task(draft_id: ContentId, run_id: str, request: Request):
    run = author_run(request, draft_id, run_id)
    return AuthorRunView(**run.view(), result=run.author_result)


@router.post("/{draft_id}/adopt", response_model=DraftView)
async def adopt_review(draft_id: ContentId, body: Adoption, request: Request):
    manager = request.app.state.manager
    run = author_run(request, draft_id, body.runId)
    current = current_revision(manager.history.db, draft_id, body.revision)
    result = run.author_result
    if (run.status != "completed" or not result or not result.exercise or run.context["step"] != body.chapterId
            or run.context["version"] != body.revision):
        raise HTTPException(409, "建议与当前章节或草稿修订不符，请重新拟题")
    document = current.document
    for chapter in document.chapters:
        if chapter.id == body.chapterId:
            chapter.exercise = DraftQuestion.model_validate(result.exercise.model_dump())
            return await save_draft(draft_id, DraftSave(revision=body.revision, document=document), request)
    raise HTTPException(404, "章节不存在")


@router.post("/{draft_id}/test-python", response_model=CheckResult)
async def test_draft_python(draft_id: ContentId, body: DraftPythonTest, request: Request):
    manager = request.app.state.manager
    read_draft(manager.history.db, draft_id)
    if not body.trustedCustomTest:
        raise HTTPException(422, "运行自编 Python 测试前请先确认来源可信")
    if "\0" in body.code or "\0" in body.testCode:
        raise HTTPException(422, "代码和测试脚本不能包含空字符")
    if not body.code.strip() or not body.testCode.strip():
        raise HTTPException(422, "请填写代码和测试脚本后再试跑")
    try:
        async with manager.page_check_semaphore:
            return await execute_custom_check(body.code.encode("utf-8"), body.testCode.encode("utf-8"))
    except CheckFailure as exc:
        raise check_failure_http(exc) from exc
