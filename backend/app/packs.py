"""Import bounded local content as an immutable snapshot in the private profile."""
from contextlib import nullcontext
from dataclasses import dataclass
import hashlib
import json
import ntpath
import os
from pathlib import Path
import re
import sqlite3
import time
from typing import Literal
import uuid

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .course import BUILTIN_GRAPH, BUILTIN_PROJECT, ContentId, Course, Manifest
from .knowledge import ImportedKnowledge, graph_for
from .workspaces import file_errors, identity, local_directory, metadata, pinned_root

router = APIRouter(prefix="/api/packs")
PackKind = Literal["project", "knowledge"]
MAX_FILE = 65_536
MAX_TOTAL = 262_144
MAX_PACKS = 16
BUNDLED_TRACE = Path(__file__).resolve().parents[2] / "content" / "project-packs" / "agent-trace"


class PackInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: PackKind
    root: str = Field(min_length=3, max_length=240)


class BundledCourseInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    bundled: Literal["agent-trace"]


class PackInfo(BaseModel):
    kind: PackKind
    id: str
    title: str
    version: str
    source: str
    rights: str
    builtIn: bool = False


class PackPreview(BaseModel):
    pack: PackInfo
    token: str


class PackConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: uuid.UUID


class PackRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: PackKind
    version: str = Field(pattern=r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")


class PackRemoved(BaseModel):
    removed: Literal[True] = True
    id: ContentId
    kind: PackKind


@dataclass(frozen=True)
class Candidate:
    info: PackInfo
    digest: str
    snapshot: str
    root_identity: str


def resource_name(value: str, folder: str, extensions: tuple[str, ...]):
    if (
        not re.fullmatch(rf"{folder}/[a-zA-Z0-9_-]{{1,48}}\.[a-z]{{2,4}}", value)
        or not value.endswith(extensions)
        or ntpath.isreserved(value.split("/")[-1])
    ):
        raise ValueError("资源路径无效：" + value[:100])
    return value


def content_bytes(path: Path):
    original = metadata(path, directory=False)
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if identity(opened) != identity(original) or opened.st_nlink != 1:
            raise ValueError("资源身份已变化")
        data = stream.read(MAX_FILE + 1)
        final = metadata(path, directory=False)
        if (identity(final), final.st_size, final.st_mtime_ns) != (
            identity(opened), opened.st_size, opened.st_mtime_ns
        ) or len(data) != final.st_size or len(data) > MAX_FILE:
            raise ValueError("资源超限或读取期间发生变化")
    if b"\0" in data:
        raise ValueError("资源必须是 UTF-8 文本")
    source = data.decode("utf-8-sig")
    if not source.strip():
        raise ValueError("资源为空")
    return source, data


class Packs:
    def __init__(self, manager):
        self.manager = manager
        self.db = manager.history.db
        self.previews = {}
        self.confirmed = {}

    def course(self, project: str | None):
        if project is None or project == BUILTIN_PROJECT:
            return self.manager.course
        row = self.db.execute(
            "SELECT snapshot FROM installed_packs WHERE kind='project' AND id=?", (project,),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "项目包未安装")
        return Course(snapshot=json.loads(row[0]))

    def courses(self):
        yield self.manager.course
        for (snapshot,) in self.db.execute("SELECT snapshot FROM installed_packs WHERE kind='project' ORDER BY id"):
            yield Course(snapshot=json.loads(snapshot))

    def knowledge(self, pack_id: str):
        row = self.db.execute(
            "SELECT snapshot FROM installed_packs WHERE kind='knowledge' AND id=?", (pack_id,),
        ).fetchone()
        if not row:
            raise HTTPException(404, "知识包未安装")
        return ImportedKnowledge.model_validate_json(json.loads(row[0])["knowledge.json"])

    def list(self):
        course = self.manager.course.manifest
        builtin = [
            PackInfo(kind="project", id=course.id, title=course.title, version=course.version,
                     source=course.source, rights=course.rights, builtIn=True),
            PackInfo(kind="knowledge", id=BUILTIN_GRAPH, title="Agent 开发", version="1.0.0",
                     source="DevLearn 内置知识包", rights="具体来源与权利见各节点", builtIn=True),
        ]
        return builtin + [
            PackInfo.model_validate_json(info)
            for (info,) in self.db.execute("SELECT info FROM installed_packs ORDER BY kind, id")
        ]

    def inspect(self, body: PackInput):
        root = local_directory(body.root)
        root_id = identity(metadata(root, directory=True))
        files = {}
        total = 0
        digest = hashlib.sha256()

        def read(name):
            nonlocal total
            relative = Path(name)
            if relative.parent != Path("."):
                parent = root / relative.parent
                scope = pinned_root(parent, identity(metadata(parent, directory=True)))
            else:
                scope = nullcontext()
            with scope:
                text, raw = content_bytes(root / relative)
            total += len(raw)
            if total > MAX_TOTAL:
                raise ValueError("包内资源总大小超限")
            # Frame both names and raw bytes, including BOM and line endings.
            digest.update(name.encode() + b"\0" + len(raw).to_bytes(4, "big") + raw)
            files[name] = text
            return text

        with pinned_root(root, root_id):
            if body.kind == "project":
                item = Manifest.model_validate_json(read("manifest.json"))
                if item.id in (BUILTIN_PROJECT, BUILTIN_GRAPH):
                    raise ValueError("包 ID 与内置内容冲突")
                read(resource_name(item.starter, "starter", (".py", ".txt", ".md")))
                refs = [resource_name(step.document, "lessons", (".md",)) for step in item.lessons]
                if len({name.lower() for name in refs}) != len(refs):
                    raise ValueError("课程文档路径重复")
                for name in sorted(refs):
                    read(name)
                self.validate_project(files)
            else:
                item = ImportedKnowledge.model_validate_json(read("knowledge.json"))
                if item.id in (BUILTIN_PROJECT, BUILTIN_GRAPH):
                    raise ValueError("包 ID 与内置内容冲突")
                for node in item.nodes:
                    if node.projectId is not None:
                        self.course(node.projectId)
        info = PackInfo(kind=body.kind, id=item.id, title=item.title, version=item.version,
                        source=item.source, rights=item.rights)
        return Candidate(info, digest.hexdigest(), json.dumps(files, ensure_ascii=False), root_id)

    def validate_project(self, files):
        course = Course(snapshot=files)
        item = course.manifest
        graph = graph_for(self.manager, item.knowledgePack)
        if graph.version != item.knowledgeVersion:
            raise ValueError(f"知识包版本不匹配。课程需要 {item.knowledgeVersion}，请选用匹配的课程包或知识包。")
        known = {node.id for node in graph.nodes}
        for step in course.lessons:
            if set(step.knowledgeIds) - known:
                missing = sorted(set(step.knowledgeIds) - known)[0]
                raise ValueError(f"步骤 {step.id} 引用了未知知识 {missing}。请核对清单和知识包后重试。")
        return item

    def inspect_or_reject(self, body):
        try:
            return self.inspect(body)
        except ValidationError as exc:
            field = ".".join(str(part) for part in exc.errors(include_input=False)[0]["loc"])
            raise HTTPException(422, "包清单校验失败：" + (field or "内容或引用")) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc) if not isinstance(exc, UnicodeError) else "包资源必须是 UTF-8") from exc

    def existing(self, item: Candidate):
        row = self.db.execute(
            "SELECT kind, version, digest FROM installed_packs WHERE id=?", (item.info.id,),
        ).fetchone()
        if row and row != (item.info.kind, item.info.version, item.digest):
            raise HTTPException(409, "同名包已安装，内容或版本不匹配。可继续使用已安装版本。")
        return row is not None

    def install(self, item: Candidate):
        if self.existing(item):
            return
        if self.db.execute("SELECT count(*) FROM installed_packs").fetchone()[0] >= MAX_PACKS:
            raise HTTPException(409, "已达到本地包安装上限")
        info = item.info
        self.db.execute("INSERT INTO installed_packs VALUES(?,?,?,?,?,?)",
                        (info.id, info.kind, info.version, item.digest, info.model_dump_json(), item.snapshot))

    def preview(self, body, owner):
        candidate = self.inspect_or_reject(body)
        self.existing(candidate)
        token = uuid.uuid4()
        now = time.monotonic()
        self.previews = {key: entry for key, entry in self.previews.items() if entry[3] > now}
        self.confirmed = {key: entry for key, entry in self.confirmed.items() if entry[2] > now}
        if len(self.previews) >= 8:
            self.previews.pop(next(iter(self.previews)))
        self.previews[token] = (body, candidate, owner, now + 120)
        return PackPreview(pack=candidate.info, token=str(token))

    def confirm(self, token, owner):
        now = time.monotonic()
        completed = self.confirmed.get(token)
        if completed and completed[1] == owner and completed[2] > now:
            return completed[0]
        pending = self.previews.get(token)
        if pending is None or pending[2] != owner or pending[3] <= now:
            raise HTTPException(409, "导入确认已失效，请重新预览")
        body, approved, _, deadline = pending
        current = self.inspect_or_reject(body)
        if (current.root_identity, current.digest) != (approved.root_identity, approved.digest):
            raise HTTPException(409, "原目录在预览后已变化，请重新预览")
        info = approved.info
        with self.db:
            self.install(approved)
        self.previews.pop(token, None)
        if len(self.confirmed) >= 16:
            self.confirmed.pop(next(iter(self.confirmed)))
        self.confirmed[token] = (info, owner, deadline)
        return info

    def cancel(self, token, owner):
        pending = self.previews.get(token)
        if pending is None or pending[2] != owner:
            raise HTTPException(409, "导入预览已失效")
        self.previews.pop(token)

    def remove(self, pack_id: str, body: PackRemove) -> PackRemoved:
        if pack_id in (BUILTIN_PROJECT, BUILTIN_GRAPH):
            raise HTTPException(409, "内置内容不可移除")
        try:
            with self.db:
                row = self.db.execute(
                    "SELECT kind, version FROM installed_packs WHERE id=?", (pack_id,),
                ).fetchone()
                if row is None:
                    raise HTTPException(404, "内容包未安装")
                if row != (body.kind, body.version):
                    raise HTTPException(409, "内容包版本或类型已变化，请刷新后重试")
                if body.kind == "knowledge":
                    for (snapshot,) in self.db.execute(
                        "SELECT snapshot FROM installed_packs WHERE kind='project'",
                    ):
                        manifest = json.loads(json.loads(snapshot)["manifest.json"])
                        if manifest.get("knowledgePack") == pack_id:
                            raise HTTPException(409, "仍有课程或草稿正在使用该知识包，请先移除相关课程或切换知识包")
                    for (document,) in self.db.execute("SELECT document FROM course_drafts"):
                        if json.loads(document).get("knowledgePack") == pack_id:
                            raise HTTPException(409, "仍有课程或草稿正在使用该知识包，请先移除相关课程或切换知识包")
                removed = self.db.execute(
                    "DELETE FROM installed_packs WHERE id=? AND kind=? AND version=?",
                    (pack_id, body.kind, body.version),
                )
                if removed.rowcount != 1:
                    raise HTTPException(409, "内容包版本或类型已变化，请刷新后重试")
                if body.kind == "project":
                    self.db.execute(
                        "UPDATE course_drafts SET published_id=NULL WHERE published_id=?",
                        (pack_id,),
                    )
        except sqlite3.Error as exc:
            raise HTTPException(503, "内容包移除失败，请重试") from exc
        self.confirmed = {
            key: entry for key, entry in self.confirmed.items()
            if not (entry[0].id == pack_id and entry[0].kind == body.kind)
        }
        return PackRemoved(id=pack_id, kind=body.kind)


@router.get("", response_model=list[PackInfo])
async def packages(request: Request):
    return request.app.state.manager.packs.list()


@router.post("/preview", response_model=PackPreview)
async def preview_package(body: PackInput | BundledCourseInput, request: Request):
    with file_errors():
        if isinstance(body, BundledCourseInput):
            body = PackInput(kind="project", root=str(BUNDLED_TRACE))
        return request.app.state.manager.packs.preview(body, request.cookies["devlearn"])


@router.post("/confirm", response_model=PackInfo)
async def confirm_package(body: PackConfirmation, request: Request):
    with file_errors():
        return request.app.state.manager.packs.confirm(body.token, request.cookies["devlearn"])


@router.post("/cancel")
async def cancel_package(body: PackConfirmation, request: Request):
    request.app.state.manager.packs.cancel(body.token, request.cookies["devlearn"])
    return {"status": "cancelled"}


@router.post("/{pack_id}/remove", response_model=PackRemoved)
async def remove_package(pack_id: ContentId, body: PackRemove, request: Request):
    return request.app.state.manager.packs.remove(pack_id, body)
