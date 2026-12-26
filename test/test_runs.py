import json
import os
import uuid

import pytest
from fastapi.testclient import TestClient
from test_security import BASE

from backend.app.main import app


def use_digest(client, path, json):
    old = client.get(path).json()
    key = {"readId": str(uuid.uuid4())}
    preview = client.post(path + "/preview", json={**json, **key, "expected": old and old["fetchedAt"]})
    assert preview.status_code == 200, preview.text
    return client.post(path + "/apply", json={**key, "token": preview.json()["token"]})


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as c:
        c.headers.update({"Origin": BASE})
        paired = c.post("/api/pair", json={"code": app.state.auth.code})
        c.headers.update({"X-CSRF-Token": paired.json()["csrf"]})
        yield c


def start(c, **fields):
    res = c.post("/api/runs", json={"key": str(uuid.uuid4()), **fields})
    assert res.status_code == 200, res.text
    return res.json()["runId"]


def outcome(c, rid):
    route = "/api/runs/" + rid
    stream = c.get(route + "/events")
    assert stream.status_code == 200
    events = [
        json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: ")
    ]
    assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
    assert sum(e["type"] in {"completed", "cancelled", "failed"} for e in events) == 1
    return c.get(route).json(), events


def test_simulated(client):
    rid = start(client)
    state, events = outcome(client, rid)
    assert state["status"] == "completed"
    assert state["metrics"]["usage"] is None
    assert sum(e["type"] == "delta" for e in events) == 3
    tail = client.get(
        "/api/runs/" + rid + "/events", headers={"Last-Event-ID": str(len(events) - 1)}
    )
    assert tail.text.count("event: update") == 1


def test_real_accepts_custom_question_and_enforces_bounds(client, monkeypatch):
    manager = app.state.manager
    sent = []

    async def intercept(kind, **fields):
        if kind == "start":
            sent.append(fields)
            manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

    monkeypatch.setattr(manager.worker, "send", intercept)
    custom_selection = "# custom user code\n" + ("x = 1\n" * 120)
    assert 512 < len(custom_selection) <= 2048
    rid = start(
        client,
        mode="real",
        question="为什么要把工具结果追加回消息列表？",
        selection=custom_selection,
    )
    state, _ = outcome(client, rid)
    assert state["status"] == "completed"
    assert len(sent) == 1
    assert sent[0]["question"] == "为什么要把工具结果追加回消息列表？"
    assert sent[0]["context"]["selection"] == custom_selection

    long_question = "请排查这段报错：" + ("x" * 1490)
    assert len(long_question) <= 1500
    rid2 = start(
        client,
        mode="real",
        question=long_question,
        teachingStyle="direct",
        codeContext="def execute_tool(name, argument):\n    raise NotImplementedError('练习 03')\n",
        codeContextPath="starter/loop.py",
        testSummary="本步测试未通过（通过 0/2）；首条失败用例「字数工具」",
    )
    state2, _ = outcome(client, rid2)
    assert state2["status"] == "completed"
    assert state2["question"] == long_question
    assert sent[1]["teachingStyle"] == "direct"
    assert "skillVersion" not in sent[1]
    assert sent[1]["codeContextPath"] == "starter/loop.py"
    assert "NotImplementedError" in sent[1]["codeContext"]
    assert "字数工具" in sent[1]["testSummary"]

    for fields in (
        {"selection": "x" * 2049},
        {"question": "q" * 1501},
        {"codeContext": "c" * 2049},
        {"codeContextPath": "../secret.py"},
        {"codeContextPath": "/etc/passwd"},
        {"testSummary": "t" * 1201},
        {"workspace": "../private"},
    ):
        assert (
            client.post(
                "/api/runs", json={"key": str(uuid.uuid4()), "mode": "real", **fields}
            ).status_code
            == 422
        )


def test_p14a_lesson_context_toggle_and_dynamic_budget(client, tmp_path, monkeypatch):
    manager = app.state.manager
    sent = []

    async def intercept(kind, **fields):
        if kind == "start":
            sent.append(fields)
            manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

    monkeypatch.setattr(manager.worker, "send", intercept)

    # 1. Built-in course default includeLessonContext=True attaches lessonContext <= 3000 chars.
    rid1 = start(client, step="tools", question="请结合本章教材讲解工具调用")
    assert outcome(client, rid1)[0]["status"] == "completed"
    assert "lessonContext" in sent[0]
    assert sent[0]["lessonContext"]["stepId"] == "tools"
    assert len(sent[0]["lessonContext"]["markdown"]) <= 3000
    assert sent[0]["lessonContext"]["markdown"].strip()

    # 2. includeLessonContext=False omits lessonContext cleanly; reusing key with flipped flag -> 409.
    key2 = str(uuid.uuid4())
    res2 = client.post(
        "/api/runs",
        json={"key": key2, "step": "tools", "question": "暂不附带正文", "includeLessonContext": False},
    )
    assert res2.status_code == 200, res2.text
    assert outcome(client, res2.json()["runId"])[0]["status"] == "completed"
    assert "lessonContext" not in sent[1]
    assert (
        client.post(
            "/api/runs",
            json={"key": key2, "step": "tools", "question": "暂不附带正文", "includeLessonContext": True},
        ).status_code
        == 409
    )

    # 3. Authored reading course with > 4500-char Markdown crops cleanly <= 3000 chars & enforces <= 8000 total budget.
    draft = client.post("/api/author/drafts", json={"knowledgePack": "agent-development"}).json()
    doc = draft["document"]
    doc["title"] = "长正文裁剪与预算测试课"
    doc["chapters"][0]["title"] = "长正文测试章"
    long_paragraphs = "\n\n".join(
        f"第 {idx} 段：这是一段用于验证智能段落边界裁剪与动态上下文总预算控制的教学正文。"
        for idx in range(1, 140)
    )
    assert len(long_paragraphs) > 4500
    doc["chapters"][0]["markdown"] = long_paragraphs
    saved = client.post(
        f"/api/author/drafts/{draft['id']}",
        json={"revision": draft["revision"], "document": doc},
    ).json()
    preview = client.post(
        f"/api/author/drafts/{draft['id']}/publication",
        json={"revision": saved["revision"]},
    ).json()
    assert preview["issues"] == []
    published = client.post(
        f"/api/author/drafts/{draft['id']}/publish",
        json={"revision": saved["revision"], "token": preview["token"]},
    ).json()
    course_id = published["publishedId"]
    course_view = client.get(f"/api/projects/{course_id}?workspace=practice-a").json()

    # Sync a large local project digest (~14 KiB) to test combined 8000-char dynamic context budget.
    big_repo = tmp_path / "big-repo"
    (big_repo / "src").mkdir(parents=True)
    (big_repo / "README.md").write_text("# Huge Repo\n" + ("Overview line.\n" * 350), encoding="utf-8")
    (big_repo / "src" / "main.py").write_text("def main():\n" + ("    x = 1\n" * 700), encoding="utf-8")
    sync_res = use_digest(
        client, f"/api/projects/{course_id}/digest",
        json={"kind": "local", "target": str(big_repo)},
    )
    assert sync_res.status_code == 200, sync_res.text

    rid3 = start(
        client,
        project=course_id,
        step=course_view["lessons"][0]["id"],
        packVersion=course_view["version"],
        question="请结合长正文和代码回答",
        codeContext="def helper():\n" + ("    pass\n" * 160),
        codeContextPath="solution.py",
        testSummary="本步测试未通过（通过 0/2）；首条失败用例「边界校验」",
    )
    assert outcome(client, rid3)[0]["status"] == "completed"
    payload3 = sent[2]
    assert payload3["lessonContext"]["truncated"] is True
    assert len(payload3["lessonContext"]["markdown"]) <= 3000
    assert "正文较长，已按上限裁剪" in payload3["lessonContext"]["markdown"]
    assert "def helper():" in payload3["codeContext"]
    assert "边界校验" in payload3["testSummary"]
    total_dynamic = (
        len(payload3.get("codeContext", ""))
        + len(payload3.get("testSummary", ""))
        + len(payload3["lessonContext"]["markdown"])
        + len(json.dumps(payload3["projectContext"], ensure_ascii=False))
    )
    assert total_dynamic <= 8000, f"Expected <= 8000 total dynamic chars, got {total_dynamic}"
    assert [f["path"] for f in payload3["projectContext"]["files"]] == ["README.md", "src/main.py"]
    assert payload3["projectContext"]["indexOnly"] is True
    assert all(f["content"] == "" for f in payload3["projectContext"]["files"])


