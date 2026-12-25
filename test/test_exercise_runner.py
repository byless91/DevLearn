import asyncio
import ctypes
import hashlib
import shutil
import subprocess
import sys
import time
import uuid
from ctypes import wintypes
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_runs import outcome
from test_security import BASE
from test_workspace_changes import commit, initialize, run, save
from test_workspaces import confirm, pair, preview

from backend.app import exercise_runner
from backend.app.course import EXERCISE_EDITS
from backend.app.main import app


def propose(client, endpoint, step, revision, **kwargs):
    return client.post(endpoint + "/tests/preview", json={
        "step": step, "revision": revision, "packVersion": "1.0.0", **kwargs,
    })


def request_check(client, workspace, step, token, key=None):
    return client.post("/api/runs", json={
        "key": key or str(uuid.uuid4()), "workspace": workspace, "step": step,
        "packVersion": "1.0.0", "testToken": token,
    })


def test_real_independent_checks_and_history(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        workspace, endpoint, path = initialize(client, tmp_path / "practice")
        starter = path.read_text(encoding="utf-8")
        baseline = path.read_bytes()
        solved_text = starter
        for step, (anchor, replacement) in EXERCISE_EDITS.items():
            version = client.get(endpoint + "/file").json()["revision"]
            info = propose(client, endpoint, step, version).json()
            assert info["check"]["checkerVersion"] == "1.0.0"
            assert info["check"]["checkId"] == step
            assert client.get(endpoint + "/tests/" + step).json() is None
            key = str(uuid.uuid4())
            request = request_check(client, workspace, step, info["token"], key)
            failed, events = outcome(client, request.json()["runId"])
            assert failed["status"] == "completed" and not failed["checkResult"]["passed"]
            assert any(not case["passed"] for case in failed["checkResult"]["cases"])
            assert [event["type"] for event in events] == ["started", "checked", "completed"]
            assert request_check(client, workspace, step, info["token"], key).json()["runId"] == failed["runId"]
            assert request_check(client, workspace, step, info["token"]).status_code == 409
            hist = client.get("/api/history", params={"workspace": workspace, "step": step}).json()
            assert hist["last"] is None and hist["progress"] == "new" and hist["turns"] == []

            solved_text = solved_text.replace(anchor, replacement, 1)
            change = save(client, endpoint, version, solved_text).json()
            updated = commit(client, endpoint, change)
            assert updated.status_code == 200, updated.text
            approved_revision = updated.json()["revision"]
            info = propose(client, endpoint, step, approved_revision).json()
            request = request_check(client, workspace, step, info["token"])
            assert request.status_code == 200, request.text
            passed, _ = outcome(client, request.json()["runId"])
            assert passed["checkResult"]["passed"], passed
            assert passed["context"]["check"]["revision"] == approved_revision
            assert client.get(endpoint + "/tests/" + step).json() == passed

        question, _ = outcome(client, run(
            client, workspace, approved_revision,
            step="context",
            disk={"revision": approved_revision, "tutorMode": "guided"},
        ).json()["runId"])
        assert question["context"]["disk"]["lastCheck"] == {
            "checkId": "context", "checkerVersion": "1.0.0", "passed": True,
        }
        path.write_bytes(baseline)
        revision = hashlib.sha256(baseline).hexdigest()
        stale, _ = outcome(client, run(
            client, workspace, revision, disk={"revision": revision, "tutorMode": "guided"},
        ).json()["runId"])
        assert "lastCheck" not in stale["context"]["disk"]


def test_no_process_for_denied_checks(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    from backend.app import runs
    calls = []

    async def spy(*args):
        calls.append(args)
        raise AssertionError("rejected request reached the runner")

    monkeypatch.setattr(runs, "execute_check", spy)
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        workspace, endpoint, path = initialize(client, tmp_path / "practice")
        version = client.get(endpoint + "/file").json()["revision"]
        token = propose(client, endpoint, "tools", version).json()["token"]
        assert request_check(client, workspace, "loop", token).status_code == 409
        assert request_check(client, workspace, "tools", str(uuid.uuid4())).status_code == 409
        original = path.read_bytes()
        path.write_bytes(original + b"\nprint('unreviewed')\n")
        assert request_check(client, workspace, "tools", token).status_code == 409
        changed = client.get(endpoint + "/file").json()["revision"]
        assert propose(client, endpoint, "tools", changed).status_code == 200
        assert calls == []  # Preview never starts a test, including after a hand edit.
        path.write_bytes(original)
        token = propose(client, endpoint, "tools", version).json()["token"]
        assert client.post(endpoint + "/unbind", json={}).status_code == 200
        assert request_check(client, workspace, "tools", token).status_code == 404
        other = confirm(client, preview(client, path.parent, "read")).json()["id"]
        assert propose(client, "/api/workspaces/" + other, "tools", version).status_code == 403
        assert calls == []


def test_handwritten_answers_logic_failure_and_exceptions(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        workspace, endpoint, path = initialize(client, tmp_path / "handwritten")
        original = client.get(endpoint + "/file").json()
        starter = original["text"]
        revision = original["revision"]
        anchor = EXERCISE_EDITS["tools"][0]
        attempts = (
            ('value = await tool("x")\n        return value', False, "实际结果与本步预期不一致"),
            ('raise ValueError("private-fix-fixture")', False, "练习抛出异常：ValueError"),
            ("return (", False, "语法错误"),
            ('value = await tool(argument)\n        print("private-print-fixture")\n        return value', True, None),
        )
        for replacement, passed, expected in attempts:
            change = save(client, endpoint, revision, starter.replace(anchor, replacement, 1)).json()
            stored = commit(client, endpoint, change)
            assert stored.status_code == 200, stored.text
            revision = stored.json()["revision"]
            assert hashlib.sha256(path.read_bytes()).hexdigest() == revision
            staged = propose(client, endpoint, "tools", revision)
            assert staged.status_code == 200, staged.text
            submitted = request_check(client, workspace, "tools", staged.json()["token"])
            result, _ = outcome(client, submitted.json()["runId"])
            assert result["status"] == "completed"
            assert result["checkResult"]["passed"] is passed
            assert "private-fix-fixture" not in str(result) and "private-print-fixture" not in str(result)
            if expected:
                assert any(expected in (case["detail"] or "") for case in result["checkResult"]["cases"])
            if expected == "实际结果与本步预期不一致":
                mismatch = [case for case in result["checkResult"]["cases"] if case["detail"] == expected]
                assert mismatch
                for case in mismatch:
                    assert isinstance(case["expected"], str) and 0 < len(case["expected"]) <= 200
                    assert isinstance(case["actual"], str) and 0 < len(case["actual"]) <= 200
                first_case = next(c for c in mismatch if c["name"] == "等待已登记的异步工具")
                assert first_case["expected"] == "'6'" and first_case["actual"] == "'1'"
            else:
                assert all(
                    case["expected"] is None and case["actual"] is None
                    for case in result["checkResult"]["cases"]
                )


def wait_for_pids(file: Path):
    end = time.monotonic() + 15
    while time.monotonic() < end:
        if file.exists():
            values = file.read_text(encoding="ascii").split()
            if len(values) == 2:
                return [int(value) for value in values]
        time.sleep(0.04)
    raise AssertionError("test process tree did not start")


def assert_stopped(pids):
    kernel = ctypes.WinDLL("kernel32")
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    for pid in pids:
        handle = kernel.OpenProcess(0x00100000, False, pid)
        if handle:
            try:
                assert kernel.WaitForSingleObject(handle, 3000) == 0, f"PID {pid} still running"
            finally:
                kernel.CloseHandle(handle)


def test_process_tree_timeout_cancel_and_recovery(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    fixture = tmp_path / "hung_check.py"
    shutil.copyfile(Path(__file__).with_name("exercise_hang_fixture.py"), fixture)
    pid_file = fixture.with_suffix(".pids")
    original_checker = exercise_runner.CHECKER
    monkeypatch.setattr(exercise_runner, "CHECKER", fixture)
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        workspace, endpoint, _ = initialize(client, tmp_path / "practice")
        version = client.get(endpoint + "/file").json()["revision"]

        def start_check():
            token = propose(client, endpoint, "tools", version).json()["token"]
            return request_check(client, workspace, "tools", token).json()["runId"]

        rid = start_check()
        processes = wait_for_pids(pid_file)
        assert client.post("/api/runs/" + rid + "/cancel", json={}).json()["status"] == "cancelled"
        cancelled, _ = outcome(client, rid)
        assert cancelled["status"] == "cancelled"
        assert_stopped(processes)

        pid_file.unlink()
        monkeypatch.setattr(exercise_runner, "TIMEOUT", 1.5)
        rid = start_check()
        processes = wait_for_pids(pid_file)
        failed, _ = outcome(client, rid)
        assert failed["status"] == "failed" and failed["reason"] == "check_timeout"
        assert_stopped(processes)

        monkeypatch.setattr(exercise_runner, "CHECKER", tmp_path / "missing.py")
        failed, _ = outcome(client, start_check())
        assert failed["status"] == "failed" and failed["reason"] == "check_process_failed"
        monkeypatch.setattr(exercise_runner, "CHECKER", original_checker)
        recovered, _ = outcome(client, start_check())
        assert recovered["status"] == "completed" and not recovered["checkResult"]["passed"]


def test_process_tree_stops_after_parent_death(tmp_path):
    fixture = tmp_path / "hung_check.py"
    shutil.copyfile(Path(__file__).with_name("exercise_hang_fixture.py"), fixture)
    command = """
import asyncio
import hashlib
from pathlib import Path
import sys
sys.path[:] = sys.path[1:] + sys.argv[2:]
from backend.app import exercise_runner
from backend.app.contracts import CheckContext
exercise_runner.CHECKER = Path(sys.argv[1])
raw = b'# known fixture'
check = CheckContext(checkId='tools', checkerVersion='1.0.0', revision=hashlib.sha256(raw).hexdigest())
asyncio.run(exercise_runner.execute_check(check, raw))
"""
    parent = subprocess.Popen(
        [sys._base_executable, "-c", command, str(fixture), *[p for p in sys.path if p]],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        processes = wait_for_pids(fixture.with_suffix(".pids"))
        parent.kill()
        parent.wait(timeout=5)
        assert_stopped(processes)
    finally:
        if parent.poll() is None:
            parent.kill()
        parent.communicate(timeout=5)



def test_child_minimal_environment_output_bound_and_recovery(monkeypatch):
    names = ("DOCODE_API_KEY", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "HOME", "USERPROFILE", "DEVLEARN_DATA_DIR")
    for name in names:
        monkeypatch.setenv(name, "P31_ENV_NOT_IN_CHILD")
    code = f"""
import os
from pathlib import Path

assert all(name not in os.environ for name in {names!r})
assert Path.cwd() == Path(os.environ["TEMP"]) == Path(os.environ["TMP"])
assert not list(Path.cwd().iterdir())
def build_messages(question, reply):
    return [{{"role": "user", "content": question}}, {{"role": "assistant", "content": reply}}]
"""

    def run(source=code):
        return asyncio.run(exercise_runner.execute_page_check("messages", source.encode()))

    assert run().passed
    with pytest.raises(exercise_runner.CheckFailure, match="check_output_limit"):
        run("import os\nos.write(1, b'x' * 5000)\n")
    with pytest.raises(exercise_runner.CheckFailure, match="check_process_failed"):
        run("raise SystemExit(7)")
    assert run().passed
