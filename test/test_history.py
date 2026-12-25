import json
import sqlite3
import uuid

import pytest
from fastapi.testclient import TestClient
from test_runs import client, outcome, start  # noqa: F401
from test_security import BASE

from backend.app.main import app


@pytest.mark.parametrize("version", [13, 14, 15])
def test_restore_rejects_live_wal(tmp_path, monkeypatch, version):
    from io import BytesIO
    from zipfile import ZipFile

    from test_workspaces import pair

    from backend.app.maintenance import snapshot
    from backend.app.storage import History

    source = tmp_path / "learning.db"
    target = tmp_path / "restored"
    target.mkdir()
    backup, restored = tmp_path / "snapshot.db", target / "learning.db"
    db = History(tmp_path).db
    try:
        if version <= 14:
            db.executescript("DROP TABLE memory_cards; DROP TABLE knowledge_fts;")
        if version == 13:
            db.executescript("DROP TABLE knowledge_materials; ALTER TABLE knowledge_notes DROP COLUMN legacy;")
        if version < 15:
            db.execute(f"PRAGMA user_version={version}")
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        with db:
            db.execute("INSERT INTO knowledge_notes(pack_id,node_id,markdown,resources,updated_at) "
                       "VALUES('agent-development','tools','新提交',?,'now')",
                       (json.dumps([{"title": "旧资料", "kind": "doc", "url": "https://example.org/private"}]),))
        with pytest.raises(ValueError, match="--backup"):
            snapshot(source, restored, restore=True)
        assert not restored.exists()
        assert snapshot(source, backup) == version
        assert snapshot(backup, restored, restore=True) == version
        with sqlite3.connect(restored) as check:
            assert check.execute("SELECT markdown FROM knowledge_notes").fetchone() == ("新提交",)
        check.close()
        monkeypatch.setenv("DEVLEARN_DATA_DIR", str(target))
        with TestClient(app, base_url=BASE) as c:
            pair(c)
            view = c.get("/api/knowledge/nodes/agent-development/tools").json()
            assert view["personal"]["legacy"] and view["personal"]["markdown"] == "新提交"
            assert view["personal"]["resources"][0]["url"].endswith("/private")
            assert not view["hasOverride"] and "新提交" not in view["markdown"]
            for include in (False, True):
                package = c.post("/api/zones/agent-development/bundle/export", json={"includeNodeNotes": include})
                assert package.status_code == 200, package.text[:80]
                with ZipFile(BytesIO(package.content)) as bundle:
                    content = b"".join(bundle.read(name) for name in bundle.namelist())
                    assert "新提交".encode() not in content and b"example.org/private" not in content
    finally:
        db.close()


def test_maintenance_redirected_output_is_utf8(tmp_path, monkeypatch):
    import subprocess
    import sys

    from backend.app.storage import History

    profile = tmp_path / "临时库"
    profile.mkdir()
    History(profile).db.close()
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    # Simulate the legacy encoding Windows uses for redirected stdio.
    monkeypatch.setenv("PYTHONIOENCODING", "cp1252")

    def cli(*args):
        return subprocess.run(
            [sys.executable, "-m", "backend.serve", *args], capture_output=True, timeout=12,
        )

    backup, target = tmp_path / "可信备份.db", tmp_path / "恢复 副本"
    result = cli("--backup", backup)
    assert result.returncode == 0, result.stderr
    assert "备份完成" in result.stdout.decode("utf-8")
    assert backup.is_file()

    result = cli("--backup", backup)
    assert result.returncode == 1
    assert "目标文件已存在" in result.stderr.decode("utf-8")

    result = cli("--restore", backup, "--into", target)
    assert result.returncode == 0, result.stderr
    assert "已恢复" in result.stdout.decode("utf-8")
    assert (target / "learning.db").is_file()

    result = cli("--restore", backup)
    assert result.returncode == 2
    assert "恢复须同时指定" in result.stderr.decode("utf-8")


