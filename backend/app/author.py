"""Revision-checked local course drafts."""
import sqlite3
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .course import BUILTIN_GRAPH, ContentId, StepId
from .knowledge import knowledge_pack_for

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


@router.get("", response_model=list[DraftView])
async def list_drafts(request: Request):
    db = request.app.state.manager.history.db
    return [read_draft(db, draft_id) for (draft_id,) in db.execute("SELECT id FROM course_drafts ORDER BY rowid DESC")]


@router.post("", response_model=DraftView)
async def create_draft(request: Request):
    manager = request.app.state.manager
    db = manager.history.db
    draft_id = "course-" + uuid4().hex
    pack = knowledge_pack_for(manager, BUILTIN_GRAPH)
    document = DraftDocument(knowledgeVersion=pack.version, chapters=[DraftChapter(id="chapter-" + uuid4().hex)])
    try:
        with db:
            db.execute("INSERT INTO course_drafts VALUES(?,1,?,NULL)", (draft_id, document.model_dump_json()))
    except sqlite3.Error as exc:
        raise HTTPException(503, "草稿创建失败，请重试") from exc
    return DraftView(id=draft_id, revision=1, document=document)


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
