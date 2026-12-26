import hashlib
import io
import json
import os
import sqlite3
import subprocess
import sys
import zipfile
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_security import BASE
from test_workspaces import pair

from backend.app import maintenance
from backend.app.main import app
from backend.app.memory import build_fts_query, tokenize_for_fts
from backend.app.storage import CURRENT_DB_VERSION, History

CARDS = "/api/memory/cards"
OVERVIEW = "/api/memory/overview"


def test_p41a_no_circular_imports():
    repo_root = Path(__file__).resolve().parents[1]
    for mod in (
        "backend.app.memory",
        "backend.app.storage",
        "backend.app.maintenance",
        "backend.app.knowledge_notes",
        "backend.app.zones",
        "backend.app.zone_bundles",
        "backend.app.packs",
        "backend.app.main",
    ):
        proc = subprocess.run(
            [sys.executable, "-c", f"import {mod}"],
            cwd=str(repo_root),
            env={**os.environ, "PYTHONPATH": str(repo_root)},
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"import {mod} failed: {proc.stderr}"


def test_p41a_migrations_v13_v14_to_v15_and_fts_backfill(tmp_path):
    assert CURRENT_DB_VERSION == 15

    # 1. Realistic v13 DB (no legacy column, no knowledge_materials) -> v14 -> v15 cleanly.
    v13_dir = tmp_path / "v13"
    v13_dir.mkdir()
    with sqlite3.connect(v13_dir / "learning.db") as db:
        db.executescript(
            """
            PRAGMA user_version = 13;
            CREATE TABLE progress (workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step));
            CREATE TABLE knowledge_notes (
                pack_id TEXT NOT NULL, node_id TEXT NOT NULL, markdown TEXT NOT NULL,
                resources TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(pack_id, node_id)
            );
            INSERT INTO progress VALUES('practice-a','tools','completed');
            INSERT INTO knowledge_notes VALUES(
                'agent-development', 'tools', '处理缓存击穿时先加互斥锁。', '[]', '2026-12-20T00:00:00Z'
            );
            """
        )
    store13 = History(v13_dir)
    try:
        assert store13.db.execute("PRAGMA user_version").fetchone() == (15,)
        assert store13.db.execute("SELECT type FROM sqlite_schema WHERE type IN ('trigger','view')").fetchall() == []
        assert store13.db.execute(
            "SELECT legacy FROM knowledge_notes WHERE pack_id='agent-development' AND node_id='tools'"
        ).fetchone() == (1,)
        hits = store13.db.execute(
            "SELECT doc_key, title_tokens FROM knowledge_fts WHERE knowledge_fts MATCH ?",
            (build_fts_query("击穿"),),
        ).fetchall()
        assert len(hits) == 1
        assert hits[0][0] == "note:agent-development:tools"
        assert "工具" in hits[0][1]
    finally:
        store13.db.close()

    # Re-opening migrated DB is idempotent.
    store13_reopen = History(v13_dir)
    try:
        assert store13_reopen.db.execute("PRAGMA user_version").fetchone() == (15,)
        assert store13_reopen.db.execute("SELECT count(*) FROM knowledge_fts").fetchone() == (1,)
    finally:
        store13_reopen.db.close()

    # 2. Realistic v14 DB with both knowledge_notes & knowledge_materials -> v15 with both indexed.
    v14_dir = tmp_path / "v14"
    v14_dir.mkdir()
    with sqlite3.connect(v14_dir / "learning.db") as db:
        db.executescript(
            """
            PRAGMA user_version = 14;
            CREATE TABLE knowledge_notes (
                pack_id TEXT NOT NULL, node_id TEXT NOT NULL, markdown TEXT NOT NULL,
                resources TEXT NOT NULL, updated_at TEXT NOT NULL, legacy INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(pack_id, node_id)
            );
            CREATE TABLE knowledge_materials (
                pack_id TEXT NOT NULL, node_id TEXT NOT NULL, markdown TEXT NOT NULL,
                resources TEXT NOT NULL, updated_at TEXT NOT NULL,
                PRIMARY KEY(pack_id, node_id)
            );
            INSERT INTO knowledge_notes VALUES(
                'agent-development', 'loop', '循环终止条件常忘写 max_turns。', '[]', '2026-12-21T00:00:00Z', 0
            );
            INSERT INTO knowledge_materials VALUES(
                'agent-development', 'messages', 'FastAPI 中间件校验会话与 CSRF。', '[]', '2026-12-21T00:00:00Z'
            );
            """
        )
    store14 = History(v14_dir)
    try:
        assert store14.db.execute("PRAGMA user_version").fetchone() == (15,)
        keys = {row[0] for row in store14.db.execute("SELECT doc_key FROM knowledge_fts").fetchall()}
        assert keys == {"note:agent-development:loop", "material:agent-development:messages"}
        mat_hit = store14.db.execute(
            "SELECT doc_key FROM knowledge_fts WHERE knowledge_fts MATCH ?",
            (build_fts_query("FastAPI 中间件"),),
        ).fetchall()
        assert mat_hit == [("material:agent-development:messages",)]
    finally:
        store14.db.close()


def test_p41a_tokenizer_bm25_and_malicious_queries(tmp_path, monkeypatch):
    # Unit checks on tokenizer & query sanitizer
    assert tokenize_for_fts("缓存击穿") == "缓存 存击 击穿"
    assert tokenize_for_fts("FastAPI 中间件 loop_step http2") == "fastapi 中间 间件 loop_step http2"
    assert tokenize_for_fts("栈") == "栈"
    assert build_fts_query('""" () * ^ : -') == ""
    assert build_fts_query('"a" (b) OR NOT * ^ : - NEAR/2') == '"a" OR "b" OR "or" OR "not" OR "near" OR "2"'

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        c1 = client.post(
            CARDS,
            json={
                "title": "缓存击穿排查要点",
                "content": "热点 key 过期瞬间大量并发直打数据库，需互斥锁或逻辑过期。",
                "kind": "misconception",
                "packId": "agent-development",
                "nodeId": "tools",
            },
        )
        assert c1.status_code == 200, c1.text
        c2 = client.post(
            CARDS,
            json={
                "title": "缓存雪崩与错峰过期",
                "content": "大批 key 在同一秒同时失效导致整体延迟飙升。",
                "kind": "insight",
            },
        )
        assert c2.status_code == 200, c2.text
        c3 = client.post(
            CARDS,
            json={
                "title": "FastAPI 中间件顺序与 loop_step 调试",
                "content": "CSRF 与 Origin 校验必须在路由执行前完成，兼容 HTTP2。",
                "kind": "qa",
            },
        )
        assert c3.status_code == 200, c3.text
        c4 = client.post(
            CARDS,
            json={
                "title": "击穿概念速记",
                "content": "仅写两字词「击穿」也应被四字词「缓存击穿」召回。",
                "kind": "insight",
            },
        )
        assert c4.status_code == 200, c4.text

        # 2-char Chinese query "击穿" recalls both 4-char "缓存击穿" and 2-char "击穿"
        hit_2char = client.get(CARDS, params={"q": "击穿"})
        assert hit_2char.status_code == 200
        ids_2char = {item["id"] for item in hit_2char.json()}
        assert {c1.json()["id"], c4.json()["id"]} <= ids_2char
        assert c2.json()["id"] not in ids_2char

        # 4-char Chinese query "缓存击穿" ranks exact "缓存击穿" above partial "缓存雪崩" and also recalls "击穿"
        hit_4char = client.get(CARDS, params={"q": "缓存击穿"})
        assert hit_4char.status_code == 200
        ordered_ids = [item["id"] for item in hit_4char.json()]
        assert ordered_ids[0] == c1.json()["id"]
        assert c4.json()["id"] in ordered_ids
        assert ordered_ids.index(c1.json()["id"]) < ordered_ids.index(c2.json()["id"])

        # Mixed Chinese + English + underscore
        hit_mixed = client.get(CARDS, params={"q": "FastAPI 中间件"})
        assert hit_mixed.status_code == 200
        assert [item["id"] for item in hit_mixed.json()] == [c3.json()["id"]]

        hit_snake = client.get(CARDS, params={"q": "loop_step http2"})
        assert hit_snake.status_code == 200
        assert [item["id"] for item in hit_snake.json()] == [c3.json()["id"]]

        # Malicious / FTS5-operator / empty / overlong / NUL queries never 500
        for nasty in (
            '"a" (b) OR NOT * ^ : - NEAR/2',
            '""" ((( *** ^^^ ::: ---',
            "",
            "   ",
            "缓存击穿" * 1500,
            "缓存\0击穿",
        ):
            r1 = client.get(CARDS, params={"q": nasty})
            assert r1.status_code == 200, f"cards query failed for {nasty[:30]!r}: {r1.text}"
            r2 = client.get(OVERVIEW, params={"q": nasty})
            assert r2.status_code == 200, f"overview query failed for {nasty[:30]!r}: {r2.text}"


def test_p41a_memory_cards_crud_validation_and_overview(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        # Unpaired request rejected with 403
        assert client.post(CARDS, json={"title": "t", "content": "c"}, headers={"Origin": BASE}).status_code == 403
        pair(client)
        assert client.post(CARDS, json={"title": "t", "content": "c"}, headers={"X-CSRF-Token": "bad"}).status_code == 403

        # 422 validation rejections
        bad_payloads = [
            {"title": "   ", "content": "正文"},
            {"title": "标题", "content": "   "},
            {"title": "标" * 121, "content": "正文"},
            {"title": "标题", "content": "内" * 1001},
            {"title": "bad\0title", "content": "正文"},
            {"title": "标题", "content": "bad\0content"},
            {"title": "标题", "content": "正文", "extraField": 1},
            {"title": "标题", "content": "正文", "nodeId": "tools"},
            {"title": "标题", "content": "正文", "packId": "", "nodeId": "tools"},
            {"title": "标题", "content": "正文", "kind": "unknown"},
            {"title": "标题", "content": "正文", "status": "deleted"},
            {"title": "标题", "content": "正文", "source": "invalid"},
        ]
        for payload in bad_payloads:
            resp = client.post(CARDS, json=payload)
            assert resp.status_code == 422, f"expected 422 for {payload!r}, got {resp.status_code}: {resp.text}"

        # Create with full metadata
        created = client.post(
            CARDS,
            json={
                "title": "  别把 tool_call_id 混用  ",
                "content": "  并发工具调用必须按 call_id 一一对应回填。  ",
                "kind": "misconception",
                "source": "self_test_review",
                "packId": "agent-development",
                "nodeId": "tools",
                "courseId": "mini-agent",
                "stepId": "tools",
            },
        )
        assert created.status_code == 200, created.text
        card = created.json()
        assert card["id"].startswith("mem-")
        assert card["title"] == "别把 tool_call_id 混用"
        assert card["status"] == "active"
        assert card["packTitle"] == "Agent 开发"
        assert card["nodeTitle"] == "工具调用"
        assert card["courseTitle"] == "Mini Agent"
        assert card["snippet"]

        # Empty string optional links normalize to None
        pref = client.post(
            CARDS,
            json={
                "title": "先给生活类比再给术语",
                "content": "讲解陌生概念时先给一个具体场景例子。",
                "kind": "preference",
                "packId": "",
                "nodeId": "   ",
                "courseId": "",
                "stepId": "",
            },
        )
        assert pref.status_code == 200, pref.text
        assert pref.json()["packId"] is None and pref.json()["nodeId"] is None

        # Update card + FTS sync + 422/404 checks
        assert client.put(f"{CARDS}/mem-nonexistent", json={"status": "resolved"}).status_code == 404
        assert client.delete(f"{CARDS}/mem-nonexistent").status_code == 404
        assert client.put(f"{CARDS}/{card['id']}", json={"title": None}).status_code == 422
        assert client.put(f"{CARDS}/{card['id']}", json={"packId": None, "nodeId": "tools"}).status_code == 422
        assert client.put(f"{CARDS}/{pref.json()['id']}", json={"nodeId": "tools"}).status_code == 422

        updated = client.put(
            f"{CARDS}/{card['id']}",
            json={
                "title": "工具结果必须按 call_id 归位",
                "content": "回填异步工具结果时严禁按数组下标猜测。",
                "status": "resolved",
            },
        )
        assert updated.status_code == 200, updated.text
        assert updated.json()["status"] == "resolved"
        assert updated.json()["packId"] == "agent-development"
        assert updated.json()["nodeId"] == "tools"
        assert client.get(CARDS, params={"q": "数组下标"}).json()[0]["id"] == card["id"]
        assert client.get(CARDS, params={"q": "混用"}).json() == []

        # Archived card still searchable when filtering status=archived, hidden from status=active
        archived = client.put(f"{CARDS}/{pref.json()['id']}", json={"status": "archived"})
        assert archived.status_code == 200
        assert client.get(CARDS, params={"q": "生活类比", "status": "active"}).json() == []
        assert [c["id"] for c in client.get(CARDS, params={"q": "生活类比", "status": "archived"}).json()] == [
            pref.json()["id"]
        ]

        # Add personal note on tools node and verify overview counts + wiki summary
        node_view = client.get("/api/knowledge/nodes/agent-development/tools").json()
        saved_note = client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "revision": node_view["personal"]["revision"],
                "target": "personal",
                "markdown": "## 我的工具调用总结\n\n务必用 call_id 对齐请求与结果。",
                "resources": [],
            },
        )
        assert saved_note.status_code == 200, saved_note.text

        ov = client.get(OVERVIEW).json()
        assert ov["counts"] == {
            "total": 2,
            "active": 0,
            "resolved": 1,
            "archived": 1,
            "misconception": 1,
            "insight": 0,
            "qa": 0,
            "preference": 1,
            "wikiCount": 1,
        }
        assert len(ov["wikis"]) == 1
        assert ov["wikis"][0]["nodeId"] == "tools"
        assert ov["wikis"][0]["nodeTitle"] == "工具调用"
        assert ov["wikis"][0]["cardCount"] == 1
        assert ov["wikis"][0]["activeMisconceptionCount"] == 0

        # Explicit packId=None unbinds pack & node
        unbound = client.put(f"{CARDS}/{card['id']}", json={"packId": None})
        assert unbound.status_code == 200
        assert unbound.json()["packId"] is None and unbound.json()["nodeId"] is None

        # Delete card cleans both memory_cards and knowledge_fts
        deleted = client.delete(f"{CARDS}/{card['id']}")
        assert deleted.status_code == 200 and deleted.json() == {"deleted": True, "id": card["id"]}
        assert client.get(CARDS, params={"q": "数组下标"}).json() == []


