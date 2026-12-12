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
        assert by_id["agent-development"]["editable"] is True
        assert by_id["agent-development"]["revision"] == 1
        assert by_id["vibe-coding"]["zoneKind"] == "builtin"
        assert by_id["vibe-coding"]["editable"] is True
        assert by_id["vibe-coding"]["revision"] == 1
        assert by_id["vibe-coding"]["nodeCount"] >= 12
        assert by_id["vibe-coding"]["courseCount"] == 1

        # Built-in Vibe Coding graph & read-only course.
        vibe_graph = client.get("/api/knowledge/graph?pack=vibe-coding").json()
        assert vibe_graph["packId"] == "vibe-coding"
        assert vibe_graph["zoneKind"] == "builtin"
        assert vibe_graph["editable"] is True
        assert vibe_graph["revision"] == 1
        assert len(vibe_graph["nodes"]) >= 12
        assert set(vibe_graph["lockedNodeIds"]) == {n["id"] for n in vibe_graph["nodes"]}
        assert set(vibe_graph["lockedEdgeIds"]) == {e["id"] for e in vibe_graph["edges"]}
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
        assert db.execute("PRAGMA user_version").fetchone() == (14,)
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
        assert removed.json() == {
            "removed": True,
            "id": zone_id,
            "removedCourseIds": [],
            "removedDraftIds": [],
        }
        assert client.get(f"/api/knowledge/graph?pack={zone_id}").status_code == 404


