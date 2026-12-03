import json
import os
import uuid

import pytest
from fastapi.testclient import TestClient
from backend.app.main import app
from test_security import BASE


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as c:
        c.headers.update({"Origin": BASE})
        paired = c.post("/api/pair", json={"code": app.state.auth.code})
        c.headers.update({"X-CSRF-Token": paired.json()["csrf"]})
        yield c


def start(c, **fields):
    res = c.post("/api/runs", json={"key": str(uuid.uuid4()), **fields})
    assert res.status_code == 200, res.text
    return res.json()["runId"]


def outcome(c, rid):
    route = "/api/runs/" + rid
    stream = c.get(route + "/events")
    assert stream.status_code == 200
    events = [
        json.loads(l[6:]) for l in stream.text.splitlines() if l.startswith("data: ")
    ]
    assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
    assert sum(e["type"] in {"completed", "cancelled", "failed"} for e in events) == 1
    return c.get(route).json(), events


def test_simulated(client):
    rid = start(client)
    state, events = outcome(client, rid)
    assert state["status"] == "completed"
    assert state["metrics"]["usage"] is None
    assert sum(e["type"] == "delta" for e in events) == 3
    tail = client.get(
        "/api/runs/" + rid + "/events", headers={"Last-Event-ID": str(len(events) - 1)}
    )
    assert tail.text.count("event: update") == 1


def test_real_accepts_custom_question_and_enforces_bounds(client, monkeypatch):
    manager = app.state.manager
    sent = []

    async def intercept(kind, **fields):
        if kind == "start":
            sent.append(fields)
            manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

    monkeypatch.setattr(manager.worker, "send", intercept)
    custom_selection = "# custom user code\n" + ("x = 1\n" * 120)
    assert 512 < len(custom_selection) <= 2048
    rid = start(
        client,
        mode="real",
        question="为什么要把工具结果追加回消息列表？",
        selection=custom_selection,
    )
    state, _ = outcome(client, rid)
    assert state["status"] == "completed"
    assert len(sent) == 1
    assert sent[0]["question"] == "为什么要把工具结果追加回消息列表？"
    assert sent[0]["context"]["selection"] == custom_selection

    long_question = "请排查这段报错：" + ("x" * 1490)
    assert len(long_question) <= 1500
    rid2 = start(
        client,
        mode="real",
        question=long_question,
        teachingStyle="direct",
        codeContext="def execute_tool(name, argument):\n    raise NotImplementedError('练习 03')\n",
        codeContextPath="starter/loop.py",
        testSummary="本步测试未通过（通过 0/2）；首条失败用例「字数工具」",
    )
    state2, _ = outcome(client, rid2)
    assert state2["status"] == "completed"
    assert state2["question"] == long_question
    assert sent[1]["teachingStyle"] == "direct"
    assert "skillVersion" not in sent[1]
    assert sent[1]["codeContextPath"] == "starter/loop.py"
    assert "NotImplementedError" in sent[1]["codeContext"]
    assert "字数工具" in sent[1]["testSummary"]

    for fields in (
        {"selection": "x" * 2049},
        {"question": "q" * 1501},
        {"codeContext": "c" * 2049},
        {"codeContextPath": "../secret.py"},
        {"codeContextPath": "/etc/passwd"},
        {"testSummary": "t" * 1201},
        {"workspace": "../private"},
    ):
        assert (
            client.post(
                "/api/runs", json={"key": str(uuid.uuid4()), "mode": "real", **fields}
            ).status_code
            == 422
        )


@pytest.mark.skipif(
    os.getenv("DEVLEARN_TEST_REAL") != "1", reason="explicit live provider check"
)
def test_real(client):
    course = client.get("/api/projects/mini-agent?workspace=practice-a").json()
    rid = start(
        client,
        mode="real",
        question=course["question"],
        selection="tool = TOOLS.get(name)",
    )
    state, events = outcome(client, rid)
    print(
        json.dumps(
            {k: state[k] for k in ("runId", "status", "reason", "metrics", "piSession")}
        )
    )
    print("delta count", sum(e["type"] == "delta" for e in events))
    assert state["status"] == "completed" and state["text"]
