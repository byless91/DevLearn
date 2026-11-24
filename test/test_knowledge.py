import json

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app import knowledge
from backend.app.course import Course
from backend.app.main import app
from test_runs import client
from test_security import BASE


def test_graph_and_course_links(client):
    response = client.get("/api/knowledge/graph")
    assert response.status_code == 200, response.text
    graph = response.json()
    assert (len(graph["nodes"]), len(graph["edges"])) == (22, 29)
    assert [lesson["id"] for lesson in graph["lessons"]["mini"]] == ["messages", "loop", "tools"]
    assert [lesson["id"] for lesson in graph["lessons"]["loop"]] == ["messages", "loop", "tools"]
    assert graph["lessons"]["tools"][-1]["id"] == "tools"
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