def test_p14b_references_whitelist_security_and_project_digest_slimming(client, tmp_path, monkeypatch):
    manager = app.state.manager
    sent = []

    async def intercept(kind, **fields):
        if kind == "start":
            sent.append(fields)
            manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

    monkeypatch.setattr(manager.worker, "send", intercept)

    # Sync a local project digest to mini-agent (including a sensitive .env that sync itself skips).
    repo = tmp_path / "p14b-repo"
    (repo / "src").mkdir(parents=True)
    (repo / "README.md").write_text("# P14B Repo\nOverview marker.\n", encoding="utf-8")
    (repo / "src" / "main.py").write_text("def entry():\n    return 'P14B_SOURCE_BODY'\n", encoding="utf-8")
    (repo / ".env").write_text("SECRET=must-never-leak\n", encoding="utf-8")
    (repo / "credentials.json").write_text('{"token":"nope"}\n', encoding="utf-8")
    sync_res = use_digest(
        client, "/api/projects/mini-agent/digest",
        json={"kind": "local", "target": str(repo)},
    )
    assert sync_res.status_code == 200, sync_res.text

    # 1. Default run omits full file content (indexOnly=True), while @chapter + @node + @project_file resolve cleanly & deduplicate.
    rid1 = start(
        client,
        step="messages",
        question="对比其他章节、知识点与入口源码",
        references=[
            {"kind": "chapter", "id": "loop"},
            {"kind": "node", "id": "tools", "packId": "agent-development"},
            {"kind": "project_file", "id": "src/main.py"},
        ],
    )
    assert outcome(client, rid1)[0]["status"] == "completed"
    p1 = sent[0]
    assert p1["projectContext"]["indexOnly"] is True
    assert all(f["content"] == "" for f in p1["projectContext"]["files"])
    refs1 = p1["referencedContext"]
    assert [r["kind"] for r in refs1] == ["chapter", "node", "project_file"]
    assert [r["id"] for r in refs1] == ["loop", "tools", "src/main.py"]
    assert "P14B_SOURCE_BODY" in refs1[2]["content"]
    assert sum(len(r["content"]) for r in refs1) <= 6000

    # 2. Deduplication + opt-in includeFullProjectDigest=True injects full file contents!
    key2 = str(uuid.uuid4())
    res2 = client.post(
        "/api/runs",
        json={
            "key": key2,
            "step": "messages",
            "question": "查看全量源码摘要",
            "includeFullProjectDigest": True,
            "references": [
                {"kind": "project_file", "id": "src/main.py"},
                {"kind": "project_file", "id": "src/main.py"},
            ],
        },
    )
    assert res2.status_code == 200, res2.text
    assert outcome(client, res2.json()["runId"])[0]["status"] == "completed"
    p2 = sent[1]
    assert len(p2["referencedContext"]) == 1
    assert p2["projectContext"].get("indexOnly") is not True
    src_entry = next(f for f in p2["projectContext"]["files"] if f["path"] == "src/main.py")
    assert "P14B_SOURCE_BODY" in src_entry["content"]
    # Reusing key2 with flipped includeFullProjectDigest -> 409.
    assert (
        client.post(
            "/api/runs",
            json={
                "key": key2,
                "step": "messages",
                "question": "查看全量源码摘要",
                "includeFullProjectDigest": False,
                "references": [{"kind": "project_file", "id": "src/main.py"}],
            },
        ).status_code
        == 409
    )

    # 3. Invalid IDs, traversal paths, non-synced files, and sensitive files -> 422!
    bad_refs = [
        [{"kind": "chapter", "id": "nonexistent-step"}],
        [{"kind": "chapter", "id": "loop", "packId": "agent-development"}],
        [{"kind": "node", "id": "nonexistent-node"}],
        [{"kind": "node", "id": "tools", "packId": "nonexistent-pack"}],
        [{"kind": "project_file", "id": "../secret.py"}],
        [{"kind": "project_file", "id": "src/../../etc/passwd"}],
        [{"kind": "project_file", "id": "/etc/passwd"}],
        [{"kind": "project_file", "id": "src\\main.py"}],
        [{"kind": "project_file", "id": ".env"}],
        [{"kind": "project_file", "id": ".env.local"}],
        [{"kind": "project_file", "id": "credentials.json"}],
        [{"kind": "project_file", "id": "certs/server.key"}],
        [{"kind": "project_file", "id": "models.json"}],
        [{"kind": "project_file", "id": "not_in_digest.py"}],
        # Exceeds max_length=3
        [
            {"kind": "chapter", "id": "messages"},
            {"kind": "chapter", "id": "loop"},
            {"kind": "chapter", "id": "tools"},
            {"kind": "chapter", "id": "guardrails"},
        ],
    ]
    for refs in bad_refs:
        bad_res = client.post(
            "/api/runs",
            json={"key": str(uuid.uuid4()), "step": "messages", "question": "测试拒绝", "references": refs},
        )
        assert bad_res.status_code == 422, (refs, bad_res.status_code, bad_res.text)

    # 4. Node mode allows @node & rejects @chapter; unsynced node digest rejects @project_file.
    rid_node = start(
        client,
        question="对比 Agent Loop",
        node={"packId": "agent-development", "nodeId": "tools"},
        references=[{"kind": "node", "id": "loop"}],
    )
    assert outcome(client, rid_node)[0]["status"] == "completed"
    assert sent[2]["referencedContext"][0]["id"] == "loop"
    assert (
        client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "question": "节点不能引用章节",
                "node": {"packId": "agent-development", "nodeId": "tools"},
                "references": [{"kind": "chapter", "id": "loop"}],
            },
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "question": "未同步项目不能引用文件",
                "node": {"packId": "agent-development", "nodeId": "tools"},
                "references": [{"kind": "project_file", "id": "src/main.py"}],
            },
        ).status_code
        == 422
    )


