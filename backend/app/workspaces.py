"""Bindings to the one file declared by the bundled Windows exercise."""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, replace
import codecs
import ctypes
from ctypes import wintypes
import hashlib
import ntpath
import os
from pathlib import Path
import re
import sqlite3
import stat
from tempfile import NamedTemporaryFile
import time
from typing import Annotated, Literal
import uuid

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .course import Course, Workspace

router = APIRouter(prefix="/api/workspaces")
DEMO_IDS = {"practice-a", "practice-b"}
MAX_BYTES = 32_768
Revision = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class BindingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    root: str = Field(min_length=3, max_length=240)
    action: Literal["read", "initialize"]


class Binding(BaseModel):
    id: str
    root: str
    file: str
    writable: bool


class Preview(BaseModel):
    token: str
    root: str
    file: str
    writable: bool


class FolderSelection(BaseModel):
    path: str | None


class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: uuid.UUID


class FileView(BaseModel):
    text: str
    revision: str
    canUndo: bool
    recoveryRequired: bool


class FileVersion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: Revision


class SaveInput(FileVersion):
    text: str = Field(max_length=MAX_BYTES)


class ChangeConfirmation(FileVersion):
    id: uuid.UUID


class ChangeView(BaseModel):
    id: str
    file: str
    kind: Literal["save", "assist", "undo", "recovery"]
    revision: str
    before: str
    after: str
    reviewStatus: Literal["applied", "undone", "outdated"] | None = None


@dataclass(frozen=True)
class Change:
    view: ChangeView
    workspace: str
    file_identity: str
    after: bytes
    deadline: float
    owner: str
    run_id: str | None


@dataclass(frozen=True)
class AppliedAssist:
    view: ChangeView
    workspace: str
    owner: str
    revision: str


@dataclass(frozen=True)
class File:
    raw: bytes
    text: str
    revision: str
    bom: bool
    newline: str
    file_identity: str = ""


def metadata(path: Path, *, directory: bool):
    info = path.lstat()
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    if (
        not expected(info.st_mode)
        or info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
        or not info.st_ino
        or (not directory and info.st_nlink != 1)
    ):
        raise HTTPException(422, "仅支持普通本机目录及单链接文件")
    return info


def identity(info):
    return f"{info.st_dev}:{info.st_ino}"


def ancestors(path: Path):
    return [*reversed(path.parents), path]


def local_directory(value: str) -> Path:
    if os.name != "nt" or not re.match(r"^[A-Za-z]:[\\/]", value):
        raise HTTPException(422, "请输入本机 NTFS 目录的绝对路径")
    parts = re.split(r"[\\/]", value[3:])
    if any(part in {".", ".."} or ntpath.isreserved(part) for part in parts if part):
        raise HTTPException(422, "目录路径包含不支持的名称")
    path = Path(value)
    if path == Path(path.anchor):
        raise HTTPException(422, "请指定练习子目录")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetDriveTypeW.argtypes = [wintypes.LPCWSTR]
    if kernel.GetDriveTypeW(path.anchor) != 3:
        raise HTTPException(422, "仅支持本机固定磁盘")
    volume_fs = ctypes.create_unicode_buffer(32)
    get_volume = kernel.GetVolumeInformationW
    get_volume.argtypes = [
        wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD, wintypes.LPDWORD,
        wintypes.LPDWORD, wintypes.LPDWORD, wintypes.LPWSTR, wintypes.DWORD,
    ]
    if not get_volume(path.anchor, None, 0, None, None, None, volume_fs, len(volume_fs)) or volume_fs.value != "NTFS":
        raise HTTPException(422, "仅支持本机 NTFS 目录")
    for parent in ancestors(path):
        metadata(parent, directory=True)
    return path.resolve(strict=True)


