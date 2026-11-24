import json
from pathlib import Path
import shutil
import uuid

from fastapi.testclient import TestClient

from backend.app.main import app
from test_runs import outcome
from test_security import BASE
from test_workspaces import pair

FIXTURES = Path(__file__).with_name("fixtures")


def preview(client, root, kind="project"):
    return client.post("/api/packs/preview", json={"root": str(root), "kind": kind})


def confirm(client, candidate):
    assert candidate.status_code == 200, candidate.text
    return client.post("/api/packs/confirm", json={"token": candidate.json()["token"]})


def test_import_second_project_graph_and_restart(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    root = shutil.copytree(FIXTURES / "p4-course", tmp_path / "course")
    graph_root = shutil.copytree(FIXTURES / "p4-knowledge", tmp_path / "graph")
    projects = "/api/projects/trace-basics?workspace=practice-a"
    history = "/api/history?workspace=practice-a&step=tools"
    with TestClient(app, base_url=BASE) as client:
        assert preview(client, root).status_code == 403
        pair(client)
        candidate = preview(client, root)
        assert client.get(projects).status_code == 404
        installed = confirm(client, candidate)
        assert installed.status_code == 200, installed.text
        assert confirm(client, candidate).json() == installed.json()
        assert confirm(client, preview(client, root)).json() == installed.json()
        course = client.get(projects).json()
        assert [step["id"] for step in course["lessons"]] == ["trace-intro", "tools"]
        assert not course["builtIn"] and course["file"] == "trace.txt"
        graph = client.get("/api/knowledge/graph").json()
        assert any(link["project"] == "trace-basics" and link["packVersion"] == "1.0.0"
                   for link in graph["lessons"]["tools"])
        assert confirm(client, preview(client, graph_root, "knowledge")).status_code == 200
        imported = client.get("/api/knowledge/graph?pack=trace-graph").json()
        assert imported["packId"] == "trace-graph" and len(imported["edges"]) == 1
        request = {"key": str(uuid.uuid4()), "project": "trace-basics", "step": "tools",
                   "workspace": "practice-a", "packVersion": "1.0.0"}
        response = client.post("/api/runs", json=request)
        state, _ = outcome(client, response.json()["runId"])
        assert state["context"]["project"] == "trace-basics"
        assert "先找 tool_request" in state["text"]
        assert client.post("/api/runs", json={**request, "mode": "real"}).status_code == 422
        assert client.post("/api/runs", json={**request, "exercise": True}).status_code == 422
        assert client.post("/api/progress", json={key: request[key] for key in ("project", "step", "workspace", "packVersion")}).status_code == 200
        assert client.get(history).json() == {"last": None, "progress": "new"}
        (root / "lessons/tools.md").write_text("External mutation", encoding="utf8")
        assert client.get(projects).json()["lessons"] == course["lessons"]
        assert preview(client, root).status_code == 409

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.post("/api/runs", json=request).json() == state
        assert client.get(history + "&project=trace-basics").json()["progress"] == "completed"
        assert client.get(history).json()["progress"] == "new"
        assert client.get(projects).json()["progress"]["tools"] == "completed"


def test_bad_import_has_no_registration_and_can_retry(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    root = shutil.copytree(FIXTURES / "p4-course", tmp_path / "stage")
    manifest_path = root / "manifest.json"
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        candidate = preview(client, root)
        assert candidate.status_code == 200, candidate.text
        assert client.post("/api/packs/cancel", json={"token": candidate.json()["token"]}).status_code == 200
        assert confirm(client, candidate).status_code == 409
        candidate = preview(client, root)
        (root / "lessons/tools.md").write_text("Changed", encoding="utf8")
        assert confirm(client, candidate).status_code == 409
        assert len(client.get("/api/packs").json()) == 2
        manifest = manifest_path.read_text(encoding="utf8")
        for invalid in [
            manifest.replace("lessons/intro.md", "../private.md"),
            manifest.replace('"messages"', '"undefined"'),
            manifest.replace('"feedback":', '"checkId": "loop", "feedback":', 1),
        ]:
            manifest_path.write_text(invalid, encoding="utf8")
            assert preview(client, root).status_code == 422
        manifest_path.write_text(manifest, encoding="utf8")
        (root / "lessons/tools.md").write_text("x" * 65_537, encoding="utf8")
        assert preview(client, root).status_code == 422
        (root / "lessons/tools.md").write_text("Recover", encoding="utf8")
        candidate = preview(client, root)
        db = app.state.manager.history.db
        client.portal.call(lambda: db.execute("PRAGMA query_only=on").close())
        assert confirm(client, candidate).status_code == 503
        assert len(client.get("/api/packs").json()) == 2
        assert client.get("/api/projects/mini-agent?workspace=practice-a").status_code == 200
        client.portal.call(lambda: db.execute("PRAGMA query_only=off").close())
        assert confirm(client, candidate).status_code == 200