def test_p15b_timeout_cancels_gracefully_preserving_worker_pid(client):
    manager = app.state.manager
    assert manager.worker.process is not None
    pid_before = manager.worker.process.pid
    manager.run_timeout = 0.25
    manager.cancel_grace = 2.0

    # exercise=True pauses waiting for human approval in the real Node Worker, so run_timeout fires deterministically.
    rid = start(client, exercise=True)
    state, _ = outcome(client, rid)
    assert state["status"] == "failed"
    assert state["reason"] == "model_timeout"
    assert manager.active is None
    assert manager.grace_deadline is None
    # Worker stayed alive with the exact same PID (no cold-start restart!).
    assert manager.worker.process is not None
    assert manager.worker.process.returncode is None
    assert manager.worker.process.pid == pid_before

    # Next run executes smoothly on the exact same Worker process.
    manager.run_timeout = 10.0
    next_rid = start(client)
    next_state, _ = outcome(client, next_rid)
    assert next_state["status"] == "completed"
    assert manager.worker.process.pid == pid_before


def test_p15b_timeout_kills_hung_worker_after_grace_period(client, monkeypatch):
    manager = app.state.manager
    manager.run_timeout = 0.1
    manager.cancel_grace = 0.15
    sent_kinds = []
    closed = []

    async def hung_send(kind, **fields):
        sent_kinds.append(kind)
        # Simulate a hung worker that never responds to start or cancel.

    real_close = manager.worker.close

    async def tracked_close():
        closed.append(True)
        await real_close()
        manager.exited()

    monkeypatch.setattr(manager.worker, "send", hung_send)
    monkeypatch.setattr(manager.worker, "close", tracked_close)

    rid = start(client)
    state, _ = outcome(client, rid)
    assert state["status"] == "failed"
    assert state["reason"] == "model_timeout"
    assert sent_kinds[:2] == ["start", "cancel"]
    assert len(closed) >= 1
    assert manager.active is None


@pytest.mark.skipif(
    os.getenv("DEVLEARN_TEST_REAL") != "1", reason="explicit live provider check"
)
def test_real(client):
    course = client.get("/api/projects/mini-agent?workspace=practice-a").json()
    rid = start(
        client,
        mode="real",
        question=course["question"],
        selection="tool = TOOLS.get(name)",
    )
    state, events = outcome(client, rid)
    print(
        json.dumps(
            {k: state[k] for k in ("runId", "status", "reason", "metrics", "piSession")}
        )
    )
    print("delta count", sum(e["type"] == "delta" for e in events))
    assert state["status"] == "completed" and state["text"]


def test_coach_only_tunes_page_teaching(client):
    data = dict(step="tools", question="核对差异", testSummary="失败用例「等待已登记的异步工具」",
                coachAction="locate", teachingStyle="guided")
    for change in ({"coachAction": "execute"}, {"exercise": True}, {"testSummary": None},
                   {"graph": {"packId": "agent-development"}}):
        body = {**data, **change, "key": str(uuid.uuid4())}
        assert client.post("/api/runs", json=body).status_code == 422
    assert client.post("/api/settings/tutor", json={"modelId": "glm-5.3-flashx", "skillEnabled": False}).is_success
    state, events = outcome(client, start(client, **data))
    assert "execute_tool" in state["text"] and "return await" not in state["text"]
    assert not (state.get("execution") or {}).get("skillVersion")
    assert not any(e["type"] in ("tool", "approval") for e in events)


