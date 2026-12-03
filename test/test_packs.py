import json
from pathlib import Path
import shutil
import uuid

from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.packs import BUNDLED_TRACE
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
        assert client.post("/api/runs", json={**request, "exercise": True}).status_code == 422
        assert client.post("/api/runs", json={**request, "disk": {"revision": "0" * 64, "tutorMode": "assist"}}).status_code == 422
        assert client.post("/api/progress", json={key: request[key] for key in ("project", "step", "workspace", "packVersion")}).status_code == 200
        hist = client.get(history).json()
        assert hist["last"] is None and hist["progress"] == "new" and hist["turns"] == []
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
        assert len(client.get("/api/packs").json()) == 4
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
        assert len(client.get("/api/packs").json()) == 4
        assert client.get("/api/projects/mini-agent?workspace=practice-a").status_code == 200
        client.portal.call(lambda: db.execute("PRAGMA query_only=off").close())
        assert confirm(client, candidate).status_code == 200


def test_bundled_trace_course_and_mini_agent_keep_independent_records(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    mini = {"workspace": "practice-a", "step": "tools", "packVersion": "1.0.0"}
    trace = {**mini, "project": "agent-trace"}
    mini_history = "/api/history?workspace=practice-a&step=tools"
    trace_history = mini_history + "&project=agent-trace"
    with TestClient(app, base_url=BASE) as client:
        preview_url = "/api/packs/preview"
        request = {"bundled": "agent-trace"}
        assert client.post(preview_url, json=request).status_code == 403
        pair(client)
        mini_run = client.post("/api/runs", json={**mini, "key": str(uuid.uuid4())}).json()
        mini_state, _ = outcome(client, mini_run["runId"])
        assert client.post("/api/progress", json=mini).status_code == 200

        assert client.post(preview_url, json={"bundled": "../other"}).status_code == 422
        assert client.post(preview_url, json={**request, "root": str(tmp_path)}).status_code == 422
        candidate = client.post(preview_url, json=request)
        assert client.get("/api/projects/agent-trace?workspace=practice-a").status_code == 404
        assert confirm(client, candidate).status_code == 200
        course = client.get("/api/projects/agent-trace?workspace=practice-a").json()
        assert course["title"] == "读懂一次 Agent 调用轨迹"
        assert [step["id"] for step in course["lessons"]] == ["first-response", "tools"]
        assert not course["builtIn"] and course["file"] == "trace.txt"
        lines = course["starter"].splitlines()
        assert next(line for line in lines if "assistant.delta" in line).startswith("03  +095ms")
        assert "call_id=c-18  count=6" in lines[5] and "call_id=c-17  count=5" in lines[6]
        graph = client.get("/api/knowledge/graph").json()
        entries = {(link["projectTitle"], link["id"]) for link in graph["lessons"]["tools"]}
        assert ("Mini Agent", "tools") in entries and (course["title"], "tools") in entries
        trace_hist = client.get(trace_history).json()
        assert trace_hist["last"] is None and trace_hist["progress"] == "new" and trace_hist["turns"] == []

        for unavailable in (
            {"exercise": True}, {"testToken": str(uuid.uuid4())},
            {"disk": {"revision": "0" * 64, "tutorMode": "assist"}},
        ):
            denied = client.post("/api/runs", json={**trace, "key": str(uuid.uuid4()), **unavailable})
            assert denied.status_code == 422
        trace_hist = client.get(trace_history).json()
        assert trace_hist["last"] is None and trace_hist["progress"] == "new" and trace_hist["turns"] == []
        response = client.post("/api/runs", json={**trace, "key": str(uuid.uuid4())})
        assert response.status_code == 200
        trace_state, _ = outcome(client, response.json()["runId"])
        assert trace_state["context"]["project"] == "agent-trace"
        assert trace_state["context"]["step"] == "tools"
        assert "第二个请求的结果先返回" in trace_state["text"]
        assert client.post("/api/progress", json=trace).status_code == 200

        root = shutil.copytree(BUNDLED_TRACE, tmp_path / "changed")
        manifest = root / "manifest.json"
        original = manifest.read_text(encoding="utf8")
        for invalid, detail in (
            (original.replace('"knowledgeVersion": "1.0.0"', '"knowledgeVersion": "2.0.0"'), "课程需要 2.0.0"),
            (original.replace('"tool-result"', '"missing-node"'), "未知知识 missing-node"),
        ):
            manifest.write_text(invalid, encoding="utf8")
            rejected = preview(client, root)
            assert rejected.status_code == 422 and detail in rejected.json()["detail"]
        manifest.write_text(original.replace("找到首次响应", "变更后的标题"), encoding="utf8")
        conflict = preview(client, root)
        assert conflict.status_code == 409 and "继续使用已安装版本" in conflict.json()["detail"]
        assert client.get("/api/projects/mini-agent?workspace=practice-a").status_code == 200

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        mini_hist = client.get(mini_history).json()
        assert mini_hist["last"] == mini_state and mini_hist["progress"] == "completed"
        assert [t["runId"] for t in mini_hist["turns"]] == [mini_state["runId"]]
        trace_hist = client.get(trace_history).json()
        assert trace_hist["last"] == trace_state and trace_hist["progress"] == "completed"
        assert [t["runId"] for t in trace_hist["turns"]] == [trace_state["runId"]]


def test_remove_installed_project_and_knowledge_packs(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    graph_root = shutil.copytree(FIXTURES / "p4-knowledge", tmp_path / "graph")
    with TestClient(app, base_url=BASE) as client:
        assert client.post(
            "/api/packs/agent-trace/remove",
            json={"kind": "project", "version": "1.0.0"},
            headers={"Origin": BASE},
        ).status_code == 403
        pair(client)

        assert client.post(
            "/api/packs/agent-trace/remove",
            json={"kind": "project", "version": "1.0.0"},
            headers={"X-CSRF-Token": "bad"},
        ).status_code == 403
        assert client.post(
            "/api/packs/mini-agent/remove",
            json={"kind": "project", "version": "1.0.0"},
        ).status_code == 409
        assert client.post(
            "/api/packs/agent-development/remove",
            json={"kind": "knowledge", "version": "1.0.0"},
        ).status_code == 409
        assert client.post(
            "/api/packs/nonexistent-pack/remove",
            json={"kind": "project", "version": "1.0.0"},
        ).status_code == 404

        # Install imported knowledge pack and publish a draft referencing it.
        assert confirm(client, preview(client, graph_root, "knowledge")).status_code == 200
        created = client.post("/api/author/drafts", json={}).json()
        draft_id = created["id"]
        doc = created["document"]
        doc.update(
            title="自定义知识包阅读课",
            objective="测试移除与引用拦截",
            source="自编测试",
            rights="本机学习",
            knowledgePack="trace-graph",
            knowledgeVersion="1.0.0",
        )
        doc["chapters"][0].update(
            title="第一章",
            objective="验证移除行为",
            markdown="引用 trace-graph 的节点。",
            knowledgeIds=["reading"],
            exercise={"prompt": "移除课程后草稿会怎样？", "answer": "可重新编辑", "rationale": "publishedId 被清空"},
        )
        assert client.post(f"/api/author/drafts/{draft_id}", json={"revision": 1, "document": doc}).status_code == 200
        pub = client.post(f"/api/author/drafts/{draft_id}/publication", json={"revision": 2}).json()
        assert pub["issues"] == []
        assert client.post(
            f"/api/author/drafts/{draft_id}/publish",
            json={"revision": 2, "token": pub["token"]},
        ).status_code == 200

        # Mismatched version or kind rejected with 409.
        assert client.post(
            f"/api/packs/{draft_id}/remove",
            json={"kind": "project", "version": "2.0.0"},
        ).status_code == 409
        assert client.post(
            f"/api/packs/{draft_id}/remove",
            json={"kind": "knowledge", "version": "1.0.0"},
        ).status_code == 409

        # Knowledge pack referenced by both installed course and draft cannot be removed.
        blocked_by_course = client.post(
            "/api/packs/trace-graph/remove",
            json={"kind": "knowledge", "version": "1.0.0"},
        )
        assert blocked_by_course.status_code == 409 and "知识包" in blocked_by_course.json()["detail"]

        # Remove the published course; draft publishedId resets to None.
        removed_course = client.post(
            f"/api/packs/{draft_id}/remove",
            json={"kind": "project", "version": "1.0.0"},
        )
        assert removed_course.status_code == 200, removed_course.text
        assert removed_course.json() == {"removed": True, "id": draft_id, "kind": "project"}
        assert client.get(f"/api/projects/{draft_id}?workspace=practice-a").status_code == 404
        assert client.get(f"/api/author/drafts/{draft_id}").json()["publishedId"] is None

        # Still referenced by the draft -> knowledge pack removal still rejected.
        blocked_by_draft = client.post(
            "/api/packs/trace-graph/remove",
            json={"kind": "knowledge", "version": "1.0.0"},
        )
        assert blocked_by_draft.status_code == 409

        # Delete the draft -> now knowledge pack can be removed cleanly.
        assert client.post(f"/api/author/drafts/{draft_id}/delete", json={"revision": 2}).status_code == 200
        removed_graph = client.post(
            "/api/packs/trace-graph/remove",
            json={"kind": "knowledge", "version": "1.0.0"},
        )
        assert removed_graph.status_code == 200, removed_graph.text
        assert removed_graph.json() == {"removed": True, "id": "trace-graph", "kind": "knowledge"}
        assert {pack["id"] for pack in client.get("/api/packs").json()} == {
            "mini-agent", "vibe-coding-starter", "agent-development", "vibe-coding",
        }

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert {pack["id"] for pack in client.get("/api/packs").json()} == {
            "mini-agent", "vibe-coding-starter", "agent-development", "vibe-coding",
        }
        assert client.get(f"/api/projects/{draft_id}?workspace=practice-a").status_code == 404
        assert client.get("/api/knowledge/graph?pack=trace-graph").status_code == 404
