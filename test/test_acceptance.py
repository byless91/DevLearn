import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from test_runs import client, outcome, start  # noqa: F401

from backend.app.course import Course
from backend.app.main import app
from backend.app.runs import Run, Start


def test_api_is_closed(client):
    for url in ("/api/workspace/files", "/api/command", "/api/write", "/api/exec"):
        assert client.post(
            url, json={"path": "../outside", "content": "fixture"}
        ).status_code in {404, 405}
    for change in (
        {"workspace": "../other"},
        {"path": "C:/outside"},
        {"tool": "write"},
        {"command": "example"},
    ):
        assert (
            client.post(
                "/api/runs", json={"key": str(uuid.uuid4()), **change}
            ).status_code
            == 422
        )
    rid = start(client)
    assert (
        client.get(
            "/api/runs/" + rid + "/events", headers={"Cookie": "devlearn=unpaired"}
        ).status_code
        == 403
    )
    assert (
        client.get(
            "/api/runs/" + rid + "/events", headers={"Origin": "https://example.com"}
        ).status_code
        == 403
    )
    state, _ = outcome(client, rid)
    reset = client.get("/api/runs/" + rid + "/events?after=999999").text
    assert "event: reset" in reset and state["runId"] in reset


def test_bounded_replay():
    run = Run(Start(key=uuid.uuid4()), "local", Course())
    for i in range(300):
        run.record("delta", {"text": "字" * 100})
    assert len(run.events) == 256
    assert run.events[0].seq == 45
    assert len(run.text) == 30000
    run.record("completed", {})
    run.record("failed", {"reason": "late event"})
    assert run.status == "completed" and run.seq == 301


def test_cancel_stream(client):
    rid = start(client)
    route = "/api/runs/" + rid
    assert client.post(route + "/cancel", json={}).status_code == 200
    assert outcome(client, rid)[0]["status"] == "cancelled"


def test_metrics_log_omits_source_and_credentials(client, tmp_path):
    marker = "SIMULATED_PRIVATE_SELECTION"
    rid = start(client, selection=marker, question=marker)
    outcome(client, rid)
    raw = (tmp_path / "runs.jsonl").read_text(encoding="utf8")
    record = json.loads(raw)
    assert record["runId"] == rid and record["selectionBytes"] == len(marker)
    assert (
        marker not in raw
        and app.state.auth.cookie not in raw
        and app.state.auth.csrf not in raw
    )
    assert set(record) == {
        "runId",
        "step",
        "mode",
        "status",
        "model",
        "selectionBytes",
        "reason",
        "firstTokenMs",
        "totalMs",
        "usage",
        "cost",
        "project",
        "kind",
        "provider",
        "requestedModel",
        "skillVersion",
        "contextBytes",
        "toolResult",
        "usageSource",
        "contextMs",
        "retrievalMs",
        "retryCount",
        "ragRetrievedCount",
        "ragInjectedCount",
        "contextTrimmed",
    }


@pytest.mark.skipif(os.name != "nt", reason="Windows subprocess acceptance")
def test_parent_loss_reaps_worker(tmp_path):
    # Use an isolated parent and only check the child PID it created.
    parent = subprocess.Popen(
        [
            sys.executable,
            "-u",
            "-c",
            "import subprocess,sys; p=subprocess.Popen(['node',sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE); "
            "assert p.stdout.readline(); print(p.pid,flush=True); sys.stdin.readline()",
            str(Path("agent/dist/index.js").resolve()),
        ],
        cwd=tmp_path,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    import ctypes
    from ctypes import wintypes

    api = ctypes.WinDLL("kernel32", use_last_error=True)
    api.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    api.OpenProcess.restype = wintypes.HANDLE
    api.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    api.CloseHandle.argtypes = [wintypes.HANDLE]
    try:
        pid = int(parent.stdout.readline())
        handle = api.OpenProcess(0x00100000, False, pid)
        assert handle
        try:
            parent.kill()
            parent.wait(5)
            assert api.WaitForSingleObject(handle, 8000) == 0
        finally:
            api.CloseHandle(handle)
    finally:
        if parent.poll() is None:
            parent.kill()
            parent.wait()
