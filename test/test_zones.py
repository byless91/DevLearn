import sqlite3
import uuid

from fastapi.testclient import TestClient

from backend.app.main import app
from test_runs import outcome
from test_security import BASE
from test_workspaces import pair


def test_db_v7_to_v8_migration_and_builtin_vibe_coding_zone(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    profile.mkdir()
    with sqlite3.connect(profile / "learning.db") as db:
        db.executescript("""
        PRAGMA user_version=7;
        CREATE TABLE progress (workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step));
        INSERT INTO progress VALUES('practice-a','tools','completed');
        """)
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    with TestClient(app, base_url=BASE) as client:
        assert client.get("/api/zones").status_code == 403
        pair(client)

        zones = client.get("/api/zones").json()
        by_id = {item["id"]: item for item in zones}
        assert {"agent-development", "vibe-coding"} <= by_id.keys()
        assert by_id["agent-development"]["zoneKind"] == "builtin"
        assert by_id["agent-development"]["editable"] is False
        assert by_id["vibe-coding"]["zoneKind"] == "builtin"
        assert by_id["vibe-coding"]["editable"] is False
        assert by_id["vibe-coding"]["nodeCount"] >= 12
        assert by_id["vibe-coding"]["courseCount"] == 1

        # Built-in Vibe Coding graph & read-only course.
        vibe_graph = client.get("/api/knowledge/graph?pack=vibe-coding").json()
        assert vibe_graph["packId"] == "vibe-coding"
        assert vibe_graph["zoneKind"] == "builtin"
        assert vibe_graph["editable"] is False
        assert len(vibe_graph["nodes"]) >= 12
        assert any(link["project"] == "vibe-coding-starter" for link in vibe_graph["lessons"]["vibe-coding-starter"])

        vibe_course = client.get("/api/projects/vibe-coding-starter?workspace=practice-a").json()
        assert vibe_course["builtIn"] is False
        assert vibe_course["knowledgePack"] == "vibe-coding"
        assert len(vibe_course["lessons"]) == 3
        assert len(vibe_course["resources"]) >= 2
        assert all(item["url"].startswith("https://") for item in vibe_course["resources"])

        # Mini Agent also exposes curated reference resources and keeps v7 progress intact.
        mini = client.get("/api/projects/mini-agent?workspace=practice-a").json()
        assert mini["builtIn"] is True
        assert mini["progress"]["tools"] == "completed"
        assert len(mini["resources"]) >= 2

        # Security boundary: vibe-coding-starter cannot be removed and cannot use real/exercise/disk/check privileges.
        assert client.post(
            "/api/packs/vibe-coding-starter/remove",
            json={"kind": "project", "version": "1.0.0"},
        ).status_code == 409
        base_run = {
            "project": "vibe-coding-starter",
            "step": "spec-first",
            "workspace": "practice-a",
            "packVersion": "1.0.0",
        }
        for forbidden in (
            {"mode": "real"},
            {"exercise": True},
            {"testToken": str(uuid.uuid4())},
            {"disk": {"revision": "0" * 64, "tutorMode": "assist"}},
        ):
            denied = client.post("/api/runs", json={**base_run, "key": str(uuid.uuid4()), **forbidden})
            assert denied.status_code == 422

        # Offline tutor run on vibe-coding-starter works normally.
        run_resp = client.post("/api/runs", json={**base_run, "key": str(uuid.uuid4())})
        assert run_resp.status_code == 200, run_resp.text
        state, _ = outcome(client, run_resp.json()["runId"])
        assert state["status"] == "completed"
        assert "spec.md" in state["text"]

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (8,)
        assert db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='custom_zones'"
        ).fetchone() == ("custom_zones",)


