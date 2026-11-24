"""Bindings to the one file declared by the bundled Windows exercise."""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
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
from typing import Literal
import uuid

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .course import Course, Workspace

router = APIRouter(prefix="/api/workspaces")
DEMO_IDS = {"practice-a", "practice-b"}
MAX_BYTES = 32_768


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


class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: uuid.UUID


class FileView(BaseModel):
    text: str
    revision: str


@dataclass(frozen=True)
class File:
    raw: bytes
    text: str
    revision: str
    bom: bool
    newline: str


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
    return decode_file(raw)


class Workspaces:
    def __init__(self, db: sqlite3.Connection, course: Course):
        self.db = db
        self.file = course.file
        self.starter = course.starter.encode("utf-8")
        self.previews = {}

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
                    with NamedTemporaryFile(dir=root, prefix=".devlearn-", delete=False) as stream:
                        temporary = Path(stream.name)
                        try:
                            stream.write(self.starter)
                            stream.flush()
                            os.fsync(stream.fileno())
                            stream.close()
                            # Windows rename fails if the destination already exists.
                            temporary.rename(root / self.file)
                        finally:
                            stream.close()
                            temporary.unlink(missing_ok=True)
        return Binding(id=workspace, root=str(root), file=self.file, writable=writable)

    def unbind(self, workspace: str):
        self.find(workspace)
        with self.db:
            self.db.execute("DELETE FROM bindings WHERE id=?", (workspace,))

    @contextmanager
    def target(self, workspace: str, *, write: bool = False):
        binding, root_id = self.find(workspace)
        if write and not binding.writable:
            raise HTTPException(403, "此绑定仅允许读取")
        root = local_directory(binding.root)
        with pinned_root(root, root_id):
            yield root / self.file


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
    with file_errors(), request.app.state.manager.workspaces.target(workspace) as path:
        current = read_checked(path)
        return FileView(text=current.text, revision=current.revision)


@router.post("/{workspace}/unbind")
async def unbind(workspace: Workspace, request: Request):
    with file_errors():
        request.app.state.manager.workspaces.unbind(workspace)
    return {"status": "unbound"}
