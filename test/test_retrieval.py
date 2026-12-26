import json
import os
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from fastapi.testclient import TestClient
from test_security import BASE
from test_workspaces import confirm, pair, preview

from backend.app.context import apply_dynamic_context_budget
from backend.app.contracts import KnowledgeHit
from backend.app.main import app
from backend.app.retrieval import (
    fit_personal_knowledge,
    retrieve_personal_knowledge,
    trace_graph_1hop,
)
from backend.app.runs import Manager


def _poll_run(client: TestClient, run_id: str, timeout: float = 15.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        res = client.get(f"/api/runs/{run_id}")
        assert res.status_code == 200
        body = res.json()
        if body["status"] in ("completed", "failed", "cancelled"):
            return body
        time.sleep(0.05)
    raise AssertionError(f"run {run_id} did not settle within {timeout}s")


def _poll_wiki_task(client: TestClient, pack_id: str, node_id: str, run_id: str, timeout: float = 15.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        res = client.get(f"/api/memory/wiki/{pack_id}/{node_id}/tasks/{run_id}")
        assert res.status_code == 200
        body = res.json()
        if body["status"] in ("completed", "failed", "cancelled"):
            return body
        time.sleep(0.05)
    raise AssertionError(f"wiki task {run_id} did not settle within {timeout}s")


def _start_openai_stub(reply_fn):
    seen: list[dict] = []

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
            seen.append(body)
            content = reply_fn(body)
            chunk1 = {
                "id": "chatcmpl-p41b",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model", "stub-p41b"),
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
            }
            chunk2 = {
                "id": "chatcmpl-p41b",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model", "stub-p41b"),
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 120, "completion_tokens": 55, "total_tokens": 175},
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
    return server, port, seen


def test_p41b_no_circular_imports():
    repo_root = Path(__file__).resolve().parents[1]
    for mod in ("backend.app.retrieval", "backend.app.memory", "backend.app.runs", "backend.app.main"):
        proc = subprocess.run(
            [sys.executable, "-c", f"import {mod}"],
            cwd=str(repo_root),
            env={**os.environ, "PYTHONPATH": str(repo_root)},
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"import {mod} failed: {proc.stderr}"


def test_p41b_hybrid_rag_ranking_budget_and_filters(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        # Build custom zone with graph topology: node-a -> requires -> node-b, node-a -> uses -> node-c, node-a -> related_to -> node-d
        z = client.post("/api/zones", json={"title": "缓存设计区", "summary": "缓存高并发实践"}).json()
        z_id = z["packId"]
        rev = z["revision"]
        upd = client.put(
            f"/api/zones/{z_id}",
            json={
                "revision": rev,
                "title": "缓存设计区",
                "summary": "缓存高并发实践",
                "sources": {},
                "nodes": [
                    {"id": "node-a", "title": "缓存击穿", "type": "concept", "summary": "热点 key 失效", "evidence": []},
                    {"id": "node-b", "title": "分布式锁", "type": "concept", "summary": "互斥重建缓存", "evidence": []},
                    {"id": "node-c", "title": "TTL 过期", "type": "concept", "summary": "过期时间机制", "evidence": []},
                    {"id": "node-d", "title": "缓存雪崩", "type": "concept", "summary": "大量 key 同时失效", "evidence": []},
                ],
                "edges": [
                    {"id": "node-a.requires.node-b", "source": "node-a", "target": "node-b", "kind": "requires", "reason": "击穿需用锁防止并发穿透 DB", "evidence": []},
                    {"id": "node-a.uses.node-c", "source": "node-a", "target": "node-c", "kind": "uses", "reason": "热点 key 的失效源于 TTL", "evidence": []},
                    {"id": "node-a.related_to.node-d", "source": "node-a", "target": "node-d", "kind": "related_to", "reason": "雪崩与击穿常对比", "evidence": []},
                ],
            },
        )
        assert upd.status_code == 200, upd.text

        # Seed textbook material (MUST NEVER be retrieved as personal knowledge)
        study_a = client.get(f"/api/knowledge/nodes/{z_id}/node-a").json()
        assert client.put(
            f"/api/knowledge/nodes/{z_id}/node-a",
            json={
                "target": "material",
                "revision": study_a["revision"],
                "markdown": "TEXTBOOK_MATERIAL_MUST_NOT_BE_RETRIEVED 缓存击穿教材说明。",
                "resources": [],
            },
        ).status_code == 200

        # Seed personal wiki note on node-a
        study_a2 = client.get(f"/api/knowledge/nodes/{z_id}/node-a").json()
        assert client.put(
            f"/api/knowledge/nodes/{z_id}/node-a",
            json={
                "target": "personal",
                "revision": study_a2["personal"]["revision"],
                "markdown": "## 核心直觉\n\n我的私人笔记：热点 key 过期要用互斥锁或逻辑过期。",
                "resources": [],
            },
        ).status_code == 200

        # 1. Active preference + resolved/archived preference (must ignore non-active)
        assert client.post("/api/memory/cards", json={
            "kind": "preference", "title": "优先画时序图", "content": "讲解并发机制时先给极简步骤顺序。",
        }).status_code == 200
        assert client.post("/api/memory/cards", json={
            "kind": "preference", "status": "resolved", "title": "已解决偏好", "content": "RESOLVED_SHOULD_EXCLUDE",
        }).status_code == 200

        # 2. Direct node active misconception + resolved/archived (must ignore non-active)
        assert client.post("/api/memory/cards", json={
            "kind": "misconception", "packId": z_id, "nodeId": "node-a",
            "title": "混淆击穿与穿透", "content": "曾误以为缓存击穿是查不存在的数据。",
        }).status_code == 200
        assert client.post("/api/memory/cards", json={
            "kind": "misconception", "status": "resolved", "packId": z_id, "nodeId": "node-a",
            "title": "已消化误区", "content": "RESOLVED_DIRECT_EXCLUDE",
        }).status_code == 200
        assert client.post("/api/memory/cards", json={
            "kind": "insight", "status": "archived", "packId": z_id, "nodeId": "node-a",
            "title": "归档笔记", "content": "ARCHIVED_DIRECT_EXCLUDE",
        }).status_code == 200

        # 3. 1-hop prereq misconception (node-b)
        assert client.post("/api/memory/cards", json={
            "kind": "misconception", "packId": z_id, "nodeId": "node-b",
            "title": "忘记释放锁", "content": "在异常分支漏掉 finally 释放分布式锁。",
        }).status_code == 200

        # 4a. 1-hop neighbor insight (node-d)
        assert client.post("/api/memory/cards", json={
            "kind": "insight", "packId": z_id, "nodeId": "node-d",
            "title": "随机抖动 TTL", "content": "给过期时间加随机偏移避免同时失效。",
        }).status_code == 200

        # 4b. Cross-zone FTS5 card matching query "击穿"
        assert client.post("/api/memory/cards", json={
            "kind": "qa", "packId": "agent-development", "nodeId": "context",
            "title": "跨专区检索击穿案例", "content": "Agent 上下文缓存遇到高并发击穿时可合并相同请求。",
        }).status_code == 200

    manager = Manager(profile)
    try:
        direct, prereqs, neighbors = trace_graph_1hop(manager, z_id, ["node-a"])
        assert direct == ["node-a"]
        assert prereqs == ["node-b", "node-c"]
        assert neighbors == ["node-d"]

        text, hits = retrieve_personal_knowledge(
            manager, pack_id=z_id, seed_node_ids=["node-a"], query="缓存击穿 怎么防止并发打穿",
        )
        assert text is not None
        assert len(text) <= 1800
        assert len(hits) == 6
        # P42-A unified scoring ranks query-matched cross-course FTS5 hit ahead of 0-overlap neighbor.
        assert [h.matchReason for h in hits] == [
            "学习约束", "本节误区", "个人 Wiki", "前置误区", "跨课记忆", "邻接图谱",
        ]
        assert "TEXTBOOK_MATERIAL_MUST_NOT_BE_RETRIEVED" not in text
        assert "RESOLVED_SHOULD_EXCLUDE" not in text
        assert "RESOLVED_DIRECT_EXCLUDE" not in text
        assert "ARCHIVED_DIRECT_EXCLUDE" not in text
        assert all(h.status in (None, "active") for h in hits)

        # Verify hard <= 500 char budget with giant personal note & cards
        with manager.history.db:
            manager.history.db.execute(
                "INSERT INTO knowledge_notes(pack_id, node_id, markdown, resources, updated_at, legacy) "
                "VALUES(?,?,?,?,?,0)",
                (z_id, "node-b", "长笔记正文" * 800, "[]", "2026-12-25T00:00:00Z"),
            )
        text_capped, hits_capped = retrieve_personal_knowledge(
            manager, pack_id=z_id, seed_node_ids=["node-a"], query="缓存击穿", max_chars=500,
        )
        assert text_capped is not None
        assert len(text_capped) <= 500
        assert len(hits_capped) >= 1
    finally:
        manager.history.db.close()


def test_p41b_runs_knowledge_hits_history_and_redacted_log(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        # Seed private cards + personal note on agent-development/tools
        assert client.post("/api/memory/cards", json={
            "kind": "preference",
            "title": "PK_SECRET_PREF_TITLE_8821",
            "content": "PK_SECRET_PREF_BODY_9942 喜欢先看最小对比示例。",
        }).status_code == 200
        assert client.post("/api/memory/cards", json={
            "kind": "misconception",
            "packId": "agent-development",
            "nodeId": "tools",
            "title": "PK_SECRET_MISC_TITLE_1144",
            "content": "PK_SECRET_MISC_BODY_2255 总是漏传 tool_call_id。",
        }).status_code == 200
        study = client.get("/api/knowledge/nodes/agent-development/tools").json()
        assert client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "target": "personal",
                "revision": study["personal"]["revision"],
                "markdown": "PK_SECRET_NOTE_7731 工具调用必须先校验白名单再执行。",
                "resources": [],
            },
        ).status_code == 200

        res = client.post("/api/runs", json={
            "key": str(uuid.uuid4()),
            "mode": "simulated",
            "workspace": "practice-a",
            "step": "tools",
            "question": "工具调用结果怎么回填？",
        })
        assert res.status_code == 200
        done = _poll_run(client, res.json()["runId"])
        assert done["status"] == "completed"
        hits = done.get("knowledgeHits") or []
        assert len(hits) >= 3
        reasons = {h["matchReason"] for h in hits}
        assert {"学习约束", "本节误区", "个人 Wiki"}.issubset(reasons)
        assert f"本次参考了你的 {len(hits)} 条本地知识记忆" in done["text"]

        # History replay retains knowledgeHits
        hist = client.get("/api/history", params={"workspace": "practice-a", "step": "tools"}).json()
        assert hist["turns"]
        assert hist["turns"][-1]["knowledgeHits"] == hits

        # runs.jsonl MUST redact all private titles/excerpts/notes, keeping at most integer knowledgeHitCount
        raw_log = (profile / "runs.jsonl").read_text(encoding="utf-8")
        for secret in (
            "PK_SECRET_PREF_TITLE_8821",
            "PK_SECRET_PREF_BODY_9942",
            "PK_SECRET_MISC_TITLE_1144",
            "PK_SECRET_MISC_BODY_2255",
            "PK_SECRET_NOTE_7731",
            "knowledgeHits",
        ):
            assert secret not in raw_log
        log_records = [json.loads(line) for line in raw_log.splitlines() if line.strip()]
        assert log_records[-1]["knowledgeHitCount"] == len(hits)


def test_p41b_hard_isolation_skips_personal_knowledge(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.post("/api/memory/cards", json={
            "kind": "preference",
            "title": "全局偏好卡",
            "content": "每次都先总结结论。",
        }).status_code == 200
        assert client.post("/api/memory/cards", json={
            "kind": "misconception",
            "packId": "agent-development",
            "nodeId": "tools",
            "title": "漏传 call_id",
            "content": "工具回填容易漏 call_id。",
        }).status_code == 200

        # 1. Explicit opt-out: usePersonalKnowledge=False
        r_optout = client.post("/api/runs", json={
            "key": str(uuid.uuid4()),
            "mode": "simulated",
            "workspace": "practice-a",
            "step": "tools",
            "question": "解释工具调用",
            "usePersonalKnowledge": False,
        })
        assert r_optout.status_code == 200
        done_optout = _poll_run(client, r_optout.json()["runId"])
        assert "knowledgeHits" not in done_optout
        assert "本次参考了你的" not in done_optout["text"]

        # 2. Node self-check (node_check_ask): unconditionally isolated even when usePersonalKnowledge=True
        r_check = client.post("/api/runs", json={
            "key": str(uuid.uuid4()),
            "mode": "simulated",
            "node": {"packId": "agent-development", "nodeId": "tools"},
            "coachAction": "node_check_ask",
            "usePersonalKnowledge": True,
        })
        assert r_check.status_code == 200
        done_check = _poll_run(client, r_check.json()["runId"])
        assert "knowledgeHits" not in done_check
        assert "本次参考了你的" not in done_check["text"]

        # 3. Graph relation explanation: unconditionally isolated
        graph = client.get("/api/knowledge/graph").json()
        edge_id = graph["edges"][0]["id"]
        r_rel = client.post("/api/runs", json={
            "key": str(uuid.uuid4()),
            "mode": "simulated",
            "relation": {"graphVersion": graph["version"], "id": edge_id},
        })
        assert r_rel.status_code == 200
        done_rel = _poll_run(client, r_rel.json()["runId"])
        assert "knowledgeHits" not in done_rel

        # 4. Disk test run (checking): unconditionally isolated
        ws_root = tmp_path / "disk-ws"
        ws_root.mkdir()
        ws_id = confirm(client, preview(client, ws_root)).json()["id"]
        course_ver = client.get("/api/projects/mini-agent", params={"workspace": ws_id}).json()["version"]
        file_view = client.get(f"/api/workspaces/{ws_id}/file").json()
        prev = client.post(
            f"/api/workspaces/{ws_id}/tests/preview",
            json={"step": "tools", "packVersion": course_ver, "revision": file_view["revision"]},
        )
        assert prev.status_code == 200
        r_disk = client.post("/api/runs", json={
            "key": str(uuid.uuid4()),
            "mode": "simulated",
            "workspace": ws_id,
            "step": "tools",
            "packVersion": course_ver,
            "testToken": prev.json()["token"],
        })
        assert r_disk.status_code == 200
        done_disk = _poll_run(client, r_disk.json()["runId"])
        assert "knowledgeHits" not in done_disk


def test_p41b_personal_wiki_synthesis_api(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    stub_state = {"reply": ""}
    server, port, seen = _start_openai_stub(lambda _body: stub_state["reply"])

    try:
        with TestClient(app, base_url=BASE) as client:
            # Unauthorized blocked
            assert client.post(
                "/api/memory/wiki/agent-development/tools/synthesize",
                json={"mode": "simulated"},
                headers={"Origin": BASE},
            ).status_code == 403
            pair(client)

            # Empty node (even with archived card) -> 422
            assert client.post("/api/memory/cards", json={
                "kind": "insight",
                "status": "archived",
                "packId": "agent-development",
                "nodeId": "tools",
                "title": "归档卡",
                "content": "已归档不应计入素材",
            }).status_code == 200
            empty_res = client.post(
                "/api/memory/wiki/agent-development/tools/synthesize",
                json={"mode": "simulated"},
            )
            assert empty_res.status_code == 422

            # Seed personal note + 2 non-archived cards
            study0 = client.get("/api/knowledge/nodes/agent-development/tools").json()
            orig_note = "原始手写笔记：执行工具前要核对白名单，结果带 tool_call_id 回填。"
            put_note = client.put(
                "/api/knowledge/nodes/agent-development/tools",
                json={"target": "personal", "revision": study0["personal"]["revision"], "markdown": orig_note, "resources": []},
            )
            assert put_note.status_code == 200
            orig_rev = put_note.json()["personal"]["revision"]

            assert client.post("/api/memory/cards", json={
                "kind": "misconception", "packId": "agent-development", "nodeId": "tools",
                "title": "漏传 call_id", "content": "曾经忘记把 call_id 放回 tool 消息。",
            }).status_code == 200
            assert client.post("/api/memory/cards", json={
                "kind": "insight", "status": "resolved", "packId": "agent-development", "nodeId": "tools",
                "title": "白名单校验", "content": "已掌握在调度前拒绝未知工具名。",
            }).status_code == 200

            # 1. Offline simulated mode -> insufficient, empty markdown, zero DB mutation
            sim_start = client.post(
                "/api/memory/wiki/agent-development/tools/synthesize",
                json={"mode": "simulated"},
            )
            assert sim_start.status_code == 200
            sim_done = _poll_wiki_task(client, "agent-development", "tools", sim_start.json()["runId"])
            assert sim_done["status"] == "completed"
            assert sim_done["result"]["kind"] == "insufficient"
            assert sim_done["result"]["markdown"] == ""
            assert sim_done["result"]["sourceCount"] == 3
            assert sim_done["result"]["currentRevision"] == orig_rev
            assert len(seen) == 0

            # 2. Real mode via local 127.0.0.1 OpenAI stub
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p41b-wiki",
                    "apiKey": "p41b-local-stub-key",
                },
            ).status_code == 200
            wiki_md = (
                "## 核心直觉\n\n工具调用先校验白名单再执行。\n\n"
                "## 我踩过的坑\n\n曾忘记把 tool_call_id 写回结果消息。\n\n"
                "## 与前置概念的区别\n\n承接消息列表中的助手请求。\n\n"
                "## 实战备忘\n\n未知工具立即失败关闭。"
            )
            stub_state["reply"] = json.dumps({
                "kind": "wiki",
                "markdown": wiki_md,
                "summary": "已将 1 份手写笔记与 2 张卡片整理为 4 段个人 Wiki。",
                "gaps": ["可补充异步工具超时处理心得"],
            }, ensure_ascii=False)
            real_start = client.post(
                "/api/memory/wiki/agent-development/tools/synthesize",
                json={"mode": "real"},
            )
            assert real_start.status_code == 200
            real_done = _poll_wiki_task(client, "agent-development", "tools", real_start.json()["runId"])
            assert real_done["status"] == "completed"
            assert real_done["result"]["kind"] == "wiki"
            assert "## 核心直觉" in real_done["result"]["markdown"]
            assert "## 实战备忘" in real_done["result"]["markdown"]
            assert real_done["result"]["sourceCount"] == 3
            assert real_done["result"]["currentRevision"] == orig_rev
            assert len(seen) == 1

            # Verify knowledge_notes table was NEVER modified by synthesis!
            after = client.get("/api/knowledge/nodes/agent-development/tools").json()
            assert after["personal"]["markdown"] == orig_note
            assert after["personal"]["revision"] == orig_rev

            # 3. Invalid model JSON -> invalid_author_result failure, DB untouched
            stub_state["reply"] = "not valid json at all"
            bad_start = client.post(
                "/api/memory/wiki/agent-development/tools/synthesize",
                json={"mode": "real"},
            )
            assert bad_start.status_code == 200
            bad_done = _poll_wiki_task(client, "agent-development", "tools", bad_start.json()["runId"])
            assert bad_done["status"] == "failed"
            assert bad_done["reason"] == "invalid_author_result"
            assert bad_done["result"] is None
    finally:
        server.shutdown()
        server.server_close()


def test_p41b_manual_session_compact(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    compact_marker = "COMPACT_SECRET_WORKING_MEMORY_6612"

    def reply_fn(body: dict) -> str:
        msgs = body.get("messages") or []
        sys_txt = "\n".join(str(m.get("content") or "") for m in msgs if m.get("role") in ("system", "developer"))
        if "context summarization assistant" in sys_txt:
            return (
                "## 已理解的概念\n- 已掌握单步消息结构。\n"
                f"## 误解与卡点（附章节）\n- {compact_marker} 循环边界判断。\n"
                "## 提示进度\n- 已给第 1 级线索。\n"
                "## 学习者表述过的思路或假设\n- 先检查上限再取响应。\n"
                "## 引用过的源码或知识点\n- starter/loop.py\n"
                "## 下一步待验证\n- 验证 limit=0 分支。"
            )
        return "本机桩回复：请先核对循环退出顺序。"

    server, port, seen = _start_openai_stub(reply_fn)
    try:
        with TestClient(app, base_url=BASE) as client:
            # Unauthorized blocked
            assert client.post(
                "/api/sessions/compact",
                json={"workspace": "practice-a", "step": "loop", "mode": "simulated"},
                headers={"Origin": BASE},
            ).status_code == 403
            pair(client)

            # Mutually exclusive node + graph -> 422
            assert client.post("/api/sessions/compact", json={
                "node": {"packId": "agent-development", "nodeId": "tools"},
                "graph": {"packId": "agent-development"},
                "mode": "simulated",
            }).status_code == 422

            # 1. Offline mode -> graceful offline_mode, 0 network calls
            off = client.post("/api/sessions/compact", json={
                "workspace": "practice-a", "step": "loop", "mode": "simulated",
            })
            assert off.status_code == 200
            off_body = off.json()
            assert off_body["status"] == "completed"
            assert off_body["compacted"] is False
            assert "离线演示模式" in off_body["text"]
            assert len(seen) == 0

            # SSE stream replays offline_mode reason cleanly
            with client.stream("GET", f"/api/runs/{off_body['runId']}/events") as stream:
                sse_text = "".join(stream.iter_text())
            assert '"reason":"offline_mode"' in sse_text or '"reason": "offline_mode"' in sse_text

            # Configure local 127.0.0.1 OpenAI stub
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p41b-compact",
                    "apiKey": "p41b-compact-stub-key",
                },
            ).status_code == 200

            # 2. Real mode on empty session -> graceful too_short, 0 HTTP calls to stub
            short_res = client.post("/api/sessions/compact", json={
                "workspace": "practice-a", "step": "loop", "mode": "real",
            })
            assert short_res.status_code == 200
            short_done = _poll_run(client, short_res.json()["runId"])
            assert short_done["status"] == "completed"
            assert short_done["compacted"] is False
            assert "不足 2 条" in short_done["text"]
            assert len(seen) == 0

            # 3. Seed 2 real teaching turns on same sessionScope, then manually compact
            for q in ("循环为什么会提前退出？", "limit=0 时应该返回什么？"):
                t = client.post("/api/runs", json={
                    "key": str(uuid.uuid4()),
                    "mode": "real",
                    "workspace": "practice-a",
                    "step": "loop",
                    "question": q,
                })
                assert t.status_code == 200
                t_done = _poll_run(client, t.json()["runId"])
                assert t_done["status"] == "completed"
            assert len(seen) == 2

            cmp_res = client.post("/api/sessions/compact", json={
                "workspace": "practice-a", "step": "loop", "mode": "real",
            })
            assert cmp_res.status_code == 200
            cmp_done = _poll_run(client, cmp_res.json()["runId"])
            assert cmp_done["status"] == "completed"
            assert cmp_done["compacted"] is True
            assert compact_marker in (cmp_done.get("compactionSummary") or "")
            assert "## 已理解的概念" in cmp_done["compactionSummary"]
            assert cmp_done.get("contextUsage", {}).get("contextWindow") == 32768
            assert len(seen) == 3

            # Verify compaction prompt included all 6 learning headings
            compact_req_raw = json.dumps(seen[-1], ensure_ascii=False)
            for heading in ("已理解的概念", "误解与卡点（附章节）", "提示进度", "下一步待验证"):
                assert heading in compact_req_raw

            # History replay persists compactionSummary
            hist = client.get("/api/history", params={"workspace": "practice-a", "step": "loop"}).json()
            assert any(compact_marker in (turn.get("compactionSummary") or "") for turn in hist["turns"])

            # runs.jsonl MUST NOT leak compactionSummary text, only allowlisted compactionReason
            raw_log = (profile / "runs.jsonl").read_text(encoding="utf-8")
            assert compact_marker not in raw_log
            assert "compactionSummary" not in raw_log
            log_entries = [json.loads(line) for line in raw_log.splitlines() if line.strip()]
            assert log_entries[-1].get("compactionReason") == "manual"
    finally:
        server.shutdown()
        server.server_close()


def test_p41b_legacy_notes_excluded_from_auto_rag_until_promoted(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    profile.mkdir()
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    # Seed a pre-v14 legacy knowledge_notes row (migrates with legacy=1)
    with sqlite3.connect(profile / "learning.db") as seed:
        seed.execute(
            "CREATE TABLE knowledge_notes (pack_id TEXT, node_id TEXT, markdown TEXT, "
            "resources TEXT, updated_at TEXT, PRIMARY KEY(pack_id, node_id))"
        )
        seed.execute(
            "INSERT INTO knowledge_notes VALUES('agent-development','tools','LEGACY_PRIVATE_MARKER_41B 缓存击穿旧注','[]','2026-12-01T00:00:00Z')"
        )
    seed.close()

    server, port, seen = _start_openai_stub(lambda _body: "已回复。")
    try:
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p41b-legacy",
                    "apiKey": "p41b-legacy-stub-key",
                },
            ).status_code == 200

            # Still visible in /api/memory/overview with legacy=True
            overview = client.get("/api/memory/overview").json()
            assert any(w["nodeId"] == "tools" and w["legacy"] is True for w in overview["wikis"])

            # 1. legacy=1 row MUST NOT be retrieved by auto RAG (neither direct node nor FTS5) even when usePersonalKnowledge=True
            r_legacy = client.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": {"packId": "agent-development", "nodeId": "tools"},
                "question": "解释缓存击穿和工具调用",
                "usePersonalKnowledge": True,
            })
            assert r_legacy.status_code == 200
            done_legacy = _poll_run(client, r_legacy.json()["runId"])
            assert done_legacy["status"] == "completed"
            assert "knowledgeHits" not in done_legacy
            assert "LEGACY_PRIVATE_MARKER_41B" not in json.dumps(seen[-1], ensure_ascii=False)

            # 2. Once user explicitly saves personal Wiki (PUT target="personal"), legacy flips to 0
            node_view = client.get("/api/knowledge/nodes/agent-development/tools").json()
            assert node_view["personal"]["legacy"] is True
            saved = client.put(
                "/api/knowledge/nodes/agent-development/tools",
                json={
                    "target": "personal",
                    "revision": node_view["personal"]["revision"],
                    "markdown": "## 核心直觉\n\nPROMOTED_WIKI_MARKER_41B 工具调用需核对 call_id。",
                    "resources": [],
                },
            )
            assert saved.status_code == 200
            assert saved.json()["personal"]["legacy"] is False

            # Now usePersonalKnowledge=True retrieves it in <personal_knowledge_context> + knowledgeHits
            r_on = client.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": {"packId": "agent-development", "nodeId": "tools"},
                "question": "回顾工具调用要点",
                "usePersonalKnowledge": True,
            })
            assert r_on.status_code == 200
            done_on = _poll_run(client, r_on.json()["runId"])
            assert done_on["status"] == "completed"
            assert any(h["kind"] == "wiki" and h["nodeId"] == "tools" for h in done_on.get("knowledgeHits", []))
            last_req = json.dumps(seen[-1], ensure_ascii=False)
            assert "<personal_knowledge_context>" in last_req
            assert "PROMOTED_WIKI_MARKER_41B" in last_req

            # And usePersonalKnowledge=False skips it completely
            r_off = client.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": {"packId": "agent-development", "nodeId": "tools"},
                "question": "关闭知识库后再问一次",
                "usePersonalKnowledge": False,
            })
            assert r_off.status_code == 200
            done_off = _poll_run(client, r_off.json()["runId"])
            assert done_off["status"] == "completed"
            assert "knowledgeHits" not in done_off
            assert "PROMOTED_WIKI_MARKER_41B" not in json.dumps(seen[-1], ensure_ascii=False)
    finally:
        server.shutdown()
        server.server_close()


