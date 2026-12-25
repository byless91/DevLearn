import http.server
import json
import shutil
import sqlite3
import threading
import uuid

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from test_packs import FIXTURES, confirm, preview
from test_runs import client, outcome, start  # noqa: F401
from test_security import BASE
from test_workspaces import pair

from backend.app import knowledge
from backend.app.course import Course
from backend.app.main import app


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


def _run_and_wait(c, payload):
    r = c.post("/api/runs", json=payload)
    assert r.status_code == 200, r.text
    state, _ = outcome(c, r.json()["runId"])
    return state


def test_p34a_node_self_check_validation_and_offline_lifecycle(client):
    node_path = "/api/knowledge/nodes/agent-development/loop"
    view = client.get(node_path).json()
    assert len(view["materialDigest"]) == 64
    assert view["selfCheckReady"] is True
    assert view["mastered"] is False

    # Course coach actions stay rejected on node runs; node_check rejected on non-node runs.
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "diagnose",
        "question": "帮我排查",
    }).status_code == 422
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "workspace": "practice-a",
        "step": "loop",
        "coachAction": "node_check_ask",
    }).status_code == 422

    # Extraneous / disallowed params rejected on node_check_*
    for extra in (
        {"selection": "选区片段"},
        {"references": [{"kind": "node", "id": "tools", "packId": "agent-development"}]},
        {"includeFullProjectDigest": True},
        {"projectDigestVersion": None},
        {"codeContext": "print(1)"},
        {"testSummary": "失败"},
        {"practiceState": {"attempts": 1}},
        {"selfCheckQuestionRunId": uuid.uuid4().hex},
    ):
        resp = client.post("/api/runs", json={
            "key": str(uuid.uuid4()),
            "mode": "simulated",
            "node": {"packId": "agent-development", "nodeId": "loop"},
            "coachAction": "node_check_ask",
            **extra,
        })
        assert resp.status_code == 422, f"Expected 422 for extra={extra}, got {resp.status_code}"

    # Missing questionRunId / empty answer rejected
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_answer",
        "question": "我的作答",
    }).status_code == 422
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_explain",
    }).status_code == 422

    # 1. Offline ask -> succeeds without requiring question, stores selfCheck metadata
    ask_final = _run_and_wait(client, {
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_ask",
    })
    assert ask_final["status"] == "completed"
    assert "[离线演示模板]" in ask_final["text"]
    assert "导师设置" in ask_final["text"]
    assert "question" not in ask_final
    assert ask_final["selfCheck"] == {
        "action": "ask",
        "questionRunId": ask_final["runId"],
        "materialDigest": view["materialDigest"],
        "status": "ready",
        "providerKey": "simulated",
    }

    # Empty answer rejected even with valid questionRunId
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_answer",
        "selfCheckQuestionRunId": ask_final["runId"],
        "question": "   ",
    }).status_code == 422

    # Wrong node cannot answer or explain another node's questionRunId
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "tools"},
        "coachAction": "node_check_answer",
        "selfCheckQuestionRunId": ask_final["runId"],
        "question": "跨节点作答",
    }).status_code == 422
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_explain",
        "selfCheckQuestionRunId": uuid.uuid4().hex,
    }).status_code == 422

    # 2. Offline answer -> succeeds, binds questionRunId, preserves answer text
    ans_key = str(uuid.uuid4())
    ans_final = _run_and_wait(client, {
        "key": ans_key,
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_answer",
        "selfCheckQuestionRunId": ask_final["runId"],
        "question": "如果不回填工具结果，模型看不到查询结论。",
    })
    assert ans_final["status"] == "completed"
    assert "[离线演示模板]" in ans_final["text"]
    assert "无法做个性化正误评价" in ans_final["text"]
    assert ans_final["question"] == "如果不回填工具结果，模型看不到查询结论。"
    assert ans_final["selfCheck"] == {
        "action": "answer",
        "questionRunId": ask_final["runId"],
        "materialDigest": view["materialDigest"],
        "status": "ready",
        "providerKey": "simulated",
    }

    # Reusing same idempotency key with different selfCheckQuestionRunId -> 409
    assert client.post("/api/runs", json={
        "key": ans_key,
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_answer",
        "selfCheckQuestionRunId": uuid.uuid4().hex,
        "question": "如果不回填工具结果，模型看不到查询结论。",
    }).status_code == 409

    # Pointing selfCheckQuestionRunId to an answer run (non-ask) -> 422
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_explain",
        "selfCheckQuestionRunId": ans_final["runId"],
    }).status_code == 422

    # Saving private notes MUST NOT change materialDigest or invalidate active question
    after_personal = client.put(node_path, json={
        "target": "personal",
        "revision": view["personal"]["revision"],
        "markdown": "我的私人摘记：绝对不参与自检。",
        "resources": [],
    })
    assert after_personal.status_code == 200
    assert after_personal.json()["materialDigest"] == view["materialDigest"]

    # 3. Offline explain -> still succeeds after personal note edit
    exp_final = _run_and_wait(client, {
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_explain",
        "selfCheckQuestionRunId": ask_final["runId"],
    })
    assert exp_final["status"] == "completed"
    assert "[离线演示模板]" in exp_final["text"]
    assert "不会自动标记「已学」" in exp_final["text"]
    assert "question" not in exp_final
    assert exp_final["selfCheck"] == {
        "action": "explain",
        "questionRunId": ask_final["runId"],
        "materialDigest": view["materialDigest"],
        "status": "ready",
        "providerKey": "simulated",
    }

    # Editing saved material changes materialDigest -> old questionRunId returns 409
    updated_mat = client.put(node_path, json={
        "target": "material",
        "revision": view["revision"],
        "markdown": "更新后的已保存教材内容：循环必须在收到工具调用后将工具结果写回消息列表，否则模型无法继续决策。",
        "resources": [],
    }).json()
    assert updated_mat["materialDigest"] != view["materialDigest"]
    assert updated_mat["selfCheckReady"] is True
    expired_resp = client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_answer",
        "selfCheckQuestionRunId": ask_final["runId"],
        "question": "继续答旧题",
    })
    assert expired_resp.status_code == 409
    assert "已过期" in expired_resp.json()["detail"]

    # Short/empty material (<20 non-whitespace chars) -> selfCheckReady False & 422 on ask
    short_mat = client.put(node_path, json={
        "target": "material",
        "revision": updated_mat["revision"],
        "markdown": "  太短了  ",
        "resources": [],
    }).json()
    assert short_mat["selfCheckReady"] is False
    short_resp = client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_ask",
    })
    assert short_resp.status_code == 422
    assert "缺少有效已保存教材" in short_resp.json()["detail"]

    # Resetting session epoch invalidates previous epoch's questionRunId (422)
    restored = client.request("DELETE", node_path, json={"target": "material", "revision": short_mat["revision"]}).json()
    assert restored["materialDigest"] == view["materialDigest"]
    assert client.post("/api/sessions/reset", json={
        "kind": "node", "packId": "agent-development", "nodeId": "loop",
    }).status_code == 200
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_explain",
        "selfCheckQuestionRunId": ask_final["runId"],
    }).status_code == 422

    # Custom zone node without saved material -> selfCheckReady False & 422, then succeeds once material saved
    created_zone = client.post("/api/zones", json={"title": "自检测试专区", "summary": "验证自建专区自检"}).json()
    zone_id = created_zone["packId"]
    custom_node_id = created_zone["nodes"][0]["id"]
    custom_node_path = f"/api/knowledge/nodes/{zone_id}/{custom_node_id}"
    custom_view = client.get(custom_node_path).json()
    assert custom_view["hasOverride"] is False
    assert custom_view["hasDefault"] is False
    assert custom_view["selfCheckReady"] is False
    assert client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": zone_id, "nodeId": custom_node_id},
        "coachAction": "node_check_ask",
    }).status_code == 422
    saved_custom = client.put(custom_node_path, json={
        "target": "material",
        "revision": custom_view["revision"],
        "markdown": "缓存击穿是指热点键失效瞬间大量并发请求穿透缓存直接打到数据库，常用互斥锁或逻辑过期缓解。",
        "resources": [],
    }).json()
    assert saved_custom["selfCheckReady"] is True
    custom_ask = _run_and_wait(client, {
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": zone_id, "nodeId": custom_node_id},
        "coachAction": "node_check_ask",
    })
    assert custom_ask["status"] == "completed"

    # Cancelled ask run cannot be answered or explained
    cancel_start = client.post("/api/runs", json={
        "key": str(uuid.uuid4()),
        "mode": "simulated",
        "node": {"packId": "agent-development", "nodeId": "loop"},
        "coachAction": "node_check_ask",
    })
    assert cancel_start.status_code == 200
    cancel_id = cancel_start.json()["runId"]
    client.post(f"/api/runs/{cancel_id}/cancel", json={})
    cancel_final, _ = outcome(client, cancel_id)
    if cancel_final["status"] == "cancelled":
        assert client.post("/api/runs", json={
            "key": str(uuid.uuid4()),
            "mode": "simulated",
            "node": {"packId": "agent-development", "nodeId": "loop"},
            "coachAction": "node_check_answer",
            "selfCheckQuestionRunId": cancel_id,
            "question": "尝试作答已取消的题目",
        }).status_code == 422

    # Progress and node_mastery are NEVER mutated by self-check
    assert client.get(node_path).json()["mastered"] is False
    assert client.get(custom_node_path).json()["mastered"] is False
    assert all(
        status == "new"
        for status in client.get("/api/projects/mini-agent?workspace=practice-a").json()["progress"].values()
    )


