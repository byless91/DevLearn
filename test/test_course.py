import asyncio
import hashlib
import json
import runpy
import shutil
import sqlite3
import subprocess
import uuid

import pytest
from fastapi.testclient import TestClient
from test_runs import client, outcome, start  # noqa: F401
from test_security import BASE

from backend.app.course import EXERCISE_EDITS, PACK_DIR, Course
from backend.app.exercise_checks import evaluate as evaluate_exercise
from backend.app.main import app
from backend.app.runs import Start


def test_manifest_and_reference_traces(tmp_path):
    course = Course()
    assert [lesson.id for lesson in course.lessons] == ["messages", "loop", "tools", "guardrails", "context"]
    assert course.manifest.source and course.manifest.rights
    starter = runpy.run_path(str(PACK_DIR / course.manifest.starter))
    assert len(starter["build_messages"]("你好", "收到")) == 1
    with pytest.raises(NotImplementedError, match="练习 02"):
        asyncio.run(starter["run_agent"]("问题", [{"text": "完成"}], 1))
    with pytest.raises(NotImplementedError, match="练习 03"):
        asyncio.run(starter["execute_tool"]("length", "Python"))
    with pytest.raises(NotImplementedError, match="练习 05"):
        starter["trim_messages"]([{"role": "user", "content": str(i)} for i in range(5)], 2)
    reference = course.starter
    for anchor, replacement in EXERCISE_EDITS.values():
        assert anchor in reference
        reference = reference.replace(anchor, replacement, 1)
    solved = tmp_path / "solved.py"
    solved.write_text(reference, encoding="utf-8")
    code = runpy.run_path(str(solved))
    assert code["build_messages"]("你好", "收到") == [
        {"role": "user", "content": "你好"},
        {"role": "assistant", "content": "收到"},
    ]
    call = {"tool": "length", "argument": "Python"}
    reply = {"text": "完成"}
    direct, reason = asyncio.run(code["run_agent"]("问题", [reply], 1))
    assert (direct[-1]["content"], reason) == ("完成", "final")
    trace, reason = asyncio.run(code["run_agent"]("问题", [call, reply], 2))
    assert [entry["role"] for entry in trace] == [
        "user",
        "assistant",
        "tool",
        "assistant",
    ]
    assert trace[-2]["content"] == "6" and reason == "final"
    trace, reason = asyncio.run(code["run_agent"]("问题", [call], 1))
    assert trace[-1]["content"] == "6" and reason == "limit"
    trace, reason = asyncio.run(code["run_agent"]("问题", [], 2))
    assert len(trace) == 1 and reason == "responses_exhausted"
    assert (
        asyncio.run(code["execute_tool"]("missing", "Python")) == "unknown_tool:missing"
    )
    assert asyncio.run(code["execute_tool"]("length", "Agent")) == "5"
    assert asyncio.run(code["execute_tool"]("to_int", "abc")) == "tool_error:to_int:ValueError"
    history = [{"role": "user", "content": f"第 {i} 条"} for i in range(1, 7)]
    assert code["trim_messages"](history, 3) == [history[0], history[4], history[5]]
    assert code["trim_messages"](history, 1) == [history[0]]

    # All 5 built-in exercise checks pass cleanly on the reference solution.
    raw_ref = reference.encode("utf-8")
    for step_id in ("messages", "loop", "tools", "guardrails", "context"):
        cases = evaluate_exercise(raw_ref, step_id)
        assert cases and all(case["passed"] for case in cases), (step_id, cases)

    copied = tmp_path / "pack"
    shutil.copytree(PACK_DIR, copied)
    manifest_path = copied / "manifest.json"
    manifest = json.loads(manifest_path.read_bytes())
    manifest["lessons"][0]["document"] = "../other.md"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(ValueError, match="课程资源路径"):
        Course(copied)