def test_p41a_backup_restore_v14_v15_and_fts_auto_rebuild(tmp_path, monkeypatch):
    src_dir = tmp_path / "src"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(src_dir))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        card = client.post(
            CARDS,
            json={
                "title": "备份恢复校验卡片",
                "content": "离线快照应完整保留记忆卡片与 FTS5 索引。",
                "kind": "insight",
                "packId": "agent-development",
                "nodeId": "loop",
            },
        ).json()
        node_view = client.get("/api/knowledge/nodes/agent-development/loop").json()
        assert client.put(
            "/api/knowledge/nodes/agent-development/loop",
            json={
                "revision": node_view["personal"]["revision"],
                "target": "personal",
                "markdown": "备份中的个人循环笔记。",
                "resources": [],
            },
        ).status_code == 200

        # Zero triggers or views in SQLite schema
        assert client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT type, name FROM sqlite_schema WHERE type IN ('trigger','view')"
            ).fetchall()
        ) == []

        # Web backup endpoint returns valid v15 snapshot
        web_backup = client.post("/api/maintenance/backup")
        assert web_backup.status_code == 200
        web_db = tmp_path / "web-backup.db"
        web_db.write_bytes(web_backup.content)
        with closing(sqlite3.connect(web_db)) as conn:
            assert maintenance.validate(conn) == 15

    # CLI snapshot + restore into empty directory preserves memory_cards & FTS5 immediately
    cli_backup = tmp_path / "cli-backup.db"
    assert maintenance.snapshot(src_dir / "learning.db", cli_backup) == 15
    restored_v15 = tmp_path / "restored-v15"
    restored_v15.mkdir()
    assert maintenance.snapshot(cli_backup, restored_v15 / "learning.db", restore=True) == 15

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(restored_v15))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        found = client.get(CARDS, params={"q": "备份恢复"}).json()
        assert [c["id"] for c in found] == [card["id"]]

    # Manually emptying or dropping knowledge_fts recovers automatically via ensure_fts_ready on restart
    for tamper_sql in ("DELETE FROM knowledge_fts", "DROP TABLE knowledge_fts"):
        with sqlite3.connect(restored_v15 / "learning.db") as conn:
            conn.execute(tamper_sql)
            conn.commit()
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            found = client.get(CARDS, params={"q": "离线快照"}).json()
            assert [c["id"] for c in found] == [card["id"]]
            ov = client.get(OVERVIEW, params={"q": "个人循环"}).json()
            assert len(ov["wikis"]) == 1 and ov["wikis"][0]["nodeId"] == "loop"

    # Trigger injection is rejected by maintenance.validate
    bad_trigger_db = tmp_path / "bad-trigger.db"
    bad_trigger_db.write_bytes(cli_backup.read_bytes())
    with closing(sqlite3.connect(bad_trigger_db)) as conn:
        conn.execute(
            "CREATE TRIGGER bad_trg AFTER INSERT ON memory_cards BEGIN SELECT 1; END"
        )
        with pytest.raises(ValueError, match="非预期结构"):
            maintenance.validate(conn)

    # Restoring a genuine v14 snapshot upgrades cleanly to v15 on first boot and backfills FTS5
    v14_backup = tmp_path / "v14-backup.db"
    v14_backup.write_bytes(cli_backup.read_bytes())
    with closing(sqlite3.connect(v14_backup)) as conn:
        conn.executescript("DROP TABLE memory_cards; DROP TABLE knowledge_fts; PRAGMA user_version = 14;")
        assert maintenance.validate(conn) == 14
    restored_v14 = tmp_path / "restored-v14"
    restored_v14.mkdir()
    assert maintenance.snapshot(v14_backup, restored_v14 / "learning.db", restore=True) == 14
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(restored_v14))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        ov = client.get(OVERVIEW, params={"q": "个人循环"}).json()
        assert len(ov["wikis"]) == 1 and ov["wikis"][0]["nodeId"] == "loop"