def test_builtin_zone_incremental_edit_lock_and_persistence(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    with TestClient(app, base_url=BASE) as client:
        pair(client)

        vibe = client.get("/api/knowledge/graph?pack=vibe-coding").json()
        base_node_count = len(vibe["nodes"])
        base_edge_count = len(vibe["edges"])
        assert vibe["editable"] is True
        assert vibe["revision"] == 1
        assert len(vibe["lockedNodeIds"]) == base_node_count
        assert len(vibe["lockedEdgeIds"]) == base_edge_count

        agent = client.get("/api/knowledge/graph?pack=agent-development").json()
        assert agent["editable"] is True
        assert agent["revision"] == 1
        assert len(agent["lockedNodeIds"]) == len(agent["nodes"])
        assert len(agent["lockedEdgeIds"]) == len(agent["edges"])

        def payload_from(graph, **overrides):
            base = {
                "revision": graph["revision"],
                "title": graph["title"],
                "summary": graph["summary"],
                "sources": graph["sources"],
                "nodes": graph["nodes"],
                "edges": graph["edges"],
            }
            base.update(overrides)
            return base

        # 1. Rejections on built-in locks: title/summary tamper, delete/edit built-in node, delete/edit built-in edge, edge between two built-in nodes, and delete zone.
        assert client.put("/api/zones/vibe-coding", json=payload_from(vibe, title="改名内置")).status_code == 409
        assert client.put("/api/zones/vibe-coding", json=payload_from(vibe, summary="改简介")).status_code == 409

        dropped_node_id = vibe["nodes"][-1]["id"]
        assert client.put(
            "/api/zones/vibe-coding",
            json=payload_from(
                vibe,
                nodes=[n for n in vibe["nodes"] if n["id"] != dropped_node_id],
                edges=[e for e in vibe["edges"] if e["source"] != dropped_node_id and e["target"] != dropped_node_id],
            ),
        ).status_code == 409

        edited_nodes = [dict(n) for n in vibe["nodes"]]
        edited_nodes[0]["title"] = "被篡改的节点名"
        assert client.put("/api/zones/vibe-coding", json=payload_from(vibe, nodes=edited_nodes)).status_code == 409

        assert client.put("/api/zones/vibe-coding", json=payload_from(vibe, edges=vibe["edges"][1:])).status_code == 409

        edited_edges = [dict(e) for e in vibe["edges"]]
        edited_edges[0]["reason"] = "被篡改的关系理由"
        assert client.put("/api/zones/vibe-coding", json=payload_from(vibe, edges=edited_edges)).status_code == 409

        builtin_a, builtin_b = vibe["nodes"][0]["id"], vibe["nodes"][1]["id"]
        forbidden_edge = {
            "id": f"{builtin_a}.alternative_to.{builtin_b}",
            "source": builtin_a,
            "target": builtin_b,
            "kind": "alternative_to",
            "reason": "试图更改内置节点之间的关系",
            "evidence": [],
        }
        assert client.put(
            "/api/zones/vibe-coding",
            json=payload_from(vibe, edges=[*vibe["edges"], forbidden_edge]),
        ).status_code == 409

        assert client.post("/api/zones/vibe-coding/remove", json={"revision": 1}).status_code == 409

        # 2. Valid incremental addition on both vibe-coding and agent-development.
        custom_node = {
            "id": "my-idea",
            "title": "我的提示词清单",
            "type": "pattern",
            "summary": "沉淀个人高频 AI 协作检查清单。",
            "evidence": [],
            "projectId": None,
        }
        custom_edge = {
            "id": "my-idea.related_to.vibe-coding",
            "source": "my-idea",
            "target": "vibe-coding",
            "kind": "related_to",
            "reason": "个人协作清单直接服务于 Vibe Coding 主线。",
            "evidence": [],
        }
        saved_resp = client.put(
            "/api/zones/vibe-coding",
            json=payload_from(
                vibe,
                nodes=[*vibe["nodes"], custom_node],
                edges=[*vibe["edges"], custom_edge],
            ),
        )
        assert saved_resp.status_code == 200, saved_resp.text
        saved = saved_resp.json()
        assert saved["revision"] == 2
        assert len(saved["nodes"]) == base_node_count + 1
        assert len(saved["edges"]) == base_edge_count + 1
        assert "my-idea" not in saved["lockedNodeIds"]
        assert custom_edge["id"] not in saved["lockedEdgeIds"]

        # Incremental addition on agent-development (22 -> 23 nodes) also works.
        agent_node = {
            "id": "my-eval",
            "title": "个人评测集",
            "type": "pattern",
            "summary": "记录自己的 Agent 回归样本。",
            "evidence": [],
            "projectId": None,
        }
        agent_edge = {
            "id": "my-eval.related_to.tools",
            "source": "my-eval",
            "target": "tools",
            "kind": "related_to",
            "reason": "针对工具调用链路做回归评测。",
            "evidence": [],
        }
        agent_saved = client.put(
            "/api/zones/agent-development",
            json=payload_from(
                agent,
                nodes=[*agent["nodes"], agent_node],
                edges=[*agent["edges"], agent_edge],
            ),
        )
        assert agent_saved.status_code == 200, agent_saved.text
        assert agent_saved.json()["revision"] == 2
        assert len(agent_saved.json()["nodes"]) == len(agent["nodes"]) + 1

        # list_zones does not duplicate built-in zones and reflects updated nodeCount & revision.
        zones = client.get("/api/zones").json()
        vibe_entries = [z for z in zones if z["id"] == "vibe-coding"]
        assert len(vibe_entries) == 1
        assert vibe_entries[0]["zoneKind"] == "builtin"
        assert vibe_entries[0]["editable"] is True
        assert vibe_entries[0]["revision"] == 2
        assert vibe_entries[0]["nodeCount"] == base_node_count + 1

        # Newly added node works in NodeStudy & personal notes + tags.
        node_study = client.get("/api/knowledge/nodes/vibe-coding/my-idea")
        assert node_study.status_code == 200, node_study.text
        assert node_study.json()["title"] == "我的提示词清单"
        assert client.put(
            "/api/knowledge/nodes/vibe-coding/my-idea",
            json={
                "target": "personal", "revision": client.get("/api/knowledge/nodes/vibe-coding/my-idea").json()["personal"]["revision"],
                "markdown": "## 我的笔记\n\n每次改动前先写验收标准。", "resources": [],
            },
        ).status_code == 200
        assert client.post(
            "/api/knowledge/tags",
            json={"packId": "vibe-coding", "packVersion": "1.0.0", "nodeId": "my-idea", "name": "个人想法", "action": "add"},
        ).status_code == 200

    # 3. Restart persistence + deleting user-added custom node cleans up notes and tags.
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        restored = client.get("/api/knowledge/graph?pack=vibe-coding").json()
        assert restored["revision"] == 2
        assert any(n["id"] == "my-idea" for n in restored["nodes"])
        assert restored["notedNodeIds"] == ["my-idea"]

        cleaned_resp = client.put(
            "/api/zones/vibe-coding",
            json={
                "revision": 2,
                "title": restored["title"],
                "summary": restored["summary"],
                "sources": restored["sources"],
                "nodes": [n for n in restored["nodes"] if n["id"] != "my-idea"],
                "edges": [e for e in restored["edges"] if e["source"] != "my-idea" and e["target"] != "my-idea"],
            },
        )
        assert cleaned_resp.status_code == 200, cleaned_resp.text
        cleaned = cleaned_resp.json()
        assert cleaned["revision"] == 3
        assert len(cleaned["nodes"]) == base_node_count
        assert cleaned["notedNodeIds"] == []
        assert client.get("/api/knowledge/tags").json() == []

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (14,)


def test_custom_zone_cascade_remove_courses_drafts_notes_tags_and_digests(tmp_path, monkeypatch):
    profile = tmp_path / "profile-cascade"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    with TestClient(app, base_url=BASE) as client:
        pair(client)

        # Built-in zone STILL cannot be deleted even with cascade=True.
        assert client.post(
            "/api/zones/agent-development/remove",
            json={"revision": 1, "cascade": True},
        ).status_code == 409

        # Create a custom zone with a published course, a second unpublished draft, note, tag, and digests.
        created = client.post("/api/zones", json={"title": "级联删除专区", "summary": "测试一键级联清理"})
        assert created.status_code == 200, created.text
        zone = created.json()
        zone_id = zone["packId"]

        d1 = client.post("/api/author/drafts", json={"knowledgePack": zone_id}).json()
        doc1 = d1["document"]
        doc1["title"] = "专区内置课程一"
        doc1["chapters"][0]["title"] = "第一章"
        doc1["chapters"][0]["markdown"] = "课程一正文。"
        doc1["chapters"][0]["knowledgeIds"] = ["root"]
        saved1 = client.post(f"/api/author/drafts/{d1['id']}", json={"revision": d1["revision"], "document": doc1}).json()
        pub_prev = client.post(f"/api/author/drafts/{d1['id']}/publication", json={"revision": saved1["revision"]}).json()
        pub_resp = client.post(
            f"/api/author/drafts/{d1['id']}/publish",
            json={"revision": saved1["revision"], "token": pub_prev["token"]},
        )
        assert pub_resp.status_code == 200, pub_resp.text
        published_course_id = pub_resp.json()["publishedId"]

        d2 = client.post("/api/author/drafts", json={"knowledgePack": zone_id}).json()
        doc2 = d2["document"]
        doc2["title"] = "未发布草稿二"
        assert client.post(
            f"/api/author/drafts/{d2['id']}",
            json={"revision": d2["revision"], "document": doc2},
        ).status_code == 200

        assert client.put(
            f"/api/knowledge/nodes/{zone_id}/root",
            json={
                "target": "personal", "revision": client.get(f"/api/knowledge/nodes/{zone_id}/root").json()["personal"]["revision"],
                "markdown": "## 自定义微课\n\n随专区一并删除。", "resources": [],
            },
        ).status_code == 200
        assert client.post(
            "/api/knowledge/tags",
            json={"packId": zone_id, "packVersion": "1.0.0", "nodeId": "root", "name": "待清理标签", "action": "add"},
        ).status_code == 200
        assert client.post(
            f"/api/knowledge/nodes/{zone_id}/root/mastery",
            json={"mastered": True},
        ).status_code == 200

        with sqlite3.connect(profile / "learning.db") as seed_db:
            seed_db.execute(
                "INSERT OR REPLACE INTO project_digests VALUES(?,?,?,?,?,?)",
                (published_course_id, "local", "C:\\tmp", "2026-12-06T00:00:00Z", "{}", "{}"),
            )
            seed_db.execute(
                "INSERT OR REPLACE INTO project_digests VALUES(?,?,?,?,?,?)",
                (f"course:{published_course_id}", "local", "C:\\tmp", "2026-12-06T00:00:00Z", "{}", "{}"),
            )
            seed_db.execute(
                "INSERT OR REPLACE INTO project_digests VALUES(?,?,?,?,?,?)",
                (f"node:{zone_id}:root", "local", "C:\\tmp", "2026-12-06T00:00:00Z", "{}", "{}"),
            )

        # Default cascade=False MUST still reject with 409.
        assert client.post(f"/api/zones/{zone_id}/remove", json={"revision": 1}).status_code == 409
        assert client.post(f"/api/zones/{zone_id}/remove", json={"revision": 1, "cascade": False}).status_code == 409

        # Stale revision with cascade=True rejects with 409.
        assert client.post(f"/api/zones/{zone_id}/remove", json={"revision": 2, "cascade": True}).status_code == 409

        # cascade=True atomically deletes zone + courses + drafts + notes + tags + digests.
        cascaded = client.post(f"/api/zones/{zone_id}/remove", json={"revision": 1, "cascade": True})
        assert cascaded.status_code == 200, cascaded.text
        payload = cascaded.json()
        assert payload["removed"] is True
        assert payload["id"] == zone_id
        assert payload["removedCourseIds"] == [published_course_id]
        assert set(payload["removedDraftIds"]) == {d1["id"], d2["id"]}

        assert client.get(f"/api/knowledge/graph?pack={zone_id}").status_code == 404
        assert client.get(f"/api/projects/{published_course_id}?workspace=practice-a").status_code == 404
        assert client.get("/api/author/drafts").json() == []
        assert client.get("/api/knowledge/tags").json() == []
        # Built-in courses remain untouched.
        assert client.get("/api/projects/mini-agent?workspace=practice-a").status_code == 200

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (14,)
        assert db.execute("SELECT COUNT(*) FROM knowledge_notes WHERE pack_id=?", (zone_id,)).fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM node_mastery WHERE pack_id=?", (zone_id,)).fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM project_digests").fetchone()[0] == 0

