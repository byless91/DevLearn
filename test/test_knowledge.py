import json
import shutil
import sqlite3

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app import knowledge
from backend.app.course import Course
from backend.app.main import app
from test_packs import FIXTURES, confirm, preview
from test_runs import client, outcome, start
from test_security import BASE
from test_workspaces import pair


def test_course_evidence_across_workspaces_and_restart(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    graph = "/api/knowledge/graph"
    node = "/api/knowledge/nodes/agent-development/"
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert confirm(c, c.post("/api/packs/preview", json={"bundled": "agent-trace"})).status_code == 200

        def update(project, step, workspace, completed=True):
            response = c.post("/api/progress", json={
                "project": project, "packVersion": "1.0.0", "workspace": workspace, "step": step,
                "completed": completed,
            })
            assert response.json() == {"status": "completed" if completed else "learning"}

        def stream_evidence():
            return c.get(graph).json()["lessons"]["stream"][0]["completed"]

        assert c.post(node + "stream/mastery", json={"mastered": True}).status_code == 200
        update("agent-trace", "first-response", "practice-a")
        update("agent-trace", "first-response", "practice-b")
        assert stream_evidence()
        update("agent-trace", "first-response", "practice-a", False)
        assert stream_evidence()
        update("agent-trace", "first-response", "practice-b", False)
        assert not stream_evidence()
        assert c.get(node + "stream").json()["mastered"]
        update("agent-trace", "first-response", "practice-a")
        removed = c.post(node + "stream/mastery", json={"mastered": False}).json()
        assert removed["lessons"][0]["completed"] and not removed["mastered"]
        update("mini-agent", "tools", "practice-b")
        update("mini-agent", "guardrails", "practice-a")
        assert not c.get(node + "tools").json()["mastered"]
        update("agent-trace", "tools", "practice-b")
        assert any(link["completed"] for link in c.get(node + "tools").json()["lessons"])
        assert not c.get(node + "python").json()["mastered"]

    # Old-version rows must not satisfy a current link if no progress was migrated.
    with sqlite3.connect(tmp_path / "learning.db") as db:
        db.execute("UPDATE progress SET workspace='agent-trace/0.9.0/practice-b' "
                   "WHERE workspace='agent-trace/1.0.0/practice-b' AND step='tools'")
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.get(node + "stream").json()["lessons"][0]["completed"]
        after = c.get(graph).json()
        assert after["lessons"]["stream"][0]["completed"]
        assert not any(link["completed"] for link in after["lessons"]["tools"] if link["project"] == "agent-trace")
        assert not after["masteredNodeIds"]


def test_graph_and_course_links(client):
    response = client.get("/api/knowledge/graph")
    assert response.status_code == 200, response.text
    graph = response.json()
    assert (len(graph["nodes"]), len(graph["edges"])) == (22, 29)
    assert [lesson["id"] for lesson in graph["lessons"]["mini"]] == ["messages", "loop", "tools", "guardrails", "context"]
    assert [lesson["id"] for lesson in graph["lessons"]["loop"]] == ["messages", "loop", "tools"]
    assert [lesson["id"] for lesson in graph["lessons"]["tools"]] == ["tools", "guardrails"]
    assert graph["lessons"]["python"] == []
    assert all(graph["sources"][ref]["rights"] for item in graph["nodes"] + graph["edges"] for ref in item["evidence"])
    unauthenticated = TestClient(app, base_url=BASE)
    try:
        assert unauthenticated.get("/api/knowledge/graph").status_code == 403
    finally:
        unauthenticated.close()


@pytest.mark.parametrize("problem", ["duplicate", "dangling", "source", "lesson"])
def test_graph_rejects_bad_knowledge(problem, monkeypatch, tmp_path):
    raw = json.loads(knowledge.PACK_PATH.read_bytes())
    if problem == "duplicate":
        raw["nodes"][1]["id"] = raw["nodes"][0]["id"]
    elif problem == "dangling":
        raw["edges"][0]["target"] = "missing"
    elif problem == "source":
        source = next(iter(raw["sources"].values()))
        source["url"] = "https://github.com@elsewhere.test/reference"
    else:
        next(node for node in raw["nodes"] if node["id"] == "messages")["id"] = "other"
        for edge in raw["edges"]:
            for key in ("source", "target"):
                if edge[key] == "messages":
                    edge[key] = "other"
            edge["id"] = "{source}.{kind}.{target}".format(**edge)
    pack = tmp_path / "knowledge.json"
    pack.write_text(json.dumps(raw), encoding="utf-8")
    monkeypatch.setattr(knowledge, "PACK_PATH", pack)
    with pytest.raises((ValueError, ValidationError)):
        knowledge.load_knowledge(Course())


def test_graph_failure_isolated_and_retryable(client, monkeypatch, tmp_path):
    good = knowledge.PACK_PATH.read_bytes()
    pack = tmp_path / "knowledge.json"
    monkeypatch.setattr(knowledge, "PACK_PATH", pack)
    assert client.get("/api/knowledge/graph").status_code == 503
    assert client.get("/api/projects/mini-agent?workspace=practice-a").status_code == 200
    pack.write_bytes(good)
    assert client.get("/api/knowledge/graph").status_code == 200


TAG_PATH = "/api/knowledge/tags"
TAG = {"packId": "agent-development", "packVersion": "1.0.0", "nodeId": "tools",
       "name": "待复习", "action": "add"}


def test_personal_tags_refuse_invalid_changes_and_recover(client):
    unauthenticated = TestClient(app, base_url=BASE)
    try:
        assert unauthenticated.get(TAG_PATH).status_code == 403
        assert unauthenticated.post(TAG_PATH, json=TAG, headers={"Origin": BASE}).status_code == 403
    finally:
        unauthenticated.close()
    assert client.post(TAG_PATH, json=TAG, headers={"X-CSRF-Token": "bad"}).status_code == 403
    assert client.post(TAG_PATH, json=TAG, headers={"Origin": "http://example.test"}).status_code == 403
    for changes, status in [({"nodeId": "no-node"}, 404), ({"packId": "no-pack"}, 404),
                            ({"packVersion": "2.0.0"}, 409), ({"name": " \t "}, 422),
                            ({"name": "长" * 25}, 422), ({"name": "前\n后"}, 422)]:
        assert client.post(TAG_PATH, json={**TAG, **changes}).status_code == status
    assert client.get(TAG_PATH).json() == []

    first = client.post(TAG_PATH, json={**TAG, "name": "　待复习  "})
    assert first.status_code == 200, first.text
    assert first.json() == [{"name": "待复习", "nodes": [{"packId": "agent-development",
        "packVersion": "1.0.0", "packTitle": "Agent 开发", "nodeId": "tools", "nodeTitle": "工具调用"}]}]
    assert client.post(TAG_PATH, json=TAG).json() == first.json()
    accented = client.post(TAG_PATH, json={**TAG, "name": "Cafe\u0301"}).json()
    assert accented == client.post(TAG_PATH, json={**TAG, "name": "Café"}).json()
    assert accented[0]["name"] == "Café" and len(accented[0]["nodes"]) == 1

    def read_only(enabled):
        client.portal.call(lambda: app.state.manager.history.db.execute(
            f"PRAGMA query_only={int(enabled)}").close())

    another = {**TAG, "name": "项目会用"}
    read_only(True)
    failure = client.post(TAG_PATH, json=another)
    assert failure.status_code == 503 and "请重试" in failure.json()["detail"]
    assert client.get(TAG_PATH).json() == accented
    assert client.post(TAG_PATH, json={**TAG, "action": "remove"}).status_code == 503
    assert client.get(TAG_PATH).json() == accented
    read_only(False)
    assert {group["name"] for group in client.post(TAG_PATH, json=another).json()} == {
        "待复习", "项目会用", "Café"}
    hist = client.get("/api/history?workspace=practice-a&step=tools").json()
    assert hist["last"] is None and hist["progress"] == "new" and hist["turns"] == []


def test_tags_migrate_v5_and_keep_same_node_ids_separate_after_restart(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        run_id = start(c, step="tools")
        original = outcome(c, run_id)[0]
        assert original["status"] == "completed"
        assert c.post("/api/progress", json={"workspace": "practice-a", "step": "tools",
                                             "packVersion": "1.0.0"}).status_code == 200
    with sqlite3.connect(profile / "learning.db") as db:
        # Keep the v5 run and progress, remove structures added in later migrations.
        db.executescript("""
            DROP TABLE knowledge_tags;
            DROP TABLE course_drafts;
            DROP TABLE custom_zones;
            DROP TABLE project_digests;
            DROP TABLE knowledge_notes;
            DROP TABLE knowledge_materials;
            DROP TABLE tutor_sessions;
            DROP TABLE node_mastery;
            DROP INDEX idx_runs_scope_epoch;
            DROP INDEX idx_runs_workspace_step;
            PRAGMA user_version=5;
        """)

    root = shutil.copytree(FIXTURES / "p4-knowledge", tmp_path / "knowledge")
    path = root / "knowledge.json"
    original_pack = path.read_bytes()
    raw = json.loads(original_pack)
    imported = {**TAG, "packId": raw["id"]}
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.get(TAG_PATH).json() == []
        assert c.get("/api/runs/" + run_id).json() == original
        assert c.get("/api/projects/mini-agent?workspace=practice-a").json()["progress"]["tools"] == "completed"
        assert confirm(c, preview(c, root, "knowledge")).status_code == 200
        assert c.post(TAG_PATH, json=TAG).status_code == 200
        assert c.post(TAG_PATH, json=imported).status_code == 200
        assert c.post(TAG_PATH, json={**TAG, "name": "项目会用"}).status_code == 200
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        tags = {group["name"]: group["nodes"] for group in c.get(TAG_PATH).json()}
        assert {name: len(nodes) for name, nodes in tags.items()} == {"待复习": 2, "项目会用": 1}
        assert [(node["packId"], node["nodeId"], node["nodeTitle"]) for node in tags["待复习"]] == [
            ("agent-development", "tools", "工具调用"), (raw["id"], "tools", "工具调用")]
        removed = c.post(TAG_PATH, json={**TAG, "action": "remove"})
        assert {group["name"]: group["nodes"] for group in removed.json()} == {
            "待复习": tags["待复习"][1:], "项目会用": tags["项目会用"]}
        last = c.post(TAG_PATH, json={**imported, "action": "remove"})
        assert [group["name"] for group in last.json()] == ["项目会用"]
        assert path.read_bytes() == original_pack
    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (14,)
        assert db.execute("SELECT COUNT(*) FROM runs").fetchone() == (1,)


def test_lesson_link_completed_reflects_progress_in_graph_and_node_study(client):
    graph_before = client.get("/api/knowledge/graph").json()
    loop_before = graph_before["lessons"]["loop"]
    assert [(item["id"], item["completed"]) for item in loop_before] == [
        ("messages", False),
        ("loop", False),
        ("tools", False),
    ]
    node_before = client.get("/api/knowledge/nodes/agent-development/loop").json()
    assert [(item["id"], item["completed"]) for item in node_before["lessons"]] == [
        ("messages", False),
        ("loop", False),
        ("tools", False),
    ]

    assert client.post(
        "/api/progress",
        json={"workspace": "practice-a", "step": "messages", "packVersion": "1.0.0"},
    ).status_code == 200

    graph_partial = client.get("/api/knowledge/graph").json()
    assert [(item["id"], item["completed"]) for item in graph_partial["lessons"]["loop"]] == [
        ("messages", True),
        ("loop", False),
        ("tools", False),
    ]
    assert "loop" not in graph_partial["masteredNodeIds"]
    node_partial = client.get("/api/knowledge/nodes/agent-development/loop").json()
    assert [(item["id"], item["completed"]) for item in node_partial["lessons"]] == [
        ("messages", True),
        ("loop", False),
        ("tools", False),
    ]
    assert node_partial["mastered"] is False

    for step_id in ("loop", "tools"):
        assert client.post(
            "/api/progress",
            json={"workspace": "practice-a", "step": step_id, "packVersion": "1.0.0"},
        ).status_code == 200

    graph_done = client.get("/api/knowledge/graph").json()
    assert all(item["completed"] is True for item in graph_done["lessons"]["loop"])
    assert "loop" not in graph_done["masteredNodeIds"]
    node_done = client.get("/api/knowledge/nodes/agent-development/loop").json()
    assert all(item["completed"] is True for item in node_done["lessons"])
    assert node_done["mastered"] is False