def test_app_lifespan_redirected_output_is_utf8(tmp_path):
    import os
    import subprocess
    import sys
    from pathlib import Path

    env = {
        **os.environ,
        "DEVLEARN_DATA_DIR": str(tmp_path / "profile"),
        "DEVLEARN_NO_BROWSER": "1",
        "PYTHONIOENCODING": "cp1252",
    }
    env.pop("PYTHONUTF8", None)
    script = "\n".join([
        "import asyncio",
        "from backend.app.main import app",
        "async def run():",
        "    async with app.router.lifespan_context(app):",
        "        print('APP_STARTED')",
        "asyncio.run(run())",
    ])
    result = subprocess.run(
        [sys.executable, "-c", script],
        cwd=Path(__file__).resolve().parents[1],
        env=env,
        capture_output=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr.decode("utf-8", errors="replace")
    assert "一次性配对码" in result.stdout.decode("utf-8")


def test_personal_backup_restore(tmp_path, monkeypatch):
    import subprocess
    import sys

    from test_workspaces import confirm, pair, preview

    from backend.app import maintenance

    profile, target, backup = tmp_path / "临时库", tmp_path / "恢复 副本", tmp_path / "可信备份.db"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    def cli(*args, success=True):
        result = subprocess.run([sys.executable, "-m", "backend.serve", *args], capture_output=True, timeout=12)
        assert (result.returncode == 0) == success, result.stderr
        if success:
            print(result.stdout.decode("utf-8", errors="replace").strip())

    path = "/api/knowledge/nodes/agent-development/stream"
    practice = tmp_path / "练习"
    practice.mkdir()
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        binding = confirm(c, preview(c, practice)).json()
        assert binding["writable"]
        draft = c.post("/api/author/drafts", json={}).json()
        draft["document"]["title"] = "备份时点草稿"
        draft_path = "/api/author/drafts/" + draft["id"]
        assert c.post(draft_path, json={"document": draft["document"], "revision": 1}).status_code == 200
        candidate = c.post("/api/packs/preview", json={"bundled": "agent-trace"}).json()
        assert c.post("/api/packs/confirm", json={"token": candidate["token"]}).status_code == 200
        assert c.post("/api/progress", json={"project": "agent-trace", "step": "first-response",
                     "packVersion": "1.0.0", "workspace": "practice-a"}).status_code == 200
        assert c.post("/api/knowledge/tags", json={"packId": "agent-development", "packVersion": "1.0.0",
                     "nodeId": "stream", "name": "重点", "action": "add"}).status_code == 200
        assert c.post(path + "/mastery", json={"mastered": True}).status_code == 200
        assert c.put(path, json={"target": "material", "markdown": "备份时点教材",
                                 "revision": c.get(path).json()["revision"]}).status_code == 200
        assert c.post(path + "/append", json={"markdown": "备份前的笔记"}).status_code == 200
        run = start(c, step="tools")
        state, _ = outcome(c, run)
        assert state["status"] == "completed"
        (profile / "provider-credentials.json").write_text("fake-excluded-marker")
        cli("--restore", profile / "learning.db", "--into", target, success=False)
        assert not list(target.iterdir())
        cli("--backup", backup)
        original = backup.read_bytes()
        assert b"fake-excluded-marker" not in original
        cli("--backup", backup, success=False)
        assert c.post(path + "/append", json={"markdown": "稍后新增"}).status_code == 200

    bad = tmp_path / "bad.db"
    bad.write_bytes(b"bad")
    restore = ("--into", target)
    cli("--restore", bad, *restore, success=False)
    for sql in ("PRAGMA user_version=999", "DROP TABLE progress"):
        bad.write_bytes(original)
        with sqlite3.connect(bad) as db:
            db.execute(sql)
        db.close()
        cli("--restore", bad, *restore, success=False)
    with monkeypatch.context() as scoped:
        def no_space(*args):
            raise OSError("模拟写入失败")
        scoped.setattr(maintenance.os, "link", no_space)
        with pytest.raises(OSError):
            maintenance.snapshot(backup, target / "learning.db", restore=True)
    assert not list(target.iterdir())
    cli("--restore", backup, *restore)
    cli("--restore", backup, *restore, success=False)
    assert [item.name for item in target.iterdir()] == ["learning.db"]
    assert backup.read_bytes() == original
    for directory in (target, profile):
        monkeypatch.setenv("DEVLEARN_DATA_DIR", str(directory))
        with TestClient(app, base_url=BASE) as c:
            pair(c)
            note = c.get(path).json()
            assert note["markdown"] == "备份时点教材"
            assert "备份前的笔记" in note["personal"]["markdown"] and note["mastered"]
            assert ("稍后新增" in note["personal"]["markdown"]) == (directory == profile)
            assert c.get("/api/knowledge/graph").json()["lessons"]["stream"][0]["completed"]
            assert "重点" in c.get("/api/knowledge/tags").text
            assert c.get(draft_path).json()["revision"] == 2
            assert c.get("/api/runs/" + run).json()["text"] == state["text"]
            assert c.get("/api/workspaces").json()[0]["writable"] == (directory == profile)
            assert c.get("/api/workspaces/" + binding["id"] + "/file").status_code == 200
    print("1/22, tags, private text, draft revision, conversation, read-only binding and original verified")


def test_scopes_and_restart(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))

    def pair(c):
        c.headers.update({"Origin": BASE})
        c.headers.update(
            {
                "X-CSRF-Token": c.post(
                    "/api/pair", json={"code": app.state.auth.code}
                ).json()["csrf"]
            }
        )

    with TestClient(app, base_url=BASE) as c:
        pair(c)
        key = str(uuid.uuid4())
        rid = c.post("/api/runs", json={"key": key}).json()["runId"]
        assert outcome(c, rid)[0]["status"] == "completed"
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.get("/api/runs/" + rid).json()["context"]["step"] == "tools"
        assert c.post("/api/runs", json={"key": key}).json()["runId"] == rid
        tools_hist = c.get("/api/history?workspace=practice-a&step=tools").json()
        assert tools_hist["progress"] == "learning"
        assert tools_hist["scope"] == "course:mini-agent:1.0.0:practice-a"
        assert tools_hist["sessionEpoch"] == 0
        assert [t["runId"] for t in tools_hist["turns"]] == [rid]

        # Same course, different step shares the course thread turns while keeping step progress separate.
        loop_hist = c.get("/api/history?workspace=practice-a&step=loop").json()
        assert loop_hist["last"] is None and loop_hist["progress"] == "new"
        assert [t["runId"] for t in loop_hist["turns"]] == [rid]

        # Different workspace is strictly isolated.
        other_ws = c.get("/api/history?workspace=practice-b&step=tools").json()
        assert other_ws == {
            "last": None,
            "progress": "new",
            "turns": [],
            "scope": "course:mini-agent:1.0.0:practice-b",
            "sessionEpoch": 0,
        }