def test_custom_zone_crud_clone_ref_protection_and_restart(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        assert client.post("/api/zones", json={"title": "未授权专区"}, headers={"Origin": BASE}).status_code == 403
        pair(client)
        assert client.post(
            "/api/zones",
            json={"title": "坏令牌专区"},
            headers={"X-CSRF-Token": "bad"},
        ).status_code == 403

        # Built-in zones cannot be edited or deleted directly.
        assert client.put(
            "/api/zones/vibe-coding",
            json={
                "revision": 1,
                "title": "篡改内置",
                "summary": "",
                "sources": {},
                "nodes": [{"id": "root", "title": "根", "type": "domain", "summary": "摘要"}],
                "edges": [],
            },
        ).status_code == 409
        assert client.post("/api/zones/vibe-coding/remove", json={"revision": 1}).status_code == 409

        # Clone built-in vibe-coding zone into an editable custom zone.
        cloned_resp = client.post("/api/zones", json={"cloneFrom": "vibe-coding"})
        assert cloned_resp.status_code == 200, cloned_resp.text
        cloned = cloned_resp.json()
        assert cloned["zoneKind"] == "custom"
        assert cloned["editable"] is True
        assert cloned["revision"] == 1
        assert len(cloned["nodes"]) >= 12
        assert cloned["packId"] != "vibe-coding"

        # Create a blank custom zone.
        blank_resp = client.post("/api/zones", json={"title": "系统设计", "summary": "高可用与分布式基础"})
        assert blank_resp.status_code == 200, blank_resp.text
        zone = blank_resp.json()
        zone_id = zone["packId"]
        assert zone["editable"] is True
        assert zone["revision"] == 1
        assert [node["id"] for node in zone["nodes"]] == ["root"]

        # Reject invalid source URL (javascript: and http://).
        for bad_url in ("javascript:alert(1)", "http://example.com/doc", "https://bad host/path"):
            bad = client.put(
                f"/api/zones/{zone_id}",
                json={
                    "revision": 1,
                    "title": "系统设计",
                    "summary": "高可用",
                    "sources": {"s1": {"title": "坏链接", "url": bad_url}},
                    "nodes": [{"id": "root", "title": "系统设计", "type": "domain", "summary": "核心领域", "evidence": ["s1"]}],
                    "edges": [],
                },
            )
            assert bad.status_code == 422

        # Add node, edge, and arbitrary valid HTTPS source.
        updated_resp = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": 1,
                "title": "系统设计进阶",
                "summary": "分布式与缓存策略",
                "sources": {
                    "ref-doc": {
                        "title": "Python 官方文档",
                        "url": "https://docs.python.org/3/",
                        "version": "3.x",
                        "rights": "文档引证",
                    }
                },
                "nodes": [
                    {"id": "root", "title": "系统设计", "type": "domain", "summary": "总览", "evidence": ["ref-doc"]},
                    {"id": "cache", "title": "多级缓存", "type": "concept", "summary": "本地与分布式缓存分层", "evidence": []},
                    {"id": "queue", "title": "异步队列", "type": "architecture", "summary": "削峰填谷与解耦", "evidence": []},
                ],
                "edges": [
                    {
                        "id": "root.contains.cache",
                        "source": "root",
                        "target": "cache",
                        "kind": "contains",
                        "reason": "缓存是高并发系统设计的核心模块。",
                        "evidence": [],
                    },
                    {
                        "id": "root.contains.queue",
                        "source": "root",
                        "target": "queue",
                        "kind": "contains",
                        "reason": "异步队列用于解耦耗时任务。",
                        "evidence": [],
                    },
                ],
            },
        )
        assert updated_resp.status_code == 200, updated_resp.text
        updated = updated_resp.json()
        assert updated["revision"] == 2
        assert len(updated["nodes"]) == 3
        assert len(updated["edges"]) == 2

        # Stale revision -> 409 conflict.
        assert client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": 1,
                "title": "旧版本覆盖",
                "summary": "",
                "sources": updated["sources"],
                "nodes": updated["nodes"],
                "edges": updated["edges"],
            },
        ).status_code == 409

        # Add personal tag on custom node `queue`.
        assert client.post(
            "/api/knowledge/tags",
            json={"packId": zone_id, "packVersion": "1.0.0", "nodeId": "queue", "name": "核心考点", "action": "add"},
        ).status_code == 200

        # Explain relation on custom edge with empty evidence succeeds (citations: []).
        explain_resp = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "step": "tools",
                "relation": {"id": "root.contains.cache", "graphVersion": "1.0.0", "graphId": zone_id},
            },
        )
        assert explain_resp.status_code == 200, explain_resp.text
        rel_state, _ = outcome(client, explain_resp.json()["runId"])
        assert rel_state["status"] == "completed"
        assert rel_state["context"]["relation"]["citations"] == []

        # Create a draft in the custom zone referencing both `cache` and `queue`.
        draft = client.post("/api/author/drafts", json={"knowledgePack": zone_id}).json()
        draft_id = draft["id"]
        doc = draft["document"]
        assert doc["knowledgePack"] == zone_id
        doc.update(
            title="缓存与队列实战",
            objective="理解缓存与队列的边界",
            source="个人自编",
            rights="本机学习",
        )
        doc["chapters"][0].update(
            title="第一章 缓存分层",
            objective="区分本地缓存与共享缓存",
            markdown="本章讲解多级缓存与异步队列。",
            knowledgeIds=["cache", "queue"],
            exercise={"prompt": "何时引入异步队列？", "answer": "耗时解耦与削峰时", "rationale": "避免阻塞主链路"},
        )
        assert client.post(f"/api/author/drafts/{draft_id}", json={"revision": 1, "document": doc}).status_code == 200

        # Deleting node `queue` referenced by draft without pruneDraftRefs -> 409 listing draft title.
        drop_queue_payload = {
            "revision": 2,
            "title": "系统设计进阶",
            "summary": "分布式与缓存策略",
            "sources": updated["sources"],
            "nodes": [n for n in updated["nodes"] if n["id"] != "queue"],
            "edges": [e for e in updated["edges"] if e["target"] != "queue"],
        }
        blocked_draft = client.put(f"/api/zones/{zone_id}", json=drop_queue_payload)
        assert blocked_draft.status_code == 409
        assert "缓存与队列实战" in blocked_draft.json()["detail"]

        # With pruneDraftRefs=True -> succeeds, strips `queue` from draft, and removes `queue` tag.
        pruned = client.put(f"/api/zones/{zone_id}", json={**drop_queue_payload, "pruneDraftRefs": True})
        assert pruned.status_code == 200, pruned.text
        assert pruned.json()["revision"] == 3
        refreshed_draft = client.get(f"/api/author/drafts/{draft_id}").json()
        assert refreshed_draft["revision"] == 3
        assert refreshed_draft["document"]["chapters"][0]["knowledgeIds"] == ["cache"]
        assert client.get("/api/knowledge/tags").json() == []

        # Publish the draft referencing `cache`.
        pub = client.post(f"/api/author/drafts/{draft_id}/publication", json={"revision": 3}).json()
        assert pub["issues"] == []
        assert client.post(
            f"/api/author/drafts/{draft_id}/publish",
            json={"revision": 3, "token": pub["token"]},
        ).status_code == 200

        # Deleting node `cache` referenced by published course -> 409 listing course title.
        blocked_course = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": 3,
                "title": "系统设计进阶",
                "summary": "",
                "sources": updated["sources"],
                "nodes": [n for n in pruned.json()["nodes"] if n["id"] != "cache"],
                "edges": [],
                "pruneDraftRefs": True,
            },
        )
        assert blocked_course.status_code == 409
        assert "缓存与队列实战" in blocked_course.json()["detail"]

        # Removing custom zone while course or draft references it -> 409.
        assert client.post(f"/api/zones/{zone_id}/remove", json={"revision": 3}).status_code == 409

    # Restart persistence check.
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        restored = client.get(f"/api/knowledge/graph?pack={zone_id}").json()
        assert restored["title"] == "系统设计进阶"
        assert restored["revision"] == 3
        assert {n["id"] for n in restored["nodes"]} == {"root", "cache"}
        assert any(link["project"] == draft_id for link in restored["lessons"]["cache"])

        # Remove published course & draft -> now custom zone can be removed cleanly.
        assert client.post(f"/api/packs/{draft_id}/remove", json={"kind": "project", "version": "1.0.0"}).status_code == 200
        assert client.post(f"/api/zones/{zone_id}/remove", json={"revision": 3}).status_code == 409
        assert client.post(f"/api/author/drafts/{draft_id}/delete", json={"revision": 3}).status_code == 200
        assert client.post(f"/api/zones/{zone_id}/remove", json={"revision": 2}).status_code == 409
        removed = client.post(f"/api/zones/{zone_id}/remove", json={"revision": 3})
        assert removed.status_code == 200, removed.text
        assert removed.json() == {"removed": True, "id": zone_id}
        assert client.get(f"/api/knowledge/graph?pack={zone_id}").status_code == 404
