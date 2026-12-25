import sqlite3
import uuid

from fastapi.testclient import TestClient
from test_runs import outcome
from test_security import BASE
from test_workspaces import pair

from backend.app.main import app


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


def test_p37_b_checked_graph_extract_validation_and_filtering():
    import json

    import pytest

    from backend.app.zones import GraphExtractInput, checked_graph_extract

    q_status = "状态码 404 表示未找到资源。"
    q_header = "请求头携带元信息。"
    q_edge = "HTTP 协议通过状态码返回处理结果。"
    q_edge2 = "HTTP 状态码与请求头共同构成报文。"
    material = f"{q_edge}\r\n{q_status}\r\n{q_header}\r\n{q_edge2}"
    ctx = GraphExtractInput(
        zoneTitle="HTTP 协议",
        zoneSummary="网络协议入门",
        existingNodes=[
            {"id": "root", "title": "HTTP 协议", "type": "domain", "locked": True},
            {"id": "client", "title": "客户端", "type": "concept", "locked": True},
        ],
        existingEdges=[
            {"sourceTitle": "HTTP 协议", "kind": "uses", "targetTitle": "客户端"},
        ],
        material=material,
        intent="提取核心节点",
    )

    mixed = {
        "kind": "suggestion",
        "feedback": "已提取有效概念并过滤无效项。",
        "nodes": [
            # Valid new node 1
            {"title": "HTTP 状态码", "type": "concept", "summary": "表示服务端响应状态。", "quote": q_status},
            # Duplicate of locked existing node -> recorded in existingMatches, NOT added
            {"title": "HTTP 协议", "type": "domain", "summary": "试图覆盖内置锁定节点", "quote": q_edge},
            # Bad quote -> filtered
            {"title": "幽灵概念", "type": "concept", "summary": "编造节点", "quote": "材料里根本没有这句话"},
            # Invalid node type -> filtered
            {"title": "非法类型节点", "type": "invalid_type", "summary": "类型非法", "quote": q_header},
            # Valid new node 2
            {"title": "请求头", "type": "concept", "summary": "在 HTTP 报文中传递元信息。", "quote": q_header},
        ],
        "edges": [
            # Valid edge referencing existing locked node -> new node
            {"sourceTitle": "HTTP 协议", "targetTitle": "HTTP 状态码", "kind": "contains", "reason": "包含状态码", "quote": q_edge},
            # Forbidden edge between two locked built-in nodes -> filtered
            {"sourceTitle": "HTTP 协议", "targetTitle": "客户端", "kind": "related_to", "reason": "锁定互连", "quote": q_edge},
            # Self-loop -> filtered
            {"sourceTitle": "HTTP 状态码", "targetTitle": "HTTP 状态码", "kind": "requires", "reason": "自环", "quote": q_status},
            # Dangling endpoint (target filtered out due to bad quote) -> filtered
            {"sourceTitle": "HTTP 状态码", "targetTitle": "幽灵概念", "kind": "uses", "reason": "悬空边", "quote": q_status},
            # Bad quote on edge -> filtered
            {"sourceTitle": "HTTP 状态码", "targetTitle": "请求头", "kind": "related_to", "reason": "假引文边", "quote": "不存在的边引文"},
            # Valid edge between two new nodes
            {"sourceTitle": "HTTP 状态码", "targetTitle": "请求头", "kind": "related_to", "reason": "共同构成报文", "quote": q_edge2},
        ],
        "gaps": ["缺少 TLS 握手细节"],
    }

    # Wrapped in markdown code fence with CRLF
    fenced = f"```json\r\n{json.dumps(mixed, ensure_ascii=False)}\r\n```"
    result = checked_graph_extract(fenced, ctx)
    assert result.kind == "suggestion"
    assert [n.title for n in result.nodes] == ["HTTP 状态码", "请求头"]
    assert [(e.sourceTitle, e.kind, e.targetTitle) for e in result.edges] == [
        ("HTTP 协议", "contains", "HTTP 状态码"),
        ("HTTP 状态码", "related_to", "请求头"),
    ]
    assert result.existingMatches == ["HTTP 协议"]
    assert result.filteredCount == 7
    assert result.gaps == ["缺少 TLS 握手细节"]
    assert result.capacityNote is None

    # All invalid items -> raises ValueError (triggers invalid_author_result)
    all_bad = json.dumps({
        "kind": "suggestion",
        "feedback": "全部幻觉",
        "nodes": [{"title": "假节点", "type": "concept", "summary": "假", "quote": "不在材料中"}],
        "edges": [],
        "gaps": [],
    }, ensure_ascii=False)
    with pytest.raises(ValueError):
        checked_graph_extract(all_bad, ctx)

    # Insufficient never yields adoptable nodes or edges
    insuff = checked_graph_extract(json.dumps({
        "kind": "insufficient",
        "feedback": "材料不足以提取新概念。",
        "nodes": [{"title": "偷渡节点", "type": "concept", "summary": "不应出现", "quote": q_status}],
        "edges": [],
        "gaps": ["请补充正文"],
    }, ensure_ascii=False), ctx)
    assert insuff.kind == "insufficient"
    assert insuff.nodes == []
    assert insuff.edges == []
    assert insuff.gaps == ["请补充正文"]

    # Capacity warning when existing + new exceeds 60 nodes
    full_ctx = ctx.model_copy(update={
        "existingNodes": [{"id": f"n-{i}", "title": f"已有节点 {i}", "type": "concept"} for i in range(59)]
    })
    over_cap = checked_graph_extract(json.dumps({
        "kind": "suggestion",
        "feedback": "超出容量测试",
        "nodes": [
            {"title": "HTTP 状态码", "type": "concept", "summary": "一", "quote": q_status},
            {"title": "请求头", "type": "concept", "summary": "二", "quote": q_header},
        ],
        "edges": [],
    }, ensure_ascii=False), full_ctx)
    assert over_cap.capacityNote is not None
    assert "60" in over_cap.capacityNote


