import json
import sqlite3
import uuid

from fastapi.testclient import TestClient
from test_runs import outcome, use_digest
from test_security import BASE
from test_workspaces import pair

from backend.app import knowledge_notes, project_sources
from backend.app.main import app


def test_db_v9_to_v10_migration_and_default_doc_loader(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    profile.mkdir()
    with sqlite3.connect(profile / "learning.db") as db:
        db.executescript("""
        PRAGMA user_version=9;
        CREATE TABLE progress (workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step));
        CREATE TABLE project_digests (
            scope TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_ref TEXT NOT NULL,
            fetched_at TEXT NOT NULL, manifest TEXT NOT NULL, payload TEXT NOT NULL
        );
        INSERT INTO progress VALUES('practice-a','tools','completed');
        """)
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    # Test load_default_node_doc with an isolated DOCS_ROOT fixture + traversal guard.
    docs_root = tmp_path / "knowledge-docs"
    (docs_root / "agent-development").mkdir(parents=True)
    (docs_root / "agent-development" / "tools.md").write_text(
        '<!-- devlearn-resources: [{"title":"工具文档","url":"https://docs.python.org/3/","kind":"doc","note":"参考"}] -->\n'
        "## 大白话解释\n\n工具调用让模型通过结构化参数请求外部能力。\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(knowledge_notes, "DOCS_ROOT", docs_root)
    assert knowledge_notes.load_default_node_doc("../etc", "passwd") == (None, [])
    assert knowledge_notes.load_default_node_doc("agent-development", "../tools") == (None, [])

    with TestClient(app, base_url=BASE) as client:
        assert client.get("/api/knowledge/nodes/agent-development/tools").status_code == 403
        pair(client)
        res = client.get("/api/knowledge/nodes/agent-development/tools")
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["packId"] == "agent-development"
        assert data["nodeId"] == "tools"
        assert data["title"] == "工具调用"
        assert data["hasDefault"] is True
        assert data["hasOverride"] is False
        assert "大白话解释" in data["markdown"]
        assert len(data["resources"]) == 1 and data["resources"][0]["title"] == "工具文档"
        assert len(data["neighbors"]) >= 1
        assert any(item["project"] == "mini-agent" for item in data["lessons"])

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (15,)
        assert db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='knowledge_notes'"
        ).fetchone() == ("knowledge_notes",)
        assert db.execute(
            "SELECT status FROM progress WHERE workspace='practice-a' AND step='tools'"
        ).fetchone() == ("completed",)


def test_node_study_crud_validation_digest_and_restart(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    sample = tmp_path / "node-repo"
    (sample / "src").mkdir(parents=True)
    (sample / "README.md").write_text("# Tool Calling Demo\nNotes.\n", encoding="utf-8")
    (sample / "src" / "main.py").write_text("def call_tool(name):\n    return name\n", encoding="utf-8")

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        # Missing node / pack -> 404
        assert client.get("/api/knowledge/nodes/agent-development/nonexistent").status_code == 404
        assert client.get("/api/knowledge/nodes/nonexistent-pack/tools").status_code == 404

        # Validation failures -> 422 / 403
        assert client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={"markdown": "ok", "resources": []},
            headers={"X-CSRF-Token": "invalid"},
        ).status_code == 403
        assert client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={"markdown": "a\x00b", "resources": []},
        ).status_code == 422
        assert client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={"markdown": "x" * 32_001, "resources": []},
        ).status_code == 422
        assert client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "markdown": "bad link",
                "resources": [{"title": "bad", "url": "http://example.com", "kind": "doc", "note": ""}],
            },
        ).status_code == 422

        # Save personal override immediately (no draft/publish step)
        saved = client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "target": "material", "revision": client.get("/api/knowledge/nodes/agent-development/tools").json()["revision"],
                "markdown": "## 我的实战总结\n\n把工具当成带参数 schema 的外部函数。",
                "resources": [
                    {
                        "title": "示例工具仓库",
                        "url": "https://github.com/octocat/hello-world",
                        "kind": "github",
                        "note": "看 dispatch 部分",
                    }
                ],
            },
        )
        assert saved.status_code == 200, saved.text
        view = saved.json()
        assert view["hasOverride"] is True
        assert view["updatedAt"] is not None
        assert "我的实战总结" in view["markdown"]
        assert len(view["resources"]) == 1

        # Sync local read-only project digest to this node
        synced = use_digest(
            client, "/api/knowledge/nodes/agent-development/tools/digest",
            json={"kind": "local", "target": str(sample)},
        )
        assert synced.status_code == 200, synced.text
        digest = synced.json()
        assert digest["scope"] == "node:agent-development:tools"
        assert [f["path"] for f in digest["files"]] == ["README.md", "src/main.py"]

        # Sync mock GitHub digest to another node
        responses = {
            "https://api.github.com/repos/demo/tools": json.dumps({"default_branch": "main"}).encode("utf-8"),
            "https://api.github.com/repos/demo/tools/git/trees/main?recursive=1": json.dumps({
                "tree": [{"path": "README.md", "type": "blob", "size": 25}]
            }).encode("utf-8"),
            "https://raw.githubusercontent.com/demo/tools/main/README.md": b"# Remote Tools\n",
        }
        monkeypatch.setattr(
            project_sources,
            "github_fetch",
            lambda url, **_k: responses[url],
        )
        gh_sync = use_digest(
            client, "/api/knowledge/nodes/agent-development/loop/digest",
            json={"kind": "github", "target": "https://github.com/demo/tools"},
        )
        assert gh_sync.status_code == 200, gh_sync.text
        assert gh_sync.json()["sourceType"] == "github"

    # Restart persistence check + DELETE reset & digest cleanup
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        reloaded = client.get("/api/knowledge/nodes/agent-development/tools").json()
        assert reloaded["hasOverride"] is True
        assert "我的实战总结" in reloaded["markdown"]
        assert reloaded["digest"]["files"][0]["path"] == "README.md"

        restored = client.request("DELETE", "/api/knowledge/nodes/agent-development/tools", json={"target": "material", "revision": reloaded["revision"]})
        assert restored.status_code == 200
        assert restored.json()["hasOverride"] is False
        assert "我的实战总结" not in restored.json()["markdown"]

        cleared = client.request("DELETE", "/api/knowledge/nodes/agent-development/tools/digest", json={"expected": client.get("/api/knowledge/nodes/agent-development/tools/digest").json()["fetchedAt"]})
        assert cleared.status_code == 200 and cleared.json() == {"removed": True}
        assert client.get("/api/knowledge/nodes/agent-development/tools/digest").json() is None