def test_p34a_node_self_check_real_stub_isolation_and_prior_attempt(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "data"))
    stub_secret = "stub-p34a-local-key"
    captured_requests: list[dict] = []
    replies = [
        "查价工具返回了两个价格，程序直接发给用户就停了。这段循环还缺哪一步？",
        "两个价格已经齐了。想让程序比较高低，谁还需要同时看到问题和查价结果？",
        "依据成立：把工具结果回填消息列表再交回模型，模型才能结合原问题比较。",
        "讲解：Agent Loop 在工具执行后必须将结果追加到消息列表并再次调用模型。",
    ]

    class StubHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            parsed = json.loads(raw) if raw else {}
            if self.path != "/v1/chat/completions" or self.headers.get("Authorization") != f"Bearer {stub_secret}":
                self.send_response(401)
                self.end_headers()
                return
            idx = len(captured_requests)
            captured_requests.append(parsed)
            content = replies[idx] if idx < len(replies) else "默认桩回答"
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.end_headers()
            chunk1 = {
                "id": f"chatcmpl-{idx}",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": parsed.get("model", "stub-model"),
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
            }
            chunk2 = {
                "id": f"chatcmpl-{idx}",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": parsed.get("model", "stub-model"),
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 50, "completion_tokens": 20, "total_tokens": 70},
            }
            self.wfile.write(f"data: {json.dumps(chunk1, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.write(f"data: {json.dumps(chunk2, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), StubHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    # Prepare a local project folder with a secret marker for node digest isolation testing
    repo_dir = tmp_path / "sample_repo"
    repo_dir.mkdir()
    (repo_dir / "README.md").write_text("# Sample Repo\nPROJECT_SOURCE_SECRET_ABC\n", encoding="utf-8")
    (repo_dir / "main.py").write_text("def run():\n    return 'PROJECT_SOURCE_SECRET_ABC'\n", encoding="utf-8")

    try:
        with TestClient(app, base_url=BASE) as c:
            pair(c)
            # Configure local stub provider
            cfg_res = c.post("/api/settings/tutor", json={
                "provider": "custom",
                "baseUrl": f"http://127.0.0.1:{port}/v1",
                "modelId": "stub-model",
                "contextWindow": 32768,
                "skillEnabled": True,
                "apiKey": stub_secret,
                "rememberKey": False,
            })
            assert cfg_res.status_code == 200

            node_path = "/api/knowledge/nodes/agent-development/loop"
            view = c.get(node_path).json()
            # Add private note, project digest, mastered sibling node, and ordinary node chat
            assert c.put(node_path, json={
                "target": "personal",
                "revision": view["personal"]["revision"],
                "markdown": "私人笔记秘密 PRIVATE_NOTE_SECRET_XYZ",
                "resources": [],
            }).status_code == 200
            read_id = str(uuid.uuid4())
            prev_digest = c.post(f"{node_path}/digest/preview", json={
                "readId": read_id,
                "kind": "local",
                "target": str(repo_dir),
                "expected": None,
            })
            assert prev_digest.status_code == 200, prev_digest.text
            pjson = prev_digest.json()
            assert c.post(f"{node_path}/digest/apply", json={
                "readId": read_id,
                "token": pjson["token"],
            }).status_code == 200
            assert c.post("/api/knowledge/nodes/agent-development/tools/mastery", json={"mastered": True}).status_code == 200
            ordinary = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "simulated",
                "node": {"packId": "agent-development", "nodeId": "loop"},
                "question": "普通聊天秘密 ORDINARY_CHAT_SECRET_777",
            })
            assert ordinary["status"] == "completed"

            # 1) Real ask -> exactly 1 request, strictly isolated
            ask = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": {"packId": "agent-development", "nodeId": "loop"},
                "coachAction": "node_check_ask",
            })
            assert ask["status"] == "completed"
            assert ask["text"] == replies[0]
            assert len(captured_requests) == 1
            ask_wire = json.dumps(captured_requests[0], ensure_ascii=False)
            assert "<knowledge_node_context>" in ask_wire
            assert "Agent Loop" in ask_wire
            assert "PRIVATE_NOTE_SECRET_XYZ" not in ask_wire
            assert "PROJECT_SOURCE_SECRET_ABC" not in ask_wire
            assert "ORDINARY_CHAT_SECRET_777" not in ask_wire
            assert "<learner_state>" not in ask_wire
            assert "<external_project_context>" not in ask_wire
            assert "<referenced_context>" not in ask_wire

            # 2) Real answer attempt 1 -> exactly 1 request, has questionText, no previousAnswer
            ans1 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": {"packId": "agent-development", "nodeId": "loop"},
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": ask["runId"],
                "question": "再查一次价格",
            })
            assert ans1["status"] == "completed"
            assert ans1["text"] == replies[1]
            assert len(captured_requests) == 2
            ans1_wire = json.dumps(captured_requests[1], ensure_ascii=False)
            assert replies[0] in ans1_wire
            assert "再查一次价格" in ans1_wire
            assert '\\"previousAnswer\\":' not in ans1_wire
            assert "PRIVATE_NOTE_SECRET_XYZ" not in ans1_wire
            assert "PROJECT_SOURCE_SECRET_ABC" not in ans1_wire
            assert "ORDINARY_CHAT_SECRET_777" not in ans1_wire

            # 3) Real answer attempt 2 (retry) -> attaches ONLY prior 1 attempt + feedback
            ans2 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": {"packId": "agent-development", "nodeId": "loop"},
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": ask["runId"],
                "question": "把结果交回模型比较",
            })
            assert ans2["status"] == "completed"
            assert ans2["text"] == replies[2]
            assert len(captured_requests) == 3
            ans2_wire = json.dumps(captured_requests[2], ensure_ascii=False)
            assert replies[0] in ans2_wire
            assert '\\"previousAnswer\\":' in ans2_wire
            assert "再查一次价格" in ans2_wire
            assert '\\"previousFeedback\\":' in ans2_wire
            assert replies[1] in ans2_wire
            assert "把结果交回模型比较" in ans2_wire
            assert "PRIVATE_NOTE_SECRET_XYZ" not in ans2_wire
            assert "PROJECT_SOURCE_SECRET_ABC" not in ans2_wire
            assert "ORDINARY_CHAT_SECRET_777" not in ans2_wire
            assert "<learner_state>" not in ans2_wire

            # 4) Real explain -> exactly 1 request, has questionText, no previousAnswer, isolated
            exp = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": {"packId": "agent-development", "nodeId": "loop"},
                "coachAction": "node_check_explain",
                "selfCheckQuestionRunId": ask["runId"],
            })
            assert exp["status"] == "completed"
            assert exp["text"] == replies[3]
            assert len(captured_requests) == 4
            exp_wire = json.dumps(captured_requests[3], ensure_ascii=False)
            assert replies[0] in exp_wire
            assert '\\"previousAnswer\\":' not in exp_wire
            assert "PRIVATE_NOTE_SECRET_XYZ" not in exp_wire
            assert "PROJECT_SOURCE_SECRET_ABC" not in exp_wire
            assert "ORDINARY_CHAT_SECRET_777" not in exp_wire

            # Verify mastery & progress untouched
            assert c.get(node_path).json()["mastered"] is False
            assert all(
                status == "new"
                for status in c.get("/api/projects/mini-agent?workspace=practice-a").json()["progress"].values()
            )
    finally:
        server.shutdown()
        server.server_close()