def test_p42_r1_wiki_stale_revision_returns_409_and_preserves_append(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        study0 = client.get("/api/knowledge/nodes/agent-development/tools").json()
        saved0 = client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "target": "personal",
                "revision": study0["personal"]["revision"],
                "markdown": "初始笔记：核对工具白名单。",
                "resources": [],
            },
        )
        assert saved0.status_code == 200
        # 1. Start wiki synthesis to capture currentRevision before concurrent append.
        synth = client.post(
            "/api/memory/wiki/agent-development/tools/synthesize",
            json={"mode": "simulated"},
        )
        assert synth.status_code == 200
        done = _poll_wiki_task(client, "agent-development", "tools", synth.json()["runId"])
        stale_rev = done["result"]["currentRevision"]
        assert stale_rev == saved0.json()["personal"]["revision"]

        # 2. Append a new tutor excerpt while preview is open.
        appended = client.post(
            "/api/knowledge/nodes/agent-development/tools/append",
            json={"markdown": "新增摘记：不要忘记把 tool_call_id 写回结果消息。"},
        )
        assert appended.status_code == 200
        assert appended.json()["personal"]["revision"] != stale_rev

        # 3. Attempting PUT with stale currentRevision returns 409 & keeps appended excerpt intact.
        conflict = client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "target": "personal",
                "revision": stale_rev,
                "markdown": "## 核心直觉\n\n过期的 Wiki 整理内容不应覆盖新摘记。",
                "resources": [],
            },
        )
        assert conflict.status_code == 409

        latest = client.get("/api/knowledge/nodes/agent-development/tools").json()
        assert "新增摘记：不要忘记把 tool_call_id 写回结果消息。" in latest["personal"]["markdown"]
        assert "过期的 Wiki 整理内容" not in latest["personal"]["markdown"]