def test_p24a_learner_context_assembly_validation_and_legacy_tool_compat(client, tmp_path, monkeypatch):
    import sqlite3

    from backend.app.contracts import wire

    manager = app.state.manager
    sent = []

    async def intercept(kind, **fields):
        if kind == "start":
            sent.append(fields)
            manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

    monkeypatch.setattr(manager.worker, "send", intercept)

    # 1. Empty progress / mastery / practiceState omits learnerContext cleanly.
    rid0 = start(client, step="tools", question="初学提问")
    assert outcome(client, rid0)[0]["status"] == "completed"
    assert "learnerContext" not in sent[0]

    # 2. Populate progress + node_mastery + private knowledge_notes via real HTTP APIs (notes MUST NEVER leak!).
    course_ver = client.get("/api/projects/mini-agent?workspace=practice-a").json()["version"]
    secret_note = "PRIVATE_USER_NOTE_SECRET_P24A"
    assert client.post("/api/progress", json={"workspace": "practice-a", "step": "messages", "packVersion": course_ver}).status_code == 200
    assert client.post("/api/progress", json={"workspace": "practice-a", "step": "loop", "packVersion": course_ver}).status_code == 200
    assert client.post(
        "/api/knowledge/nodes/agent-development/messages/mastery",
        json={"mastered": True},
    ).status_code == 200
    assert client.post(
        "/api/knowledge/nodes/agent-development/loop/mastery",
        json={"mastered": True},
    ).status_code == 200
    assert client.post(
        "/api/knowledge/nodes/agent-development/messages/append",
        json={"markdown": secret_note},
    ).status_code == 200

    key1 = str(uuid.uuid4())
    res1 = client.post(
        "/api/runs",
        json={
            "key": key1,
            "step": "tools",
            "question": "帮我排查未知工具分支",
            "practiceState": {
                "attempts": 3,
                "helpCount": 2,
                "streak": 3,
                "hintLevel": 2,
                "failedLabel": "识别未知工具",
            },
        },
    )
    assert res1.status_code == 200, res1.text
    assert outcome(client, res1.json()["runId"])[0]["status"] == "completed"
    learner_ctx = sent[1].get("learnerContext")
    assert learner_ctx is not None
    assert len(learner_ctx) <= 400
    assert "本步有效测试 3 次" in learner_ctx
    assert "求助 2 次" in learner_ctx
    assert "同一用例「识别未知工具」连续失败 3 次" in learner_ctx
    assert "已看 2/4 级提示" in learner_ctx
    assert "本课已完成章节：" in learner_ctx
    assert "消息" in learner_ctx
    assert "当前专区已学知识点：" in learner_ctx
    assert secret_note not in learner_ctx

    # Idempotency: reusing key1 with changed practiceState -> 409.
    assert (
        client.post(
            "/api/runs",
            json={
                "key": key1,
                "step": "tools",
                "question": "帮我排查未知工具分支",
                "practiceState": {
                    "attempts": 4,
                    "helpCount": 2,
                    "streak": 3,
                    "hintLevel": 2,
                    "failedLabel": "识别未知工具",
                },
            },
        ).status_code
        == 409
    )

    # 3. Invalid / out-of-range / unknown practiceState fields or wrong scene -> 422.
    bad_payloads = [
        {"step": "tools", "question": "bad", "practiceState": {"attempts": -1}},
        {"step": "tools", "question": "bad", "practiceState": {"attempts": 1000}},
        {"step": "tools", "question": "bad", "practiceState": {"helpCount": -1}},
        {"step": "tools", "question": "bad", "practiceState": {"streak": 1000}},
        {"step": "tools", "question": "bad", "practiceState": {"hintLevel": 5}},
        {"step": "tools", "question": "bad", "practiceState": {"failedLabel": "x" * 121}},
        {"step": "tools", "question": "bad", "practiceState": {"failedLabel": "bad\nlabel"}},
        {"step": "tools", "question": "bad", "practiceState": {"unknownExtra": 1}},
        {
            "question": "node rejects practiceState",
            "node": {"packId": "agent-development", "nodeId": "tools"},
            "practiceState": {"attempts": 1},
        },
        {
            "question": "graph rejects practiceState",
            "graph": {"packId": "agent-development"},
            "practiceState": {"attempts": 1},
        },
    ]
    for bad in bad_payloads:
        res_bad = client.post("/api/runs", json={"key": str(uuid.uuid4()), **bad})
        assert res_bad.status_code == 422, (bad, res_bad.status_code, res_bad.text)

    # 4. Historical runs record containing legacy "current_lesson" tool event still deserializes cleanly.
    legacy_event = wire.validate_python(
        {
            "runId": "legacy-run-1",
            "sessionId": "mini-agent/practice-a",
            "seq": 2,
            "type": "tool",
            "payload": {"name": "current_lesson", "stage": "tool_execution_end", "callId": "c1"},
        }
    )
    assert legacy_event.payload.name == "current_lesson"

    legacy_view = {
        "runId": "legacy-run-db-1",
        "sessionId": "mini-agent/practice-a",
        "mode": "real",
        "context": {
            "project": "mini-agent",
            "workspace": "practice-a",
            "step": "tools",
            "objective": "旧目标",
            "file": "loop.py",
            "selection": "",
            "version": 1,
        },
        "status": "completed",
        "seq": 4,
        "text": "历史回答",
        "metrics": {"firstTokenMs": 10, "totalMs": 20, "usage": None, "cost": None},
        "pending": None,
        "tool": {"name": "current_lesson", "stage": "tool_execution_end", "callId": "c1"},
        "piSession": "legacy-pi",
        "reason": None,
    }
    with sqlite3.connect(tmp_path / "learning.db") as db:
        db.execute(
            "INSERT INTO runs VALUES(?,?,?,?,?,?)",
            (
                "legacy-run-db-1",
                str(uuid.uuid4()),
                "legacy-sig",
                "practice-a",
                "tools",
                json.dumps(legacy_view, ensure_ascii=False),
            ),
        )
    loaded_legacy = client.get("/api/runs/legacy-run-db-1")
    assert loaded_legacy.status_code == 200, loaded_legacy.text
    assert loaded_legacy.json()["tool"]["name"] == "current_lesson"


