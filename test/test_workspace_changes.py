import hashlib
import json
import sqlite3
import subprocess
import uuid
from dataclasses import replace

from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.workspaces import Workspaces
from test_runs import outcome
from test_security import BASE
from test_workspaces import confirm, pair, preview


def initialize(client, root):
    root.mkdir()
    response = confirm(client, preview(client, root))
    assert response.status_code == 200, response.text
    workspace = response.json()["id"]
    endpoint = f"/api/workspaces/{workspace}"
    return workspace, endpoint, root / "loop.py"


def save(client, endpoint, version, text):
    return client.post(endpoint + "/save/preview", json={"revision": version, "text": text})


def commit(client, endpoint, change):
    return client.post(endpoint + "/commit", json={key: change[key] for key in ("id", "revision")})


def run(client, workspace, revision, **fields):
    prompt = {
        "key": str(uuid.uuid4()), "workspace": workspace, "step": "tools", "packVersion": "1.0.0",
        "disk": {"revision": revision, "tutorMode": "assist"}, **fields,
    }
    return client.post("/api/runs", json=prompt)


def test_save_undo_conflicts_and_read_only(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        workspace, endpoint, path = initialize(client, tmp_path / "edit")
        baseline = path.read_bytes()
        original = client.get(endpoint + "/file").json()
        first = save(client, endpoint, original["revision"], original["text"] + "# draft one\n").json()
        second = save(client, endpoint, original["revision"], original["text"] + "# draft two\n").json()
        assert path.read_bytes() == baseline
        assert commit(client, endpoint, first).status_code == 200
        assert commit(client, endpoint, second).status_code == 409
        assert commit(client, endpoint, first).status_code == 409
        assert b"draft one" in path.read_bytes() and b"draft two" not in path.read_bytes()
        changed = client.get(endpoint + "/file").json()
        assert changed["canUndo"] and not changed["recoveryRequired"]
        undo = client.post(endpoint + "/undo/preview", json={"revision": changed["revision"]}).json()
        assert undo["kind"] == "undo"
        with path.open("rb"):
            response = commit(client, endpoint, undo)
            assert response.status_code == 409, response.text
        assert path.read_bytes() != baseline
        undo = client.post(endpoint + "/undo/preview", json={"revision": changed["revision"]}).json()
        assert commit(client, endpoint, undo).status_code == 200
        assert path.read_bytes() == baseline
        assert not client.get(endpoint + "/file").json()["canUndo"]

        stale = save(client, endpoint, original["revision"], "# approved draft\n").json()
        path.write_bytes(b"# external\n")
        assert commit(client, endpoint, stale).status_code == 409
        assert path.read_bytes() == b"# external\n"
        assert save(client, endpoint, original["revision"], "# new draft\n").status_code == 409

        assert client.post(endpoint + "/unbind", json={}).status_code == 200
        readonly = confirm(client, preview(client, path.parent, "read")).json()
        other = "/api/workspaces/" + readonly["id"]
        revision = client.get(other + "/file").json()["revision"]
        assert save(client, other, revision, "# denied\n").status_code == 403
        assert run(client, readonly["id"], revision).status_code == 403


def test_assist_proposal_privacy_and_approval(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        workspace, endpoint, path = initialize(client, tmp_path / "assist")
        original = client.get(endpoint + "/file").json()
        revision = original["revision"]
        selected = 'raise NotImplementedError("练习 03：等待工具")'
        guide = run(client, workspace, revision, selection=selected, disk={"revision": revision, "tutorMode": "guided"})
        guided, guided_events = outcome(client, guide.json()["runId"])
        assert "proposal" not in guided
        assert "await 拿到结果" in guided["text"]
        assert all(event["type"] != "proposal" for event in guided_events)
        assert guided["context"]["selection"] == ""
        assert run(client, workspace, revision, mode="real").status_code == 422
        assert run(client, workspace, revision, disk={"revision": revision, "tutorMode": "assist", "dirty": True}).status_code == 409
        missing, _ = outcome(client, run(client, workspace, revision, selection="import asyncio").json()["runId"])
        assert "proposal" not in missing
        assert "未能" in missing["text"]
        response = run(client, workspace, revision, selection=selected)
        assert response.status_code == 200, response.text
        answer, events = outcome(client, response.json()["runId"])
        assert [event["type"] for event in events].count("proposal") == 1
        assert selected not in json.dumps(answer, ensure_ascii=False)
        change = client.get(endpoint + "/changes/" + answer["proposal"]).json()
        url = endpoint + "/changes/" + change["id"]
        assert change["kind"] == "assist"
        assert selected in change["before"] and "return await tool(argument)" in change["after"]
        assert hashlib.sha256(path.read_bytes()).hexdigest() == revision
        assert commit(client, endpoint, {**change, "revision": "0" * 64}).status_code == 409
        before = path.read_bytes()
        applied = commit(client, endpoint, change)
        assert applied.status_code == 200
        assert b"return await tool(argument)" in path.read_bytes()
        assert client.get(url).json() == {
            **change, "after": applied.json()["text"], "reviewStatus": "applied",
        }
        assert commit(client, endpoint, change).status_code == 409
        _, other, _ = initialize(client, tmp_path / "different")
        assert client.get(other + "/changes/" + change["id"]).status_code == 409
        manager = app.state.manager
        review = manager.workspaces.applied_assist
        manager.workspaces.applied_assist = replace(review, owner="another-fixture-session")
        assert client.get(url).status_code == 409
        manager.workspaces.applied_assist = review

        revised = path.read_bytes()
        with path.open("ab") as file:
            file.write(b"# externally changed\n")
        outdated = client.get(url).json()
        assert outdated == {**change, "reviewStatus": "outdated"}
        path.write_bytes(revised)
        undo = client.post(endpoint + "/undo/preview", json={"revision": applied.json()["revision"]}).json()
        assert commit(client, endpoint, undo).status_code == 200
        assert path.read_bytes() == before
        assert client.get(url).json() == {**change, "reviewStatus": "undone"}
        assert client.post(endpoint + "/unbind", json={}).status_code == 200
        assert client.get(url).status_code == 409


def test_unapplied_assist_expires_or_conflicts_without_review(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        workspace, endpoint, path = initialize(client, tmp_path / "expiry")
        original = client.get(endpoint + "/file").json()
        selected = 'raise NotImplementedError("练习 03：等待工具")'
        response = run(client, workspace, original["revision"], selection=selected)
        answer, _ = outcome(client, response.json()["runId"])
        url = endpoint + "/changes/" + answer["proposal"]
        change = client.get(url).json()
        workspaces = app.state.manager.workspaces
        pending = workspaces.changes[change["id"]]
        workspaces.changes[change["id"]] = replace(pending, deadline=0)
        assert client.get(url).status_code == 409
        assert commit(client, endpoint, change).status_code == 409
        assert workspaces.applied_assist is None

        workspaces.changes[change["id"]] = pending
        external = path.read_bytes() + b"# external fixture\n"
        path.write_bytes(external)
        assert commit(client, endpoint, change).status_code == 409
        assert client.get(url).status_code == 409
        assert path.read_bytes() == external
        assert workspaces.applied_assist is None


def test_journal_recovers_replace_before_bookkeeping(tmp_path, monkeypatch):
    root = tmp_path / "recovery"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        _, endpoint, path = initialize(client, root)
        original = client.get(endpoint + "/file").json()
        change = save(client, endpoint, original["revision"], "# committed\n").json()
        with monkeypatch.context() as context:
            def fail(*_args):
                raise sqlite3.OperationalError("fixture failure")
            context.setattr(Workspaces, "finish_change", fail)
            assert commit(client, endpoint, change).status_code == 503
        assert path.read_bytes() == b"# committed\n"
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        after = client.get(endpoint + "/file").json()
        assert after["canUndo"] and not after["recoveryRequired"]
        assert commit(client, endpoint, change).status_code == 409
        undo = client.post(endpoint + "/undo/preview", json={"revision": after["revision"]}).json()
        assert commit(client, endpoint, undo).status_code == 200
        assert hashlib.sha256(path.read_bytes()).hexdigest() == original["revision"]


def test_recovery_compares_third_version_without_overwrite(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        _, endpoint, path = initialize(client, tmp_path / "conflict")
        original = client.get(endpoint + "/file").json()
        change = save(client, endpoint, original["revision"], "# interrupted commit\n").json()
        with monkeypatch.context() as context:
            def fail(*_args):
                raise sqlite3.OperationalError("fixture failure")
            context.setattr(Workspaces, "finish_change", fail)
            assert commit(client, endpoint, change).status_code == 503
        path.write_bytes(b"# third version\n")
        current = client.get(endpoint + "/file").json()
        assert current["recoveryRequired"] and not current["canUndo"]
        archive = client.get(endpoint + "/recovery").json()
        assert archive["kind"] == "recovery"
        assert archive["before"] == original["text"] and archive["after"] == "# third version\n"
        assert commit(client, endpoint, archive).status_code == 409
        assert path.read_bytes() == b"# third version\n"


def test_disk_context_reaches_controlled_pi(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        workspace, endpoint, path = initialize(client, tmp_path / "practice")
        revision = client.get(endpoint + "/file").json()["revision"]
        manager = app.state.manager
        send = manager.worker.send
        starts = []

        async def capture(kind, **fields):
            if kind != "start":
                return await send(kind, **fields)
            starts.append(fields)
            manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

        monkeypatch.setattr(manager.worker, "send", capture)
        selected = "TOOLS.get(name)"
        for mode in ("guided", "assist"):
            assert run(client, workspace, revision, selection=selected,
                       disk={"revision": revision, "tutorMode": mode}).status_code == 200
        for mode, command in zip(("guided", "assist"), starts, strict=True):
            probe_input = tmp_path / (mode + ".json")
            probe_input.write_text(json.dumps(command), encoding="utf-8")
            probe = subprocess.run(
                ["node", "test/pi_prompt_fixture.mjs", str(probe_input)],
                text=True, encoding="utf-8", capture_output=True, check=True, timeout=30,
            )
            captured = json.loads(probe.stdout)
            assert captured["names"] == ["current_lesson"]
            assert str(path.parent) not in captured["text"] and "import asyncio" not in captured["text"]
            payload = json.loads(captured["text"].splitlines()[-1])
            assert payload["context"]["selection"] == selected
            assert payload["context"]["disk"] == {"revision": revision, "tutorMode": mode, "dirty": False}
