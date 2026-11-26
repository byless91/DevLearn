"""Revision-checked local course drafts."""
import hashlib
import hmac
import json
import sqlite3
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .course import BUILTIN_GRAPH, ContentId, Manifest, StepId
from .knowledge import knowledge_pack_for
from .packs import Candidate, MAX_FILE, MAX_TOTAL, PackInfo

router = APIRouter(prefix="/api/author/drafts")


class AuthorModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DraftQuestion(AuthorModel):
    prompt: str = Field(default="", max_length=1200)
    answer: str = Field(default="", max_length=2000)
    rationale: str = Field(default="", max_length=2000)


class DraftChapter(AuthorModel):
    id: StepId
    title: str = Field(default="", max_length=80)
    objective: str = Field(default="", max_length=200)
    markdown: str = Field(default="", max_length=16000)
    knowledgeIds: list[ContentId] = Field(default_factory=list, max_length=30)
    exercise: DraftQuestion | None = None


class DraftDocument(AuthorModel):
    title: str = Field(default="", max_length=80)
    objective: str = Field(default="", max_length=500)
    source: str = Field(default="", max_length=300)
    rights: str = Field(default="", max_length=300)
    material: str = Field(default="", max_length=16000)
    knowledgePack: ContentId = BUILTIN_GRAPH
    knowledgeVersion: str = Field(default="1.0.0", pattern=r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")
    chapters: list[DraftChapter] = Field(min_length=1, max_length=12)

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


class PublicationIssue(AuthorModel):
    field: Literal["title", "objective", "source", "rights", "markdown", "knowledgeIds", "prompt", "answer", "rationale", "exercise"]
    chapterId: StepId | None = None
    message: str


class PublicationPreview(AuthorModel):
    issues: list[PublicationIssue]
    token: str | None = None
    pack: PackInfo | None = None


class PublicationConfirm(DraftRevision):
    token: str = Field(pattern=r"^[0-9a-f]{64}$")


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


def publication_issues(document):
    issues = [PublicationIssue(field=field, message=message) for field, message in (
        ("title", "填写课程名称"), ("objective", "填写课程目标"),
        ("source", "填写内容来源"), ("rights", "填写使用说明"),
    ) if not getattr(document, field).strip()]
    for index, chapter in enumerate(document.chapters, 1):
        for field, message in (("title", "填写章节名称"), ("objective", "填写学习目标"),
                               ("markdown", "补充正文"), ("knowledgeIds", "关联知识点")):
            value = getattr(chapter, field)
            if not (value.strip() if isinstance(value, str) else value):
                issues.append(PublicationIssue(field=field, chapterId=chapter.id, message=f"第 {index} 章 · {message}"))
        if chapter.exercise:
            for field, message in (("prompt", "填写题干"), ("answer", "填写参考答案"), ("rationale", "填写判断依据")):
                if not getattr(chapter.exercise, field).strip():
                    issues.append(PublicationIssue(field=field, chapterId=chapter.id, message=f"第 {index} 章 · {message}"))
    if not any(chapter.exercise for chapter in document.chapters):
        issues.append(PublicationIssue(field="exercise", chapterId=document.chapters[0].id,
                                       message="课程至少需要一道完整的自测题"))
    return issues


def build_publication(manager, draft):
    document = draft.document
    validate_knowledge(manager, document)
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
        lessons.append(dict(id=chapter.id, title=chapter.title.strip(), objective=chapter.objective.strip(),
                            document=path, knowledgeIds=chapter.knowledgeIds,
                            feedback=f"对照本章材料核对目标：{chapter.objective.strip()}",
                            exercise=chapter.exercise.model_dump() if chapter.exercise else None))
    manifest = Manifest(id=draft.id, title=document.title.strip(), version="1.0.0",
                        source=document.source.strip(), rights=document.rights.strip(), starter=starter,
                        question="我应该从本章哪部分开始核对？", lessons=lessons,
                        knowledgePack=document.knowledgePack, knowledgeVersion=document.knowledgeVersion)
    files["manifest.json"] = manifest.model_dump_json(exclude_none=True)
    if any("\0" in value for value in files.values()):
        raise HTTPException(422, "课程原稿和正文不能包含空字符")
    sizes = [len(value.encode()) for value in files.values()]
    if max(sizes) > MAX_FILE or sum(sizes) > MAX_TOTAL:
        raise HTTPException(422, "课程包超过容量限制，请缩短正文、原稿或题目后重试")
    manager.packs.validate_project(files)
    snapshot = json.dumps(files, ensure_ascii=False, sort_keys=True)
    info = PackInfo(kind="project", id=manifest.id, title=manifest.title, version=manifest.version,
                    source=manifest.source, rights=manifest.rights)
    return Candidate(info, hashlib.sha256(snapshot.encode()).hexdigest(), snapshot, "")


def publication_token(request, candidate, revision):
    topic = f"author-publication/{candidate.info.id}/{revision}/{candidate.digest}"
    return hmac.new(request.cookies["devlearn"].encode(), topic.encode(), "sha256").hexdigest()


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
async def create_draft(request: Request):
    manager = request.app.state.manager
    pack = knowledge_pack_for(manager, BUILTIN_GRAPH)
    document = DraftDocument(knowledgeVersion=pack.version, chapters=[DraftChapter(id="chapter-" + uuid4().hex)])
    return insert_draft(manager.history.db, document)


@router.get("/{draft_id}", response_model=DraftView)
async def get_draft(draft_id: ContentId, request: Request):
    return read_draft(request.app.state.manager.history.db, draft_id)


@router.post("/{draft_id}", response_model=DraftView)
async def save_draft(draft_id: ContentId, body: DraftSave, request: Request):
    manager = request.app.state.manager
    db = manager.history.db
    current = read_draft(db, draft_id)
    if current.publishedId or current.revision != body.revision:
        raise HTTPException(409, "草稿已在别处更新或发布。当前编辑仍在，请查看最新版本")
    validate_knowledge(manager, body.document)
    try:
        with db:
            updated = db.execute("""UPDATE course_drafts SET revision=revision+1, document=?
                WHERE id=? AND revision=? AND published_id IS NULL""",
                (body.document.model_dump_json(), draft_id, body.revision))
            if not updated.rowcount:
                raise HTTPException(409, "草稿已在别处更新。当前编辑仍在，请查看最新版本")
    except sqlite3.Error as exc:
        raise HTTPException(503, "草稿保存失败，当前编辑仍在，请重试") from exc
    return DraftView(id=draft_id, revision=body.revision + 1, document=body.document)


@router.post("/{draft_id}/copy", response_model=DraftView)
async def copy_published(draft_id: ContentId, request: Request):
    db = request.app.state.manager.history.db
    current = read_draft(db, draft_id)
    if not current.publishedId:
        raise HTTPException(409, "课程尚未发布，请继续编辑当前草稿")
    return insert_draft(db, current.document)


@router.post("/{draft_id}/publication", response_model=PublicationPreview)
async def preview_publication(draft_id: ContentId, body: DraftRevision, request: Request):
    manager = request.app.state.manager
    draft = current_revision(manager.history.db, draft_id, body.revision)
    issues = publication_issues(draft.document)
    if issues:
        return PublicationPreview(issues=issues)
    candidate = build_publication(manager, draft)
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
            manager.packs.install(candidate)
    except sqlite3.Error as exc:
        raise HTTPException(503, "课程发布失败，请重试") from exc
    return draft.model_copy(update={"publishedId": draft_id})