def test_custom_zone_node_and_zone_removal_cleans_notes_and_digests(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    sample = tmp_path / "zone-sample"
    sample.mkdir()
    (sample / "README.md").write_text("# Zone Sample\n", encoding="utf-8")

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post("/api/zones", json={"title": "系统设计笔记"}).json()
        zone_id = created["packId"]
        rev = created["revision"]
        # Add a second node "cache"
        updated = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": rev,
                "title": "系统设计笔记",
                "summary": "",
                "sources": {},
                "nodes": [
                    *created["nodes"],
                    {"id": "cache", "title": "缓存策略", "type": "concept", "summary": "多级缓存与失效。", "evidence": [], "projectId": None},
                ],
                "edges": [],
            },
        ).json()
        rev = updated["revision"]

        # Save notes + mastery + digest on both root and cache
        for nid in ("root", "cache"):
            assert client.put(
                f"/api/knowledge/nodes/{zone_id}/{nid}",
                json={
                    "target": "personal", "revision": client.get(f"/api/knowledge/nodes/{zone_id}/{nid}").json()["personal"]["revision"],
                    "markdown": f"note for {nid}", "resources": [],
                },
            ).status_code == 200
            assert client.post(
                f"/api/knowledge/nodes/{zone_id}/{nid}/mastery",
                json={"mastered": True},
            ).status_code == 200
            assert use_digest(
                client, f"/api/knowledge/nodes/{zone_id}/{nid}/digest",
                json={"kind": "local", "target": str(sample)},
            ).status_code == 200

        # Delete node "cache" -> cleans only cache's note, mastery & digest
        after_node_del = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": rev,
                "title": "系统设计笔记",
                "summary": "",
                "sources": {},
                "nodes": [created["nodes"][0]],
                "edges": [],
            },
        ).json()
        rev = after_node_del["revision"]

        with sqlite3.connect(profile / "learning.db") as db:
            assert db.execute("SELECT COUNT(*) FROM knowledge_notes WHERE pack_id=? AND node_id='cache'", (zone_id,)).fetchone() == (0,)
            assert db.execute("SELECT COUNT(*) FROM node_mastery WHERE pack_id=? AND node_id='cache'", (zone_id,)).fetchone() == (0,)
            assert db.execute("SELECT COUNT(*) FROM project_digests WHERE scope=?", (f"node:{zone_id}:cache",)).fetchone() == (0,)
            assert db.execute("SELECT COUNT(*) FROM knowledge_notes WHERE pack_id=? AND node_id='root'", (zone_id,)).fetchone() == (1,)
            assert db.execute("SELECT COUNT(*) FROM node_mastery WHERE pack_id=? AND node_id='root'", (zone_id,)).fetchone() == (1,)
            assert db.execute("SELECT COUNT(*) FROM project_digests WHERE scope=?", (f"node:{zone_id}:root",)).fetchone() == (1,)

        # Delete entire custom zone -> cleans remaining root note, mastery & digest
        assert client.post(f"/api/zones/{zone_id}/remove", json={"revision": rev}).status_code == 200

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("SELECT COUNT(*) FROM knowledge_notes WHERE pack_id=?", (zone_id,)).fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM node_mastery WHERE pack_id=?", (zone_id,)).fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM project_digests WHERE scope LIKE ?", (f"node:{zone_id}:%",)).fetchone() == (0,)