def test_p24b_transfer_answer_validation_and_offline_followup(client):
    from backend.app.course import EXERCISE_EDITS, PACK_DIR

    starter = (PACK_DIR / "starter" / "loop.py").read_text(encoding="utf-8")
    msg_anchor, msg_repl = EXERCISE_EDITS["messages"]
    solved_messages = starter.replace(msg_anchor, msg_repl, 1)
    tools_anchor, tools_repl = EXERCISE_EDITS["tools"]
    solved_tools = starter.replace(tools_anchor, tools_repl, 1)

    # 1. On a fresh DB with NO passing page-check, transfer / transfer_answer / explain MUST all be rejected (422).
    for action, q in (
        ("transfer", "换个情境试试，先只出题。"),
        ("transfer_answer", "我觉得是 user、assistant、user"),
        ("explain", "查看这道情境题的解释。"),
    ):
        res = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "step": "messages",
                "question": q,
                "coachAction": action,
                "teachingStyle": "guided",
                "testSummary": "本步测试全部通过（2/2）",
            },
        )
        assert res.status_code == 422, (action, res.status_code, res.text)

    # 2. Run passing page-check for messages -> transfer_answer/explain BEFORE transfer still rejected (422).
    pass_msg = client.post(
        "/api/exercises/run",
        json={"project": "mini-agent", "step": "messages", "code": solved_messages},
    )
    assert pass_msg.status_code == 200 and pass_msg.json()["passed"] is True
    for action in ("transfer_answer", "explain"):
        res_before = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "step": "messages",
                "question": "先直接作答或看解释",
                "coachAction": action,
                "teachingStyle": "guided",
            },
        )
        assert res_before.status_code == 422, (action, res_before.status_code, res_before.text)

    # Issue transfer question first -> completes cleanly and unlocks transfer_answer & explain.
    rid_t1 = start(
        client,
        step="messages",
        question="换个情境试试，先只出题。",
        coachAction="transfer",
        teachingStyle="guided",
    )
    st_t1, _ = outcome(client, rid_t1)
    assert st_t1["status"] == "completed" and "杭州" in st_t1["text"]

    # Valid transfer_answer on Mini Agent chapter (with passed testSummary).
    rid = start(
        client,
        step="messages",
        question="我觉得是 user、assistant、user，因为角色必须交替",
        coachAction="transfer_answer",
        teachingStyle="guided",
        testSummary="本步测试全部通过（2/2）",
    )
    state, events = outcome(client, rid)
    assert state["status"] == "completed", state
    assert "反问自己" in state["text"] and "查看解释" in state["text"]
    assert "user、user、assistant" not in state["text"]
    assert state["execution"]["skillVersion"] == "1.1.0"
    assert not any(e["type"] in ("tool", "approval") for e in events)
    progress = client.get("/api/projects/mini-agent?workspace=practice-a").json()["progress"]
    assert all(status != "completed" for status in progress.values()), progress
    assert client.get("/api/knowledge/graph").json().get("masteredNodes", []) == []

    # Valid without testSummary when learner dismissed the test summary chip (after passing tools + issuing transfer).
    pass_tools = client.post(
        "/api/exercises/run",
        json={"project": "mini-agent", "step": "tools", "code": solved_tools},
    )
    assert pass_tools.status_code == 200 and pass_tools.json()["passed"] is True
    rid_t2 = start(
        client,
        step="tools",
        question="换个情境试试，先只出题。",
        coachAction="transfer",
        teachingStyle="guided",
    )
    assert outcome(client, rid_t2)[0]["status"] == "completed"

    rid2 = start(
        client,
        step="tools",
        question="两个都会进入工具函数然后报错",
        coachAction="transfer_answer",
    )
    state2, _ = outcome(client, rid2)
    assert state2["status"] == "completed", state2
    assert "查表阶段" in state2["text"] and "unknown_tool:convert" not in state2["text"]

    # 3. Running a failing page-check invalidates both page pass and prior transfer_issued immediately!
    fail_tools = client.post(
        "/api/exercises/run",
        json={"project": "mini-agent", "step": "tools", "code": starter},
    )
    assert fail_tools.status_code == 200 and fail_tools.json()["passed"] is False
    for action in ("transfer_answer", "transfer", "explain"):
        res_after_fail = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "step": "tools",
                "question": "重测失败后尝试迁移",
                "coachAction": action,
            },
        )
        assert res_after_fail.status_code == 422, (action, res_after_fail.status_code, res_after_fail.text)

    # 4. reset_session invalidates prior transfer_issued for the reset course session.
    reset_res = client.post("/api/sessions/reset", json={"kind": "course", "workspace": "practice-a"})
    assert reset_res.status_code == 200, reset_res.text
    res_after_reset = client.post(
        "/api/runs",
        json={
            "key": str(uuid.uuid4()),
            "step": "messages",
            "question": "重置对话后直接提交迁移答案",
            "coachAction": "transfer_answer",
        },
    )
    assert res_after_reset.status_code == 422, res_after_reset.text

    # Re-issue transfer after reset still works (page pass for messages still valid), and explain consumes it.
    rid_t3 = start(
        client,
        step="messages",
        question="换个情境试试，先只出题。",
        coachAction="transfer",
        teachingStyle="guided",
    )
    assert outcome(client, rid_t3)[0]["status"] == "completed"
    rid_exp = start(
        client,
        step="messages",
        question="查看这道情境题的解释。",
        coachAction="explain",
        teachingStyle="guided",
    )
    st_exp, _ = outcome(client, rid_exp)
    assert st_exp["status"] == "completed" and "user、user、assistant" in st_exp["text"]
    assert (
        client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "step": "messages",
                "question": "解释完再提交",
                "coachAction": "transfer_answer",
            },
        ).status_code
        == 422
    )

    # Reject invalid / stale / failed / non-practice submissions with 422.
    invalid_cases = [
        {"step": "messages", "question": "   ", "coachAction": "transfer_answer"},
        {"step": "messages", "coachAction": "transfer_answer"},
        {
            "step": "messages",
            "question": "user, user, assistant",
            "coachAction": "transfer_answer",
            "testSummary": "本步测试未通过（通过 0/2）；失败用例「保持角色与顺序」",
        },
        {
            "step": "messages",
            "question": "user, user, assistant",
            "coachAction": "transfer_answer",
            "practiceState": {"attempts": 2, "streak": 1},
        },
        {"step": "nonexistent", "question": "我的预测", "coachAction": "transfer_answer"},
        {"step": "messages", "question": "我的预测", "coachAction": "transfer_answer", "exercise": True},
        {
            "step": "messages",
            "question": "我的预测",
            "coachAction": "transfer_answer",
            "graph": {"packId": "agent-development"},
        },
        {
            "step": "messages",
            "question": "我的预测",
            "coachAction": "transfer_answer",
            "node": {"packId": "agent-development", "nodeId": "messages"},
        },
        {
            "step": "messages",
            "question": "我的预测",
            "coachAction": "transfer_answer",
            "relation": {"id": "mini.teaches.tools", "graphVersion": "1.0.0"},
        },
    ]
    for bad in invalid_cases:
        res = client.post("/api/runs", json={"key": str(uuid.uuid4()), **bad})
        assert res.status_code == 422, (bad, res.status_code, res.text)


