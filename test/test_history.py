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
