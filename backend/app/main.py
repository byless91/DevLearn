import asyncio
import hashlib
import os
import shutil
import socket
import sqlite3
import sys
import tempfile
import threading
import time
import webbrowser
from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import datetime
from io import TextIOWrapper
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from . import maintenance
from .author import DraftPythonInspection, inspect_draft_python
from .author import router as author_router
from .contracts import CheckContext, CheckResult, HistoryView, PythonInspection, State
from .course import BUILTIN_GRAPH, ContentId, CourseView, StepId, Workspace
from .exercise_runner import (
    CheckFailure,
    check_failure_http,
    execute_custom_check,
    execute_page_check,
    inspect_sources,
    inspection_failure_http,
)
from .folder_picker import FolderPicker
from .knowledge import (
    GraphView,
    TagChange,
    TagGroup,
    change_tag,
    graph_for,
    knowledge_pack_for,
    tags_for,
)
from .knowledge_notes import resolve_node_study
from .knowledge_notes import router as knowledge_notes_router
from .packs import router as pack_router
from .project_sources import router as project_source_router
from .runs import (
    Manager,
    canonical_course_scope,
    canonical_graph_scope,
    canonical_node_scope,
    router,
)
from .security import Pairing, guard
from .tutor_settings import router as settings_router
from .workspaces import FileVersion, file_errors
from .workspaces import router as workspace_router
from .zone_bundles import router as zone_bundle_router
from .zones import router as zone_router


def configure_redirected_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, TextIOWrapper) and not stream.isatty():
            stream.reconfigure(encoding="utf-8", errors=stream.errors)


def schedule_browser_open(
    code: str,
    url_base: str = "http://127.0.0.1:8765",
    opener: Callable[[str], object] = webbrowser.open,
    stop_event: threading.Event | None = None,
    *,
    timeout: float = 5.0,
    poll_interval: float = 0.05,
) -> tuple[threading.Event, threading.Thread]:
    stop = stop_event if stop_event is not None else threading.Event()
    parsed = urlsplit(url_base)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    target_url = f"{url_base.rstrip('/')}/#pair={code}"

    def _wait_and_open() -> None:
        deadline = time.monotonic() + timeout
        while not stop.is_set() and time.monotonic() < deadline:
            try:
                with socket.create_connection((host, port), timeout=0.15):
                    pass
            except OSError:
                stop.wait(poll_interval)
                continue
            if not stop.is_set():
                try:
                    opener(target_url)
                except Exception:
                    pass
            return

    thread = threading.Thread(
        target=_wait_and_open,
        name="devlearn-browser-open",
        daemon=True,
    )
    thread.start()
    return stop, thread


@asynccontextmanager
async def lifespan(app):
    configure_redirected_stdio()
    app.state.auth = Pairing()
    print(f"DevLearn 一次性配对码（5 分钟内有效） {app.state.auth.code}", flush=True)
    directory = Path(os.environ.get("DEVLEARN_DATA_DIR") or Path.home() / ".devlearn")
    app.state.manager = Manager(directory)
    app.state.folder_picker = FolderPicker()
    browser_stop: threading.Event | None = None
    try:
        await app.state.manager.worker.open()
        if os.environ.get("DEVLEARN_AUTO_OPEN_BROWSER") == "1":
            browser_stop, _ = schedule_browser_open(app.state.auth.code)
        yield
    finally:
        if browser_stop is not None:
            browser_stop.set()
        await app.state.folder_picker.close()
        manager = app.state.manager
        if manager.deadline:
            manager.deadline.cancel()
            manager.deadline = None
        if manager.grace_deadline:
            manager.grace_deadline.cancel()
            manager.grace_deadline = None
        try:
            active = manager.runs.get(manager.active)
            if active and active.body.testToken:
                await manager.stop_check(active)
        finally:
            try:
                await manager.worker.close()
            finally:
                manager.history.db.close()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.middleware("http")(guard)
app.include_router(router)
app.include_router(workspace_router)
app.include_router(pack_router)
app.include_router(settings_router)
app.include_router(author_router)
app.include_router(zone_router)
app.include_router(zone_bundle_router)
app.include_router(project_source_router)
app.include_router(knowledge_notes_router)


class PairCode(BaseModel):
    code: str = Field(min_length=1, max_length=128)