def test_p24_fix_cleanup_skill_version_dirs_and_compaction_reason_log(tmp_path):
    import os
    import time

    from backend.app.course import Course
    from backend.app.runs import Run, Start
    from backend.app.storage import History, pi_session_dir_name

    store = History(tmp_path)
    try:
        sessions_root = tmp_path / "worker" / "sessions"
        sessions_root.mkdir(parents=True, exist_ok=True)
        active_scope = "course:mini-agent:1.0.0:practice-a"
        orphan_scope = "course:removed-course:1.0.0:practice-a"

        assert pi_session_dir_name(active_scope, 0, "1.1.0") != pi_session_dir_name(active_scope, 0, "1.0.0")
        assert pi_session_dir_name(active_scope, 0, "1.1.0") != pi_session_dir_name(active_scope, 0)

        # Advance active epoch to 1 in tutor_sessions.
        assert store.reset_session(active_scope) == 1

        # Active epoch=1 dir with skillVersion=1.1.0 (must survive).
        active_v11 = sessions_root / pi_session_dir_name(active_scope, 1, "1.1.0")
        active_v11.mkdir(parents=True)
        (active_v11 / "scope.json").write_text(
            json.dumps({"scope": active_scope, "epoch": 1, "skillVersion": "1.1.0"}), encoding="utf-8"
        )

        # Archived epoch=0 dir with skillVersion=1.0.0 older than 30 days (must be removed even without scope.json).
        old_v10 = sessions_root / pi_session_dir_name(active_scope, 0, "1.0.0")
        old_v10.mkdir(parents=True)
        old_f = old_v10 / "old.jsonl"
        old_f.write_text("{}\n", encoding="utf-8")
        stale = time.time() - 35 * 86400
        os.utime(old_f, (stale, stale))
        os.utime(old_v10, (stale, stale))

        # Orphan dir with future skillVersion=2.0.0 recognized via scope.json (must be removed).
        orphan_v20 = sessions_root / pi_session_dir_name(orphan_scope, 0, "2.0.0")
        orphan_v20.mkdir(parents=True)
        (orphan_v20 / "scope.json").write_text(
            json.dumps({"scope": orphan_scope, "epoch": 0, "skillVersion": "2.0.0"}), encoding="utf-8"
        )

        removed = store.cleanup_pi_sessions(
            sessions_root, valid_courses={"mini-agent"}, valid_zones={"agent-development"}
        )
        assert removed == 2
        assert active_v11.is_dir()
        assert not old_v10.exists()
        assert not orphan_v20.exists()

        # Compaction reason logging: whitelisted code recorded, arbitrary/leaked strings dropped.
        r1 = Run(Start(key=uuid.uuid4(), question="test1"), "owner", Course())
        store.create(r1, "sig1")
        r1.record("compaction", {"stage": "end", "compacted": False, "reason": "compaction_extension_failed"})
        r1.record("completed", {})
        store.finish(r1)

        r2 = Run(Start(key=uuid.uuid4(), question="test2"), "owner", Course())
        store.create(r2, "sig2")
        r2.record("compaction", {"stage": "end", "compacted": False, "reason": "SECRET_ERROR_BODY_SHOULD_DROP"})
        r2.record("completed", {})
        store.finish(r2)

        entries = [json.loads(line) for line in (tmp_path / "runs.jsonl").read_text(encoding="utf-8").splitlines()]
        assert entries[0].get("compactionReason") == "compaction_extension_failed"
        assert "compactionReason" not in entries[1]
        assert "SECRET_ERROR_BODY_SHOULD_DROP" not in (tmp_path / "runs.jsonl").read_text(encoding="utf-8")
    finally:
        store.db.close()


def test_p27c_reading_self_test_review_injects_answer_internally_guards_422_and_preserves_progress(tmp_path, monkeypatch):
    from test_workspaces import pair

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        seen = []
        orig_send = app.state.manager.worker.send

        async def spy_send(kind, **extra):
            if kind == "start":
                seen.append(extra)
            return await orig_send(kind, **extra)

        monkeypatch.setattr(app.state.manager.worker, "send", spy_send)

        # 1. Valid self_test_review on Vibe Coding starter chapter 1 (spec-first).
        resp = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": "vibe-coding-starter",
                "packVersion": "1.0.0",
                "step": "spec-first",
                "question": "写清本次不做能防止代理乱改其他文件。",
                "coachAction": "self_test_review",
            },
        )
        assert resp.status_code == 200, resp.text
        state, _ = outcome(client, resp.json()["runId"])
        assert state["status"] == "completed"
        assert "离线演示模式下不直接透露参考答案" in state["text"]
        assert "可重复执行的检查标准" not in state["text"]

        # Internal worker frame received short_answer exerciseContext WITH server-side answer.
        ex_ctx = seen[-1].get("exerciseContext")
        assert ex_ctx and ex_ctx["kind"] == "short_answer"
        assert "可重复执行的检查标准" in ex_ctx["answer"]

        # Progress must NOT be auto-completed (D-11).
        view = client.get("/api/projects/vibe-coding-starter?workspace=practice-a").json()
        assert view["progress"]["spec-first"] != "completed"

        # 2. Normal Q&A on same chapter does NOT attach short_answer.answer into exerciseContext.
        normal_resp = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": "vibe-coding-starter",
                "packVersion": "1.0.0",
                "step": "spec-first",
                "question": "这一章讲了什么？",
            },
        )
        assert normal_resp.status_code == 200
        outcome(client, normal_resp.json()["runId"])
        assert "answer" not in (seen[-1].get("exerciseContext") or {})

        # 3. 422 guards: blank question, attached testSummary, or chapter without short_answer (mini-agent).
        assert client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": "vibe-coding-starter",
                "packVersion": "1.0.0",
                "step": "spec-first",
                "question": "   ",
                "coachAction": "self_test_review",
            },
        ).status_code == 422
        assert client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": "vibe-coding-starter",
                "packVersion": "1.0.0",
                "step": "spec-first",
                "question": "我的作答",
                "coachAction": "self_test_review",
                "testSummary": "不应附带测试摘要",
            },
        ).status_code == 422
        assert client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": "mini-agent",
                "packVersion": "1.0.0",
                "step": "messages",
                "question": "我的作答",
                "coachAction": "self_test_review",
            },
        ).status_code == 422