def test_p13a_v10_to_v11_migration_shared_course_turns_and_reset_isolation(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    profile.mkdir()
    with sqlite3.connect(profile / "learning.db") as db:
        db.executescript("""
        PRAGMA user_version=10;
        CREATE TABLE progress (workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step));
        CREATE TABLE knowledge_notes (
            pack_id TEXT NOT NULL, node_id TEXT NOT NULL, markdown TEXT NOT NULL,
            resources TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(pack_id, node_id)
        );
        INSERT INTO progress VALUES('practice-a','messages','completed');
        INSERT INTO knowledge_notes VALUES('agent-development','tools','## 已有笔记','[]','2026-12-01T00:00:00Z');
        """)
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    def pair(c):
        c.headers.update({"Origin": BASE})
        c.headers["X-CSRF-Token"] = c.post(
            "/api/pair", json={"code": app.state.auth.code}
        ).json()["csrf"]

    with TestClient(app, base_url=BASE) as c:
        pair(c)
        # Cross-chapter course turns share course:mini-agent:1.0.0:practice-a.
        r1, _ = outcome(c, start(c, step="messages", question="第 1 章消息列表怎么组织？", teachingStyle="guided"))
        r2, _ = outcome(c, start(c, step="loop", question="第 2 章循环退出条件是什么？", teachingStyle="direct"))
        assert r1["scope"] == r2["scope"] == "course:mini-agent:1.0.0:practice-a"
        assert r1["sessionEpoch"] == r2["sessionEpoch"] == 0
        assert r1["question"] == "第 1 章消息列表怎么组织？"
        assert r1["stepTitle"] == "消息与单次调用"
        assert r2["stepTitle"] == "Agent Loop"
        assert "可观察结果" in r1["text"]
        assert "先验证一个可观察结果" not in r2["text"]

        # Node study and Graph runs stay isolated in their own canonical scopes.
        node_run, _ = outcome(
            c,
            start(
                c,
                question="工具调用怎么回填？",
                node={"packId": "agent-development", "nodeId": "tools"},
            ),
        )
        graph_run, _ = outcome(
            c,
            start(
                c,
                relation={"id": "mini.teaches.tools", "graphVersion": "1.0.0"},
            ),
        )
        assert node_run["scope"] == "node:agent-development:tools"
        assert graph_run["scope"] == "graph:agent-development"

        course_hist = c.get("/api/history?workspace=practice-a&step=loop").json()
        assert [t["runId"] for t in course_hist["turns"]] == [r1["runId"], r2["runId"]]
        assert course_hist["turns"][0]["question"] == "第 1 章消息列表怎么组织？"
        assert course_hist["turns"][1]["stepTitle"] == "Agent Loop"
        assert course_hist["last"]["runId"] == r2["runId"]

        node_hist = c.get("/api/history?kind=node&packId=agent-development&nodeId=tools").json()
        assert node_hist["scope"] == "node:agent-development:tools"
        assert [t["runId"] for t in node_hist["turns"]] == [node_run["runId"]]

        graph_hist = c.get("/api/history?kind=graph&packId=agent-development").json()
        assert graph_hist["scope"] == "graph:agent-development"
        assert [t["runId"] for t in graph_hist["turns"]] == [graph_run["runId"]]

        # Reset CSRF & validation rejections.
        assert c.post(
            "/api/sessions/reset",
            json={"kind": "course", "workspace": "practice-a"},
            headers={"X-CSRF-Token": "wrong"},
        ).status_code == 403
        assert c.post("/api/sessions/reset", json={"kind": "course"}).status_code == 422
        assert c.post("/api/sessions/reset", json={"kind": "node", "packId": "agent-development"}).status_code == 422
        assert c.post("/api/sessions/reset", json={"kind": "graph", "packId": "missing-pack"}).status_code == 404

        # Reset course scope increments epoch and clears ONLY course turns, preserving progress & node/graph turns.
        reset_res = c.post("/api/sessions/reset", json={"kind": "course", "workspace": "practice-a"})
        assert reset_res.status_code == 200, reset_res.text
        assert reset_res.json() == {"scope": "course:mini-agent:1.0.0:practice-a", "sessionEpoch": 1}

        after_reset = c.get("/api/history?workspace=practice-a&step=messages").json()
        assert after_reset["turns"] == []
        assert after_reset["last"] is None
        assert after_reset["progress"] == "completed"
        assert after_reset["sessionEpoch"] == 1

        # Node and graph histories are untouched!
        assert [t["runId"] for t in c.get("/api/history?kind=node&packId=agent-development&nodeId=tools").json()["turns"]] == [node_run["runId"]]
        assert [t["runId"] for t in c.get("/api/history?kind=graph&packId=agent-development").json()["turns"]] == [graph_run["runId"]]

        # New run after reset belongs to epoch 1.
        r3, _ = outcome(c, start(c, step="messages", question="重置后的第一问"))
        assert r3["sessionEpoch"] == 1
        reloaded = c.get("/api/history?workspace=practice-a&step=messages").json()
        assert [t["runId"] for t in reloaded["turns"]] == [r3["runId"]]

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (15,)
        assert db.execute("SELECT epoch FROM tutor_sessions WHERE scope=?", ("course:mini-agent:1.0.0:practice-a",)).fetchone() == (1,)
        assert db.execute("SELECT markdown FROM knowledge_notes WHERE pack_id='agent-development' AND node_id='tools'").fetchone() == ("## 已有笔记",)


def test_interrupted_row(tmp_path):
    from backend.app.course import Course
    from backend.app.runs import Run, Start
    from backend.app.storage import History

    run = Run(Start(key=uuid.uuid4(), selection="P4_RESTART_PRIVATE_TEXT"), "fixture", Course())
    store = History(tmp_path)
    store.create(run, "fixture")
    store.db.close()
    for _ in range(2):
        store = History(tmp_path)
        assert store.get(run.id)["reason"] == "service_interrupted"
        store.db.close()
    raw = (tmp_path / "runs.jsonl").read_text(encoding="utf-8")
    assert "P4_RESTART_PRIVATE_TEXT" not in raw
    entries = [json.loads(line) for line in raw.splitlines()]
    assert len(entries) == 1 and entries[0]["runId"] == run.id
    assert entries[0]["reason"] == "service_interrupted" and entries[0]["selectionBytes"] is None


def test_storage_refuses_start(client):
    client.portal.call(
        lambda: app.state.manager.history.db.execute("PRAGMA query_only=on").close()
    )
    assert client.post("/api/runs", json={"key": str(uuid.uuid4())}).status_code == 503
    assert app.state.manager.active is None


def test_p13b_silent_session_cleanup_and_clear_all_preserves_learning_data(tmp_path, monkeypatch):
    import os
    import time

    from backend.app.storage import pi_session_dir_name

    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    def pair(c):
        c.headers.update({"Origin": BASE})
        c.headers["X-CSRF-Token"] = c.post(
            "/api/pair", json={"code": app.state.auth.code}
        ).json()["csrf"]

    sessions_root = profile / "worker" / "sessions"
    active_scope = "course:mini-agent:1.0.0:practice-a"
    orphan_course_scope = "course:deleted-course:1.0.0:practice-a"
    orphan_zone_scope = "graph:deleted-zone"

    with TestClient(app, base_url=BASE) as c:
        pair(c)
        # Create progress, knowledge note, custom zone, tutor preference, and tutor chat turns.
        assert c.post(
            "/api/progress",
            json={"workspace": "practice-a", "step": "messages", "packVersion": "1.0.0"},
        ).status_code == 200
        assert c.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "target": "personal", "revision": c.get("/api/knowledge/nodes/agent-development/tools").json()["personal"]["revision"],
                "markdown": "## 我的笔记\n\n保留不可删除", "resources": [],
            },
        ).status_code == 200
        zone_resp = c.post("/api/zones", json={"title": "保留测试专区", "summary": "验证清空缓存不删专区"})
        assert zone_resp.status_code == 200, zone_resp.text
        zone_id = zone_resp.json()["packId"]
        assert c.post(
            "/api/settings/tutor",
            json={"modelId": "glm-5.3-flashx", "skillEnabled": False},
        ).status_code == 200

        # Run 1 turn in epoch 0, then reset to epoch 1 & run 1 turn in epoch 1.
        r0, _ = outcome(c, start(c, step="messages", question="第 0 轮对话"))
        assert r0["sessionEpoch"] == 0
        assert c.post("/api/sessions/reset", json={"kind": "course", "workspace": "practice-a"}).status_code == 200
        r1, _ = outcome(c, start(c, step="messages", question="第 1 轮对话"))
        assert r1["sessionEpoch"] == 1
        graph_run, _ = outcome(
            c,
            start(c, question="图谱自由提问", graph={"packId": zone_id}),
        )
        assert graph_run["scope"] == f"graph:{zone_id}"

    # Seed Pi session folders on disk:
    # 1. active epoch 1 (must survive cleanup)
    # 2. archived epoch 0 older than 31 days (must be silently cleaned on startup)
    # 3. orphan deleted-course dir & orphan deleted-zone dir (must be silently cleaned on startup)
    sessions_root.mkdir(parents=True, exist_ok=True)
    active_dir = sessions_root / pi_session_dir_name(active_scope, 1)
    active_dir.mkdir(parents=True, exist_ok=True)
    (active_dir / "active.jsonl").write_text("{}\n", encoding="utf-8")

    old_epoch_dir = sessions_root / pi_session_dir_name(active_scope, 0)
    old_epoch_dir.mkdir(parents=True, exist_ok=True)
    old_file = old_epoch_dir / "old.jsonl"
    old_file.write_text("{}\n", encoding="utf-8")
    stale_ts = time.time() - 35 * 86400
    os.utime(old_file, (stale_ts, stale_ts))
    os.utime(old_epoch_dir, (stale_ts, stale_ts))

    orphan_course_dir = sessions_root / pi_session_dir_name(orphan_course_scope, 0)
    orphan_course_dir.mkdir(parents=True, exist_ok=True)
    (orphan_course_dir / "scope.json").write_text(
        json.dumps({"scope": orphan_course_scope, "epoch": 0}), encoding="utf-8"
    )

    orphan_zone_dir = sessions_root / pi_session_dir_name(orphan_zone_scope, 0)
    orphan_zone_dir.mkdir(parents=True, exist_ok=True)
    (orphan_zone_dir / "scope.json").write_text(
        json.dumps({"scope": orphan_zone_scope, "epoch": 0}), encoding="utf-8"
    )

    zone_session_dir = sessions_root / pi_session_dir_name(f"graph:{zone_id}", 0)
    zone_session_dir.mkdir(parents=True, exist_ok=True)
    (zone_session_dir / "scope.json").write_text(
        json.dumps({"scope": f"graph:{zone_id}", "epoch": 0}), encoding="utf-8"
    )

    # Restart app: Manager.__init__ silently cleans orphan dirs & >30d archived old epoch while keeping active dirs.
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert active_dir.is_dir()
        assert zone_session_dir.is_dir()
        assert not old_epoch_dir.exists()
        assert not orphan_course_dir.exists()
        assert not orphan_zone_dir.exists()

        # Deleting a custom zone silently cleans its Pi session directory too.
        zone_to_delete = c.post("/api/zones", json={"title": "临时待删专区", "summary": "测试删专区清会话"}).json()
        temp_zone_id = zone_to_delete["packId"]
        temp_zone_dir = sessions_root / pi_session_dir_name(f"graph:{temp_zone_id}", 0)
        temp_zone_dir.mkdir(parents=True, exist_ok=True)
        (temp_zone_dir / "scope.json").write_text(
            json.dumps({"scope": f"graph:{temp_zone_id}", "epoch": 0}), encoding="utf-8"
        )
        assert c.post(f"/api/zones/{temp_zone_id}/remove", json={"revision": 1}).status_code == 200
        assert not temp_zone_dir.exists()

        # POST /api/sessions/clear: CSRF rejected -> 403.
        assert c.post("/api/sessions/clear", headers={"X-CSRF-Token": "wrong"}).status_code == 403

        # POST /api/sessions/clear while a run is active -> 409.
        manager = app.state.manager
        manager.active = "busy-run"
        try:
            assert c.post("/api/sessions/clear").status_code == 409
        finally:
            manager.active = None

        # Valid clear removes all Pi session dirs & resets chat history while preserving progress, notes, zones, prefs.
        cleared = c.post("/api/sessions/clear")
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["cleared"] is True
        assert cleared.json()["removedDirs"] >= 2
        assert not active_dir.exists()
        assert not zone_session_dir.exists()

        hist = c.get("/api/history?workspace=practice-a&step=messages").json()
        assert hist["turns"] == []
        assert hist["last"] is None
        assert hist["sessionEpoch"] == 0
        assert hist["progress"] == "completed"

        graph_hist = c.get(f"/api/history?kind=graph&packId={zone_id}").json()
        assert graph_hist["turns"] == []

        note = c.get("/api/knowledge/nodes/agent-development/tools").json()
        assert "保留不可删除" in note["personal"]["markdown"]
        zones = c.get("/api/zones").json()
        assert any(z["id"] == zone_id for z in zones)
        settings = c.get("/api/settings/tutor").json()
        assert settings["preferences"]["modelId"] == "glm-5.3-flashx"
        assert settings["preferences"]["skillEnabled"] is False