@app.post("/api/pair")
async def pair(body: PairCode, request: Request, response: Response):
    auth = request.app.state.auth
    if not auth.redeem(body.code):
        raise HTTPException(403, "配对码错误、过期或已使用，请检查启动终端")
    response.set_cookie(
        "devlearn", auth.cookie, httponly=True, samesite="strict", path="/api"
    )
    return {"csrf": auth.csrf}


@app.get("/api/health")
async def health(request: Request):
    return {"status": "ready", "csrf": request.app.state.auth.csrf}


@app.get("/api/knowledge/graph", response_model=GraphView)
async def knowledge_graph(request: Request, pack: ContentId = BUILTIN_GRAPH):
    return graph_for(request.app.state.manager, pack)


@app.get("/api/knowledge/tags", response_model=list[TagGroup])
async def knowledge_tags(request: Request):
    return tags_for(request.app.state.manager)


@app.post("/api/knowledge/tags", response_model=list[TagGroup])
async def update_knowledge_tag(body: TagChange, request: Request):
    return change_tag(request.app.state.manager, body)


@app.get("/api/history", response_model=HistoryView, response_model_exclude_unset=True)
async def history(
    request: Request,
    workspace: Workspace | None = None,
    step: StepId | None = None,
    project: ContentId | None = None,
    kind: Literal["course", "node", "graph"] | None = None,
    packId: ContentId | None = None,
    nodeId: ContentId | None = None,
):
    manager = request.app.state.manager
    resolved_kind = kind or ("node" if (packId is not None and nodeId is not None) else "course")
    if resolved_kind == "node":
        if packId is None or nodeId is None:
            raise HTTPException(422, "知识点历史查询需要 packId 与 nodeId")
        resolve_node_study(manager, packId, nodeId)
        scope = canonical_node_scope(packId, nodeId)
        epoch = manager.history.session_epoch(scope)
        turns = manager.history.turns_for_scope(
            scope, epoch, legacy_workspace=f"node/{packId}/{nodeId}", legacy_kind="node"
        )
        return {
            "last": turns[-1] if turns else None,
            "progress": "new",
            "turns": turns,
            "scope": scope,
            "sessionEpoch": epoch,
        }
    if resolved_kind == "graph":
        target_pack = packId or BUILTIN_GRAPH
        knowledge_pack_for(manager, target_pack)
        scope = canonical_graph_scope(target_pack)
        epoch = manager.history.session_epoch(scope)
        turns = manager.history.turns_for_scope(
            scope, epoch, legacy_kind="graph", legacy_graph_pack=target_pack
        )
        return {
            "last": turns[-1] if turns else None,
            "progress": "new",
            "turns": turns,
            "scope": scope,
            "sessionEpoch": epoch,
        }
    if workspace is None or step is None:
        raise HTTPException(422, "课程历史查询需要 workspace 与 step")
    manager.workspaces.require(workspace)
    course = manager.packs.course(project)
    if step not in course.steps:
        raise HTTPException(422, "课程步骤不存在")
    if not course.built_in and not workspace.startswith("practice-"):
        raise HTTPException(422, "导入课程仅使用演示工作区")
    scope = canonical_course_scope(course.manifest.id, course.manifest.version, workspace)
    epoch = manager.history.session_epoch(scope)
    return manager.history.recent_course(scope, epoch, course.storage_scope(workspace), step)


class SessionResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["course", "node", "graph"]
    workspace: Workspace | None = None
    project: ContentId | None = None
    packId: ContentId | None = None
    nodeId: ContentId | None = None


class SessionResetResponse(BaseModel):
    scope: str
    sessionEpoch: int


class SessionClearResponse(BaseModel):
    cleared: Literal[True] = True
    removedDirs: int


@app.post("/api/sessions/reset", response_model=SessionResetResponse)
async def reset_session(body: SessionResetRequest, request: Request):
    manager = request.app.state.manager
    if body.kind == "course":
        if body.workspace is None or body.packId is not None or body.nodeId is not None:
            raise HTTPException(422, "重置课程对话需要有效的 workspace")
        manager.workspaces.require(body.workspace)
        course = manager.packs.course(body.project)
        if not course.built_in and not body.workspace.startswith("practice-"):
            raise HTTPException(422, "导入课程仅使用演示工作区")
        scope = canonical_course_scope(course.manifest.id, course.manifest.version, body.workspace)
    elif body.kind == "node":
        if body.packId is None or body.nodeId is None or body.workspace is not None or body.project is not None:
            raise HTTPException(422, "重置知识点对话需要 packId 与 nodeId")
        resolve_node_study(manager, body.packId, body.nodeId)
        scope = canonical_node_scope(body.packId, body.nodeId)
    else:
        if body.packId is None or body.nodeId is not None or body.workspace is not None or body.project is not None:
            raise HTTPException(422, "重置图谱对话需要 packId")
        knowledge_pack_for(manager, body.packId)
        scope = canonical_graph_scope(body.packId)
    try:
        epoch = manager.history.reset_session(scope)
    except sqlite3.Error as exc:
        raise HTTPException(503, "无法重置对话，请重试") from exc
    if body.kind == "course":
        manager.clear_transfer_for_course(
            request.cookies["devlearn"], course.manifest.id, course.manifest.version
        )
    return SessionResetResponse(scope=scope, sessionEpoch=epoch)


