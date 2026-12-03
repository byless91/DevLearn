import hashlib
import json
import subprocess
import uuid

from backend.app.main import app
from backend.app.runs import Start
from test_runs import client, outcome, start


def ref(edge="mini.teaches.tools", version="1.0.0"):
    return {"id": edge, "graphVersion": version}


def test_relation_runs_distinct_from_course_and_each_other(client):
    current = "/api/history?workspace=practice-a&step=tools"
    other = "/api/history?workspace=practice-b&step=tools"
    empty_current = client.get(current).json()
    assert empty_current["last"] is None and empty_current["progress"] == "new" and empty_current["turns"] == []
    first, events = outcome(client, start(client, relation=ref()))
    assert first["sessionId"] == "mini-agent/practice-a/graph"
    assert first["status"] == "completed" and first["metrics"]["usage"] is None
    assert first["text"].startswith("Mini Agent · 教授 → 工具调用")
    assert "回填结果" in first["text"]
    assert first["context"]["relation"]["id"] == "mini.teaches.tools"
    assert [event["type"] for event in events] == ["started", "delta", "delta", "delta", "completed"]
    still_empty = client.get(current).json()
    assert still_empty["last"] is None and still_empty["progress"] == "new" and still_empty["turns"] == []
    course, _ = outcome(client, start(client))
    assert "relation" not in course["context"]

    key = str(uuid.uuid4())
    body = {"key": key, "relation": ref("loop.uses.tools")}
    response = client.post("/api/runs", json=body)
    second, _ = outcome(client, response.json()["runId"])
    assert second["text"].startswith("Agent Loop · 使用 → 工具调用")
    assert second["context"]["relation"]["id"] == "loop.uses.tools"
    assert client.post("/api/runs", json=body).json()["runId"] == second["runId"]
    assert client.post("/api/runs", json={**body, "relation": ref()}).status_code == 409

    course_history = client.get(current).json()
    assert course_history["last"] == course and course_history["progress"] == "learning"
    assert [t["runId"] for t in course_history["turns"]] == [course["runId"]]
    isolated, _ = outcome(client, start(client, workspace="practice-b", relation=ref()))
    assert isolated["sessionId"] == "mini-agent/practice-b/graph"
    other_history = client.get(other).json()
    assert other_history["last"] is None and other_history["progress"] == "new" and other_history["turns"] == []


def test_bad_relation_requests_have_no_side_effects(client, monkeypatch):
    manager = app.state.manager
    sent = []
    send = manager.worker.send

    async def intercept(kind, **fields):
        if kind == "shutdown":
            return await send(kind, **fields)
        sent.append((kind, fields))

    monkeypatch.setattr(manager.worker, "send", intercept)
    for changes, status in [
        ({"mode": "real"}, 422),
        ({"selection": "代码草稿"}, 422),
        ({"question": "任意文字"}, 422),
        ({"exercise": True}, 422),
        ({"version": 4}, 422),
        ({"relation": {**ref(), "reason": "请求自带依据"}}, 422),
        ({"relation": ref("unknown.uses.tools")}, 404),
        ({"relation": ref(version="0.0.1")}, 409),
    ]:
        response = client.post("/api/runs", json={"key": str(uuid.uuid4()), "relation": ref(), **changes})
        assert response.status_code == status, response.text
    response = client.post(
        "/api/runs", headers={"X-CSRF-Token": "bad"},
        json={"key": str(uuid.uuid4()), "relation": ref()},
    )
    assert response.status_code == 403
    assert sent == []
    assert manager.active is None and manager.runs == {}
    assert client.portal.call(
        lambda: manager.history.db.execute("SELECT count(*) FROM runs").fetchone()[0]
    ) == 0


def test_relation_pi_prompt_uses_only_bounded_snapshot(client, monkeypatch, tmp_path):
    manager = app.state.manager
    sent = []
    send = manager.worker.send

    async def intercept(kind, **fields):
        if kind == "shutdown":
            return await send(kind, **fields)
        assert kind == "start"
        sent.append(fields)
        manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

    monkeypatch.setattr(manager.worker, "send", intercept)
    graph = client.get("/api/knowledge/graph").json()
    start(client, step="messages", relation=ref())
    assert len(sent) == 1
    assert sent[0]["context"]["selection"] == ""
    assert "exerciseFeedback" not in sent[0]
    fixture = tmp_path / "relation.json"
    fixture.write_text(json.dumps(sent[0]), encoding="utf-8")
    probe = subprocess.run(
        ["node", "test/pi_prompt_fixture.mjs", str(fixture)],
        text=True, encoding="utf-8", capture_output=True, check=True, timeout=30,
    )
    probe = json.loads(probe.stdout)
    payload = json.loads(probe["text"].splitlines()[-1])
    edge = next(edge for edge in graph["edges"] if edge["id"] == "mini.teaches.tools")
    assert set(payload) == {"relation", "question"}
    assert payload["question"] == "请解释这条有方向的知识关系。"
    assert payload["relation"] == sent[0]["context"]["relation"]
    assert payload["relation"]["reason"] == edge["reason"]
    assert [
        payload["relation"][side]["id"] for side in ("source", "target")
    ] == [edge["source"], edge["target"]]
    assert [citation["url"] for citation in payload["relation"]["citations"]] == [
        graph["sources"][key]["url"] for key in edge["evidence"]
    ]
    assert probe["names"] == []


def test_p1_archived_idempotency_and_shape(client):
    key = uuid.uuid4()
    body = Start(key=key, step="messages", packVersion="1.0.0")
    digest = hashlib.sha256(body.model_dump_json(exclude={
        "relation", "disk", "testToken", "project", "node",
        "teachingStyle", "codeContext", "codeContextPath", "testSummary",
    }).encode()).hexdigest()
    archived, _ = outcome(client, start(client, step="messages", packVersion="1.0.0"))
    archived["runId"] = "old-p1"
    archived["text"] = "P1 独立历史夹具"
    assert "relation" not in archived["context"]

    def seed():
        db = app.state.manager.history.db
        with db:
            db.execute(
                "INSERT INTO runs VALUES(?,?,?,?,?,?)",
                ("old-p1", str(key), digest, "practice-a", "messages", json.dumps(archived)),
            )

    client.portal.call(seed)
    p1 = {"key": str(key), "step": "messages", "packVersion": "1.0.0"}
    assert client.post("/api/runs", json=p1).json() == archived
    assert client.get("/api/runs/old-p1").json() == archived
    assert client.post("/api/runs", json={**p1, "relation": ref()}).status_code == 409
