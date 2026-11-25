import json
import uuid

from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.tutor_settings import docode_key
from test_runs import outcome
from test_security import BASE
from test_workspaces import pair

CONFIG = "/api/settings/tutor"
FLASH = "deepseek-v4.1-flash"
GLM = "glm-5.3-flashx"


def test_model_and_skill_preferences_stay_local(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    fake = "P4_SECRET_SERVER_FIXTURE"
    monkeypatch.setenv("DOCODE_API_KEY", fake)
    with TestClient(app, base_url=BASE) as client:
        assert client.get(CONFIG).status_code == 403
        pair(client)
        loaded = client.get(CONFIG).json()
        assert loaded["credentialConfigured"]
        assert loaded["preferences"] == {"modelId": FLASH, "skillEnabled": False}
        assert [item["id"] for item in loaded["models"]] == [FLASH, GLM]
        assert {item["gateway"] for item in loaded["models"]} == {"untested"}
        assert fake not in json.dumps(loaded)
        assert client.post(CONFIG, json={"modelId": "other"}).status_code == 422
        assert client.post(CONFIG, json={"baseUrl": "https://example.invalid"}).status_code == 422
        assert client.post(CONFIG, json={"modelId": GLM}, headers={"X-CSRF-Token": "wrong"}).status_code == 403
        saved = client.post(CONFIG, json={"modelId": GLM, "skillEnabled": True})
        assert saved.status_code == 200 and fake not in saved.text
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.get(CONFIG).json()["preferences"] == {"modelId": GLM, "skillEnabled": True}
        report = client.post("/api/runs", json={"key": str(uuid.uuid4()), "selection": "P4_PRIVATE_MARKER"})
        state, events = outcome(client, report.json()["runId"])
        assert fake not in json.dumps([state, events])
        assert "可观察结果" in state["text"]
        assert state["execution"]["skillVersion"] == "1.0.0" and state["execution"]["model"] is None
        client.post(CONFIG, json={"modelId": GLM, "skillEnabled": False})
        report = client.post("/api/runs", json={"key": str(uuid.uuid4())})
        state, _ = outcome(client, report.json()["runId"])
        assert "先验证一个可观察结果" not in state["text"]
        log = (tmp_path / "profile/runs.jsonl").read_text(encoding="utf-8")
        assert all(marker not in log for marker in (fake, "P4_PRIVATE_MARKER"))
        assert all(json.loads(line)["cost"] is None for line in log.splitlines())


def test_credential_uses_exact_endpoint_and_literal_only(tmp_path, monkeypatch):
    from pathlib import Path
    monkeypatch.delenv("DOCODE_API_KEY", raising=False)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    directory = tmp_path / ".pi" / "agent"
    directory.mkdir(parents=True)
    path = directory / "models.json"
    assert docode_key() is None
    cases = [
        ("https://example.invalid", "fixture", None),
        ("https://docode.cc/v1", "!must-not-run", None),
        ("https://docode.cc/v1", "$MUST_NOT_RESOLVE", None),
        ("https://docode.cc/v1", "fixture-literal", "fixture-literal"),
    ]
    for url, key, expected in cases:
        path.write_text(json.dumps({"providers": {"do-code": {"baseUrl": url, "apiKey": key}}}))
        assert docode_key() == expected


def test_inflight_model_freeze_and_metrics_recovery(tmp_path, monkeypatch):
    data = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(data))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        manager = app.state.manager
        original = manager.worker.send
        starts = []

        async def substitute(kind, **fields):
            if kind == "start":
                starts.append(fields)
                return
            return await original(kind, **fields)

        monkeypatch.setattr(manager.worker, "send", substitute)

        def event(kind, **payload):
            rid = starts[-1]["runId"]
            client.portal.call(lambda: manager.receive({"runId": rid, "type": kind, "payload": payload}))

        def start():
            response = client.post("/api/runs", json={"key": str(uuid.uuid4()), "mode": "real"})
            assert response.status_code == 200, response.text
            return response.json()["runId"]

        client.post(CONFIG, json={"modelId": FLASH, "skillEnabled": True})
        first = start()
        client.post(CONFIG, json={"modelId": GLM, "skillEnabled": False})
        assert starts[0]["modelId"] == FLASH and starts[0]["skillVersion"] == "1.0.0"
        event("session", piSession="offline-fixture", model=FLASH)
        event("usage", usage={"input": 5, "output": 2, "cacheRead": 1, "cacheWrite": 0}, cost=None, usageSource="pi")
        event("failed", reason="provider_auth")
        event("completed")
        first_state, _ = outcome(client, first)
        assert first_state["reason"] == "provider_auth" and first_state["metrics"]["usageSource"] == "pi"
        assert first_state["execution"]["model"] == FLASH

        second = start()
        assert starts[1]["modelId"] == GLM and "skillVersion" not in starts[1]
        async def timeout():
            await manager.stop_slow(second, timed_out=True)
        client.portal.call(timeout)
        second_state, _ = outcome(client, second)
        assert second_state["reason"] == "model_timeout"
        assert second_state["execution"]["model"] is None

        recovered = start()
        event("session", piSession="offline-fixture", model=GLM)
        event("delta", text="P4 simulated fixture reply")
        event("completed")
        recovered_state, _ = outcome(client, recovered)
        assert recovered_state["execution"]["model"] == GLM and recovered_state["metrics"]["usage"] is None
        records = [json.loads(line) for line in (data / "runs.jsonl").read_text().splitlines()]
        assert [item["runId"] for item in records] == [first, second, recovered]
        assert [item["requestedModel"] for item in records] == [FLASH, GLM, GLM]
        assert all("P4 simulated fixture reply" not in str(item) for item in records)


def test_log_rotation_and_failed_append_do_not_hide_success(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        log = tmp_path / "runs.jsonl"
        log.write_bytes(b" " * 1_048_576)
        response = client.post("/api/runs", json={"key": str(uuid.uuid4())})
        state, _ = outcome(client, response.json()["runId"])
        assert state["status"] == "completed"
        assert (tmp_path / "runs.previous.jsonl").stat().st_size == 1_048_576
        log.unlink()
        log.mkdir()
        response = client.post("/api/runs", json={"key": str(uuid.uuid4())})
        state, _ = outcome(client, response.json()["runId"])
        assert state["status"] == "completed"
