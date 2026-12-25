import hashlib
import json
import subprocess
import uuid

from test_runs import client, outcome, start  # noqa: F401

from backend.app.main import app
from backend.app.runs import Start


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
        ({"selection": "代码草稿"}, 422),
        ({"question": "任意文字"}, 422),
        ({"exercise": True}, 422),
        ({"version": 4}, 422),
        ({"graph": {"packId": "agent-development"}}, 422),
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


def test_p13b_graph_free_qa_and_real_mode_with_zero_tools(client, monkeypatch):
    manager = app.state.manager
    sent = []
    send = manager.worker.send

    async def intercept(kind, **fields):
        if kind == "shutdown":
            return await send(kind, **fields)
        if kind == "start" and fields["mode"] == "real":
            sent.append(fields)
            manager.receive({
                "runId": fields["runId"],
                "type": "compaction",
                "payload": {"stage": "start", "compacted": False, "reason": "threshold"},
            })
            manager.receive({
                "runId": fields["runId"],
                "type": "delta",
                "payload": {"text": "图谱真实模型回复：Agent Loop 驱动工具调用。"},
            })
            manager.receive({
                "runId": fields["runId"],
                "type": "compaction",
                "payload": {"stage": "end", "compacted": True, "reason": "threshold"},
            })
            manager.receive({
                "runId": fields["runId"],
                "type": "usage",
                "payload": {
                    "usage": {"input": 200, "output": 50, "cacheRead": 0, "cacheWrite": 0},
                    "cost": None,
                    "usageSource": "pi",
                    "contextUsage": {"tokens": 6400, "contextWindow": 32768, "percent": 19.5},
                },
            })
            manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})
            return
        return await send(kind, **fields)

    monkeypatch.setattr(manager.worker, "send", intercept)

    # Validation rejections on graph free Q&A.
    for bad_body, code in [
        ({"graph": {"packId": "agent-development"}}, 422),  # missing question
        ({"graph": {"packId": "agent-development", "extraField": "no"}, "question": "hi"}, 422),
        ({"graph": {"packId": "agent-development", "nodeId": "missing-node"}, "question": "hi"}, 404),
        ({"graph": {"packId": "agent-development"}, "question": "hi", "exercise": True}, 422),
        ({"graph": {"packId": "agent-development"}, "question": "hi", "selection": "code"}, 422),
    ]:
        res = client.post("/api/runs", json={"key": str(uuid.uuid4()), **bad_body})
        assert res.status_code == code, res.text

    # Simulated graph free Q&A with selected node cites node & direct neighbors.
    sim_id = start(
        client,
        mode="simulated",
        question="工具调用和 Agent Loop 什么关系？",
        teachingStyle="guided",
        graph={"packId": "agent-development", "nodeId": "tools"},
    )
    sim_state, _ = outcome(client, sim_id)
    assert sim_state["status"] == "completed"
    assert sim_state["scope"] == "graph:agent-development"
    assert sim_state["context"]["graph"]["nodeId"] == "tools"
    assert "工具调用" in sim_state["text"]

    # Real mode on graph free Q&A + compaction & contextUsage persistence.
    real_id = start(
        client,
        mode="real",
        question="为什么需要区分工具请求和最终文本？",
        teachingStyle="direct",
        graph={"packId": "agent-development", "nodeId": "tools"},
    )
    real_state, real_events = outcome(client, real_id)
    assert real_state["status"] == "completed"
    assert real_state["scope"] == "graph:agent-development"
    assert real_state["compacted"] is True
    assert real_state["contextUsage"] == {"tokens": 6400, "contextWindow": 32768, "percent": 19.5}
    assert any(e["type"] == "compaction" and e["payload"]["compacted"] is True for e in real_events)
    assert sent[0]["readOnlyCourse"] is True
    assert sent[0]["graphContext"]["node"]["id"] == "tools"
    assert len(sent[0]["graphContext"]["neighbors"]) > 0
    assert sent[0]["sessionScope"] == "graph:agent-development"

    # Real mode on relation explanation is also allowed.
    rel_real_id = start(client, mode="real", relation=ref("loop.uses.tools"))
    rel_real_state, _ = outcome(client, rel_real_id)
    assert rel_real_state["status"] == "completed"
    assert sent[1]["context"]["relation"]["id"] == "loop.uses.tools"
    assert sent[1]["readOnlyCourse"] is True

    # Reload graph history restores all 3 turns under graph:agent-development and leaves course history untouched.
    graph_hist = client.get("/api/history?kind=graph&packId=agent-development").json()
    assert graph_hist["scope"] == "graph:agent-development"
    assert [t["runId"] for t in graph_hist["turns"]] == [sim_id, real_id, rel_real_id]
    assert graph_hist["turns"][1]["contextUsage"] == {"tokens": 6400, "contextWindow": 32768, "percent": 19.5}
    assert graph_hist["turns"][1]["compacted"] is True
    course_hist = client.get("/api/history?workspace=practice-a&step=tools").json()
    assert course_hist["turns"] == [] and course_hist["progress"] == "new"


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
        "relation", "disk", "testToken", "project", "node", "graph",
        "teachingStyle", "includeLessonContext", "usePersonalKnowledge", "references",
        "includeFullProjectDigest", "codeContext", "codeContextPath", "testSummary",
        "coachAction", "selfCheckQuestionRunId", "projectDigestVersion", "practiceState",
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