def test_tutor_node_context_offline_real_and_progress_isolation(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    sample = tmp_path / "tutor-node-repo"
    (sample / "src").mkdir(parents=True)
    (sample / "README.md").write_text("# Node Repo\n", encoding="utf-8")
    (sample / "src" / "main.py").write_text("def run():\n    return True\n", encoding="utf-8")

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        long_markdown = "## 长文档\n\n" + ("上下文管理核心要点。" * 600)
        assert len(long_markdown.encode("utf-8")) > 8192
        assert client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "target": "material", "revision": client.get("/api/knowledge/nodes/agent-development/tools").json()["revision"],
                "markdown": long_markdown, "resources": [],
            },
        ).status_code == 200
        assert use_digest(
            client, "/api/knowledge/nodes/agent-development/tools/digest",
            json={"kind": "local", "target": str(sample)},
        ).status_code == 200

        # 1. Offline simulated node tutor run cites node title & synced files, does not touch course progress.
        sim = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "mode": "simulated",
                "question": "工具调用和普通函数调用有什么区别？",
                "node": {"packId": "agent-development", "nodeId": "tools"},
            },
        )
        assert sim.status_code == 200, sim.text
        state, _ = outcome(client, sim.json()["runId"])
        assert state["status"] == "completed"
        assert state["sessionId"] == "node/agent-development/tools"
        assert state["context"]["node"]["title"] == "工具调用"
        assert state["context"]["projectDigest"]["fileCount"] == 2
        assert "工具调用" in state["text"]
        assert "README.md" in state["text"] and "src/main.py" in state["text"]

        # 2. Real mode intercepted via worker.send: zero external calls, markdown truncated <= 8 KiB, readOnlyCourse=True.
        manager = app.state.manager
        starts = []
        original_send = manager.worker.send

        async def capture_send(kind, **fields):
            if kind == "start":
                starts.append(fields)
                return
            return await original_send(kind, **fields)

        monkeypatch.setattr(manager.worker, "send", capture_send)
        real_resp = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "question": "请结合源码讲清楚工具调用机制",
                "node": {"packId": "agent-development", "nodeId": "tools"},
            },
        )
        assert real_resp.status_code == 200, real_resp.text
        rid = real_resp.json()["runId"]
        assert len(starts) == 1
        assert starts[0]["mode"] == "real"
        assert starts[0]["readOnlyCourse"] is True
        assert starts[0]["nodeContext"]["nodeId"] == "tools"
        assert len(starts[0]["nodeContext"]["markdown"].encode("utf-8")) <= 8192
        assert [f["path"] for f in starts[0]["projectContext"]["files"]] == ["README.md", "src/main.py"]
        client.portal.call(
            lambda: manager.receive({"runId": rid, "type": "completed", "payload": {}})
        )
        outcome(client, rid)
        monkeypatch.setattr(manager.worker, "send", original_send)

        # 3. Mutual exclusion -> 422
        node_ref = {"node": {"packId": "agent-development", "nodeId": "tools"}}
        for bad in (
            {**node_ref, "exercise": True},
            {**node_ref, "testToken": str(uuid.uuid4())},
            {**node_ref, "disk": {"revision": "0" * 64, "tutorMode": "guided"}},
            {**node_ref, "relation": {"id": "agent.contains.loop", "graphVersion": "1.0.0"}},
        ):
            assert client.post("/api/runs", json={"key": str(uuid.uuid4()), **bad}).status_code == 422

        # 4. Progress table was NEVER polluted by node runs.
        assert client.get("/api/projects/mini-agent?workspace=practice-a").json()["progress"]["tools"] == "new"

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("SELECT COUNT(*) FROM progress").fetchone() == (0,)


def test_all_22_agent_knowledge_docs_load_with_valid_resources(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        graph = client.get("/api/knowledge/graph?pack=agent-development").json()
        assert len(graph["nodes"]) == 22
        for node in graph["nodes"]:
            res = client.get(f"/api/knowledge/nodes/agent-development/{node['id']}")
            assert res.status_code == 200, (node["id"], res.text)
            view = res.json()
            assert view["hasDefault"] is True, node["id"]
            assert view["hasOverride"] is False, node["id"]
            assert len(view["markdown"].strip()) >= 200, node["id"]
            assert len(view["resources"]) >= 1, node["id"]
            for link in view["resources"]:
                assert link["url"].startswith("https://"), (node["id"], link)
                assert link["kind"] in {"github", "video", "doc"}, (node["id"], link)


def test_graph_view_includes_noted_node_ids_without_migration(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        initial = client.get("/api/knowledge/graph?pack=agent-development")
        assert initial.status_code == 200
        assert initial.json()["notedNodeIds"] == []

        saved = client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "target": "personal", "revision": client.get("/api/knowledge/nodes/agent-development/tools").json()["personal"]["revision"],
                "markdown": "## 工具笔记\n\n记录一条个人笔记。", "resources": [],
            },
        )
        assert saved.status_code == 200, saved.text

        after_save = client.get("/api/knowledge/graph?pack=agent-development")
        assert after_save.status_code == 200
        assert after_save.json()["notedNodeIds"] == ["tools"]

        # Unrelated pack does not leak agent-development notes.
        other_pack = client.get("/api/knowledge/graph?pack=vibe-coding")
        assert other_pack.status_code == 200
        assert other_pack.json()["notedNodeIds"] == []

        reset = client.put("/api/knowledge/nodes/agent-development/tools", json={"target": "personal", "revision": saved.json()["personal"]["revision"], "markdown": ""})
        assert reset.status_code == 200, reset.text

        after_reset = client.get("/api/knowledge/graph?pack=agent-development")
        assert after_reset.status_code == 200
        assert after_reset.json()["notedNodeIds"] == []

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (15,)