def test_p37_b_zone_ai_extract_security_offline_and_local_stub(tmp_path, monkeypatch):
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    seen_stub_requests: list[dict] = []
    stub_mode = {"reply": ""}
    stub_secret = "sk-p37b-stub-secret-99"

    class StubHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            body = json.loads(raw)
            seen_stub_requests.append(body)
            content = stub_mode["reply"]
            chunk1 = {
                "id": "chatcmpl-p37b-py",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37b",
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
            }
            chunk2 = {
                "id": "chatcmpl-p37b-py",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37b",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 60, "completion_tokens": 30, "total_tokens": 90},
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

    try:
        with TestClient(app, base_url=BASE) as client:
            # Unauthorized request blocked
            assert client.post(
                "/api/zones/agent-development/ai/extract",
                json={"revision": 1, "mode": "simulated", "material": "测试"},
                headers={"Origin": BASE},
            ).status_code == 403
            pair(client)

            # Create two custom zones to test cross-zone isolation
            z1 = client.post("/api/zones", json={"title": "HTTP 协议", "summary": "请求与响应基础"}).json()
            z1_id = z1["packId"]
            z2 = client.post("/api/zones", json={"title": "其他专区", "summary": "跨区隔离"}).json()
            z2_id = z2["packId"]

            # Seed an imported read-only knowledge pack directly in DB to verify 409 rejection
            readonly_knowledge = {
                "id": "readonly-pack",
                "version": "1.0.0",
                "title": "只读知识包",
                "source": "外部导入",
                "rights": "只读",
                "sources": {
                    "s1": {
                        "title": "GitHub",
                        "url": "https://github.com/example/repo",
                        "version": "1.0.0",
                        "verifiedAt": "2026-12-01",
                        "rights": "MIT",
                    }
                },
                "nodes": [
                    {"id": "a", "title": "节点A", "type": "domain", "summary": "摘要A", "evidence": ["s1"]},
                    {"id": "b", "title": "节点B", "type": "concept", "summary": "摘要B", "evidence": ["s1"]},
                ],
                "edges": [
                    {"id": "a.contains.b", "source": "a", "target": "b", "kind": "contains", "reason": "包含", "evidence": ["s1"]},
                ],
            }
            def seed_imported():
                db = app.state.manager.history.db
                with db:
                    db.execute(
                        "INSERT INTO installed_packs VALUES(?,?,?,?,?,?)",
                        (
                            "readonly-pack",
                            "knowledge",
                            "1.0.0",
                            "0" * 64,
                            json.dumps({"kind": "knowledge", "id": "readonly-pack", "title": "只读知识包", "version": "1.0.0", "source": "外部导入", "rights": "只读"}),
                            json.dumps({"knowledge.json": json.dumps(readonly_knowledge, ensure_ascii=False)}),
                        ),
                    )
            client.portal.call(seed_imported)
            assert client.post(
                "/api/zones/readonly-pack/ai/extract",
                json={"revision": 1, "mode": "simulated", "material": "测试材料"},
            ).status_code == 409

            # Add private note on z1 root node (MUST NEVER be sent to model or logs)
            root_study = client.get(f"/api/knowledge/nodes/{z1_id}/root").json()
            assert client.put(
                f"/api/knowledge/nodes/{z1_id}/root",
                json={
                    "target": "personal",
                    "revision": root_study["personal"]["revision"],
                    "markdown": "PRIVATE_NOTE_SECRET_P37B：绝不能泄露给模型或日志的私人想法。",
                    "resources": [],
                },
            ).status_code == 200

            # Create a published course in z1, a draft in z1, and a draft in z2
            d1 = client.post(
                "/api/author/drafts",
                json={
                    "knowledgePack": z1_id,
                    "title": "HTTP 入门课程",
                    "chapters": [
                        {
                            "title": "状态码解析",
                            "objective": "识别常见 HTTP 状态码",
                            "markdown": "HTTP 状态码 404 表示目标资源不存在，500 表示服务端异常。",
                        }
                    ],
                },
            ).json()
            pub_prev = client.post(f"/api/author/drafts/{d1['id']}/publication", json={"revision": d1["revision"]}).json()
            assert client.post(
                f"/api/author/drafts/{d1['id']}/publish",
                json={"revision": d1["revision"], "token": pub_prev["token"]},
            ).status_code == 200
            z1_course_id = d1["id"]

            d1_draft = client.post(
                "/api/author/drafts",
                json={
                    "knowledgePack": z1_id,
                    "title": "请求头草稿",
                    "chapters": [
                        {
                            "title": "认识请求头",
                            "markdown": "HTTP 请求头负责传递 Host、Accept 与授权等元信息。",
                        }
                    ],
                },
            ).json()

            d2_other = client.post(
                "/api/author/drafts",
                json={
                    "knowledgePack": z2_id,
                    "title": "SECRET_OTHER_ZONE_DRAFT_TITLE",
                    "chapters": [{"title": "私密章", "markdown": "SECRET_OTHER_ZONE_BODY"}],
                },
            ).json()

            # Cross-zone course & draft MUST be rejected with 422 and never leak titles
            cross_course = client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 1, "mode": "simulated", "courseIds": ["vibe-coding-starter"]},
            )
            assert cross_course.status_code == 422
            assert "Vibe" not in cross_course.text

            cross_draft = client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 1, "mode": "simulated", "draftIds": [d2_other["id"]]},
            )
            assert cross_draft.status_code == 422
            assert "SECRET_OTHER_ZONE_DRAFT_TITLE" not in cross_draft.text
            assert "SECRET_OTHER_ZONE_BODY" not in cross_draft.text

            # Stale revision -> 409 (custom zone & built-in zone without overlay yet)
            assert client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 2, "mode": "simulated", "material": "测试"},
            ).status_code == 409
            assert client.post(
                "/api/zones/agent-development/ai/extract",
                json={"revision": 2, "mode": "simulated", "material": "测试"},
            ).status_code == 409

            # Empty material -> 422
            assert client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 1, "mode": "simulated", "material": "   "},
            ).status_code == 422

            # Built-in zone at revision 1 (no overlay yet) works in simulated mode -> insufficient with 0 nodes/edges
            builtin_run = client.post(
                "/api/zones/agent-development/ai/extract",
                json={"revision": 1, "mode": "simulated", "material": "智能体循环与工具调度材料"},
            )
            assert builtin_run.status_code == 200, builtin_run.text
            builtin_rid = builtin_run.json()["runId"]
            builtin_state, _ = outcome(client, builtin_rid)
            assert builtin_state["status"] == "completed"
            builtin_task = client.get(f"/api/zones/agent-development/ai/tasks/{builtin_rid}").json()
            assert builtin_task["result"]["kind"] == "insufficient"
            assert builtin_task["result"]["nodes"] == []
            assert builtin_task["result"]["edges"] == []
            # Cross-zone task lookup returns 404
            assert client.get(f"/api/zones/{z1_id}/ai/tasks/{builtin_rid}").status_code == 404

            # Configure local 127.0.0.1 OpenAI-compatible stub
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p37b",
                    "apiKey": stub_secret,
                },
            ).status_code == 200

            # Valid extraction using z1 course + z1 draft + pasted material
            stub_mode["reply"] = json.dumps({
                "kind": "suggestion",
                "feedback": "已从课程、草稿与补充材料提炼状态码和请求头概念。",
                "nodes": [
                    {
                        "title": "HTTP 状态码",
                        "type": "concept",
                        "summary": "标识服务端处理结果，如 404 与 500。",
                        "quote": "HTTP 状态码 404 表示目标资源不存在，500 表示服务端异常。",
                    },
                    {
                        "title": "HTTP 请求头",
                        "type": "concept",
                        "summary": "携带 Host、Accept 与授权等元信息。",
                        "quote": "HTTP 请求头负责传递 Host、Accept 与授权等元信息。",
                    },
                ],
                "edges": [
                    {
                        "sourceTitle": "HTTP 协议",
                        "targetTitle": "HTTP 状态码",
                        "kind": "contains",
                        "reason": "HTTP 协议用状态码反馈结果。",
                        "quote": "HTTP 协议包含状态码与请求头两个核心组成。",
                    },
                    {
                        "sourceTitle": "HTTP 状态码",
                        "targetTitle": "HTTP 请求头",
                        "kind": "related_to",
                        "reason": "两者共同构成完整 HTTP 报文。",
                        "quote": "HTTP 协议包含状态码与请求头两个核心组成。",
                    },
                ],
                "gaps": ["未展开缓存头细节"],
            }, ensure_ascii=False)

            real_resp = client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={
                    "revision": 1,
                    "mode": "real",
                    "courseIds": [z1_course_id],
                    "draftIds": [d1_draft["id"]],
                    "material": "HTTP 协议包含状态码与请求头两个核心组成。",
                    "intent": "聚焦报文核心结构",
                },
            )
            assert real_resp.status_code == 200, real_resp.text
            real_rid = real_resp.json()["runId"]
            real_state, _ = outcome(client, real_rid)
            assert real_state["status"] == "completed", real_state
            real_task = client.get(f"/api/zones/{z1_id}/ai/tasks/{real_rid}").json()
            assert real_task["result"]["kind"] == "suggestion"
            assert [n["title"] for n in real_task["result"]["nodes"]] == ["HTTP 状态码", "HTTP 请求头"]
            assert len(real_task["result"]["edges"]) == 2
            assert real_task["result"]["gaps"] == ["未展开缓存头细节"]

            # Assert zero private notes & zero credentials sent to local model stub
            assert len(seen_stub_requests) == 1
            stub_payload_str = json.dumps(seen_stub_requests[0], ensure_ascii=False)
            assert "HTTP 状态码 404" in stub_payload_str
            assert "HTTP 请求头负责传递" in stub_payload_str
            assert "PRIVATE_NOTE_SECRET_P37B" not in stub_payload_str
            assert stub_secret not in stub_payload_str

            # Assert DB was NOT modified by extract
            z1_after = client.get(f"/api/knowledge/graph?pack={z1_id}").json()
            assert z1_after["revision"] == 1
            assert [n["id"] for n in z1_after["nodes"]] == ["root"]

            # Invalid quote response from stub -> status=failed, reason=invalid_author_result
            stub_mode["reply"] = json.dumps({
                "kind": "suggestion",
                "feedback": "伪造结果",
                "nodes": [{"title": "伪造节点", "type": "concept", "summary": "编造", "quote": "材料中并不存在"}],
                "edges": [],
            }, ensure_ascii=False)
            bad_resp = client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 1, "mode": "real", "material": "真实材料文本"},
            )
            assert bad_resp.status_code == 200
            bad_rid = bad_resp.json()["runId"]
            bad_state, _ = outcome(client, bad_rid)
            assert bad_state["status"] == "failed"
            assert bad_state["reason"] == "invalid_author_result"
            bad_task = client.get(f"/api/zones/{z1_id}/ai/tasks/{bad_rid}").json()
            assert bad_task["result"] is None

        # Verify redacted runs.jsonl has zero private notes, zero material, zero secrets
        raw_log = (profile / "runs.jsonl").read_text(encoding="utf-8")
        assert "PRIVATE_NOTE_SECRET_P37B" not in raw_log
        assert stub_secret not in raw_log
        assert "HTTP 状态码 404" not in raw_log
        assert "graph_extract" in raw_log
    finally:
        server.shutdown()
        server.server_close()