def test_snapshot_reaches_pi_without_restricted_feedback(client, monkeypatch, tmp_path):
    manager = app.state.manager
    course = client.get("/api/projects/mini-agent?workspace=practice-a").json()
    assert course["progress"] == {
        "messages": "new",
        "loop": "new",
        "tools": "new",
        "guardrails": "new",
        "context": "new",
    }
    for lesson in manager.course.steps.values():
        assert lesson.feedback not in json.dumps(course, ensure_ascii=False)

    sent = []

    async def intercept(kind, **fields):
        assert kind == "start"
        sent.append(fields)
        manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

    with monkeypatch.context() as patch:
        patch.setattr(manager.worker, "send", intercept)
        for step in ["messages", "loop"]:
            rid = start(
                client,
                step=step,
                mode="real",
                question=course["question"],
                packVersion=course["version"],
                selection="responses",
                exercise=step == "loop",
            )
            state, _ = outcome(client, rid)
            assert state["context"]["step"] == step
        rejects = [
            (422, {"step": "invalid"}),
            (422, {"workspace": "../a"}),
            (422, {"mode": "real", "selection": "x" * 2049}),
            (422, {"mode": "real", "question": "q" * 1501}),
            (409, {"packVersion": "0.1.0"}),
        ]
        for status, fields in rejects:
            response = client.post(
                "/api/runs", json={"key": str(uuid.uuid4()), **fields}
            )
            assert response.status_code == status
        assert len(sent) == 2
        assert (
            client.portal.call(
                lambda: manager.history.db.execute(
                    "SELECT count(*) FROM runs"
                ).fetchone()[0]
            )
            == 2
        )
        # P11-A: Mini Agent real mode accepts custom freeform question and custom code selection <= 2048 chars.
        free_rid = start(
            client,
            step="tools",
            mode="real",
            question="这一步的自定义提问应该如何调试？",
            packVersion=course["version"],
            selection="def my_edit():\n    return 'ok'\n",
        )
        free_state, _ = outcome(client, free_rid)
        assert free_state["status"] == "completed"
        assert sent[2]["question"] == "这一步的自定义提问应该如何调试？"
        assert sent[2]["context"]["selection"] == "def my_edit():\n    return 'ok'\n"

    assert "exerciseFeedback" not in sent[0]
    feedback = manager.course.steps["loop"].feedback
    assert sent[1]["exerciseFeedback"] == feedback
    prompts = []
    for command, lesson in zip(sent, course["lessons"]):
        fixture = tmp_path / (lesson["id"] + ".json")
        fixture.write_text(json.dumps(command), encoding="utf-8")
        probe = subprocess.run(
            ["node", "test/pi_prompt_fixture.mjs", str(fixture)],
            text=True,
            encoding="utf-8",
            capture_output=True,
            check=True,
            timeout=20,
        )
        boundary = json.loads(probe.stdout)
        assert feedback not in boundary["text"]
        snapshot = json.loads(boundary["text"].splitlines()[-1])
        assert snapshot["question"] == command["question"]
        assert snapshot["context"]["objective"] == lesson["objective"]
        assert snapshot["context"]["knowledgeIds"] == lesson["knowledgeIds"]
        assert ("exercise_feedback" in boundary["names"]) == command["exercise"]
        prompts.append(snapshot)
    assert prompts[0]["context"]["step"] != prompts[1]["context"]["step"]