def test_p42_r3_self_test_review_allows_3000_chars_without_truncation(tmp_path, monkeypatch):
    from test_workspaces import pair

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        sent = []
        orig_send = app.state.manager.worker.send

        async def spy_send(kind, **extra):
            if kind == "start":
                sent.append(extra)
            return await orig_send(kind, **extra)

        monkeypatch.setattr(app.state.manager.worker, "send", spy_send)

        # 1. self_test_review accepts 2,000-char answer intact with zero truncation.
        answer_2000 = "先写清本次不做边界并补充可观察检查项：" + ("答" * 1981)
        assert len(answer_2000) == 2000
        resp = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": "vibe-coding-starter",
                "packVersion": "1.0.0",
                "step": "spec-first",
                "question": answer_2000,
                "coachAction": "self_test_review",
            },
        )
        assert resp.status_code == 200, resp.text
        state, _ = outcome(client, resp.json()["runId"])
        assert state["status"] == "completed"
        assert sent[-1]["question"] == answer_2000
        assert len(sent[-1]["question"]) == 2000

        # 2. self_test_review rejects 3,001 chars with 422.
        assert client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": "vibe-coding-starter",
                "packVersion": "1.0.0",
                "step": "spec-first",
                "question": "超" * 3001,
                "coachAction": "self_test_review",
            },
        ).status_code == 422

        # 3. Ordinary Q&A still enforces 1,500-char limit (1,501 -> 422).
        assert client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": "vibe-coding-starter",
                "packVersion": "1.0.0",
                "step": "spec-first",
                "question": "问" * 1501,
            },
        ).status_code == 422


def _write_openai_sse(handler, text: str):
    chunk1 = json.dumps({
        "id": "cmpl-p42b",
        "object": "chat.completion.chunk",
        "created": 1,
        "model": "stub-p42b",
        "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}],
    }, ensure_ascii=False)
    chunk2 = json.dumps({
        "id": "cmpl-p42b",
        "object": "chat.completion.chunk",
        "created": 1,
        "model": "stub-p42b",
        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 30, "completion_tokens": 15, "total_tokens": 45},
    }, ensure_ascii=False)
    handler.send_response(200)
    handler.send_header("Content-Type", "text/event-stream")
    handler.send_header("Cache-Control", "no-cache")
    handler.end_headers()
    handler.wfile.write(f"data: {chunk1}\n\ndata: {chunk2}\n\ndata: [DONE]\n\n".encode("utf-8"))
    handler.wfile.flush()


def test_p42_b_sse_forwards_retry_and_provider_model_reason(tmp_path, monkeypatch):
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from test_workspaces import pair

    seen_requests = []
    mode_box = {"kind": "429_then_200"}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            length = int(self.headers.get("Content-Length") or "0")
            body = self.rfile.read(length) if length else b"{}"
            seen_requests.append(json.loads(body.decode("utf-8")))
            idx = len(seen_requests)
            if mode_box["kind"] == "429_then_200":
                if idx == 1:
                    payload = json.dumps({"error": {"message": "429 rate limit raw-secret-429"}}).encode("utf-8")
                    self.send_response(429)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    return
                _write_openai_sse(self, "服务端透传重试恢复成功。")
                return
            payload = json.dumps({"error": {"message": "404 model_not_found: ghost-model does not exist"}}).encode("utf-8")
            self.send_response(404)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    monkeypatch.setenv("PI_OFFLINE", "1")
    try:
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p42b",
                    "apiKey": "p42b-local-stub-key",
                },
            ).status_code == 200

            rid = start(client, mode="real", question="测试 429 重试透传")
            state, events = outcome(client, rid)
            assert state["status"] == "completed"
            assert "服务端透传重试恢复成功。" in state["text"]
            assert len(seen_requests) == 2
            retries = [e["payload"] for e in events if e["type"] == "retry"]
            assert len(retries) == 2
            assert retries[0]["stage"] == "start"
            assert retries[0]["attempt"] == 1
            assert retries[0]["maxAttempts"] == 2
            assert retries[0]["reason"] == "rate_limit"
            assert retries[1]["stage"] == "end"
            assert retries[1]["attempt"] == 1
            assert retries[1]["success"] is True
            assert "raw-secret-429" not in json.dumps(events, ensure_ascii=False)
            assert app.state.manager.runs[rid].retry_count == 1

            # 404 provider_model fails fast with 1 HTTP request and allowlisted log reason.
            mode_box["kind"] = "404"
            rid_404 = start(client, mode="real", question="测试 404 模型不存在")
            state_404, events_404 = outcome(client, rid_404)
            assert state_404["status"] == "failed"
            assert state_404["reason"] == "provider_model"
            assert len(seen_requests) == 3
            assert [e for e in events_404 if e["type"] == "retry"] == []
            log_text = (tmp_path / "profile" / "runs.jsonl").read_text(encoding="utf-8")
            assert '"reason": "provider_model"' in log_text
            assert "raw-secret-429" not in log_text
    finally:
        server.shutdown()
        server.server_close()


