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


def test_real_restricts_payload(client):
    for fields in (
        {"selection": "personal code"},
        {"question": "external text"},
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