def test_p0_history_and_progress_recover_without_downgrading(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    key = uuid.uuid4()
    original = {
        "runId": "old-p0",
        "sessionId": "mini-agent/practice-a",
        "mode": "simulated",
        "context": {
            "project": "mini-agent",
            "workspace": "practice-a",
            "step": "loop",
            "objective": "P0 原学习目标",
            "file": "loop.py",
            "selection": "",
            "version": 1,
        },
        "status": "completed",
        "seq": 3,
        "text": "P0 原回复",
        "metrics": {"firstTokenMs": 10, "totalMs": 20, "usage": None, "cost": None},
        "pending": None,
        "tool": None,
        "piSession": None,
        "reason": None,
    }
    signature = hashlib.sha256(
        Start(key=key, step="loop", question="请用两句话解释当前步骤中的 await。")
        .model_dump_json(exclude={
            "packVersion", "relation", "disk", "testToken", "project", "node", "graph",
            "teachingStyle", "includeLessonContext", "usePersonalKnowledge", "references",
            "includeFullProjectDigest", "codeContext", "codeContextPath", "testSummary",
            "coachAction", "selfCheckQuestionRunId", "projectDigestVersion", "practiceState",
        })
        .encode()
    ).hexdigest()

    def pair(c):
        c.headers.update({"Origin": BASE})
        c.headers["X-CSRF-Token"] = c.post(
            "/api/pair", json={"code": app.state.auth.code}
        ).json()["csrf"]

    # Seed the unmodified P0 database layout and JSON view.
    with sqlite3.connect(tmp_path / "learning.db") as db:
        db.executescript("""
        PRAGMA user_version=1;
        CREATE TABLE progress (workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step));
        CREATE TABLE runs (id TEXT PRIMARY KEY,request_key TEXT UNIQUE NOT NULL,signature TEXT NOT NULL,
                           workspace TEXT NOT NULL,step TEXT NOT NULL,view TEXT NOT NULL);
        INSERT INTO progress VALUES('practice-a','loop','learning'),('practice-a','tools','learning');
        """)
        db.execute(
            "INSERT INTO runs VALUES(?,?,?,?,?,?)",
            ("old-p0", str(key), signature, "practice-a", "loop", json.dumps(original)),
        )
    path = "/api/projects/mini-agent?workspace="
    body = {"workspace": "practice-a", "step": "loop", "packVersion": "1.0.0"}
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.get("/api/runs/old-p0").json() == original
        assert (
            c.post("/api/runs", json={"key": str(key), "step": "loop"}).json()
            == original
        )
        assert c.get(path + "practice-a").json()["progress"] == {
            "messages": "new",
            "loop": "learning",
            "tools": "learning",
            "guardrails": "new",
            "context": "new",
        }
        assert c.post("/api/progress", json=body).json() == {"status": "completed"}
        undo = {**body, "completed": False}
        assert c.post("/api/progress", json={**undo, "packVersion": "0.1.0"}).status_code == 409
        c.portal.call(lambda: app.state.manager.history.db.execute("PRAGMA query_only=on").close())
        assert c.post("/api/progress", json=undo).status_code == 503
        assert c.get(path + "practice-a").json()["progress"]["loop"] == "completed"
        c.portal.call(lambda: app.state.manager.history.db.execute("PRAGMA query_only=off").close())
        for _ in range(2):
            assert c.post("/api/progress", json=undo).json() == {"status": "learning"}
        assert outcome(c, start(c, step="loop"))[0]["status"] == "completed"
        assert c.get(path + "practice-a").json()["progress"]["loop"] == "learning"
        assert c.get("/api/runs/old-p0").json() == original
        assert c.post("/api/progress", json=body).json() == {"status": "completed"}
        assert outcome(c, start(c, step="loop"))[0]["status"] == "completed"
        assert c.get(path + "practice-a").json()["progress"]["loop"] == "completed"
        assert c.get(path + "practice-b").json()["progress"]["loop"] == "new"
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.get(path + "practice-a").json()["progress"]["loop"] == "completed"
        assert c.get("/api/runs/old-p0").json() == original
        body["step"] = "messages"
        assert c.post("/api/progress", json=body, headers={"X-CSRF-Token": "bad"}).status_code == 403
        assert c.post("/api/progress", json={**body, "packVersion": "0.1.0"}).status_code == 409
        assert c.get(path + "practice-a").json()["progress"]["messages"] == "new"
        c.portal.call(
            lambda: app.state.manager.history.db.execute("PRAGMA query_only=on").close()
        )
        assert c.post("/api/progress", json=body).status_code == 503
        assert c.get(path + "practice-a").json()["progress"]["messages"] == "new"
        c.portal.call(
            lambda: app.state.manager.history.db.execute(
                "PRAGMA query_only=off"
            ).close()
        )
        assert c.post("/api/progress", json=body).json() == {"status": "completed"}