def test_p41a_lifecycle_hooks_lossless_unbind_and_zero_export_leak(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        # 1. Create custom zone with 2 nodes, write note + material, add card on node-b & course
        zone = client.post("/api/zones", json={"title": "生命周期专区", "summary": "验证 FTS 与无损解绑"}).json()
        zone_id = zone["packId"]
        zone = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": zone["revision"],
                "title": "生命周期专区",
                "summary": "验证 FTS 与无损解绑",
                "sources": {},
                "nodes": [
                    {"id": "root", "title": "生命周期根", "type": "domain", "summary": "根节点", "evidence": []},
                    {"id": "node-b", "title": "可删节点", "type": "concept", "summary": "待删概念", "evidence": []},
                ],
                "edges": [],
            },
        ).json()

        # Write note & material on root and node-b -> synced to FTS5
        for nid, note_text, mat_text in (
            ("root", "根节点的私密笔记 SECRET_PRIVATE_NOTE_99", "根节点的公开教材 PUBLIC_MAT_ROOT"),
            ("node-b", "待删节点的私人想法 GHOST_NOTE_TOKEN", "待删节点的教材内容 GHOST_MAT_TOKEN"),
        ):
            nv = client.get(f"/api/knowledge/nodes/{zone_id}/{nid}").json()
            assert client.put(
                f"/api/knowledge/nodes/{zone_id}/{nid}",
                json={"revision": nv["personal"]["revision"], "target": "personal", "markdown": note_text, "resources": []},
            ).status_code == 200
            nv2 = client.get(f"/api/knowledge/nodes/{zone_id}/{nid}").json()
            assert client.put(
                f"/api/knowledge/nodes/{zone_id}/{nid}",
                json={"revision": nv2["revision"], "target": "material", "markdown": mat_text, "resources": []},
            ).status_code == 200

        # Append note, then clear & reset material -> FTS5 updates without ghost hits
        appended = client.post(
            f"/api/knowledge/nodes/{zone_id}/root/append",
            json={"markdown": "APPENDED_SYNC_TOKEN 实时同步验证", "heading": "追加测试"},
        )
        assert appended.status_code == 200, appended.text
        assert client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key FROM knowledge_fts WHERE knowledge_fts MATCH ?",
                (build_fts_query("APPENDED_SYNC_TOKEN"),),
            ).fetchall()
        ) == [(f"note:{zone_id}:root",)]
        # Reset material on builtin node after saving override, ensure material FTS doc is deleted
        bi_nv = client.get("/api/knowledge/nodes/agent-development/tools").json()
        bi_saved = client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={"revision": bi_nv["revision"], "target": "material", "markdown": "TEMP_MAT_SYNC_77", "resources": []},
        ).json()
        assert client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key FROM knowledge_fts WHERE knowledge_fts MATCH ?",
                (build_fts_query("TEMP_MAT_SYNC_77"),),
            ).fetchall()
        ) == [("material:agent-development:tools",)]
        assert client.request(
            "DELETE",
            "/api/knowledge/nodes/agent-development/tools",
            json={"revision": bi_saved["revision"], "target": "material"},
        ).status_code == 200
        assert client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key FROM knowledge_fts WHERE knowledge_fts MATCH ?",
                (build_fts_query("TEMP_MAT_SYNC_77"),),
            ).fetchall()
        ) == []

        # Publish a course in this zone
        draft = client.post(
            "/api/author/drafts",
            json={
                "knowledgePack": zone_id,
                "title": "生命周期课程",
                "chapters": [{"title": "第一章", "markdown": "课程正文。"}],
            },
        ).json()
        preview = client.post(f"/api/author/drafts/{draft['id']}/publication", json={"revision": 1}).json()
        assert client.post(
            f"/api/author/drafts/{draft['id']}/publish",
            json={"revision": 1, "token": preview["token"]},
        ).status_code == 200
        course_id = draft["id"]
        step_id = draft["document"]["chapters"][0]["id"]

        card_node_b = client.post(
            CARDS,
            json={
                "title": "待删节点的误区卡",
                "content": "SECRET_MEMORY_CARD_88 删节点后应保留文字仅解绑 node_id。",
                "kind": "misconception",
                "packId": zone_id,
                "nodeId": "node-b",
                "courseId": course_id,
                "stepId": step_id,
            },
        ).json()

        # 2. Export zone bundle (includeNodeNotes=True & False): zero leak of memory_cards & knowledge_notes
        summary = client.get(f"/api/zones/{zone_id}/bundle/summary").json()
        assert "个人记忆卡片" in summary["privacyNotice"]
        assert "不包含我的笔记" in summary["privacyNotice"]
        exported_zip = b""
        for include_notes in (False, True):
            exp = client.post(f"/api/zones/{zone_id}/bundle/export", json={"includeNodeNotes": include_notes})
            assert exp.status_code == 200, exp.text
            if include_notes:
                exported_zip = exp.content
            with zipfile.ZipFile(io.BytesIO(exp.content)) as zf:
                blob = b"".join(zf.read(name) for name in zf.namelist())
                assert b"SECRET_MEMORY_CARD_88" not in blob
                assert b"SECRET_PRIVATE_NOTE_99" not in blob
                assert b"GHOST_NOTE_TOKEN" not in blob

        # 3. Clone zone: syncs cloned notes/materials to FTS5 and NEVER copies memory_cards
        cloned = client.post("/api/zones", json={"cloneFrom": zone_id, "title": "克隆专区"}).json()
        cloned_id = cloned["packId"]
        assert client.get(CARDS, params={"packId": cloned_id}).json() == []
        cloned_fts = client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key FROM knowledge_fts WHERE pack_id=?", (cloned_id,)
            ).fetchall()
        )
        assert {r[0] for r in cloned_fts} >= {
            f"note:{cloned_id}:root",
            f"material:{cloned_id}:root",
        }

        # 4. Update zone removing node-b -> cleans node-b FTS docs & losslessly unbinds card node_id=None
        zone = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": zone["revision"],
                "title": "生命周期专区",
                "summary": "验证 FTS 与无损解绑",
                "sources": {},
                "nodes": [
                    {"id": "root", "title": "生命周期根", "type": "domain", "summary": "根节点", "evidence": []},
                ],
                "edges": [],
            },
        ).json()
        ghost_hits = client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key FROM knowledge_fts WHERE knowledge_fts MATCH ?",
                (build_fts_query("GHOST_NOTE_TOKEN GHOST_MAT_TOKEN"),),
            ).fetchall()
        )
        # Only cloned zone still has GHOST_*; original zone_id has 0 ghost hits
        assert all(not r[0].startswith((f"note:{zone_id}:", f"material:{zone_id}:")) for r in ghost_hits)
        cards_after_node_del = client.get(CARDS, params={"q": "SECRET_MEMORY_CARD_88"}).json()
        assert len(cards_after_node_del) == 1
        assert cards_after_node_del[0]["id"] == card_node_b["id"]
        assert cards_after_node_del[0]["packId"] == zone_id
        assert cards_after_node_del[0]["nodeId"] is None
        assert cards_after_node_del[0]["courseId"] == course_id

        # 5. Remove installed course pack -> unbinds courseId & stepId, preserves card
        rm_course = client.post(f"/api/packs/{course_id}/remove", json={"kind": "project", "version": "1.0.0"})
        assert rm_course.status_code == 200, rm_course.text
        cards_after_course_del = client.get(CARDS, params={"q": "SECRET_MEMORY_CARD_88"}).json()
        assert len(cards_after_course_del) == 1
        assert cards_after_course_del[0]["courseId"] is None
        assert cards_after_course_del[0]["stepId"] is None
        assert cards_after_course_del[0]["packId"] == zone_id

        # 6. Remove custom zone -> cleans zone FTS docs & unbinds packId=None, nodeId=None, preserves card
        rm_zone = client.post(
            f"/api/zones/{zone_id}/remove",
            json={"revision": zone["revision"], "cascade": True},
        )
        assert rm_zone.status_code == 200, rm_zone.text
        rem_fts = client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key FROM knowledge_fts WHERE pack_id=?", (zone_id,)
            ).fetchall()
        )
        assert rem_fts == []
        cards_after_zone_del = client.get(CARDS, params={"q": "SECRET_MEMORY_CARD_88"}).json()
        assert len(cards_after_zone_del) == 1
        assert cards_after_zone_del[0]["packId"] is None
        assert cards_after_zone_del[0]["nodeId"] is None

        # 7. Import exported ZIP bundle with importMaterials=True -> syncs imported materials into FTS5
        prev_bundle = client.post(
            "/api/zones/bundles/preview/zip",
            content=exported_zip,
            headers={"Content-Type": "application/zip"},
        )
        assert prev_bundle.status_code == 200, prev_bundle.text
        conf_bundle = client.post(
            "/api/zones/bundles/confirm",
            json={"token": prev_bundle.json()["token"], "mode": "copy", "importMaterials": True},
        )
        assert conf_bundle.status_code == 200, conf_bundle.text
        imported_zone_id = conf_bundle.json()["zoneId"]
        mat_hits = client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key FROM knowledge_fts WHERE pack_id=? AND knowledge_fts MATCH ?",
                (imported_zone_id, build_fts_query("PUBLIC_MAT_ROOT")),
            ).fetchall()
        )
        assert mat_hits == [(f"material:{imported_zone_id}:root",)]

        # 8. Remove imported knowledge pack -> cleans note/material FTS & unbinds memory_cards
        kp_dir = tmp_path / "kpack"
        kp_dir.mkdir()
        (kp_dir / "knowledge.json").write_text(
            json.dumps(
                {
                    "id": "demo-kpack",
                    "title": "外部知识包",
                    "version": "1.0.0",
                    "source": "测试",
                    "rights": "MIT",
                    "sources": {
                        "s1": {
                            "title": "示例文档",
                            "url": "https://github.com/example/repo",
                            "version": "1.0.0",
                            "verifiedAt": "2026-12-01",
                            "rights": "MIT",
                        }
                    },
                    "nodes": [
                        {"id": "kp-n1", "title": "外部概念", "type": "concept", "summary": "简介", "evidence": ["s1"]},
                        {"id": "kp-n2", "title": "关联概念", "type": "concept", "summary": "简介2", "evidence": ["s1"]},
                    ],
                    "edges": [
                        {
                            "id": "kp-n1.related_to.kp-n2",
                            "source": "kp-n1",
                            "target": "kp-n2",
                            "kind": "related_to",
                            "reason": "概念关联",
                            "evidence": ["s1"],
                        }
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        p_prev = client.post("/api/packs/preview", json={"kind": "knowledge", "root": str(kp_dir)})
        assert p_prev.status_code == 200, p_prev.text
        assert client.post("/api/packs/confirm", json={"token": p_prev.json()["token"]}).status_code == 200
        kp_nv = client.get("/api/knowledge/nodes/demo-kpack/kp-n1").json()
        assert client.put(
            "/api/knowledge/nodes/demo-kpack/kp-n1",
            json={"revision": kp_nv["personal"]["revision"], "target": "personal", "markdown": "KPACK_UNIQUE_NOTE", "resources": []},
        ).status_code == 200
        kp_card = client.post(
            CARDS,
            json={
                "title": "外部知识包卡片",
                "content": "KPACK_CARD_TEXT 删知识包应保留文字。",
                "packId": "demo-kpack",
                "nodeId": "kp-n1",
            },
        ).json()
        assert client.post(
            "/api/packs/demo-kpack/remove",
            json={"kind": "knowledge", "version": "1.0.0"},
        ).status_code == 200
        kp_fts_notes = client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key FROM knowledge_fts WHERE kind IN ('note','material') AND pack_id='demo-kpack'"
            ).fetchall()
        )
        assert kp_fts_notes == []
        kp_cards_after = client.get(CARDS, params={"q": "KPACK_CARD_TEXT"}).json()
        assert len(kp_cards_after) == 1
        assert kp_cards_after[0]["id"] == kp_card["id"]
        assert kp_cards_after[0]["packId"] is None and kp_cards_after[0]["nodeId"] is None


def test_p42_r2_zone_bundle_upgrade_unbinds_removed_node_memory(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        # Create custom zone with nodes A and B (zero notes, zero materials on node B).
        zone = client.post("/api/zones", json={"title": "升级解绑专区", "summary": "R2 测试专区"}).json()
        zone_id = zone["packId"]
        zone = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": zone["revision"],
                "title": "升级解绑专区",
                "summary": "R2 测试专区",
                "sources": {},
                "nodes": [
                    {"id": "node-a", "title": "保留节点 A", "type": "concept", "summary": "保留节点", "evidence": []},
                    {"id": "node-b", "title": "待移除节点 B", "type": "concept", "summary": "升级移除", "evidence": []},
                ],
                "edges": [],
            },
        ).json()

        # Attach 1 memory card ONLY to node B (no material, no personal note on node B).
        card_b = client.post(
            CARDS,
            json={
                "kind": "misconception",
                "title": "升级移除节点误区",
                "content": "R2_UPGRADE_CARD_TOKEN 覆盖升级删除节点后正文必须完整保留。",
                "packId": zone_id,
                "nodeId": "node-b",
            },
        ).json()
        assert card_b["nodeId"] == "node-b"

        # Build v2 .devlearn-zone.zip removing node-b (keeping only node-a).
        graph_v2 = json.dumps(
            {
                "title": "升级解绑专区",
                "version": "1.1.0",
                "summary": "移除节点 B 后的新版专区",
                "sources": {},
                "nodes": [
                    {"id": "node-a", "title": "保留节点 A", "type": "concept", "summary": "保留节点", "evidence": []},
                ],
                "edges": [],
            },
            ensure_ascii=False,
        )
        files = {"zone/graph.json": graph_v2}
        checksums = {k: hashlib.sha256(v.encode("utf-8")).hexdigest() for k, v in files.items()}
        bundle_meta = {
            "schemaVersion": 1,
            "bundleId": f"{zone_id}-v110",
            "zoneId": zone_id,
            "title": "升级解绑专区",
            "version": "1.1.0",
            "summary": "移除节点 B 后的新版专区",
            "author": "tester",
            "license": "MIT",
            "exportedAt": "2026-12-26T00:00:00Z",
            "tags": ["r2"],
            "courses": [],
            "filesSha256": checksums,
        }
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("bundle.json", json.dumps(bundle_meta, ensure_ascii=False))
            for rel, text in files.items():
                zf.writestr(rel, text.encode("utf-8"))

        prev = client.post(
            "/api/zones/bundles/preview/zip",
            content=buf.getvalue(),
            headers={"Content-Type": "application/zip"},
        )
        assert prev.status_code == 200, prev.text
        conf = client.post(
            "/api/zones/bundles/confirm",
            json={"token": prev.json()["token"], "mode": "upgrade", "importMaterials": False},
        )
        assert conf.status_code == 200, conf.text
        assert conf.json()["upgraded"] is True

        # Card content preserved, nodeId unbound (None), packId retained, searchable via FTS5.
        found = client.get(CARDS, params={"q": "R2_UPGRADE_CARD_TOKEN"}).json()
        assert len(found) == 1
        assert found[0]["id"] == card_b["id"]
        assert found[0]["packId"] == zone_id
        assert found[0]["nodeId"] is None
        assert "R2_UPGRADE_CARD_TOKEN" in found[0]["content"]

        # FTS5 metadata must have no orphaned node_id pointer and zero note/material rows for node-b.
        fts_rows = client.portal.call(
            lambda: app.state.manager.history.db.execute(
                "SELECT doc_key, pack_id, node_id FROM knowledge_fts WHERE doc_key=? OR node_id='node-b'",
                (f"card:{card_b['id']}",),
            ).fetchall()
        )
        assert fts_rows == [(f"card:{card_b['id']}", zone_id, "")]