@app.post("/api/sessions/clear", response_model=SessionClearResponse)
async def clear_sessions(request: Request):
    return await request.app.state.manager.clear_sessions(request.cookies.get("devlearn"))


class BackupResponse(FileResponse):
    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            shutil.rmtree(Path(self.path).parent, ignore_errors=True)


@app.post(
    "/api/maintenance/backup",
    response_class=FileResponse,
    responses={
        200: {
            "description": "独立个人 SQLite 学习库备份快照",
            "content": {
                "application/octet-stream": {
                    "schema": {"type": "string", "format": "binary"},
                }
            },
        }
    },
)
async def export_personal_backup(request: Request):
    state = request.app.state
    if getattr(state, "backup_pending", False):
        raise HTTPException(409, "正在生成学习库备份，请稍候再试。")
    temp_dir = tempfile.mkdtemp(prefix="devlearn-web-backup-")
    stage_path = Path(temp_dir) / "snapshot.db"
    state.backup_pending = True
    copying = asyncio.create_task(asyncio.to_thread(maintenance.snapshot, state.manager.history.db_path, stage_path))

    def discard_after_copy(task):
        state.backup_pending = False
        if not task.cancelled():
            task.exception()
        shutil.rmtree(temp_dir, ignore_errors=True)

    try:
        await asyncio.shield(copying)
    except asyncio.CancelledError:
        copying.add_done_callback(discard_after_copy)
        raise
    except Exception as exc:
        discard_after_copy(copying)
        if not isinstance(exc, (OSError, ValueError, sqlite3.Error)):
            raise
        raise HTTPException(503, "导出学习库备份失败，请检查可用空间和数据目录权限后重试。") from exc
    state.backup_pending = False
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return BackupResponse(
        path=stage_path,
        media_type="application/octet-stream",
        filename=f"devlearn-backup-{stamp}.db",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/projects/{project}", response_model=CourseView)
async def course(request: Request, workspace: Workspace, project: ContentId, version: str | None = None):
    manager = request.app.state.manager
    manager.workspaces.require(workspace)
    course = manager.packs.course(project)
    if not course.built_in and not workspace.startswith("practice-"):
        raise HTTPException(422, "导入课程仅使用演示工作区")
    if version is not None and version != course.manifest.version:
        raise HTTPException(409, "课程版本不匹配")
    return course.view(manager.history.progress(course.storage_scope(workspace)))


class ProgressUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    workspace: Workspace
    step: StepId
    packVersion: str = Field(max_length=32)
    project: ContentId | None = None
    completed: bool = True


class ProgressResult(BaseModel):
    status: Literal["completed", "learning"]


class CheckInput(FileVersion):
    step: StepId
    packVersion: str = Field(max_length=32)


class CheckPreview(BaseModel):
    token: str
    check: CheckContext


class LessonPythonInspection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scope: Literal["lesson"]
    project: ContentId
    step: StepId
    packVersion: str = Field(max_length=32)


@app.post("/api/exercises/inspect", response_model=PythonInspection)
async def inspect_exercise(
    body: Annotated[LessonPythonInspection | DraftPythonInspection, Field(discriminator="scope")],
    request: Request,
):
    manager = request.app.state.manager
    try:
        async with manager.page_check_semaphore:
            if isinstance(body, DraftPythonInspection):
                return await inspect_draft_python(body, request)
            course = manager.packs.course(body.project)
            if body.packVersion != course.manifest.version:
                raise HTTPException(409, "课程版本已更新，请重新加载课程")
            spec = course.steps.get(body.step)
            exercise = spec.exercise if spec else None
            if course.built_in or not exercise or exercise.kind != "python_code":
                raise HTTPException(422, "当前章节没有需要确认的 Python 代码题")
            report = await inspect_sources([("starter", exercise.starterCode), ("tests", exercise.testCode)])
            report.testDigest = hashlib.sha256(exercise.testCode.encode("utf-8")).hexdigest()
            return report
    except CheckFailure as exc:
        raise inspection_failure_http(exc) from exc


class PageExerciseRun(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project: ContentId
    step: StepId
    packVersion: str | None = Field(default=None, max_length=32)
    code: str = Field(min_length=1, max_length=32_768)
    trustedCustomTest: bool = False
    testDigest: str | None = Field(default=None, max_length=64)


@app.post("/api/exercises/run", response_model=CheckResult)
async def run_page_exercise(body: PageExerciseRun, request: Request):
    if "\0" in body.code:
        raise HTTPException(422, "代码不能包含空字符")
    manager = request.app.state.manager
    course = manager.packs.course(body.project)
    if body.step not in course.steps:
        raise HTTPException(422, "课程步骤不存在")
    if body.packVersion is not None and body.packVersion != course.manifest.version:
        raise HTTPException(409, "课程版本已更新，请重新加载课程")
    spec = course.steps[body.step]
    raw = body.code.encode("utf-8")
    try:
        if course.built_in and spec.checkId is not None:
            async with manager.page_check_semaphore:
                result = await execute_page_check(spec.checkId, raw)
            manager.record_page_check(
                request.cookies["devlearn"],
                course.manifest.id,
                course.manifest.version,
                body.step,
                result.passed,
                hashlib.sha256(raw).hexdigest(),
            )
            return result
        if spec.exercise is not None and spec.exercise.kind == "python_code":
            if not body.trustedCustomTest:
                raise HTTPException(422, "运行自编 Python 测试前请先确认来源可信")
            script = spec.exercise.testCode.encode("utf-8")
            if not body.packVersion or body.testDigest != hashlib.sha256(script).hexdigest():
                raise HTTPException(409, "测试脚本已变化或缺少确认信息，请保留答案并重新载入课程。")
            async with manager.page_check_semaphore:
                result = await execute_custom_check(raw, script)
            manager.record_page_check(
                request.cookies["devlearn"],
                course.manifest.id,
                course.manifest.version,
                body.step,
                result.passed,
                hashlib.sha256(raw).hexdigest(),
            )
            return result
    except CheckFailure as exc:
        raise check_failure_http(exc) from exc
    raise HTTPException(422, "当前章节未配置可运行的 Python 代码测试")


@app.post("/api/workspaces/{workspace}/tests/preview", response_model=CheckPreview)
async def preview_check(workspace: Workspace, body: CheckInput, request: Request):
    manager = request.app.state.manager
    if body.packVersion != manager.course.manifest.version:
        raise HTTPException(409, "课程版本已更新，请重新加载课程")
    if body.step not in manager.course.steps:
        raise HTTPException(422, "课程步骤不存在")
    check_id = manager.course.steps[body.step].checkId
    with file_errors():
        token, check = manager.checks.preview(workspace, body.step, check_id, body.revision, request.cookies["devlearn"])
    return CheckPreview(token=str(token), check=check)


@app.get("/api/workspaces/{workspace}/tests/{step}", response_model=State | None,
         response_model_exclude_unset=True)
async def latest_check(workspace: Workspace, step: StepId, request: Request):
    manager = request.app.state.manager
    manager.workspaces.find(workspace)
    if step not in manager.course.steps:
        raise HTTPException(422, "课程步骤不存在")
    return manager.history.latest_check(workspace, step)


@app.post("/api/progress")
async def update_progress(body: ProgressUpdate, request: Request) -> ProgressResult:
    manager = request.app.state.manager
    manager.workspaces.require(body.workspace)
    course = manager.packs.course(body.project)
    if not course.built_in and not body.workspace.startswith("practice-"):
        raise HTTPException(422, "导入课程仅使用演示工作区")
    if body.step not in course.steps:
        raise HTTPException(422, "课程步骤不存在")
    if body.packVersion != course.manifest.version:
        raise HTTPException(409, "课程版本已更新，请重新加载课程")
    status = "completed" if body.completed else "learning"
    try:
        manager.history.set_progress(course.storage_scope(body.workspace), body.step, status)
    except sqlite3.Error as exc:
        raise HTTPException(503, "进度保存失败，请重试") from exc
    return ProgressResult(status=status)


dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if dist.is_dir():
    app.mount("/", StaticFiles(directory=dist, html=True), name="workspace")