def test_p42_b_cancel_wait_terminal_then_restart_zero_409(tmp_path, monkeypatch):
    import threading
    import time
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from test_workspaces import pair

    seen_requests = []
    first_chunk_sent = threading.Event()
    release_slow = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            length = int(self.headers.get("Content-Length") or "0")
            body = self.rfile.read(length) if length else b"{}"
            seen_requests.append(json.loads(body.decode("utf-8")))
            idx = len(seen_requests)
            if idx == 1:
                chunk1 = json.dumps({
                    "id": "cmpl-slow",
                    "object": "chat.completion.chunk",
                    "created": 1,
                    "model": "stub-p42b",
                    "choices": [{"index": 0, "delta": {"role": "assistant", "content": "慢流第一段"}, "finish_reason": None}],
                }, ensure_ascii=False)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                try:
                    self.wfile.write(f"data: {chunk1}\n\n".encode("utf-8"))
                    self.wfile.flush()
                    first_chunk_sent.set()
                    release_slow.wait(timeout=10.0)
                except OSError:
                    pass
                return
            _write_openai_sse(self, "打断后的新回复。")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    monkeypatch.setenv("PI_OFFLINE", "1")
    try:
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p42b",
                    "apiKey": "p42b-local-stub-key",
                },
            ).status_code == 200

            rid1 = start(client, mode="real", question="缓慢生成的问题")
            assert first_chunk_sent.wait(timeout=8.0)
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                st = client.get("/api/runs/" + rid1).json()
                if "慢流第一段" in st["text"]:
                    break
                time.sleep(0.05)

            cancel_res = client.post(f"/api/runs/{rid1}/cancel")
            assert cancel_res.status_code == 200
            state1, _ = outcome(client, rid1)
            assert state1["status"] == "cancelled"

            # Immediately start next run after terminal state -> must be 200 (zero 409).
            res2 = client.post(
                "/api/runs",
                json={"key": str(uuid.uuid4()), "mode": "real", "question": "打断后的新问题"},
            )
            assert res2.status_code == 200, res2.text
            state2, _ = outcome(client, res2.json()["runId"])
            assert state2["status"] == "completed"
            assert "打断后的新回复。" in state2["text"]
            assert len(seen_requests) == 2
    finally:
        release_slow.set()
        server.shutdown()
        server.server_close()


def test_p42_c_observability_metrics_cost_and_redacted_jsonl(tmp_path, monkeypatch):
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from test_workspaces import pair

    seen_requests = []
    fail_once = {"remaining": 1}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            length = int(self.headers.get("Content-Length") or "0")
            body = self.rfile.read(length) if length else b"{}"
            seen_requests.append(json.loads(body.decode("utf-8")))
            if fail_once["remaining"] > 0:
                fail_once["remaining"] -= 1
                payload = json.dumps({"error": {"message": "429 rate limit"}}).encode("utf-8")
                self.send_response(429)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            c1 = json.dumps({
                "id": "cmpl-p42c", "object": "chat.completion.chunk", "created": 1, "model": "stub-p42c",
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": "PRIVATE_REPLY_MARKER_P42C 消息列表要保留角色顺序。"}, "finish_reason": None}],
            }, ensure_ascii=False)
            c2 = json.dumps({
                "id": "cmpl-p42c", "object": "chat.completion.chunk", "created": 1, "model": "stub-p42c",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 1000, "completion_tokens": 500, "total_tokens": 1500},
            }, ensure_ascii=False)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(f"data: {c1}\n\ndata: {c2}\n\ndata: [DONE]\n\n".encode("utf-8"))
            self.wfile.flush()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    monkeypatch.setenv("PI_OFFLINE", "1")
    secret_key = "local-p42c-secret-9999"
    try:
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            assert client.post("/api/memory/cards", json={
                "kind": "misconception", "packId": "agent-development", "nodeId": "messages",
                "title": "消息顺序误区", "content": "PRIVATE_CARD_SECRET_P42C 曾把 assistant 放在 user 之前。",
            }).status_code == 200
            study = client.get("/api/knowledge/nodes/agent-development/messages").json()
            assert client.put(
                "/api/knowledge/nodes/agent-development/messages",
                json={
                    "target": "personal",
                    "revision": study["personal"]["revision"],
                    "markdown": "PRIVATE_NOTE_SECRET_P42C 个人笔记：消息列表按轮次追加。",
                    "resources": [],
                },
            ).status_code == 200

            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p42c",
                    "apiKey": secret_key,
                    "inputPricePer1M": 2.0,
                    "outputPricePer1M": 6.0,
                    "priceCurrency": "CNY",
                },
            ).status_code == 200

            rid1 = start(client, mode="real", step="messages", question="PRIVATE_QUESTION_P42C 为什么消息顺序不能乱？")
            state1, events1 = outcome(client, rid1)
            assert state1["status"] == "completed"
            m1 = state1["metrics"]
            assert isinstance(m1["contextMs"], int) and m1["contextMs"] >= 0
            assert isinstance(m1["retrievalMs"], int) and m1["retrievalMs"] >= 0
            assert m1["retryCount"] == 1
            assert m1["ragRetrievedCount"] >= 2
            assert m1["ragInjectedCount"] == len(state1["knowledgeHits"])
            assert isinstance(m1["contextTrimmed"], bool)
            assert m1["priceCurrency"] == "CNY"
            assert m1["cost"] == 0.005
            usage_events = [e["payload"] for e in events1 if e["type"] == "usage"]
            assert usage_events and usage_events[-1]["cost"] == 0.005
            assert usage_events[-1]["priceCurrency"] == "CNY"

            # Clear pricing -> cost must stay None (never fake 0).
            assert client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p42c",
                    "inputPricePer1M": None,
                    "outputPricePer1M": None,
                    "priceCurrency": "CNY",
                },
            ).status_code == 200
            rid2 = start(client, mode="real", question="未配置单价时不估算费用")
            state2, _ = outcome(client, rid2)
            assert state2["status"] == "completed"
            assert state2["metrics"]["cost"] is None
            assert state2["metrics"]["retryCount"] == 0

            log_text = (tmp_path / "profile" / "runs.jsonl").read_text(encoding="utf-8")
            for forbidden in (
                "PRIVATE_CARD_SECRET_P42C", "PRIVATE_NOTE_SECRET_P42C",
                "PRIVATE_QUESTION_P42C", "PRIVATE_REPLY_MARKER_P42C", secret_key,
            ):
                assert forbidden not in log_text
            rows = [json.loads(line) for line in log_text.splitlines()]
            r1_row, r2_row = rows[-2], rows[-1]
            assert r1_row["cost"] == 0.005 and r1_row["priceCurrency"] == "CNY"
            assert r1_row["retryCount"] == 1 and r1_row["ragInjectedCount"] == len(state1["knowledgeHits"])
            assert isinstance(r1_row["contextMs"], int) and isinstance(r1_row["retrievalMs"], int)
            assert isinstance(r1_row["contextTrimmed"], bool)
            assert r2_row["cost"] is None and r2_row["retryCount"] == 0
    finally:
        server.shutdown()
        server.server_close()