def test_p15b_sqlite_wal_sequential_migration_indexes_and_prune(tmp_path):
    from backend.app.storage import CURRENT_DB_VERSION, History

    assert CURRENT_DB_VERSION == 15

    # 1. Legacy v0, v10, v11, v12 databases migrate cleanly to v15 with WAL mode, indexes & node_mastery.
    for seed_version in (0, 10, 11, 12):
        subdir = tmp_path / f"v{seed_version}"
        subdir.mkdir()
        if seed_version > 0:
            with sqlite3.connect(subdir / "learning.db") as db:
                if seed_version == 12:
                    db.executescript(
                        """
                        CREATE TABLE runs (
                            id TEXT PRIMARY KEY, request_key TEXT UNIQUE NOT NULL, signature TEXT NOT NULL,
                            workspace TEXT NOT NULL, step TEXT NOT NULL, view TEXT NOT NULL
                        );
                        CREATE INDEX idx_runs_scope_epoch
                            ON runs(json_extract(view, '$.scope'), COALESCE(json_extract(view, '$.sessionEpoch'), 0));
                        CREATE INDEX idx_runs_workspace_step ON runs(workspace, step);
                        """
                    )
                db.execute(f"PRAGMA user_version = {seed_version}")
        store = History(subdir)
        try:
            assert store.db.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
            assert store.db.execute("PRAGMA busy_timeout").fetchone()[0] == 5000
            assert store.db.execute("PRAGMA user_version").fetchone() == (15,)
            assert store.db.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='node_mastery'"
            ).fetchone() == ("node_mastery",)

            # Verify EXPLAIN QUERY PLAN uses idx_runs_scope_epoch & idx_runs_workspace_step.
            plan_scope = " ".join(
                str(row)
                for row in store.db.execute(
                    "EXPLAIN QUERY PLAN SELECT view FROM runs "
                    "WHERE json_extract(view, '$.scope') = ? "
                    "AND COALESCE(json_extract(view, '$.sessionEpoch'), 0) = ?",
                    ("course:mini-agent:1.0.0:practice-a", 1),
                ).fetchall()
            )
            assert "idx_runs_scope_epoch" in plan_scope, plan_scope

            plan_ws = " ".join(
                str(row)
                for row in store.db.execute(
                    "EXPLAIN QUERY PLAN SELECT view FROM runs WHERE workspace = ? AND step = ?",
                    ("practice-a", "tools"),
                ).fetchall()
            )
            assert "idx_runs_workspace_step" in plan_ws, plan_ws
        finally:
            store.db.close()

    # 2. Future version v16 and negative version are rejected cleanly.
    future_dir = tmp_path / "v16"
    future_dir.mkdir()
    with sqlite3.connect(future_dir / "learning.db") as db:
        db.execute("PRAGMA user_version = 16")
    with pytest.raises(RuntimeError, match="不支持的数据库版本"):
        History(future_dir)

    # 3. prune_old_runs trims excess terminal rows while keeping newest max_total globally,
    #    newest keep_per_scope per scope, non-terminal runs, and file_changes-referenced rows.
    prune_dir = tmp_path / "prune"
    store = History(prune_dir)
    try:
        with store.db:
            # Insert 5 old terminal runs for scope B (older than all scope A runs).
            for i in range(5):
                rid = f"scope-b-{i}"
                view = {
                    "runId": rid,
                    "scope": "course:beta:1.0.0:practice-a",
                    "sessionEpoch": 0,
                    "status": "completed",
                    "seq": 1,
                }
                store.db.execute(
                    "INSERT INTO runs VALUES(?,?,?,?,?,?)",
                    (rid, f"k-{rid}", "sig", "practice-a", "tools", json.dumps(view)),
                )
            # Insert 1 old run referenced in file_changes (must be preserved even if old!).
            audit_rid = "audit-linked-run"
            store.db.execute(
                "INSERT INTO file_changes VALUES(?,?,?,?,?,NULL,'applied')",
                (audit_rid, "practice-a", "assist", "a", "b"),
            )
            store.db.execute(
                "INSERT INTO runs VALUES(?,?,?,?,?,?)",
                (
                    audit_rid,
                    f"k-{audit_rid}",
                    "sig",
                    "practice-a",
                    "tools",
                    json.dumps(
                        {
                            "runId": audit_rid,
                            "scope": "course:alpha:1.0.0:practice-a",
                            "sessionEpoch": 0,
                            "status": "completed",
                            "seq": 1,
                        }
                    ),
                ),
            )
            # Insert 1 old running (non-terminal) run (must never be pruned!).
            running_rid = "still-running-run"
            store.db.execute(
                "INSERT INTO runs VALUES(?,?,?,?,?,?)",
                (
                    running_rid,
                    f"k-{running_rid}",
                    "sig",
                    "practice-a",
                    "tools",
                    json.dumps(
                        {
                            "runId": running_rid,
                            "scope": "course:alpha:1.0.0:practice-a",
                            "sessionEpoch": 0,
                            "status": "running",
                            "seq": 1,
                        }
                    ),
                ),
            )
            # Insert 12 newer terminal runs for scope A.
            for i in range(12):
                rid = f"scope-a-{i}"
                view = {
                    "runId": rid,
                    "scope": "course:alpha:1.0.0:practice-a",
                    "sessionEpoch": 0,
                    "status": "completed",
                    "seq": 1,
                }
                store.db.execute(
                    "INSERT INTO runs VALUES(?,?,?,?,?,?)",
                    (rid, f"k-{rid}", "sig", "practice-a", "tools", json.dumps(view)),
                )

        deleted = store.prune_old_runs(max_total=10, keep_per_scope=3)
        remaining = {row[0] for row in store.db.execute("SELECT id FROM runs").fetchall()}
        # Scope A: newest 10 survive (global_rank <= 10), oldest 2 deleted.
        # Scope B: newest 3 survive (scope_rank <= 3), oldest 2 deleted.
        # Audit-linked & running rows survive despite global_rank > 10 & scope_rank > 3.
        assert deleted == 4
        assert audit_rid in remaining
        assert running_rid in remaining
        assert {"scope-b-2", "scope-b-3", "scope-b-4"}.issubset(remaining)
        assert "scope-b-0" not in remaining and "scope-b-1" not in remaining
        assert "scope-a-0" not in remaining and "scope-a-1" not in remaining
        assert {f"scope-a-{i}" for i in range(2, 12)}.issubset(remaining)
    finally:
        store.db.close()


