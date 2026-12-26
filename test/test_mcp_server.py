"""P42-D: Zero-dependency read-only stdio MCP Server & devlearn-creator closed-loop tests."""
from __future__ import annotations

import ast
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient
from test_security import BASE
from test_workspaces import pair

from backend.app.main import app
from backend.app.memory import rebuild_knowledge_fts

REPO_ROOT = Path(__file__).resolve().parents[1]
MCP_SCRIPT = REPO_ROOT / "mcp" / "devlearn_mcp.py"
PACK_SCRIPT = REPO_ROOT / "skills" / "devlearn-creator" / "scripts" / "devlearn_pack.py"
BASE_PYTHON = getattr(sys, "_base_executable", None) or sys.executable


class StdioMcpClient:
    def __init__(self, *cli_args: str, extra_env: dict[str, str] | None = None):
        env = {k: v for k, v in os.environ.items() if k.upper() not in {"PYTHONPATH", "VIRTUAL_ENV"}}
        env.pop("DEVLEARN_DATA_DIR", None)
        env.pop("DEVLEARN_MCP_ALLOW_PERSONAL", None)
        env.pop("DEVLEARN_MCP_ZONES", None)
        if extra_env:
            env.update(extra_env)
        # -I -S proves zero third-party / site-packages dependencies!
        self.proc = subprocess.Popen(
            [BASE_PYTHON, "-I", "-S", str(MCP_SCRIPT), *cli_args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            text=True,
            encoding="utf-8",
        )
        self._id = 0

    def __enter__(self) -> "StdioMcpClient":
        return self

    def __exit__(self, *_exc) -> None:
        try:
            if self.proc.stdin and not self.proc.stdin.closed:
                self.proc.stdin.close()
            self.proc.wait(timeout=5)
        finally:
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait(timeout=5)

    def send_notification(self, method: str, params: dict | None = None) -> None:
        msg: dict = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            msg["params"] = params
        assert self.proc.stdin is not None
        self.proc.stdin.write(json.dumps(msg, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()

    def request(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        msg: dict = {"jsonrpc": "2.0", "id": self._id, "method": method}
        if params is not None:
            msg["params"] = params
        assert self.proc.stdin is not None and self.proc.stdout is not None
        self.proc.stdin.write(json.dumps(msg, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        assert line, f"MCP process exited prematurely: stderr={self.proc.stderr.read() if self.proc.stderr else ''}"
        return json.loads(line)

    def call_tool(self, name: str, arguments: dict | None = None) -> tuple[bool, dict | str]:
        resp = self.request("tools/call", {"name": name, "arguments": arguments or {}})
        assert "result" in resp, resp
        res = resp["result"]
        text = res["content"][0]["text"]
        if res.get("isError"):
            return True, text
        return False, json.loads(text)


def _seed_learner_profile(data_dir: Path, monkeypatch) -> None:
    """Create a realistic v15 learning.db via DevLearn FastAPI + seed mastery, notes, cards & secrets."""
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(data_dir))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        # Mark messages & stop as mastered, leave tools / registry unmastered.
        assert client.post("/api/knowledge/nodes/agent-development/messages/mastery", json={"mastered": True}).status_code == 200
        assert client.post("/api/knowledge/nodes/agent-development/stop/mastery", json={"mastered": True}).status_code == 200
        # Record step progress on mini-agent.
        assert client.post(
            "/api/progress",
            json={"workspace": "practice-a", "project": "mini-agent", "packVersion": "1.0.0", "step": "messages"},
        ).status_code == 200
        # Write a legacy=0 personal wiki note on tools.
        study = client.get("/api/knowledge/nodes/agent-development/tools").json()
        assert client.put(
            "/api/knowledge/nodes/agent-development/tools",
            json={
                "target": "personal",
                "revision": study["personal"]["revision"],
                "markdown": "## 我的直觉\n\nPERSONAL_WIKI_SECRET_TOOLS：执行工具前必须先查白名单映射。",
                "resources": [],
            },
        ).status_code == 200
        # Create active misconception, resolved card, archived card, and vibe-coding card.
        for payload in (
            {
                "kind": "misconception", "packId": "agent-development", "nodeId": "tools",
                "title": "忘记回填 tool_call_id",
                "content": "ACTIVE_MISCONCEPTION_TOOLS：工具执行完后曾忘记携带 tool_call_id 回填到消息列表。",
            },
            {
                "kind": "insight", "status": "resolved", "packId": "agent-development", "nodeId": "tools",
                "title": "已掌握卡片", "content": "RESOLVED_CARD_SHOULD_NOT_LEAK",
            },
            {
                "kind": "insight", "status": "archived", "packId": "agent-development", "nodeId": "tools",
                "title": "已归档卡片", "content": "ARCHIVED_CARD_SHOULD_NOT_LEAK",
            },
            {
                "kind": "misconception", "packId": "vibe-coding", "nodeId": "spec-driven",
                "title": "Vibe 误区", "content": "VIBE_ZONE_CARD_MARKER",
            },
        ):
            assert client.post("/api/memory/cards", json=payload).status_code == 200

    # Inject a legacy=1 historical note + a fake binding row containing a runtime absolute path + fake credentials file.
    fake_secret = "sk" + "-TEST_SECRET_NEVER_LEAK_1234567890"
    fake_bound_root = str((data_dir / "secret-bound-repo").resolve())
    with sqlite3.connect(data_dir / "learning.db") as db:
        db.execute(
            "INSERT OR REPLACE INTO knowledge_notes(pack_id, node_id, markdown, resources, updated_at, legacy) "
            "VALUES('agent-development', 'messages', 'LEGACY_NOTE_NEVER_LEAK', '[]', '2026-01-01T00:00:00Z', 1)"
        )
        db.execute(
            "INSERT OR REPLACE INTO bindings(id, root, identity, writable) "
            "VALUES('bind-fake-1', ?, 'id-fake-1', 0)",
            (fake_bound_root,),
        )
    (data_dir / "provider-credentials.json").write_text(
        json.dumps({"keys": {"openai": fake_secret}}),
        encoding="utf-8",
    )


def test_mcp_zero_third_party_imports_and_protocol_handshake(tmp_path):
    # The only local import is the same stdlib module used by the tutor.
    for path in (MCP_SCRIPT, REPO_ROOT / "backend/app/knowledge_search.py"):
        source = path.read_text(encoding="utf-8")
        if path == MCP_SCRIPT:
            assert len(source.splitlines()) <= 450
        for node in ast.walk(ast.parse(source)):
            if isinstance(node, ast.Import):
                assert all(alias.name.split(".")[0] in sys.stdlib_module_names for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                if path == MCP_SCRIPT and node.module == "backend.app":
                    assert [alias.name for alias in node.names] == ["knowledge_search"]
                else:
                    assert node.module.split(".")[0] in sys.stdlib_module_names
            elif isinstance(node, ast.FunctionDef):
                assert node.end_lineno - node.lineno + 1 <= 150

    # 2. Empty data-dir (no learning.db) degrades gracefully to built-in packs/docs.
    empty_dir = tmp_path / "no-db-profile"
    empty_dir.mkdir()
    with StdioMcpClient("--data-dir", str(empty_dir)) as mcp:
        init = mcp.request("initialize", {"protocolVersion": "2024-11-05", "clientInfo": {"name": "pytest", "version": "1"}})
        assert init["result"]["serverInfo"]["name"] == "devlearn-mcp"
        assert init["result"]["protocolVersion"] == "2024-11-05"
        mcp.send_notification("notifications/initialized")
        assert mcp.request("ping")["result"] == {}

        tools = mcp.request("tools/list")["result"]["tools"]
        assert [t["name"] for t in tools] == [
            "search_knowledge", "read_topic", "get_progress", "trace_prerequisites",
        ]

        # Unknown method -> -32601; unknown tool & invalid args -> isError=True.
        assert mcp.request("unknown/method")["error"]["code"] == -32601
        is_err, err_msg = mcp.call_tool("exec_sql", {"sql": "SELECT 1"})
        assert is_err is True and "未知工具" in err_msg
        is_err2, _ = mcp.call_tool("search_knowledge", {"query": "", "limit": 99})
        assert is_err2 is True

        # Built-in fallback works with zero learning.db created!
        err_s, search = mcp.call_tool("search_knowledge", {"query": "工具调用", "limit": 5})
        assert err_s is False and len(search["results"]) >= 1
        err_r, topic = mcp.call_tool("read_topic", {"zoneId": "agent-development", "nodeId": "tools"})
        assert err_r is False and topic["title"] == "工具调用"
        assert "devlearn-resources" not in topic["materialMarkdown"]
        assert len(topic["materialMarkdown"]) > 20
        err_t, trace = mcp.call_tool("trace_prerequisites", {"zoneId": "agent-development", "nodeId": "loop", "maxDepth": 3})
        assert err_t is False
        prereq_ids = [p["nodeId"] for p in trace["prerequisites"]]
        assert "tools" in prereq_ids and "registry" in prereq_ids
        # An ordinary identifier ending in "task" before a hyphen is not a provider key.
        _, vibe = mcp.call_tool("trace_prerequisites", {"zoneId": "vibe-coding", "nodeId": "spec-driven"})
        task = vibe["prerequisites"][0]["nodeId"]
        assert task == "task-decomposition"
        failed, task_view = mcp.call_tool("read_topic", {"zoneId": "vibe-coding", "nodeId": task})
        assert not failed and task_view["nodeId"] == task
        assert {course["courseId"] for course in mcp.call_tool("get_progress")[1]["courses"]} == {
            "mini-agent", "vibe-coding-starter",
        }
        assert not (empty_dir / "learning.db").exists()


def test_mcp_readonly_isolation_personal_gate_and_zone_allowlist(tmp_path, monkeypatch):
    data_dir = tmp_path / "profile"
    _seed_learner_profile(data_dir, monkeypatch)
    db_file = data_dir / "learning.db"
    before_hash = hashlib.sha256(db_file.read_bytes()).hexdigest()

    # 1. Default mode: personal data strictly blocked even when caller passes includePersonal=True.
    with StdioMcpClient("--data-dir", str(data_dir)) as mcp:
        mcp.request("initialize")
        err1, s1 = mcp.call_tool("search_knowledge", {"query": "tool_call_id 白名单", "includePersonal": True})
        assert err1 is False
        assert s1["personalDataAuthorized"] is False and s1["personalIncluded"] is False
        raw1 = json.dumps(s1, ensure_ascii=False)
        for forbidden in ("ACTIVE_MISCONCEPTION_TOOLS", "PERSONAL_WIKI_SECRET_TOOLS", "LEGACY_NOTE_NEVER_LEAK", "TEST_SECRET_NEVER_LEAK"):
            assert forbidden not in raw1

        err2, t1 = mcp.call_tool("read_topic", {"zoneId": "agent-development", "nodeId": "tools", "includePersonal": True})
        assert err2 is False
        assert "personalWikiMarkdown" not in t1 and "activeCards" not in t1
        assert "PERSONAL_WIKI_SECRET_TOOLS" not in json.dumps(t1, ensure_ascii=False)

        err3, p1 = mcp.call_tool("get_progress", {})
        assert err3 is False
        assert "activeMisconceptions" not in p1
        raw_p1 = json.dumps(p1, ensure_ascii=False)
        assert "TEST_SECRET_NEVER_LEAK" not in raw_p1
        assert "secret-bound-repo" not in raw_p1
        assert not re.search(r"[A-Za-z]:[/\\]", raw_p1)

    # 2. Explicit --allow-personal + --zone agent-development: exposes legacy=0 wiki & active cards, blocks legacy=1/resolved/archived/other zones.
    with StdioMcpClient("--data-dir", str(data_dir), "--zone", "agent-development", "--allow-personal") as mcp:
        mcp.request("initialize")
        err_s, s2 = mcp.call_tool("search_knowledge", {"query": "tool_call_id 白名单", "includePersonal": True, "limit": 10})
        assert err_s is False and s2["personalIncluded"] is True
        raw_s2 = json.dumps(s2, ensure_ascii=False)
        assert "ACTIVE_MISCONCEPTION_TOOLS" in raw_s2
        assert "PERSONAL_WIKI_SECRET_TOOLS" in raw_s2
        for forbidden in ("RESOLVED_CARD_SHOULD_NOT_LEAK", "ARCHIVED_CARD_SHOULD_NOT_LEAK", "LEGACY_NOTE_NEVER_LEAK", "VIBE_ZONE_CARD_MARKER"):
            assert forbidden not in raw_s2

        err_r, t2 = mcp.call_tool("read_topic", {"zoneId": "agent-development", "nodeId": "tools", "includePersonal": True})
        assert err_r is False
        assert "PERSONAL_WIKI_SECRET_TOOLS" in t2["personalWikiMarkdown"]
        assert [c["title"] for c in t2["activeCards"]] == ["忘记回填 tool_call_id"]

        # legacy=1 note on messages must remain hidden even with --allow-personal!
        err_leg, t_leg = mcp.call_tool("read_topic", {"zoneId": "agent-development", "nodeId": "messages", "includePersonal": True})
        assert err_leg is False
        assert t_leg["personalWikiMarkdown"] == ""
        assert "LEGACY_NOTE_NEVER_LEAK" not in json.dumps(t_leg, ensure_ascii=False)

        # Unauthorized zone rejected cleanly without leaking content.
        err_z, msg_z = mcp.call_tool("read_topic", {"zoneId": "vibe-coding", "nodeId": "spec-driven"})
        assert err_z is True and "无权访问专区" in msg_z
        err_z2, msg_z2 = mcp.call_tool("get_progress", {"zoneId": "vibe-coding"})
        assert err_z2 is True and "无权访问专区" in msg_z2

        err_p2, p2 = mcp.call_tool("get_progress", {})
        assert err_p2 is False
        assert [z["zoneId"] for z in p2["zones"]] == ["agent-development"]
        assert [m["nodeId"] for m in p2["activeMisconceptions"]] == ["tools"]

    # Confirm learning.db remained 100% read-only (bit-for-bit identical).
    assert hashlib.sha256(db_file.read_bytes()).hexdigest() == before_hash


def test_mcp_to_devlearn_creator_to_import_closed_loop(tmp_path, monkeypatch):
    """End-to-end closed loop: MCP diagnosis -> devlearn_pack.py validate & build -> DevLearn ZIP preview & import."""
    data_dir = tmp_path / "learner-profile"
    _seed_learner_profile(data_dir, monkeypatch)

    # Step 1: External agent queries DevLearn MCP to identify unmastered prerequisite & active misconception.
    with StdioMcpClient("--data-dir", str(data_dir), "--zone", "agent-development", "--allow-personal") as mcp:
        mcp.request("initialize")
        err_p, progress = mcp.call_tool("get_progress", {"zoneId": "agent-development"})
        assert err_p is False
        zone_prog = progress["zones"][0]
        assert "messages" in zone_prog["masteredNodeIds"]
        assert "tools" in zone_prog["unmasteredNodeIds"]
        assert any(m["nodeId"] == "tools" and "tool_call_id" in m["title"] for m in progress["activeMisconceptions"])

        err_tr, trace = mcp.call_tool("trace_prerequisites", {"zoneId": "agent-development", "nodeId": "loop", "maxDepth": 3})
        assert err_tr is False
        missing_ids = [item["nodeId"] for item in trace["missingPrerequisites"]]
        assert "tools" in missing_ids
        assert "stop" not in missing_ids  # mastered prereq excluded

        missing = next(item for item in trace["missingPrerequisites"]
                       if any(card["nodeId"] == item["nodeId"] for card in progress["activeMisconceptions"]))
        completed = next(c for c in progress["courses"] if c["courseId"] == "mini-agent")["completedSteps"]
        assert completed == ["messages"]
        err_rd, tools_topic = mcp.call_tool("read_topic", {
            "zoneId": zone_prog["zoneId"], "nodeId": missing["nodeId"], "includePersonal": True,
        })
        assert err_rd is False
        misconception_note = tools_topic["activeCards"][0]["content"]
        assert "tool_call_id" in misconception_note

    # Step 2: Build a targeted remediation zone bundle based on MCP diagnosis using devlearn_pack.py.
    work = tmp_path / "creator-work"
    work.mkdir()
    src_dir = work / "tool-call-clinic"
    out_zip = work / "tool-call-clinic-v1.0.0.devlearn-zone.zip"
    clean_env = {k: v for k, v in os.environ.items() if k.upper() not in {"PYTHONPATH", "VIRTUAL_ENV"}}
    clean_env["PYTHONUTF8"] = "1"

    def run_pack(*args: str) -> dict:
        proc = subprocess.run(
            [BASE_PYTHON, "-I", "-S", str(PACK_SCRIPT), *args, "--json"],
            cwd=work, env=clean_env, capture_output=True, text=True, encoding="utf-8", timeout=20,
        )
        assert proc.returncode == 0, f"pack failed: {proc.stdout}\n{proc.stderr}"
        return json.loads(proc.stdout)

    assert run_pack("init", str(src_dir))["ok"] is True

    # Customize the scaffolded bundle to directly target the missing `tools` + `tool_call_id` gap diagnosed by MCP.
    bundle_json = src_dir / "bundle.json"
    bobj = json.loads(bundle_json.read_text(encoding="utf-8"))
    bobj["bundleId"] = "tool-call-clinic"
    bobj["title"] = "工具回填专项诊所"
    bobj["zoneId"] = "tool-call-clinic"
    bundle_json.write_text(json.dumps(bobj, ensure_ascii=False, indent=2), encoding="utf-8")

    graph_json = src_dir / "zone" / "graph.json"
    gobj = json.loads(graph_json.read_text(encoding="utf-8"))
    gobj["title"] = "工具回填专项诊所"
    gobj["nodes"][0]["title"] = f"{tools_topic['title']}与回填契约"
    gobj["nodes"][0]["summary"] = f"针对前置缺口 {missing['nodeId']} 设计的最小工具调用与 tool_call_id 回填诊所。"
    graph_json.write_text(json.dumps(gobj, ensure_ascii=False, indent=2), encoding="utf-8")

    manifest_json = src_dir / "courses" / "read-http-request" / "manifest.json"
    mobj = json.loads(manifest_json.read_text(encoding="utf-8"))
    mobj["title"] = "修复工具回填误区实战"
    mobj["knowledgePack"] = "tool-call-clinic"
    manifest_json.write_text(json.dumps(mobj, ensure_ascii=False, indent=2), encoding="utf-8")

    lesson_md = src_dir / "courses" / "read-http-request" / "lessons" / "read-request.md"
    intro = f"从已完成的 {completed[0]} 章节出发，复习{tools_topic['title']}（{missing['nodeId']}）。"
    lesson_md.write_text(
        f"# 工具调用结果回填检查\n\n{intro}\n\n"
        "每次工具执行完成后，必须把原始请求中的 `tool_call_id` 完整写回 `tool` 角色消息。\n",
        encoding="utf-8",
    )

    validated = run_pack("validate", str(src_dir))
    assert validated["ok"] is True and validated["errors"] == []
    built = run_pack("build", str(src_dir), str(out_zip))
    assert built["ok"] is True and out_zip.is_file()

    # Step 3: Preview & confirm import into DevLearn via real FastAPI endpoints, then verify zones/graph/course!
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(data_dir))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        preview = client.post(
            "/api/zones/bundles/preview/zip",
            content=out_zip.read_bytes(),
            headers={"Content-Type": "application/zip"},
        )
        assert preview.status_code == 200, preview.text
        p_data = preview.json()
        assert p_data["manifest"]["zoneId"] == "tool-call-clinic"
        assert p_data["conflict"] == "none"

        confirmed = client.post(
            "/api/zones/bundles/confirm",
            json={"token": p_data["token"], "mode": "auto", "importMaterials": True},
        )
        assert confirmed.status_code == 200, confirmed.text
        c_data = confirmed.json()
        assert c_data["zoneId"] == "tool-call-clinic"
        course_id = c_data["courseIds"][0]

        zones_list = client.get("/api/zones").json()
        assert any(z["id"] == "tool-call-clinic" and z["title"] == "工具回填专项诊所" for z in zones_list)

        graph_view = client.get("/api/knowledge/graph?pack=tool-call-clinic").json()
        assert any(n["title"] == "工具调用与回填契约" for n in graph_view["nodes"])

        course_resp = client.get(f"/api/projects/{course_id}?workspace=practice-a")
        assert course_resp.status_code == 200, course_resp.text
        course_view = course_resp.json()
        assert course_view["title"] == "修复工具回填误区实战"
        assert any(intro in lesson["markdown"] and "tool_call_id" in lesson["markdown"] for lesson in course_view["lessons"])
        assert "ACTIVE_MISCONCEPTION_TOOLS" not in course_resp.text
        step = course_view["lessons"][0]["id"]
        assert client.post("/api/progress", json={
            "workspace": "practice-b", "project": course_id, "packVersion": "1.0.0", "step": step,
        }).status_code == 200

    # Step 4: Re-open MCP read-only and verify the newly imported zone is immediately searchable!
    with StdioMcpClient("--data-dir", str(data_dir)) as mcp2:
        mcp2.request("initialize")
        err_new, search_new = mcp2.call_tool("search_knowledge", {"query": "工具调用与回填契约", "zoneId": "tool-call-clinic"})
        assert err_new is False and any(r["zoneId"] == "tool-call-clinic" for r in search_new["results"])
        _, updated = mcp2.call_tool("get_progress", {"zoneId": "tool-call-clinic"})
        assert [(c["courseId"], c["completedSteps"]) for c in updated["courses"]] == [(course_id, [step])]


def test_protocol_and_database_errors_recover_in_same_process(tmp_path):
    db_file = tmp_path / "learning.db"
    db_file.write_bytes(b"corrupt-private-test-marker")
    with StdioMcpClient("--data-dir", str(tmp_path)) as mcp:
        init = mcp.request("initialize", {"protocolVersion": "unsupported"})
        assert init["result"]["protocolVersion"] == "2024-11-05"
        mcp.send_notification("tools/list")
        assert mcp.proc.stdin and mcp.proc.stdout
        mcp.proc.stdin.write("invalid json\n[]\n")
        mcp.proc.stdin.flush()
        for code in (-32700, -32600):
            assert json.loads(mcp.proc.stdout.readline())["error"]["code"] == code
        for bad in (None, False, 0, "", [], ["unexpected"]):
            reply = mcp.request("tools/call", {"name": "get_progress", "arguments": bad})
            assert reply["error"]["code"] == -32602
        for bad in ({"query": "tools", "limit": True}, {"query": "tools", "zoneId": None},
                    {"query": "tools", "includePersonal": 1}, {"query": "tools", "sql": "invalid"}):
            assert mcp.call_tool("search_knowledge", bad)[0]
        failed, message = mcp.call_tool("get_progress")
        assert failed and "只读查询失败" in message and str(tmp_path) not in message
        assert db_file.read_bytes() == b"corrupt-private-test-marker"
        db_file.unlink()
        assert not mcp.call_tool("get_progress")[0]
        assert not db_file.exists()


def test_scope_precedes_rank_and_current_workspaces_only(tmp_path, monkeypatch):
    _seed_learner_profile(tmp_path, monkeypatch)
    with sqlite3.connect(tmp_path / "learning.db") as db:
        db.executemany(
            "INSERT INTO memory_cards(id,pack_id,node_id,kind,title,content,status,source,created_at,updated_at)"
            " VALUES(?,'vibe-coding','spec-driven','misconception','tool_call_id','tool_call_id ZONE_NOISE',"
            "'active','manual','2099','2099')", [(str(i),) for i in range(55)],
        )
        db.executemany("INSERT INTO progress(workspace,step,status) VALUES(?,?,?)", [
            ("bind-fake-1", "guardrails", "completed"),
            ("removed-binding", "loop", "completed"),
            ("practice-b", "messages", "learning"),
            ("practice-a", "context", "learning"),
            ("vibe-coding-starter/0.9.0/practice-a", "context-rules", "completed"),
            ("vibe-coding-starter/1.0.0/removed-binding", "verify-diff", "completed"),
            ("vibe-coding-starter/1.0.0/practice-b", "spec-first", "completed"),
        ])
        rebuild_knowledge_fts(db)

    allowed = {"zoneId": "agent-development"}
    env = {"DEVLEARN_MCP_ALLOW_PERSONAL": "1", "DEVLEARN_MCP_ZONES": "agent-development,vibe-coding"}
    with StdioMcpClient("--data-dir", str(tmp_path), extra_env=env) as mcp:
        mcp.request("initialize")
        _, search = mcp.call_tool("search_knowledge", {**allowed, "query": "tool_call_id", "includePersonal": True})
        assert any("ACTIVE_MISCONCEPTION_TOOLS" in hit["snippet"] for hit in search["results"])
        assert "ZONE_NOISE" not in json.dumps(search)
        _, result = mcp.call_tool("get_progress", allowed)
        assert [card["nodeId"] for card in result["activeMisconceptions"]] == ["tools"]
        assert [item["courseId"] for item in result["courses"]] == ["mini-agent"]
        assert result["courses"][0]["completedSteps"] == ["guardrails", "messages"]
        assert result["courses"][0]["learningSteps"] == ["context"]
        _, vibe = mcp.call_tool("get_progress", {"zoneId": "vibe-coding"})
        assert vibe["courses"][0]["completedSteps"] == ["spec-first"]


def test_user_content_and_rejected_requests_do_not_echo_sensitive_values(tmp_path, monkeypatch):
    _seed_learner_profile(tmp_path, monkeypatch)
    fake_path = "X" + ":/private-fake-folder/secret.md"
    fake_key = "sk" + "-FAKE_CREDENTIAL_0987654321"
    with sqlite3.connect(tmp_path / "learning.db") as db:
        db.execute("INSERT INTO knowledge_materials VALUES('agent-development','tools',?,'[]','2026')",
                   ("教材工具 " + fake_path,))
        db.execute("UPDATE memory_cards SET content=? WHERE node_id='tools' AND status='active'", (fake_key,))
        db.execute("UPDATE knowledge_notes SET markdown=? WHERE node_id='tools'", (fake_path.replace("/", "\\"),))
        rebuild_knowledge_fts(db)

    with StdioMcpClient("--data-dir", str(tmp_path), "--allow-personal") as mcp:
        mcp.request("initialize")
        topic = {"zoneId": "agent-development", "nodeId": "tools"}
        _, private_off = mcp.call_tool("read_topic", topic)
        assert "activeCards" not in private_off and "personalWikiMarkdown" not in private_off
        for name, args in (
            ("read_topic", {**topic, "includePersonal": True}),
            ("get_progress", {}),
            ("search_knowledge", {"query": "工具 " + fake_key, "includePersonal": True}),
            ("read_topic", {**topic, "nodeId": "../provider-credentials.json"}),
            (fake_path, {}),
            ("get_progress", {fake_key: 1}),
        ):
            failed, value = mcp.call_tool(name, args)
            raw = json.dumps(value, ensure_ascii=False)
            assert "private-fake-folder" not in raw and "FAKE_CREDENTIAL" not in raw
            if not failed:
                assert "已隐藏敏感内容" in raw
        assert fake_key not in json.dumps(mcp.request(fake_key))
        assert not mcp.call_tool("trace_prerequisites", topic)[0]
