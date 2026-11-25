import os
from pathlib import Path
from queue import Queue
import sqlite3
import json
import subprocess
import sys
from threading import Thread
import time
import uuid

import httpx
import pytest

from backend import serve
from launcher_console import ctrl_c, launch
from test_exercise_runner import assert_stopped


def test_normal_entrypoint_and_second_launch(tmp_path):
    env = {
        **os.environ,
        "DEVLEARN_DATA_DIR": str(tmp_path),
        "PYTHONUTF8": "1",
        "DEVLEARN_DEV_PROXY": "0",
    }
    cmd = [sys.executable, "-m", "backend.serve"]
    server = subprocess.Popen(
        cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf8"
    )
    try:
        assert "8765" in server.stdout.readline()
        auth_line = server.stdout.readline()
        assert "有效" in auth_line
        code = auth_line.split()[-1]
        base = "http://127.0.0.1:8765"
        with httpx.Client(
            base_url=base, headers={"Origin": base}, trust_env=False
        ) as c:
            for _ in range(70):
                try:
                    if c.get("/").status_code == 200:
                        break
                except httpx.ConnectError:
                    pass
                time.sleep(0.05)
            assert c.post("/api/pair", json={"code": code}).status_code == 200
            second = subprocess.run(
                cmd, env=env, capture_output=True, encoding="utf8", timeout=10
            )
            assert second.returncode != 0 and "无法绑定" in second.stderr
            assert c.get("/api/health").json()["status"] == "ready"
            assert (
                c.get(
                    "/api/health", headers={"Origin": "http://127.0.0.1:5173"}
                ).status_code
                == 403
            )
            assert (
                "frame-ancestors 'none'"
                in c.get("/").headers["Content-Security-Policy"]
            )
    finally:
        server.kill()
        server.wait(timeout=10)


def test_launcher_preflight_names_missing_build_and_node(tmp_path, monkeypatch):
    with pytest.raises(SystemExit, match="frontend/dist/index.html"):
        serve.preflight(tmp_path)
    for name in ("frontend/dist/index.html", "agent/dist/index.js"):
        path = tmp_path / name
        path.parent.mkdir(parents=True)
        path.write_bytes(b"fixture")
    monkeypatch.setattr(serve, "which", lambda name: None)
    with pytest.raises(SystemExit, match="Node.js"):
        serve.preflight(tmp_path)


def pair_with_launcher(server, client):
    lines = Queue()

    def read():
        for line in server.stdout:
            lines.put(line)
        lines.put(None)

    Thread(target=read, daemon=True).start()
    while True:
        line = lines.get(timeout=15)
        assert line is not None, "formal launcher exited before providing its pairing code"
        if "有效" in line:
            code = line.split()[-1]
            break
    for _ in range(100):
        try:
            if client.get("/").status_code == 200:
                break
        except httpx.ConnectError:
            pass
        time.sleep(0.05)
    response = client.post("/api/pair", json={"code": code})
    assert response.status_code == 200, response.text
    client.headers["X-CSRF-Token"] = response.json()["csrf"]


@pytest.mark.parametrize("task", ["tutor", "check"])
def test_ctrl_c_cancels_active_task_and_port_can_restart(tmp_path, task):
    profile = tmp_path / "profile"
    server = launch(profile)
    base = "http://127.0.0.1:8765"
    try:
        with httpx.Client(base_url=base, headers={"Origin": base}, trust_env=False) as client:
            pair_with_launcher(server, client)
            pending = {"key": str(uuid.uuid4())}
            if task == "tutor":
                pending["exercise"] = True
            else:
                root = tmp_path / "exercise"
                root.mkdir()
                token = client.post("/api/workspaces/preview", json={
                    "root": str(root), "action": "initialize",
                }).json()["token"]
                workspace = client.post("/api/workspaces/confirm", json={"token": token}).json()["id"]
                entered = tmp_path / "check-pid"
                (root / "loop.py").write_text(
                    "import os, time\nfrom pathlib import Path\n"
                    f"Path({str(entered)!r}).write_text(str(os.getpid()))\ntime.sleep(60)\n",
                    encoding="utf-8",
                )
                revision = client.get(f"/api/workspaces/{workspace}/file").json()["revision"]
                token = client.post(f"/api/workspaces/{workspace}/tests/preview", json={
                    "revision": revision, "step": "tools", "packVersion": "1.0.0",
                }).json()["token"]
                pending.update(workspace=workspace, testToken=token, packVersion="1.0.0")
            response = client.post("/api/runs", json=pending)
            assert response.status_code == 200, response.text
            rid = response.json()["runId"]
            for _ in range(100):
                if task == "check" and entered.is_file() and entered.stat().st_size:
                    break
                if task == "tutor" and client.get("/api/runs/" + rid).json()["pending"]:
                    break
                time.sleep(0.03)
            else:
                pytest.fail("task did not become active")
            ctrl_c(server)
            assert server.wait(timeout=15) == 0
            if task == "check":
                assert_stopped([int(entered.read_text())])
            with sqlite3.connect(profile / "learning.db") as db:
                raw = db.execute("SELECT view FROM runs WHERE id=?", (rid,)).fetchone()[0]
            assert json.loads(raw)["status"] == "cancelled"
            lines = (profile / "runs.jsonl").read_text().splitlines()
            assert sum(json.loads(line)["runId"] == rid for line in lines) == 1
    finally:
        if server.poll() is None:
            ctrl_c(server)
            server.wait(timeout=10)
        server.stdout.close()

    restarted = launch(profile)
    try:
        with httpx.Client(base_url=base, headers={"Origin": base}, trust_env=False) as client:
            pair_with_launcher(restarted, client)
            assert client.get("/api/runs/" + rid).json()["status"] == "cancelled"
    finally:
        if restarted.poll() is None:
            ctrl_c(restarted)
            assert restarted.wait(timeout=15) == 0
        restarted.stdout.close()