def test_web_maintenance_backup_auth_snapshot_restore_and_cleanup(tmp_path, monkeypatch):
    import tempfile
    from contextlib import closing
    from pathlib import Path

    from test_workspaces import pair

    from backend.app import maintenance

    profile = tmp_path / "profile"
    stage_root = tmp_path / "stage-root"
    stage_root.mkdir()
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    created_dirs: list[Path] = []
    real_mkdtemp = tempfile.mkdtemp

    def tracking_mkdtemp(*args, **kwargs):
        if kwargs.get("prefix") == "devlearn-web-backup-":
            kwargs["dir"] = str(stage_root)
            created = real_mkdtemp(*args, **kwargs)
            created_dirs.append(Path(created))
            return created
        return real_mkdtemp(*args, **kwargs)

    monkeypatch.setattr("backend.app.main.tempfile.mkdtemp", tracking_mkdtemp)

    with TestClient(app, base_url=BASE) as c:
        # 1. Unpaired request rejected with 403.
        assert c.post("/api/maintenance/backup", headers={"Origin": BASE}).status_code == 403

        pair(c)
        # 2. Invalid CSRF or Origin rejected with 403.
        assert c.post("/api/maintenance/backup", headers={"X-CSRF-Token": "wrong"}).status_code == 403
        assert c.post("/api/maintenance/backup", headers={"Origin": "http://evil.test"}).status_code == 403

        # Seed real progress, personal note, and excluded credential marker.
        assert c.post(
            "/api/progress",
            json={"workspace": "practice-a", "step": "messages", "packVersion": "1.0.0"},
        ).status_code == 200
        assert c.post(
            "/api/knowledge/nodes/agent-development/loop/append",
            json={"markdown": "Web 备份测试笔记"},
        ).status_code == 200
        (profile / "provider-credentials.json").write_text("secret-must-not-appear", encoding="utf-8")

        # 3. Valid export returns standalone SQLite backup with security headers.
        resp = c.post("/api/maintenance/backup")
        assert resp.status_code == 200, resp.text
        assert resp.headers["content-type"] == "application/octet-stream"
        assert resp.headers.get("cache-control") == "no-store"
        disposition = resp.headers.get("content-disposition", "")
        assert "devlearn-backup-" in disposition and ".db" in disposition
        payload = resp.content
        assert payload.startswith(b"SQLite format 3\x00")
        assert b"secret-must-not-appear" not in payload

        # Temp staging is removed when the response completes.
        assert len(created_dirs) == 1
        assert not created_dirs[0].exists()
        assert list(stage_root.iterdir()) == []

        # 4. Snapshot failure cleans up temp dir immediately and returns 503.
        def boom(*_args, **_kwargs):
            raise OSError("disk full")

        with monkeypatch.context() as scoped:
            scoped.setattr(maintenance, "snapshot", boom)
            failed = c.post("/api/maintenance/backup")
            assert failed.status_code == 503
            assert "导出学习库备份失败" in failed.json()["detail"]
        assert len(created_dirs) == 2
        assert not created_dirs[1].exists()
        assert list(stage_root.iterdir()) == []

        # A pending copy leaves the event loop responsive, and cancellation keeps
        # the slot occupied until the copy is finished and its staging can be removed.
        import asyncio
        import threading

        from fastapi import Request

        from backend.app.main import export_personal_backup

        entered, resume = threading.Event(), threading.Event()
        snapshot = maintenance.snapshot

        def slow_copy(source, destination):
            entered.set()
            assert resume.wait(5)
            return snapshot(source, destination)

        async def wait_for_cleanup():
            async with asyncio.timeout(5):
                while created_dirs[2].exists():
                    await asyncio.sleep(0.01)

        with monkeypatch.context() as scoped:
            scoped.setattr(maintenance, "snapshot", slow_copy)
            task = c.portal.start_task_soon(export_personal_backup, Request({"type": "http", "app": app}))
            try:
                assert entered.wait(5)
                assert c.get("/api/health").status_code == 200
                assert c.post("/api/maintenance/backup").status_code == 409
                task.cancel()
                assert c.post("/api/maintenance/backup").status_code == 409
            finally:
                resume.set()
            c.portal.call(wait_for_cleanup)
        assert list(stage_root.iterdir()) == []
        assert c.post("/api/maintenance/backup").status_code == 200
        assert list(stage_root.iterdir()) == []

    # 5. Downloaded bytes pass maintenance.validate() and restore cleanly into an empty dir.
    downloaded = tmp_path / "downloaded-backup.db"
    downloaded.write_bytes(payload)
    with closing(sqlite3.connect(downloaded)) as db:
        assert maintenance.validate(db) == 15
    restored_dir = tmp_path / "restored-empty"
    restored_dir.mkdir()
    assert maintenance.snapshot(downloaded, restored_dir / "learning.db", restore=True) == 15
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(restored_dir))
    with TestClient(app, base_url=BASE) as restored_client:
        pair(restored_client)
        course_view = restored_client.get("/api/projects/mini-agent?workspace=practice-a").json()
        assert course_view["progress"]["messages"] == "completed"
        node_view = restored_client.get("/api/knowledge/nodes/agent-development/loop").json()
        assert "Web 备份测试笔记" in node_view["personal"]["markdown"]