def test_p37_rev_assemble_waterfill_per_chapter_selection_and_overlimit(tmp_path, monkeypatch):
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    from backend.app.zones import _assemble_extract_material

    # 1. Direct water-filling test: 5000 / 4800 / 4700 chars under 6000 budget must NEVER drop any source to 0.
    sec_a = "A" * 5000
    sec_b = "B" * 4800
    sec_c = "C" * 4700
    assembled = _assemble_extract_material([sec_a, sec_b, sec_c], 6000)
    assert len(assembled) <= 6000
    parts = assembled.split("\n\n---\n\n")
    assert len(parts) == 3
    counts = [len(p) for p in parts]
    assert all(c >= 1900 for c in counts), f"Every large source must keep fair share, got {counts}"
    assert parts[0].startswith("AAA") and parts[1].startswith("BBB") and parts[2].startswith("CCC")

    # Mixed short + long sources: short source kept 100%, remaining budget split evenly between long sources.
    mixed = _assemble_extract_material(["S" * 400, "L" * 5000, "M" * 5000], 6000)
    mixed_parts = mixed.split("\n\n---\n\n")
    assert len(mixed_parts) == 3
    assert mixed_parts[0] == "S" * 400
    assert len(mixed_parts[1]) >= 2700 and len(mixed_parts[2]) >= 2700

    # 2. End-to-end API tests: per-chapter selection, unselected chapter excluded, over-6000 422 vs confirmTrim=True, no node id in payload.
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    stub_secret = "stub-local-p37-rev-zones"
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
                    "feedback": "桩已完成载荷接收校验。",
                    "nodes": [],
                    "edges": [],
                    "gaps": [],
                },
                ensure_ascii=False,
            )
            chunk1 = {
                "id": "chatcmpl-p37rev-z",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37rev",
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
            }
            chunk2 = {
                "id": "chatcmpl-p37rev-z",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37rev",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 30, "completion_tokens": 20, "total_tokens": 50},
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

    try:
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            z1 = client.post("/api/zones", json={"title": "按章提取测试区", "summary": "测试按章与超限"}).json()
            z1_id = z1["packId"]
            z2 = client.post("/api/zones", json={"title": "其他分区", "summary": "隔离"}).json()
            z2_id = z2["packId"]

            # 2-chapter draft in z1 + 1-chapter draft in z2
            d1 = client.post(
                "/api/author/drafts",
                json={
                    "knowledgePack": z1_id,
                    "title": "两章排错草稿",
                    "chapters": [
                        {"title": "未选第一章", "markdown": "UNSELECTED_CH1_MARKER_P37REV"},
                        {"title": "已选第二章", "markdown": "SELECTED_CH2_MARKER_P37REV"},
                    ],
                },
            ).json()
            ch1_id = d1["document"]["chapters"][0]["id"]
            ch2_id = d1["document"]["chapters"][1]["id"]

            d2 = client.post(
                "/api/author/drafts",
                json={
                    "knowledgePack": z2_id,
                    "title": "跨区草稿",
                    "chapters": [{"title": "他区章", "markdown": "OTHER_ZONE_SECRET"}],
                },
            ).json()
            d2_ch_id = d2["document"]["chapters"][0]["id"]

            # Publish a 2-chapter long course in z1 to test over-6000 blocking and confirmTrim=True
            long_draft = client.post(
                "/api/author/drafts",
                json={
                    "knowledgePack": z1_id,
                    "title": "长篇课程",
                    "chapters": [
                        {"title": "长章甲", "markdown": "LONG_CHAPTER_ALPHA_START " + ("甲" * 4500)},
                        {"title": "长章乙", "markdown": "LONG_CHAPTER_BETA_START " + ("乙" * 4500)},
                    ],
                },
            ).json()
            lch1_id = long_draft["document"]["chapters"][0]["id"]
            lch2_id = long_draft["document"]["chapters"][1]["id"]
            pub_prev = client.post(
                f"/api/author/drafts/{long_draft['id']}/publication",
                json={"revision": long_draft["revision"]},
            ).json()
            assert client.post(
                f"/api/author/drafts/{long_draft['id']}/publish",
                json={"revision": long_draft["revision"], "token": pub_prev["token"]},
            ).status_code == 200
            long_course_id = long_draft["id"]

            # Ownership checks for chapter refs -> 422
            assert client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 1, "mode": "simulated", "draftChapters": [{"draftId": d2["id"], "chapterId": d2_ch_id}]},
            ).status_code == 422
            assert client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 1, "mode": "simulated", "draftChapters": [{"draftId": d1["id"], "chapterId": "missing-ch"}]},
            ).status_code == 422
            assert client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 1, "mode": "simulated", "courseChapters": [{"courseId": "mini-agent", "stepId": "messages"}]},
            ).status_code == 422
            assert client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={"revision": 1, "mode": "simulated", "courseChapters": [{"courseId": long_course_id, "stepId": "missing-step"}]},
            ).status_code == 422

            # Over 6000 chars without confirmTrim -> 422 (no silent truncation!)
            over_resp = client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={
                    "revision": 1,
                    "mode": "simulated",
                    "courseChapters": [
                        {"courseId": long_course_id, "stepId": lch1_id},
                        {"courseId": long_course_id, "stepId": lch2_id},
                    ],
                },
            )
            assert over_resp.status_code == 422
            assert "6,000 字上限" in over_resp.json()["detail"]

            # Configure local stub
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p37rev",
                    "apiKey": stub_secret,
                },
            ).status_code == 200

            # Select ONLY ch2 of d1 -> stub payload MUST contain ch2, MUST NOT contain ch1, and existingNodes MUST omit internal id!
            sel_resp = client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={
                    "revision": 1,
                    "mode": "real",
                    "draftChapters": [{"draftId": d1["id"], "chapterId": ch2_id}],
                },
            )
            assert sel_resp.status_code == 200, sel_resp.text
            sel_state, _ = outcome(client, sel_resp.json()["runId"])
            assert sel_state["status"] == "completed"
            assert len(seen_requests) == 1
            payload_1 = json.dumps(seen_requests[0], ensure_ascii=False)
            assert "SELECTED_CH2_MARKER_P37REV" in payload_1
            assert "UNSELECTED_CH1_MARKER_P37REV" not in payload_1
            assert '"id":"root"' not in payload_1 and '"id": "root"' not in payload_1

            # Over 6000 chars WITH confirmTrim=True -> BOTH long chapters + pasted text appear (none silently dropped to 0!)
            trim_resp = client.post(
                f"/api/zones/{z1_id}/ai/extract",
                json={
                    "revision": 1,
                    "mode": "real",
                    "courseChapters": [
                        {"courseId": long_course_id, "stepId": lch1_id},
                        {"courseId": long_course_id, "stepId": lch2_id},
                    ],
                    "material": "PASTED_SOURCE_START " + ("丙" * 4500),
                    "confirmTrim": True,
                },
            )
            assert trim_resp.status_code == 200, trim_resp.text
            trim_state, _ = outcome(client, trim_resp.json()["runId"])
            assert trim_state["status"] == "completed"
            assert len(seen_requests) == 2
            payload_2 = json.dumps(seen_requests[1], ensure_ascii=False)
            assert "LONG_CHAPTER_ALPHA_START" in payload_2
            assert "LONG_CHAPTER_BETA_START" in payload_2
            assert "PASTED_SOURCE_START" in payload_2
            assert ch1_id not in payload_2
    finally:
        server.shutdown()
        server.server_close()


