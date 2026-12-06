import json
import sqlite3
import uuid
import pytest
from fastapi.testclient import TestClient
from backend.app.main import app
from test_runs import client, outcome, start
from test_security import BASE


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
        assert db.execute("PRAGMA user_version").fetchone() == (11,)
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
            json={"markdown": "## 我的笔记\n\n保留不可删除", "resources": []},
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
        assert "保留不可删除" in note["markdown"]
        zones = c.get("/api/zones").json()
        assert any(z["id"] == zone_id for z in zones)
        settings = c.get("/api/settings/tutor").json()
        assert settings["preferences"]["modelId"] == "glm-5.3-flashx"
        assert settings["preferences"]["skillEnabled"] is False