def test_p34_revisions_r1_r2_r4_isolation_insufficient_and_no_repeat(tmp_path, monkeypatch):
    """Reproduction & regression tests for P34-R1 (mode/provider isolation), R2 (insufficient basis), and R4 (no repeat)."""
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "data"))
    secret_a = "stub-p34r-key-a"
    secret_b = "stub-p34r-key-b"
    captured_a: list[dict] = []
    captured_b: list[dict] = []
    replies_a = [
        "【桩A题1】查价工具返回后直接发给用户，这段循环还缺哪一步？",
        "【桩A点评1】你提到了结果回填，但谁还需要再次调用模型？",
    ]
    replies_b = [
        "现有教材缺少可用于判断机制的依据，请先补充教材。",
        "[教材依据不足] 当前教材只有标题，缺少机制说明。",
        "【桩B题1】如果工具执行异常直接向外抛错，多轮循环会怎样？",
        "【桩B点评1】异常直接抛出会打断循环，第二轮不会执行。",
        "【桩B题2】从常见误区角度看，把工具输出直接拼进用户输入会带来什么问题？",
    ]

    def make_handler(expected_secret: str, bucket: list[dict], planned: list[str]):
        class StubHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length).decode("utf-8")
                parsed = json.loads(raw) if raw else {}
                if self.path != "/v1/chat/completions" or self.headers.get("Authorization") != f"Bearer {expected_secret}":
                    self.send_response(401)
                    self.end_headers()
                    return
                idx = len(bucket)
                bucket.append(parsed)
                content = planned[idx] if idx < len(planned) else "默认桩回复"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.end_headers()
                chunk1 = {
                    "id": f"chatcmpl-r-{idx}",
                    "object": "chat.completion.chunk",
                    "created": 1700000000,
                    "model": parsed.get("model", "stub-model"),
                    "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
                }
                chunk2 = {
                    "id": f"chatcmpl-r-{idx}",
                    "object": "chat.completion.chunk",
                    "created": 1700000000,
                    "model": parsed.get("model", "stub-model"),
                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                }
                self.wfile.write(f"data: {json.dumps(chunk1, ensure_ascii=False)}\n\n".encode("utf-8"))
                self.wfile.write(f"data: {json.dumps(chunk2, ensure_ascii=False)}\n\n".encode("utf-8"))
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        return StubHandler

    server_a = http.server.ThreadingHTTPServer(("127.0.0.1", 0), make_handler(secret_a, captured_a, replies_a))
    server_b = http.server.ThreadingHTTPServer(("127.0.0.1", 0), make_handler(secret_b, captured_b, replies_b))
    port_a = server_a.server_address[1]
    port_b = server_b.server_address[1]
    threading.Thread(target=server_a.serve_forever, daemon=True).start()
    threading.Thread(target=server_b.serve_forever, daemon=True).start()

    try:
        with TestClient(app, base_url=BASE) as c:
            pair(c)
            node_ref = {"packId": "agent-development", "nodeId": "loop"}

            # R4 (offline): 3 consecutive offline asks rotate across 3 distinct concise templates
            off_ask_1 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "simulated",
                "node": node_ref,
                "coachAction": "node_check_ask",
            })
            off_ask_2 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "simulated",
                "node": node_ref,
                "coachAction": "node_check_ask",
            })
            off_ask_3 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "simulated",
                "node": node_ref,
                "coachAction": "node_check_ask",
            })
            assert len({off_ask_1["text"], off_ask_2["text"], off_ask_3["text"]}) == 3

            # R1: submit offline answer with unique secret marker, then switch to real stub A
            off_ans = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "simulated",
                "node": node_ref,
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": off_ask_3["runId"],
                "question": "OFFLINE_SECRET_MARKER_991 我的离线作答",
            })
            assert off_ans["status"] == "completed"

            cfg_a = c.post("/api/settings/tutor", json={
                "provider": "custom",
                "baseUrl": f"http://127.0.0.1:{port_a}/v1",
                "modelId": "stub-a",
                "contextWindow": 32768,
                "skillEnabled": True,
                "apiKey": secret_a,
                "rememberKey": False,
            })
            assert cfg_a.status_code == 200
            provider_id_a = cfg_a.json()["providerIdentity"]

            # Cross-mode answer & explain on offline questionRunId MUST return 409 with ZERO HTTP calls to stub A
            cross_ans = c.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": off_ask_3["runId"],
                "question": "试图把离线题续到真实模型",
            })
            assert cross_ans.status_code == 409
            assert "不跨模式" in cross_ans.json()["detail"]
            cross_exp = c.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_explain",
                "selfCheckQuestionRunId": off_ask_3["runId"],
            })
            assert cross_exp.status_code == 409
            assert len(captured_a) == 0

            # Real ask + answer on stub A -> offline marker MUST NOT leak
            ask_a = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_ask",
            })
            assert ask_a["status"] == "completed"
            assert ask_a["selfCheck"]["status"] == "ready"
            assert ask_a["selfCheck"]["providerKey"] == provider_id_a
            ans_a = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": ask_a["runId"],
                "question": "STUB_A_ANSWER_MARKER_772 我的桩A作答",
            })
            assert ans_a["status"] == "completed"
            assert len(captured_a) == 2
            assert "OFFLINE_SECRET_MARKER_991" not in json.dumps(captured_a, ensure_ascii=False)

            # Switch to stub B (different custom baseUrl) -> providerIdentity MUST differ
            cfg_b = c.post("/api/settings/tutor", json={
                "provider": "custom",
                "baseUrl": f"http://127.0.0.1:{port_b}/v1",
                "modelId": "stub-b",
                "contextWindow": 32768,
                "skillEnabled": True,
                "apiKey": secret_b,
                "rememberKey": False,
            })
            assert cfg_b.status_code == 200
            provider_id_b = cfg_b.json()["providerIdentity"]
            assert provider_id_b != provider_id_a

            # Answering stub A's question under stub B MUST fail 409 with ZERO calls to stub B
            cross_prov = c.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": ask_a["runId"],
                "question": "试图跨端点继续回答",
            })
            assert cross_prov.status_code == 409
            assert len(captured_b) == 0

            # R2: Stub B returns natural insufficient phrasing -> status=="insufficient", answer/explain -> 422
            insuf_1 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_ask",
            })
            assert insuf_1["status"] == "completed"
            assert insuf_1["selfCheck"]["status"] == "insufficient"
            assert c.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": insuf_1["runId"],
                "question": "强行作答依据不足的题",
            }).status_code == 422
            assert c.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_explain",
                "selfCheckQuestionRunId": insuf_1["runId"],
            }).status_code == 422

            # R2: Stub B returns tagged [教材依据不足] -> status=="insufficient", answer/explain -> 422
            insuf_2 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_ask",
            })
            assert insuf_2["status"] == "completed"
            assert insuf_2["selfCheck"]["status"] == "insufficient"
            assert c.post("/api/runs", json={
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": insuf_2["runId"],
                "question": "再次强行作答",
            }).status_code == 422
            hist = c.get("/api/history?kind=node&packId=agent-development&nodeId=loop").json()
            insuf_turns = [t for t in hist["turns"] if t["runId"] in {insuf_1["runId"], insuf_2["runId"]}]
            assert len(insuf_turns) == 2
            assert all(t["selfCheck"]["status"] == "insufficient" for t in insuf_turns)

            # R4 (real): Valid ask #1 on stub B -> no previousQuestion (insufficient asks & stub A asks ignored!)
            ask_b1 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_ask",
            })
            assert ask_b1["status"] == "completed"
            assert ask_b1["selfCheck"]["status"] == "ready"
            ask_b1_wire = json.dumps(captured_b[2], ensure_ascii=False)
            assert "</self_check_context>" not in ask_b1_wire
            assert '\\"previousQuestion\\":' not in ask_b1_wire
            assert "OFFLINE_SECRET_MARKER_991" not in ask_b1_wire
            assert "STUB_A_ANSWER_MARKER_772" not in ask_b1_wire

            # Answer ask_b1 on stub B -> neither offline marker nor stub A marker leaks
            ans_b1 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_answer",
                "selfCheckQuestionRunId": ask_b1["runId"],
                "question": "异常直接抛出会打断循环",
            })
            assert ans_b1["status"] == "completed"
            ans_b1_wire = json.dumps(captured_b[3], ensure_ascii=False)
            assert "OFFLINE_SECRET_MARKER_991" not in ans_b1_wire
            assert "STUB_A_ANSWER_MARKER_772" not in ans_b1_wire

            # R4 (real): Valid ask #2 on stub B (再出一道) -> injects previousQuestion from ask_b1 + anti-repeat rule
            ask_b2 = _run_and_wait(c, {
                "key": str(uuid.uuid4()),
                "mode": "real",
                "node": node_ref,
                "coachAction": "node_check_ask",
            })
            assert ask_b2["status"] == "completed"
            assert ask_b2["selfCheck"]["status"] == "ready"
            ask_b2_wire = json.dumps(captured_b[4], ensure_ascii=False)
            assert "</self_check_context>" in ask_b2_wire
            assert '\\"previousQuestion\\":' in ask_b2_wire
            assert replies_b[2] in ask_b2_wire
            assert "严禁重复相同情境或同类问法" in ask_b2_wire
            assert "OFFLINE_SECRET_MARKER_991" not in ask_b2_wire
            assert "STUB_A_ANSWER_MARKER_772" not in ask_b2_wire
    finally:
        server_a.shutdown()
        server_a.server_close()
        server_b.shutdown()
        server_b.server_close()
