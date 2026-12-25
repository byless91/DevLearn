"""Run approved bundled exercises under a bounded Windows Job Object."""
import asyncio
import ctypes
import hashlib
import json
import os
import subprocess
import sys
import time
import uuid
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import HTTPException
from pydantic import TypeAdapter

from .contracts import CheckCase, CheckContext, CheckResult, PythonInspection
from .workspaces import Workspaces, read_checked, same_version

CHECKER = Path(__file__).with_name("exercise_checks.py").resolve()
CHECKER_VERSION = "1.0.0"
TIMEOUT = 5
OUTPUT_LIMIT = 4096
CASE_LIST = TypeAdapter(list[CheckCase])


class BasicLimits(ctypes.Structure):
    _fields_ = [
        ("per_process_time", ctypes.c_int64), ("per_job_time", ctypes.c_int64),
        ("flags", wintypes.DWORD), ("min_working_set", ctypes.c_size_t),
        ("max_working_set", ctypes.c_size_t), ("active_process_limit", wintypes.DWORD),
        ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD),
        ("scheduling", wintypes.DWORD),
    ]


class Limits(ctypes.Structure):
    _fields_ = [
        ("basic", BasicLimits), ("io_counters", ctypes.c_uint64 * 6),
        ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
        ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t),
    ]


class Job:
    def __enter__(self):
        self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        create = self.kernel.CreateJobObjectW
        create.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        create.restype = wintypes.HANDLE
        self.kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        self.handle = create(None, None)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())
        limits = Limits()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        set_limits = self.kernel.SetInformationJobObject
        set_limits.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        if not set_limits(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            error = ctypes.WinError(ctypes.get_last_error())
            self.__exit__()
            raise error
        return self

    def assign(self, pid: int):
        open_process = self.kernel.OpenProcess
        open_process.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        open_process.restype = wintypes.HANDLE
        process = open_process(0x0101, False, pid)  # PROCESS_SET_QUOTA | PROCESS_TERMINATE
        if not process:
            raise ctypes.WinError(ctypes.get_last_error())
        assign = self.kernel.AssignProcessToJobObject
        assign.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        try:
            if not assign(self.handle, process):
                raise ctypes.WinError(ctypes.get_last_error())
        finally:
            self.kernel.CloseHandle(process)

    def close(self):
        if self.handle:
            self.kernel.CloseHandle(self.handle)
            self.handle = None

    def __exit__(self, *_):
        self.close()


class CheckFailure(Exception):
    pass


@dataclass(frozen=True)
class CheckTicket:
    token: uuid.UUID
    workspace: str
    step: str
    context: CheckContext
    file_identity: str
    deadline: float
    owner: str


class ExerciseChecks:
    def __init__(self, workspaces: Workspaces):
        self.workspaces = workspaces
        self.tickets: dict[uuid.UUID, CheckTicket] = {}

    def preview(self, workspace, step, check_id, revision, owner):
        with self.workspaces.target(workspace, write=True) as path:
            file = read_checked(path)
        same_version(file, revision)
        now = time.monotonic()
        self.tickets = {key: ticket for key, ticket in self.tickets.items() if ticket.deadline > now}
        if len(self.tickets) >= 16:
            self.tickets.pop(next(iter(self.tickets)))
        token = uuid.uuid4()
        check = CheckContext(checkId=check_id, checkerVersion=CHECKER_VERSION, revision=revision)
        self.tickets[token] = CheckTicket(token, workspace, step, check, file.file_identity, now + 120, owner)
        return token, check

    def confirm(self, token, workspace, step, owner):
        ticket = self.tickets.get(token)
        if (
            not ticket or ticket.deadline <= time.monotonic() or ticket.owner != owner
            or ticket.workspace != workspace or ticket.step != step
        ):
            raise HTTPException(409, "测试授权已失效，请重新预览")
        self.tickets.pop(token)
        with self.workspaces.target(workspace, write=True) as path:
            file = read_checked(path)
        same_version(file, ticket.context.revision)
        if file.file_identity != ticket.file_identity:
            raise HTTPException(409, "文件身份已改变，请重新预览测试")
        return ticket, file

    def revoke(self, workspace):
        self.tickets = {key: ticket for key, ticket in self.tickets.items() if ticket.workspace != workspace}


async def bounded_output(process):
    output = bytearray()
    while chunk := await process.stdout.read(1024):
        output.extend(chunk)
        if len(output) > OUTPUT_LIMIT:
            raise CheckFailure("check_output_limit")
    if await process.wait():
        raise CheckFailure("check_process_failed")
    return bytes(output)


def check_failure_http(exc: CheckFailure) -> HTTPException:
    code = str(exc)
    if code == "check_timeout":
        return HTTPException(422, "测试超时（超过 5 秒），执行已停止。请检查是否存在死循环或阻塞。")
    if code == "check_output_limit":
        return HTTPException(422, "测试输出超过上限，执行已停止。")
    if code == "check_process_failed":
        return HTTPException(422, "测试进程退出异常，请检查代码后重试。")
    if code == "check_bad_result":
        return HTTPException(503, "测试结果无法读取，请重新运行。")
    return HTTPException(503, "本地 Python 测试暂不可用，请重试。")


async def _run_child(snapshots: list[tuple[str, bytes]], build_args, payload: bytes = b"") -> bytes:
    process = None
    try:
        with TemporaryDirectory(prefix="devlearn-check-") as directory, Job() as job:
            try:
                paths = []
                for filename, payload in snapshots:
                    target = Path(directory) / filename
                    target.write_bytes(payload)
                    paths.append(target)
                env = {key: value for key, value in os.environ.items() if key.upper() in {"SYSTEMROOT", "WINDIR"}}
                env.update(TEMP=directory, TMP=directory)
                # The base interpreter avoids an intermediate venv redirector process on Windows.
                process = await asyncio.create_subprocess_exec(
                    sys._base_executable, "-I", "-S", "-B", str(CHECKER),
                    *build_args(paths),
                    cwd=directory, env=env, stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
                # The trusted entry waits for this byte before loading the exercise.
                job.assign(process.pid)
                async def exchange():
                    process.stdin.write(b"1" + payload)
                    await process.stdin.drain()
                    process.stdin.close()
                    return await bounded_output(process)

                return await asyncio.wait_for(exchange(), TIMEOUT)
            finally:
                job.close()
                if process and process.returncode is None:
                    # Closing the Job also terminates descendants, including after parent death.
                    try:
                        process.kill()
                    except ProcessLookupError:
                        pass
                    await process.wait()
    except TimeoutError as exc:
        raise CheckFailure("check_timeout") from exc
    except OSError as exc:
        raise CheckFailure("check_unavailable") from exc


async def _run_checker(check: CheckContext, snapshots: list[tuple[str, bytes]], build_args) -> CheckResult:
    output = await _run_child(snapshots, build_args)
    try:
        cases = CASE_LIST.validate_json(output)
        if not 1 <= len(cases) <= 8:
            raise ValueError("unexpected check count")
    except ValueError as exc:
        raise CheckFailure("check_bad_result") from exc
    return CheckResult(**check.model_dump(), passed=all(case.passed for case in cases), cases=cases)


async def execute_check(check: CheckContext, raw: bytes) -> CheckResult:
    return await _run_checker(
        check,
        [("loop.py", raw)],
        lambda paths: [check.checkId, str(paths[0]), check.revision],
    )


async def execute_page_check(check_id: str, solution_raw: bytes) -> CheckResult:
    revision = hashlib.sha256(solution_raw).hexdigest()
    check = CheckContext(checkId=check_id, checkerVersion=CHECKER_VERSION, revision=revision)
    return await execute_check(check, solution_raw)


async def execute_custom_check(solution_raw: bytes, test_raw: bytes) -> CheckResult:
    solution_sha = hashlib.sha256(solution_raw).hexdigest()
    test_sha = hashlib.sha256(test_raw).hexdigest()
    check = CheckContext(checkId="custom-python", checkerVersion=CHECKER_VERSION, revision=solution_sha)
    return await _run_checker(
        check,
        [("solution.py", solution_raw), ("test_exercise.py", test_raw)],
        lambda paths: [check.checkId, str(paths[0]), solution_sha, str(paths[1]), test_sha],
    )


async def inspect_sources(sources: list[tuple[str, str]]) -> PythonInspection:
    payload = json.dumps(sources, ensure_ascii=False).encode("utf-8")
    output = await _run_child([], lambda _: ["inspect-python"], payload)
    try:
        return PythonInspection.model_validate_json(output)
    except ValueError as exc:
        raise CheckFailure("check_bad_result") from exc


def inspection_failure_http(exc: CheckFailure) -> HTTPException:
    if str(exc) == "check_timeout":
        return HTTPException(422, "预检超时。请精简代码或重新预检。")
    return HTTPException(503, "本机预检暂不可用，请重试。")
