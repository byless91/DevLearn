import os
import time
import uuid

import pytest
from test_runs import client, outcome, start  # noqa: F401

from backend.app.main import app


def pending(c, rid, timeout=25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        state = c.get("/api/runs/" + rid).json()
        if state["pending"]:
            return state["pending"]
        assert state["status"] not in {"failed", "completed", "cancelled"}, state[
            "reason"
        ]
        time.sleep(0.04)
    raise AssertionError("未收到工具授权")


@pytest.mark.parametrize("allow", [True, False])
def test_decision(client, allow):
    rid = start(client, exercise=True)
    token = pending(client, rid)
    path = "/api/runs/" + rid + "/approval"
    assert (
        client.post(path, json={"allow": True, "callId": str(uuid.uuid4())}).status_code
        == 409
    )
    assert client.post(path, json={"allow": allow, "callId": token}).status_code == 200
    assert client.post(path, json={"allow": True, "callId": token}).status_code == 409
    state, events = outcome(client, rid)
    assert state["status"] == "completed"
    assert sum(e["type"] == ("approved" if allow else "rejected") for e in events) == 1
    feedback = app.state.manager.course.steps["tools"].feedback
    assert (feedback in state["text"]) == allow


def test_cancel_and_crash(client):
    fields = {"key": str(uuid.uuid4()), "exercise": True}
    rid = client.post("/api/runs", json=fields).json()["runId"]
    assert client.post("/api/runs", json=fields).json()["runId"] == rid
    token = pending(client, rid)
    assert client.post("/api/runs", json={"key": str(uuid.uuid4())}).status_code == 409
    assert client.post("/api/runs/" + rid + "/cancel", json={}).status_code == 200
    assert (
        client.post(
            "/api/runs/" + rid + "/approval", json={"callId": token, "allow": True}
        ).status_code
        == 409
    )
    assert outcome(client, rid)[0]["status"] == "cancelled"
    rid = start(client, exercise=True)
    pending(client, rid)
    p = app.state.manager.worker.process
    client.portal.call(p.kill)
    assert outcome(client, rid)[0]["reason"] == "worker_exited"
    assert outcome(client, start(client))[0]["status"] == "completed"
    assert p.returncode is not None


@pytest.mark.skipif(
    os.getenv("DEVLEARN_TEST_REAL") != "1", reason="explicit live tool test"
)
def test_native_sdk_tool(client):
    rid = start(client, mode="real", exercise=True)
    token = pending(client, rid, timeout=156)
    assert (
        client.post(
            "/api/runs/" + rid + "/approval", json={"allow": True, "callId": token}
        ).status_code
        == 200
    )
    state, events = outcome(client, rid)
    assert state["status"] == "completed"
    assert any(
        e["type"] == "tool" and e["payload"]["name"] == "exercise_feedback"
        for e in events
    )
    print("tool run", rid, state["metrics"])


def test_deadline_is_failure_and_releases_worker(client):
    rid = start(client, exercise=True)
    pending(client, rid)

    async def expire():
        await app.state.manager.stop_slow(rid, timed_out=True)

    client.portal.call(expire)
    state, _ = outcome(client, rid)
    assert (state["status"], state["reason"]) == ("failed", "model_timeout")
    assert outcome(client, start(client))[0]["status"] == "completed"