def test_p14b_append_node_study_csrf_validation_overflow_and_persistence(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    with TestClient(app, base_url=BASE) as client:
        # Unpaired request -> 403
        assert client.post(
            "/api/knowledge/nodes/agent-development/tools/append",
            json={"markdown": "未登录追加"},
            headers={"Origin": BASE},
        ).status_code == 403

        pair(client)
        # Invalid CSRF -> 403
        assert client.post(
            "/api/knowledge/nodes/agent-development/tools/append",
            json={"markdown": "无效 CSRF"},
            headers={"X-CSRF-Token": "invalid"},
        ).status_code == 403

        # Missing node / pack -> 404
        assert client.post(
            "/api/knowledge/nodes/agent-development/nonexistent/append",
            json={"markdown": "内容"},
        ).status_code == 404
        assert client.post(
            "/api/knowledge/nodes/nonexistent-pack/tools/append",
            json={"markdown": "内容"},
        ).status_code == 404

        # Blank / null-byte / invalid heading -> 422
        for bad_body in (
            {"markdown": "   \n  "},
            {"markdown": "contains\x00null"},
            {"markdown": "valid", "heading": "bad\nheading"},
            {"markdown": "valid", "extra": 1},
        ):
            assert client.post(
                "/api/knowledge/nodes/agent-development/tools/append",
                json=bad_body,
            ).status_code == 422, bad_body

        # Happy path: appends standard heading & preserves default resources, lights up graph notedNodeIds.
        before = client.get("/api/knowledge/nodes/agent-development/tools").json()
        assert before["hasOverride"] is False
        orig_resources = before["resources"]

        appended = client.post(
            "/api/knowledge/nodes/agent-development/tools/append",
            json={"markdown": "- 工具调用把模型决策和宿主执行解耦。\n- 通过 `call_id` 关联返回结果。"},
        )
        assert appended.status_code == 200, appended.text
        view = appended.json()
        assert view["hasOverride"] is False
        assert view["resources"] == orig_resources
        assert "### 导师要点（" in view["personal"]["markdown"]
        assert "工具调用把模型决策和宿主执行解耦" in view["personal"]["markdown"]
        assert "tools" in client.get("/api/knowledge/graph?pack=agent-development").json()["notedNodeIds"]

        # Custom heading append also works.
        appended2 = client.post(
            "/api/knowledge/nodes/agent-development/tools/append",
            json={"markdown": "补充一条避坑要点。", "heading": "实战避坑"},
        )
        assert appended2.status_code == 200, appended2.text
        assert "### 实战避坑\n\n补充一条避坑要点。" in appended2.json()["personal"]["markdown"]

        # Overflow > 32 KiB -> 422 without silently truncating or modifying existing content!
        large_base = "a" * 31_500
        assert client.put(
            "/api/knowledge/nodes/agent-development/loop",
            json={
                "target": "personal", "revision": client.get("/api/knowledge/nodes/agent-development/loop").json()["personal"]["revision"],
                "markdown": large_base, "resources": [],
            },
        ).status_code == 200
        overflow = client.post(
            "/api/knowledge/nodes/agent-development/loop/append",
            json={"markdown": "b" * 1_500},
        )
        assert overflow.status_code == 422, overflow.text
        assert "32 KiB" in overflow.json()["detail"]
        unchanged = client.get("/api/knowledge/nodes/agent-development/loop").json()
        assert unchanged["personal"]["markdown"] == large_base

    # Persists across server restart without DB migration.
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        reloaded = client.get("/api/knowledge/nodes/agent-development/tools").json()
        assert reloaded["hasOverride"] is False
        assert "工具调用把模型决策和宿主执行解耦" in reloaded["personal"]["markdown"]
        assert "### 实战避坑" in reloaded["personal"]["markdown"]

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (15,)


def test_p18_node_mastery_migration_toggle_security_and_restart(tmp_path, monkeypatch):
    profile = tmp_path / "profile-p18"
    profile.mkdir()
    # Seed a realistic v12 database without node_mastery.
    with sqlite3.connect(profile / "learning.db") as db:
        db.executescript("""
        PRAGMA user_version=12;
        CREATE TABLE progress (workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step));
        CREATE TABLE knowledge_notes (
            pack_id TEXT NOT NULL, node_id TEXT NOT NULL, markdown TEXT NOT NULL,
            resources TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(pack_id, node_id)
        );
        INSERT INTO progress VALUES('practice-a','messages','completed');
        INSERT INTO knowledge_notes VALUES('agent-development','tools','## 已有笔记','[]','2026-12-07T00:00:00Z');
        """)
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    with TestClient(app, base_url=BASE) as client:
        # Unpaired -> 403
        assert client.post(
            "/api/knowledge/nodes/agent-development/tools/mastery",
            json={"mastered": True},
            headers={"Origin": BASE},
        ).status_code == 403

        pair(client)
        # Missing/invalid CSRF -> 403
        assert client.post(
            "/api/knowledge/nodes/agent-development/tools/mastery",
            json={"mastered": True},
            headers={"X-CSRF-Token": "invalid"},
        ).status_code == 403

        # Missing node or pack -> 404
        assert client.post(
            "/api/knowledge/nodes/agent-development/nonexistent/mastery",
            json={"mastered": True},
        ).status_code == 404
        assert client.post(
            "/api/knowledge/nodes/nonexistent-pack/tools/mastery",
            json={"mastered": True},
        ).status_code == 404

        # Extra forbidden field -> 422
        assert client.post(
            "/api/knowledge/nodes/agent-development/tools/mastery",
            json={"mastered": True, "extra": 1},
        ).status_code == 422

        # Initial state: mastered=False, masteredNodeIds=[]
        initial_graph = client.get("/api/knowledge/graph?pack=agent-development").json()
        assert initial_graph["masteredNodeIds"] == []
        initial_node = client.get("/api/knowledge/nodes/agent-development/tools").json()
        assert initial_node["mastered"] is False

        # Toggle mastered -> True
        marked = client.post(
            "/api/knowledge/nodes/agent-development/tools/mastery",
            json={"mastered": True},
        )
        assert marked.status_code == 200, marked.text
        assert marked.json()["mastered"] is True

        # Idempotent second True write succeeds cleanly
        marked_again = client.post(
            "/api/knowledge/nodes/agent-development/tools/mastery",
            json={"mastered": True},
        )
        assert marked_again.status_code == 200
        assert marked_again.json()["mastered"] is True

        # Reflected in graph & node study, isolated by pack, zero pollution of knowledge_tags
        graph_after = client.get("/api/knowledge/graph?pack=agent-development").json()
        assert graph_after["masteredNodeIds"] == ["tools"]
        other_graph = client.get("/api/knowledge/graph?pack=vibe-coding").json()
        assert other_graph["masteredNodeIds"] == []
        assert client.get("/api/knowledge/tags").json() == []

    # Persists across full restart / DB reopen, then toggles back to False
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.get("/api/knowledge/graph?pack=agent-development").json()["masteredNodeIds"] == ["tools"]
        assert client.get("/api/knowledge/nodes/agent-development/tools").json()["mastered"] is True

        cleared = client.post(
            "/api/knowledge/nodes/agent-development/tools/mastery",
            json={"mastered": False},
        )
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["mastered"] is False
        assert client.get("/api/knowledge/graph?pack=agent-development").json()["masteredNodeIds"] == []

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (15,)
        assert db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='node_mastery'"
        ).fetchone() == ("node_mastery",)
        assert db.execute("SELECT COUNT(*) FROM node_mastery").fetchone() == (0,)
        assert db.execute(
            "SELECT status FROM progress WHERE workspace='practice-a' AND step='messages'"
        ).fetchone() == ("completed",)
        assert db.execute(
            "SELECT markdown FROM knowledge_notes WHERE pack_id='agent-development' AND node_id='tools'"
        ).fetchone() == ("## 已有笔记",)