@contextmanager
def pinned_root(root: Path, expected: str):
    """Keep checked directories open without delete sharing during one operation."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    create.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    with ExitStack() as handles:
        for directory in ancestors(root):
            # Open existing without following the final reparse point.
            handle = create(str(directory), 0, 3, None, 3, 0x02200000, None)
            if handle == ctypes.c_void_p(-1).value:
                raise ctypes.WinError(ctypes.get_last_error())
            handles.callback(kernel.CloseHandle, handle)
            metadata(directory, directory=True)
        if identity(metadata(root, directory=True)) != expected:
            raise HTTPException(409, "目录身份已改变，请重新绑定")
        yield


def decode_file(raw: bytes):
    if len(raw) > MAX_BYTES:
        raise HTTPException(422, "练习文件超过大小限制")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise HTTPException(422, "仅支持 UTF-8 练习文件") from exc
    normalized = text.replace("\r\n", "\n")
    if "\r" in normalized or "\0" in text or ("\r\n" in text and "\n" in text.replace("\r\n", "")):
        raise HTTPException(422, "练习文件包含不支持的字符或混合换行")
    return File(raw, normalized, hashlib.sha256(raw).hexdigest(),
                raw.startswith(codecs.BOM_UTF8), "\r\n" if "\r\n" in text else "\n")


def read_checked(path: Path):
    initial = metadata(path, directory=False)
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if identity(initial) != identity(opened) or opened.st_nlink != 1:
            raise HTTPException(409, "文件身份已改变，请重新读取")
        raw = stream.read(MAX_BYTES + 1)
        final = metadata(path, directory=False)
        if (
            identity(initial) != identity(final)
            or final.st_size != opened.st_size
            or final.st_mtime_ns != opened.st_mtime_ns
        ):
            raise HTTPException(409, "读取期间文件已改变，请重新读取")
    return replace(decode_file(raw), file_identity=identity(initial))


@contextmanager
def staged_bytes(root: Path, raw: bytes):
    with NamedTemporaryFile(dir=root, prefix=".devlearn-", delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            yield temporary
        finally:
            stream.close()
            temporary.unlink(missing_ok=True)


def same_version(file: File, revision: str):
    if file.revision != revision:
        raise HTTPException(409, "磁盘版本已改变，请比较最新文件后重新预览")


class Workspaces:
    def __init__(self, db: sqlite3.Connection, course: Course):
        self.db = db
        self.file = course.file
        self.starter = course.starter.encode("utf-8")
        self.previews = {}
        self.changes: dict[str, Change] = {}
        self.applied_assist: AppliedAssist | None = None

    def binding(self, row) -> Binding:
        return Binding(id=row[0], root=row[1], file=self.file, writable=bool(row[3]))

    def list(self):
        return [self.binding(row) for row in self.db.execute("SELECT * FROM bindings ORDER BY rowid")]

    def find(self, workspace: str):
        row = self.db.execute("SELECT * FROM bindings WHERE id=?", (workspace,)).fetchone()
        if row is None:
            raise HTTPException(404, "练习目录未绑定或已解除")
        return self.binding(row), row[2]

    def require(self, workspace: str):
        if workspace not in DEMO_IDS:
            self.find(workspace)

    def inspect(self, body: BindingInput):
        root = local_directory(body.root)
        root_id = identity(metadata(root, directory=True))
        with pinned_root(root, root_id):
            if body.action == "initialize":
                if next(root.iterdir(), None) is not None:
                    raise HTTPException(409, "初始化需要空目录，已有文件未改动")
            else:
                read_checked(root / self.file)
        if self.db.execute("SELECT 1 FROM bindings WHERE identity=?", (root_id,)).fetchone():
            raise HTTPException(409, "此目录已绑定")
        return root, root_id

    def preview(self, body: BindingInput, owner: str):
        root, root_id = self.inspect(body)
        now = time.monotonic()
        self.previews = {key: entry for key, entry in self.previews.items() if entry[3] > now}
        if len(self.previews) >= 16:
            self.previews.pop(next(iter(self.previews)))
        token = uuid.uuid4()
        self.previews[token] = (body, root, root_id, now + 120, owner)
        return Preview(token=str(token), root=str(root), file=self.file, writable=body.action == "initialize")

    def confirm(self, token: uuid.UUID, owner: str):
        preview = self.previews.get(token)
        if preview is None or preview[4] != owner:
            raise HTTPException(409, "绑定预览已失效")
        body, original_root, original_id, deadline, _ = self.previews.pop(token)
        if deadline < time.monotonic():
            raise HTTPException(409, "绑定预览已过期")
        root, root_id = self.inspect(body)
        if (root, root_id) != (original_root, original_id):
            raise HTTPException(409, "目录身份已改变，请重新预览")
        workspace = uuid.uuid4().hex
        writable = body.action == "initialize"
        with pinned_root(root, root_id):
            with self.db:
                self.db.execute("INSERT INTO bindings VALUES(?,?,?,?)",
                                (workspace, str(root), root_id, writable))
                if writable:
                    if next(root.iterdir(), None) is not None:
                        raise HTTPException(409, "初始化需要空目录，已有文件未改动")
                    with staged_bytes(root, self.starter) as temporary:
                        # Windows rename fails if the destination already exists.
                        temporary.rename(root / self.file)
        return Binding(id=workspace, root=str(root), file=self.file, writable=writable)

    def unbind(self, workspace: str):
        self.find(workspace)
        with self.db:
            self.db.execute("DELETE FROM bindings WHERE id=?", (workspace,))
        self.changes = {key: change for key, change in self.changes.items() if change.workspace != workspace}
        if self.applied_assist and self.applied_assist.workspace == workspace:
            self.applied_assist = None

    @contextmanager
    def target(self, workspace: str, *, write: bool = False):
        binding, root_id = self.find(workspace)
        if write and not binding.writable:
            raise HTTPException(403, "此绑定仅允许读取")
        root = local_directory(binding.root)
        with pinned_root(root, root_id):
            yield root / self.file

    def latest_change(self, workspace: str):
        return self.db.execute(
            "SELECT kind, after_hash, previous FROM file_changes "
            "WHERE workspace=? AND state='applied' ORDER BY rowid DESC LIMIT 1",
            (workspace,),
        ).fetchone()

    def file_view(self, workspace: str, file: File):
        latest = self.latest_change(workspace)
        unresolved = self.db.execute(
            "SELECT 1 FROM file_changes WHERE workspace=? AND state IN ('pending','conflict')",
            (workspace,),
        ).fetchone()
        return FileView(text=file.text, revision=file.revision, recoveryRequired=unresolved is not None,
                        canUndo=bool(latest and latest[0] != "undo" and latest[1] == file.revision and latest[2]))

    def offer(self, workspace, current: File, after: bytes, kind, owner, run_id=None):
        proposed = decode_file(after)
        if proposed.revision == current.revision:
            raise HTTPException(409, "文件没有变更")
        now = time.monotonic()
        self.changes = {key: change for key, change in self.changes.items() if change.deadline > now}
        if len(self.changes) >= 16:
            self.changes.pop(next(iter(self.changes)))
        view = ChangeView(id=uuid.uuid4().hex, file=self.file, kind=kind, revision=current.revision,
                          before=current.text, after=proposed.text)
        self.changes[view.id] = Change(view, workspace, current.file_identity, after, now + 120, owner, run_id)
        return view

    def pending_change(self, workspace, change_id, owner):
        change = self.changes.get(change_id)
        if change is None or change.owner != owner or change.workspace != workspace or change.deadline <= time.monotonic():
            raise HTTPException(409, "变更预览已失效，请重新预览")
        return change

    def change_view(self, workspace: str, change_id: str, owner: str):
        review = self.applied_assist
        if not review or (workspace, change_id, owner) != (review.workspace, review.view.id, review.owner):
            return self.pending_change(workspace, change_id, owner).view
        with self.target(workspace) as path:
            current = read_checked(path)
        if review.view.reviewStatus == "applied" and current.revision != review.revision:
            return review.view.model_copy(update={"reviewStatus": "outdated"})
        return review.view

    def preview_save(self, workspace, body: SaveInput, owner):
        with self.target(workspace, write=True) as path:
            current = read_checked(path)
        same_version(current, body.revision)
        return self.offer(workspace, current, encode_edit(current, body.text), "save", owner)

    def preview_undo(self, workspace, revision, owner):
        with self.target(workspace, write=True) as path:
            current = read_checked(path)
        same_version(current, revision)
        latest = self.latest_change(workspace)
        if not latest or latest[0] == "undo" or latest[1] != revision or latest[2] is None:
            raise HTTPException(409, "此磁盘版本没有可撤销的变更")
        return self.offer(workspace, current, latest[2], "undo", owner)

    def recovery_view(self, workspace: str):
        with self.target(workspace, write=True) as path:
            current = read_checked(path)
        row = self.db.execute(
            "SELECT id, previous FROM file_changes WHERE workspace=? AND state IN ('pending','conflict') "
            "AND previous IS NOT NULL ORDER BY rowid DESC LIMIT 1", (workspace,),
        ).fetchone()
        if not row:
            raise HTTPException(404, "没有待核对的恢复记录")
        return ChangeView(id=row[0], file=self.file, kind="recovery", revision=current.revision,
                          before=decode_file(row[1]).text, after=current.text)

    def finish_change(self, change_id, workspace, before_hash, after_hash, actual):
        state = "applied" if actual == after_hash else "failed" if actual == before_hash else "conflict"
        with self.db:
            self.db.execute("UPDATE file_changes SET state=? WHERE id=?", (state, change_id))
            if state == "applied":
                self.db.execute(
                    "UPDATE file_changes SET previous=NULL,"
                    "state=CASE WHEN state='conflict' THEN 'superseded' ELSE state END "
                    "WHERE workspace=? AND id!=?", (workspace, change_id),
                )
            elif state == "failed":
                self.db.execute("UPDATE file_changes SET previous=NULL WHERE id=?", (change_id,))
        return state

    def reconcile(self):
        pending = self.db.execute(
            "SELECT id, workspace, before_hash, after_hash FROM file_changes "
            "WHERE state='pending' ORDER BY rowid",
        ).fetchall()
        for change_id, workspace, before, after in pending:
            try:
                with self.target(workspace, write=True) as path:
                    actual = read_checked(path).revision
            except (HTTPException, OSError):
                # Preserve the operation for a future recheck if the file is unavailable.
                continue
            self.finish_change(change_id, workspace, before, after, actual)

    def commit(self, change: Change, revision: str):
        view = change.view
        if view.revision != revision:
            raise HTTPException(409, "确认的版本与预览不一致")
        self.changes.pop(view.id, None)
        with self.target(change.workspace, write=True) as path:
            current = read_checked(path)
            same_version(current, revision)
            if current.file_identity != change.file_identity:
                raise HTTPException(409, "文件身份已改变，请重新预览")
            if self.db.execute(
                "SELECT 1 FROM file_changes WHERE workspace=? AND state='pending'", (change.workspace,),
            ).fetchone():
                raise HTTPException(409, "存在尚未恢复的变更，请重新读取文件")
            after = decode_file(change.after)
            with self.db:
                self.db.execute("INSERT INTO file_changes VALUES(?,?,?,?,?,?,'pending')",
                                (view.id, change.workspace, view.kind, revision, after.revision, current.raw))
            try:
                with staged_bytes(path.parent, change.after) as staged:
                    latest = read_checked(path)
                    same_version(latest, revision)
                    if latest.file_identity != current.file_identity:
                        raise HTTPException(409, "文件身份已改变，请重新预览")
                    staged.replace(path)
            except (OSError, HTTPException):
                try:
                    actual = read_checked(path)
                except (OSError, HTTPException):
                    raise HTTPException(409, "无法确认磁盘结果，已保留恢复记录")
                self.finish_change(view.id, change.workspace, revision, after.revision, actual.revision)
                raise
            actual = read_checked(path)
            if self.finish_change(view.id, change.workspace, revision, after.revision, actual.revision) != "applied":
                raise HTTPException(409, "磁盘结果与批准的内容不一致，已保留恢复记录")
            result = self.file_view(change.workspace, actual)
            self.remember_applied_assist(change, actual)
            return result

    def remember_applied_assist(self, change: Change, actual: File):
        view = change.view
        if view.kind == "assist":
            review = view.model_copy(update={"after": actual.text, "reviewStatus": "applied"})
            self.applied_assist = AppliedAssist(review, change.workspace, change.owner, actual.revision)
            return
        previous = self.applied_assist
        if previous and previous.workspace == change.workspace and previous.view.reviewStatus == "applied":
            undone = view.kind == "undo" and (
                view.revision, actual.revision
            ) == (previous.revision, previous.view.revision)
            review = previous.view.model_copy(update={"reviewStatus": "undone" if undone else "outdated"})
            self.applied_assist = replace(previous, view=review)


def encode_edit(current: File, text: str):
    if "\r" in text:
        raise HTTPException(422, "编辑草稿必须使用统一换行")
    try:
        encoded = text.replace("\n", current.newline).encode("utf-8")
    except UnicodeEncodeError as exc:
        raise HTTPException(422, "内容包含无法保存的字符") from exc
    return (codecs.BOM_UTF8 if current.bom else b"") + encoded


@contextmanager
def file_errors():
    try:
        yield
    except FileNotFoundError as exc:
        raise HTTPException(409, "目录或练习文件不可用，请检查位置") from exc
    except FileExistsError as exc:
        raise HTTPException(409, "目标已存在，文件未覆盖") from exc
    except OSError as exc:
        raise HTTPException(409, "本机文件不可访问，请检查权限或占用") from exc
    except sqlite3.Error as exc:
        raise HTTPException(503, "无法保存工作区状态，请检查应用数据目录") from exc


@router.get("", response_model=list[Binding])
async def list_bindings(request: Request):
    return request.app.state.manager.workspaces.list()


@router.post("/folder-picker", response_model=FolderSelection)
async def pick_folder(request: Request):
    chosen = await request.app.state.folder_picker.choose()
    if chosen is None:
        return FolderSelection(path=None)
    if len(chosen) > 240:
        raise HTTPException(422, "请选择绝对路径不超过 240 字符的练习目录")
    with file_errors():
        return FolderSelection(path=str(local_directory(chosen)))


@router.post("/preview", response_model=Preview)
async def preview_binding(body: BindingInput, request: Request):
    with file_errors():
        return request.app.state.manager.workspaces.preview(body, request.cookies["devlearn"])


@router.post("/confirm", response_model=Binding)
async def confirm_binding(body: Confirmation, request: Request):
    with file_errors():
        return request.app.state.manager.workspaces.confirm(body.token, request.cookies["devlearn"])


@router.get("/{workspace}/file", response_model=FileView)
async def workspace_file(workspace: Workspace, request: Request):
    workspaces = request.app.state.manager.workspaces
    with file_errors():
        workspaces.reconcile()
        with workspaces.target(workspace) as path:
            return workspaces.file_view(workspace, read_checked(path))


@router.post("/{workspace}/unbind")
async def unbind(workspace: Workspace, request: Request):
    manager = request.app.state.manager
    with file_errors():
        manager.workspaces.unbind(workspace)
        manager.checks.revoke(workspace)
    return {"status": "unbound"}


@router.post("/{workspace}/save/preview", response_model=ChangeView, response_model_exclude_none=True)
async def preview_save(workspace: Workspace, body: SaveInput, request: Request):
    with file_errors():
        return request.app.state.manager.workspaces.preview_save(workspace, body, request.cookies["devlearn"])


@router.post("/{workspace}/undo/preview", response_model=ChangeView, response_model_exclude_none=True)
async def preview_undo(workspace: Workspace, body: FileVersion, request: Request):
    with file_errors():
        return request.app.state.manager.workspaces.preview_undo(workspace, body.revision, request.cookies["devlearn"])


@router.get("/{workspace}/changes/{change_id}", response_model=ChangeView, response_model_exclude_none=True)
async def get_change(workspace: Workspace, change_id: uuid.UUID, request: Request):
    with file_errors():
        return request.app.state.manager.workspaces.change_view(workspace, change_id.hex, request.cookies["devlearn"])


@router.get("/{workspace}/recovery", response_model=ChangeView, response_model_exclude_none=True)
async def recovery_view(workspace: Workspace, request: Request):
    with file_errors():
        return request.app.state.manager.workspaces.recovery_view(workspace)


@router.post("/{workspace}/commit", response_model=FileView)
async def commit(workspace: Workspace, body: ChangeConfirmation, request: Request):
    manager = request.app.state.manager
    with file_errors():
        change = manager.workspaces.pending_change(workspace, body.id.hex, request.cookies["devlearn"])
        if change.run_id:
            run = manager.runs.get(change.run_id)
            if not run or run.status != "completed":
                raise HTTPException(409, "导师提案尚未完成或已失效")
        return manager.workspaces.commit(change, body.revision)