def test_portable_find_node_and_preflight(tmp_path, monkeypatch):
    import shutil

    from backend import serve
    from backend.app.bridge import find_node

    # 1. Bundled runtime/node/node.exe takes precedence over system PATH (both missing and present).
    bundled = tmp_path / "runtime" / "node" / "node.exe"
    bundled.parent.mkdir(parents=True)
    bundled.write_bytes(b"stub-node")

    monkeypatch.setattr(shutil, "which", lambda _name: None)
    assert find_node(tmp_path) == str(bundled)

    monkeypatch.setattr(shutil, "which", lambda _name: "C:/fake/system/node.exe")
    assert find_node(tmp_path) == str(bundled)

    # 2. Fallback to shutil.which("node") when bundled node.exe is absent.
    bundled.unlink()
    assert find_node(tmp_path) == "C:/fake/system/node.exe"

    monkeypatch.setattr(shutil, "which", lambda _name: None)
    assert find_node(tmp_path) is None

    # 3. backend.serve.preflight succeeds with bundled node even when PATH has no node,
    #    and fails with clear Chinese hint when neither bundled nor system node exists.
    for rel in ("frontend/dist/index.html", "agent/dist/index.js"):
        asset = tmp_path / rel
        asset.parent.mkdir(parents=True, exist_ok=True)
        asset.write_bytes(b"fixture")

    with pytest.raises(SystemExit, match="Node.js"):
        serve.preflight(tmp_path)

    # Legacy monkeypatch style used by test_launcher.py (serve.which) must also work.
    with monkeypatch.context() as scoped:
        scoped.setattr(shutil, "which", lambda _name: "C:/fake/system/node.exe")
        scoped.setattr(serve, "which", lambda _name: None)
        with pytest.raises(SystemExit, match="runtime/node/node.exe"):
            serve.preflight(tmp_path)

    bundled.write_bytes(b"stub-node")
    serve.preflight(tmp_path)
    with monkeypatch.context() as scoped:
        scoped.setattr(serve, "which", lambda _name: None)
        serve.preflight(tmp_path)