def test_p42_r4_dynamic_budget_itemwise_personal_knowledge_consistency(tmp_path, monkeypatch):
    # 1. Direct unit test on apply_dynamic_context_budget under high & extreme occupancy.
    candidates = [
        (
            KnowledgeHit(
                kind="card",
                id=f"c{i}",
                packId="agent-development",
                nodeId="tools",
                title=f"记忆卡片 {i}",
                cardKind="misconception" if i % 2 == 0 else "insight",
                status="active",
                matchReason="本节误区" if i % 2 == 0 else "关联记忆",
                excerpt=f"摘要内容 {i}",
            ),
            f"条目 {i} 的详细说明内容：" + ("细节" * 100),
        )
        for i in range(1, 7)
    ]

    # Tight budget: referenced (5400) + lesson (2050) leaves room for only a subset K of the 6 cards.
    refs = [{"kind": "chapter", "id": "loop", "label": "章节：Agent Loop", "content": "正" * 5400, "truncated": False}]
    lesson = {"stepId": "tools", "title": "工具调用", "markdown": "文" * 2050, "truncated": False}
    _, _, _, _, _, _, _, _, pk_text, pk_hits, _ = apply_dynamic_context_budget(
        referenced_context=refs,
        code_context=None,
        test_summary=None,
        lesson_context=lesson,
        node_context=None,
        graph_context=None,
        personal_knowledge_candidates=candidates,
        project_context=None,
        max_chars=8000,
    )
    assert pk_text is not None
    pk_lines = pk_text.splitlines()
    assert 1 <= len(pk_hits) < 6
    assert len(pk_lines) == len(pk_hits)
    for line, hit in zip(pk_lines, pk_hits):
        assert hit.title in line

    # Extreme budget: referenced (5800) + lesson (2100) leaves < 61+24 chars -> drops to (None, []).
    refs_full = [{"kind": "chapter", "id": "loop", "label": "章节：Agent Loop", "content": "正" * 5800, "truncated": False}]
    lesson_full = {"stepId": "tools", "title": "工具调用", "markdown": "文" * 2100, "truncated": False}
    _, _, _, _, _, _, _, _, pk_none, pk_empty, _ = apply_dynamic_context_budget(
        referenced_context=refs_full,
        code_context=None,
        test_summary=None,
        lesson_context=lesson_full,
        node_context=None,
        graph_context=None,
        personal_knowledge_candidates=candidates,
        project_context=None,
        max_chars=8000,
    )
    assert pk_none is None
    assert pk_empty == []

    # fit_personal_knowledge handles tiny budget cleanly
    assert fit_personal_knowledge(candidates, max_chars=20) == (None, [])

    # 2. Full /api/runs + 127.0.0.1 OpenAI stub verifies 1:1 parity between run.knowledgeHits and model <personal_knowledge_context>.
    profile = tmp_path / "profile-r4"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    server, port, seen = _start_openai_stub(lambda _body: "已结合个人知识回答。")
    try:
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p42-r4",
                    "apiKey": "p42-r4-local-stub-key",
                },
            ).status_code == 200
            for idx in range(1, 7):
                assert client.post("/api/memory/cards", json={
                    "kind": "misconception" if idx <= 3 else "insight",
                    "packId": "agent-development",
                    "nodeId": "tools",
                    "title": f"R4高压记忆卡{idx}",
                    "content": f"R4_CARD_BODY_{idx} " + ("内容详述" * 60),
                }).status_code == 200
            # Heavy run with 2 chapter references + lesson + code + test summary.
            r = client.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "workspace": "practice-a",
                "step": "tools",
                "question": "高压预算下请核对工具调用",
                "references": [
                    {"kind": "chapter", "id": "messages"},
                    {"kind": "chapter", "id": "loop"},
                ],
                "codeContext": "def execute_tool(name, arg):\n" + ("    x = 1\n" * 180),
                "codeContextPath": "starter/tools.py",
                "testSummary": "本步测试未通过（通过 0/2）；" + ("详情" * 200),
            })
            assert r.status_code == 200, r.text
            done = _poll_run(client, r.json()["runId"])
            assert done["status"] == "completed"
            hits = done.get("knowledgeHits") or []
            sys_msgs = "\n".join(
                str(m.get("content") or "")
                for m in seen[-1].get("messages", [])
                if m.get("role") in ("system", "developer")
            )
            if hits:
                start_tag = "<personal_knowledge_context>\n"
                end_tag = "\n</personal_knowledge_context>"
                assert start_tag in sys_msgs and end_tag in sys_msgs
                inner = sys_msgs.split(start_tag, 1)[1].split(end_tag, 1)[0]
                assert "已按上下文预算裁剪" not in inner
                assert len(inner.splitlines()) == len(hits)
                for h in hits:
                    assert h["title"] in inner
            else:
                assert "<personal_knowledge_context>" not in sys_msgs
    finally:
        server.shutdown()
        server.server_close()