def test_note_compare_and_save(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    path = "/api/knowledge/nodes/agent-development/tools"
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        initial = client.get(path).json()
        draft = {"target": "personal", "markdown": "个人编辑", "revision": initial["personal"]["revision"]}
        saved = client.put(path, json=draft)
        assert saved.status_code == 200, saved.text
        stale = client.put(path, json={**draft, "markdown": "第二个窗口"})
        assert stale.status_code == 409, stale.text
        assert "刷新" in client.put(path, json={"markdown": "旧页面"}).json()["detail"]
        assert client.delete(path).status_code == 409
        revision = saved.json()["personal"]["revision"]
        latest = client.post(path + "/append", json={"markdown": "导师摘记"}).json()
        assert latest["personal"]["revision"] != revision
        assert client.put(path, json={**draft, "revision": revision}).status_code == 409
        assert client.request("DELETE", path, json={"revision": revision}).status_code == 409
        assert "导师摘记" in client.get(path).json()["personal"]["markdown"]
        for text, reason in [("中" * 11000, "32 KiB"), ("a" * 32001, "32000")]:
            failure = client.put(path, json={"target": "material", "revision": latest["revision"], "markdown": text})
            assert failure.status_code == 422 and reason in failure.json()["detail"]
        mixed = "英😀" + "x" * 31998
        result = client.put(path, json={"target": "material", "revision": latest["revision"], "markdown": mixed})
        assert result.status_code == 200 and result.json()["markdown"] == mixed
        changed = client.put(path, json={
            "target": "material", "revision": result.json()["revision"], "markdown": mixed,
            "resources": [{"title": "参考", "url": "https://example.org", "kind": "doc"}],
        })
        assert changed.status_code == 200 and changed.json()["revision"] != result.json()["revision"]
        reset = client.request("DELETE", path, json={"target": "material", "revision": changed.json()["revision"]})
        assert reset.json()["revision"] == initial["revision"]


def test_p37_c_checked_node_material_validation():
    import pytest

    quote = "请求行依次包含方法 GET、请求目标 /guide?lang=zh 与协议版本 HTTP/1.1。"
    data = knowledge_notes.NodeMaterialDraftInput(
        packTitle="HTTP 请求入门",
        nodeTitle="请求行",
        nodeType="concept",
        nodeSummary="标出请求方法、目标与版本。",
        neighbors=[],
        material=f"课程正文：{quote}\r\nHost 首部补充主机名。",
        intent="",
    )

    valid_json = json.dumps(
        {
            "kind": "suggestion",
            "feedback": "已基于提供章节起草微课。",
            "quote": quote,
            "markdown": "## 核心含义\n\n请求行位于请求首行，标明方法、目标与协议版本。\n\n## 适用边界\n\n相对路径目标须结合 Host 首部判断主机。",
            "gaps": ["尚未包含 POST 示例"],
        },
        ensure_ascii=False,
    )
    res = knowledge_notes.checked_node_material(f"```json\n{valid_json}\n```", data)
    assert res.kind == "suggestion"
    assert res.quote == quote
    assert "核心含义" in res.markdown
    assert res.gaps == ["尚未包含 POST 示例"]

    # Reject fabricated quote
    with pytest.raises(ValueError):
        knowledge_notes.checked_node_material(
            json.dumps(
                {
                    "kind": "suggestion",
                    "feedback": "伪造引文",
                    "quote": "材料里不存在的伪造引文",
                    "markdown": "## 核心含义\n\n内容",
                    "gaps": [],
                },
                ensure_ascii=False,
            ),
            data,
        )

    # Reject empty or oversized markdown
    with pytest.raises(ValueError):
        knowledge_notes.checked_node_material(
            json.dumps({"kind": "suggestion", "feedback": "空正文", "quote": quote, "markdown": "   ", "gaps": []}),
            data,
        )
    with pytest.raises(ValueError):
        knowledge_notes.checked_node_material(
            json.dumps(
                {"kind": "suggestion", "feedback": "超长", "quote": quote, "markdown": "中" * 9000, "gaps": []}
            ),
            data,
        )


def test_p37_c_node_material_ai_draft_privacy_whitelist_and_stub(tmp_path, monkeypatch):
    import threading
    import time
    from http.server import BaseHTTPRequestHandler, HTTPServer

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))

    seen_requests: list[dict] = []
    stub_state = {"reply": ""}
    stub_secret = "local-stub-p37c-node-key-88"
    private_secret = "PRIVATE_NOTE_MUST_NEVER_LEAK_P37C_999"

    class StubHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            seen_requests.append(body)
            content = stub_state["reply"]
            chunk1 = {
                "id": "chatcmpl-p37c-nm",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37c",
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
            }
            chunk2 = {
                "id": "chatcmpl-p37c-nm",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37c",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 52, "completion_tokens": 44, "total_tokens": 96},
            }
            payload = (
                f"data: {json.dumps(chunk1, ensure_ascii=False)}\n\n"
                f"data: {json.dumps(chunk2, ensure_ascii=False)}\n\n"
                "data: [DONE]\n\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = HTTPServer(("127.0.0.1", 0), StubHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def wait_node_task(client, pack_id, node_id, run_id):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            res = client.get(f"/api/knowledge/nodes/{pack_id}/{node_id}/ai/tasks/{run_id}")
            assert res.status_code == 200, res.text
            view = res.json()
            if view["status"] in ("completed", "failed", "cancelled"):
                return view
            time.sleep(0.05)
        raise AssertionError("node_material task timed out")

    try:
        with TestClient(app, base_url=BASE) as client:
            # Unauthorized blocked
            assert client.post(
                "/api/knowledge/nodes/agent-development/tools/ai/draft-material",
                json={"mode": "simulated", "material": "测试"},
                headers={"Origin": BASE},
            ).status_code == 403
            pair(client)

            # Create custom zone & publish an in-zone course with a lesson linked to root
            zone = client.post("/api/zones", json={"title": "HTTP 微课测试区", "summary": "HTTP 核心机制"}).json()
            zone_id = zone["packId"]
            lesson_quote = "状态行 HTTP/1.1 404 Not Found 表示服务端未找到目标资源。"
            draft = client.post(
                "/api/author/drafts",
                json={
                    "knowledgePack": zone_id,
                    "title": "HTTP 报文阅读课",
                    "chapters": [
                        {
                            "title": "核对状态行",
                            "objective": "识别 404 状态码并回查请求路径",
                            "markdown": f"本节核对响应状态行。\n{lesson_quote}",
                        }
                    ],
                },
            ).json()
            ch_id = draft["document"]["chapters"][0]["id"]
            doc = draft["document"]
            doc["chapters"][0]["knowledgeIds"] = ["root"]
            saved = client.post(
                f"/api/author/drafts/{draft['id']}",
                json={"revision": draft["revision"], "document": doc},
            ).json()
            pub_prev = client.post(
                f"/api/author/drafts/{draft['id']}/publication",
                json={"revision": saved["revision"]},
            ).json()
            pub = client.post(
                f"/api/author/drafts/{draft['id']}/publish",
                json={"revision": saved["revision"], "token": pub_prev["token"]},
            ).json()
            course_id = pub["publishedId"]

            # Write distinctive private note on (zone_id, root) — MUST NEVER be sent to model
            node_view = client.get(f"/api/knowledge/nodes/{zone_id}/root").json()
            assert client.put(
                f"/api/knowledge/nodes/{zone_id}/root",
                json={
                    "target": "personal",
                    "revision": node_view["personal"]["revision"],
                    "markdown": f"## 我的私密笔记\n\n{private_secret}",
                    "resources": [],
                },
            ).status_code == 200

            # 1. Validation rejections: cross-zone lessonRef (mini-agent belongs to agent-development), missing step, empty material
            assert client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={"mode": "simulated", "lessonRefs": [{"project": "mini-agent", "step": "tools"}]},
            ).status_code == 422
            assert client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={"mode": "simulated", "lessonRefs": [{"project": course_id, "step": "nonexistent-step"}]},
            ).status_code == 422
            assert client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={"mode": "simulated", "lessonRefs": [], "material": "   "},
            ).status_code == 422

            # 2. Offline simulated mode returns insufficient with empty markdown (D-05)
            sim_start = client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={"mode": "simulated", "lessonRefs": [{"project": course_id, "step": ch_id}]},
            )
            assert sim_start.status_code == 200, sim_start.text
            sim_view = wait_node_task(client, zone_id, "root", sim_start.json()["runId"])
            assert sim_view["status"] == "completed"
            assert sim_view["result"]["kind"] == "insufficient"
            assert sim_view["result"]["markdown"] == ""
            assert sim_view["result"]["quote"] is None

            # 3. Configure local 127.0.0.1 OpenAI stub
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p37c",
                    "apiKey": stub_secret,
                },
            ).status_code == 200

            # 4. Real mode via local stub: valid suggestion drafted from linked lesson; assert zero private note & zero credential in stub payload
            stub_state["reply"] = json.dumps(
                {
                    "kind": "suggestion",
                    "feedback": "已根据关联章节起草概念微课。",
                    "quote": lesson_quote,
                    "markdown": "## 核心含义\n\nHTTP 响应状态行使用 404 Not Found 表示未找到目标资源。\n\n## 常见误区\n\n仅凭 404 状态码不能直接判断服务端内部路由细节，需先回查请求路径与 Host。",
                    "gaps": ["尚未覆盖 500 服务端错误"],
                },
                ensure_ascii=False,
            )
            real_start = client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={
                    "mode": "real",
                    "lessonRefs": [{"project": course_id, "step": ch_id}],
                    "intent": "突出常见误区",
                },
            )
            assert real_start.status_code == 200, real_start.text
            real_view = wait_node_task(client, zone_id, "root", real_start.json()["runId"])
            assert real_view["status"] == "completed", real_view
            assert real_view["result"]["kind"] == "suggestion"
            assert real_view["result"]["quote"] == lesson_quote
            assert "核心含义" in real_view["result"]["markdown"]
            assert real_view["result"]["gaps"] == ["尚未覆盖 500 服务端错误"]

            # CRITICAL PRIVACY ASSERTION: request body sent to local stub must NEVER contain private note or API key
            assert len(seen_requests) == 1
            serialized_req = json.dumps(seen_requests[0], ensure_ascii=False)
            assert lesson_quote in serialized_req
            assert private_secret not in serialized_req
            assert "我的私密笔记" not in serialized_req
            assert stub_secret not in serialized_req

            # 5. Fabricated quote from model triggers invalid_author_result
            stub_state["reply"] = json.dumps(
                {
                    "kind": "suggestion",
                    "feedback": "伪造引文测试",
                    "quote": "这段文字在原课程里根本不存在",
                    "markdown": "## 假微课\n\n不应通过校验。",
                    "gaps": [],
                },
                ensure_ascii=False,
            )
            bad_start = client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={"mode": "real", "lessonRefs": [{"project": course_id, "step": ch_id}]},
            )
            assert bad_start.status_code == 200
            bad_view = wait_node_task(client, zone_id, "root", bad_start.json()["runId"])
            assert bad_view["status"] == "failed"
            assert bad_view["reason"] == "invalid_author_result"
            assert bad_view["result"] is None

            # Cross-node task lookup rejected with 404
            assert client.get(
                f"/api/knowledge/nodes/agent-development/tools/ai/tasks/{real_start.json()['runId']}"
            ).status_code == 404
    finally:
        server.shutdown()
        server.server_close()


def test_p37_rev_node_material_zero_notes_sql_linkage_version_and_overlimit(tmp_path, monkeypatch):
    import threading
    import time
    from http.server import BaseHTTPRequestHandler, HTTPServer

    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    stub_secret = "stub-local-p37rev-nm"
    seen_requests: list[dict] = []

    class StubHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            body = json.loads(raw)
            seen_requests.append(body)
            content = json.dumps(
                {
                    "kind": "insufficient",
                    "feedback": "桩校验完成。",
                    "quote": None,
                    "markdown": "",
                    "gaps": [],
                },
                ensure_ascii=False,
            )
            chunk1 = {
                "id": "chatcmpl-p37rev-nm",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37rev",
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
            }
            chunk2 = {
                "id": "chatcmpl-p37rev-nm",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37rev",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 40, "completion_tokens": 20, "total_tokens": 60},
            }
            payload = (
                f"data: {json.dumps(chunk1, ensure_ascii=False)}\n\n"
                f"data: {json.dumps(chunk2, ensure_ascii=False)}\n\n"
                "data: [DONE]\n\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = HTTPServer(("127.0.0.1", 0), StubHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def wait_node_task(client, pack_id, node_id, run_id):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            res = client.get(f"/api/knowledge/nodes/{pack_id}/{node_id}/ai/tasks/{run_id}")
            assert res.status_code == 200, res.text
            view = res.json()
            if view["status"] in ("completed", "failed", "cancelled"):
                return view
            time.sleep(0.05)
        raise AssertionError("node_material task timed out")

    try:
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            zone = client.post("/api/zones", json={"title": "微课边界校验区", "summary": "检验归属与零查询"}).json()
            zone_id = zone["packId"]

            # Add a second node `other-node`
            upd = client.put(
                f"/api/zones/{zone_id}",
                json={
                    "revision": zone["revision"],
                    "title": zone["title"],
                    "summary": zone["summary"],
                    "sources": {},
                    "nodes": [
                        *zone["nodes"],
                        {"id": "other-node", "title": "其他概念", "type": "concept", "summary": "另一个节点", "evidence": [], "projectId": None},
                    ],
                    "edges": [],
                },
            )
            assert upd.status_code == 200, upd.text

            # Publish a course with 3 chapters: ch1 linked to root, ch2 unlinked in same zone, ch3 linked to root (long)
            draft = client.post(
                "/api/author/drafts",
                json={
                    "knowledgePack": zone_id,
                    "title": "微课检验课程",
                    "chapters": [
                        {"title": "已关联长章一", "markdown": "LINKED_ALPHA_START " + ("甲" * 4500)},
                        {"title": "未关联同区章", "markdown": "UNLINKED_SAME_ZONE_SECRET"},
                        {"title": "已关联长章二", "markdown": "LINKED_BETA_START " + ("乙" * 4500)},
                    ],
                },
            ).json()
            ch1_id = draft["document"]["chapters"][0]["id"]
            ch2_id = draft["document"]["chapters"][1]["id"]
            ch3_id = draft["document"]["chapters"][2]["id"]
            doc = draft["document"]
            doc["chapters"][0]["knowledgeIds"] = ["root"]
            doc["chapters"][1]["knowledgeIds"] = []
            doc["chapters"][2]["knowledgeIds"] = ["root"]
            saved = client.post(
                f"/api/author/drafts/{draft['id']}",
                json={"revision": draft["revision"], "document": doc},
            ).json()
            pub_prev = client.post(
                f"/api/author/drafts/{draft['id']}/publication",
                json={"revision": saved["revision"]},
            ).json()
            pub = client.post(
                f"/api/author/drafts/{draft['id']}/publish",
                json={"revision": saved["revision"], "token": pub_prev["token"]},
            ).json()
            course_id = pub["publishedId"]

            # Write private note on root
            root_view = client.get(f"/api/knowledge/nodes/{zone_id}/root").json()
            assert client.put(
                f"/api/knowledge/nodes/{zone_id}/root",
                json={
                    "target": "personal",
                    "revision": root_view["personal"]["revision"],
                    "markdown": "PRIVATE_NOTE_ZERO_SQL_SECRET",
                    "resources": [],
                },
            ).status_code == 200

            # 1. Unlinked chapter in same zone MUST be rejected with 422!
            assert client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={"mode": "simulated", "lessonRefs": [{"project": course_id, "step": ch2_id}]},
            ).status_code == 422

            # Chapter linked to root MUST be rejected when drafting for other-node!
            assert client.post(
                f"/api/knowledge/nodes/{zone_id}/other-node/ai/draft-material",
                json={"mode": "simulated", "lessonRefs": [{"project": course_id, "step": ch1_id}]},
            ).status_code == 422

            # 2. Over 6000 chars without confirmTrim -> 422 (no silent truncation!)
            over_resp = client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={
                    "mode": "simulated",
                    "lessonRefs": [
                        {"project": course_id, "step": ch1_id},
                        {"project": course_id, "step": ch3_id},
                    ],
                },
            )
            assert over_resp.status_code == 422
            assert "6,000 字上限" in over_resp.json()["detail"]

            # 3. Configure local stub & trace SQLite statements during draft-material!
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p37rev",
                    "apiKey": stub_secret,
                },
            ).status_code == 200

            traced_sql: list[str] = []

            def install_trace():
                app.state.manager.history.db.set_trace_callback(traced_sql.append)

            def clear_trace():
                app.state.manager.history.db.set_trace_callback(None)

            client.portal.call(install_trace)
            try:
                ok_resp = client.post(
                    f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                    json={
                        "mode": "real",
                        "lessonRefs": [
                            {"project": course_id, "step": ch1_id},
                            {"project": course_id, "step": ch3_id},
                        ],
                        "material": "PASTED_MICRO_START " + ("丙" * 4500),
                        "confirmTrim": True,
                    },
                )
                assert ok_resp.status_code == 200, ok_resp.text
                ok_view = wait_node_task(client, zone_id, "root", ok_resp.json()["runId"])
                assert ok_view["status"] == "completed"
            finally:
                client.portal.call(clear_trace)

            # CRITICAL SQL TRACE ASSERTION: ZERO queries touching knowledge_notes, node_mastery, or progress!
            forbidden_sql = [
                stmt for stmt in traced_sql
                if any(tbl in stmt.lower() for tbl in ("knowledge_notes", "node_mastery", "from progress"))
            ]
            assert forbidden_sql == [], f"draft-material must NEVER query personal tables, saw: {forbidden_sql}"

            # CRITICAL PAYLOAD ASSERTION: all 3 sources preserved (none dropped to 0), zero private notes
            assert len(seen_requests) == 1
            payload_str = json.dumps(seen_requests[0], ensure_ascii=False)
            assert "LINKED_ALPHA_START" in payload_str
            assert "LINKED_BETA_START" in payload_str
            assert "PASTED_MICRO_START" in payload_str
            assert "PRIVATE_NOTE_ZERO_SQL_SECRET" not in payload_str
            assert "UNLINKED_SAME_ZONE_SECRET" not in payload_str

            # 4. Unlink ch1 from root and republish -> previously valid ref MUST now be rejected with 422!
            doc["chapters"][0]["knowledgeIds"] = []
            saved2 = client.post(
                f"/api/author/drafts/{draft['id']}",
                json={"revision": saved["revision"], "document": doc},
            ).json()
            pub_prev2 = client.post(
                f"/api/author/drafts/{draft['id']}/publication",
                json={"revision": saved2["revision"]},
            ).json()
            assert client.post(
                f"/api/author/drafts/{draft['id']}/publish",
                json={"revision": saved2["revision"], "token": pub_prev2["token"]},
            ).status_code == 200
            assert client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={"mode": "simulated", "lessonRefs": [{"project": course_id, "step": ch1_id}]},
            ).status_code == 422

            # 5. Version mismatch: bump zone pack version in custom_zones -> course published against 1.0.0 is now rejected with 422!
            def bump_zone_version():
                db = app.state.manager.history.db
                row = db.execute("SELECT document FROM custom_zones WHERE id=?", (zone_id,)).fetchone()
                zdoc = json.loads(row[0])
                zdoc["version"] = "2.0.0"
                with db:
                    db.execute("UPDATE custom_zones SET document=? WHERE id=?", (json.dumps(zdoc, ensure_ascii=False), zone_id))

            client.portal.call(bump_zone_version)
            assert client.post(
                f"/api/knowledge/nodes/{zone_id}/root/ai/draft-material",
                json={"mode": "simulated", "lessonRefs": [{"project": course_id, "step": ch3_id}]},
            ).status_code == 422
    finally:
        server.shutdown()
        server.server_close()
