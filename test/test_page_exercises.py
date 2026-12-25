"""Page exercise runner (built-in Mini Agent) and P40 lightweight exercise card tests."""
import json
import sqlite3
import uuid
from pathlib import Path

from fastapi.testclient import TestClient
from test_runs import outcome
from test_security import BASE
from test_workspaces import pair

from backend.app import exercise_runner
from backend.app.course import EXERCISE_EDITS, PACK_DIR
from backend.app.main import app

DRAFTS = "/api/author/drafts"


def test_page_exercise_mini_agent_run_pass_fail_syntax_timeout_and_csrf(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    starter = (PACK_DIR / "starter" / "loop.py").read_text(encoding="utf-8")
    anchor, replacement = EXERCISE_EDITS["messages"]
    solved = starter.replace(anchor, replacement, 1)

    with TestClient(app, base_url=BASE) as client:
        # Unpaired & invalid CSRF must be rejected by security middleware.
        assert client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "step": "messages", "code": starter},
            headers={"Origin": BASE},
        ).status_code == 403

        pair(client)
        assert client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "step": "messages", "code": starter},
            headers={"X-CSRF-Token": "invalid"},
        ).status_code == 403

        assert client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "packVersion": "0.0.1", "step": "messages", "code": starter},
        ).status_code == 409

        # Unbound Mini Agent starter fails step 1 checks with structured expected/actual diff.
        failed = client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "step": "messages", "code": starter},
        )
        assert failed.status_code == 200, failed.text
        failed_body = failed.json()
        assert failed_body["checkId"] == "messages"
        assert failed_body["passed"] is False
        assert len(failed_body["cases"]) == 2
        assert all(case["passed"] is False for case in failed_body["cases"])
        for case in failed_body["cases"]:
            assert case["detail"] == "实际结果与本步预期不一致"
            assert isinstance(case["expected"], str) and 0 < len(case["expected"]) <= 200
            assert isinstance(case["actual"], str) and 0 < len(case["actual"]) <= 200
            assert "assistant" in case["expected"]
            assert "assistant" not in case["actual"]

        # Completing TODO 01 passes step 1 directly from page code without binding any folder.
        passed = client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "step": "messages", "code": solved},
        )
        assert passed.status_code == 200, passed.text
        passed_body = passed.json()
        assert passed_body["checkId"] == "messages"
        assert passed_body["passed"] is True
        assert len(passed_body["cases"]) == 2
        assert all(
            case["passed"] is True and case["expected"] is None and case["actual"] is None
            for case in passed_body["cases"]
        )

        # Syntax error returns structured failure case with Chinese detail and no expected/actual.
        bad_syntax = client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "step": "messages", "code": "def build_messages(:\n    pass\n"},
        )
        assert bad_syntax.status_code == 200, bad_syntax.text
        assert bad_syntax.json()["passed"] is False
        assert "语法错误" in (bad_syntax.json()["cases"][0]["detail"] or "")
        assert bad_syntax.json()["cases"][0]["expected"] is None
        assert bad_syntax.json()["cases"][0]["actual"] is None

        # Removed P31 custom inspection endpoint is no longer mounted.
        assert "/api/exercises/inspect" not in app.openapi()["paths"]
        assert client.post("/api/exercises/inspect", json={"scope": "lesson"}).status_code in (404, 405)

        # Reject null bytes, invalid step, unknown project, and read-only non-builtin course.
        assert client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "step": "messages", "code": "x = '\0'"},
        ).status_code == 422
        assert client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "step": "missing-step", "code": starter},
        ).status_code == 422
        assert client.post(
            "/api/exercises/run",
            json={"project": "missing-course", "step": "messages", "code": starter},
        ).status_code == 404
        assert client.post(
            "/api/exercises/run",
            json={"project": "vibe-coding-starter", "step": "spec", "code": "print(1)"},
        ).status_code == 422

        # Infinite loop is cleanly terminated by Windows Job Object timeout.
        monkeypatch.setattr(exercise_runner, "TIMEOUT", 1.0)
        timed_out = client.post(
            "/api/exercises/run",
            json={"project": "mini-agent", "step": "messages", "code": "while True:\n    pass\n"},
        )
        assert timed_out.status_code == 422
        assert "超时" in timed_out.json()["detail"]


def test_p40_lightweight_card_open_answer_and_legacy_python_snapshot_downgrade(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        # 1. Open-ended lightweight card (no answer required) publishes cleanly & allows self_test_review.
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        path = f"{DRAFTS}/{draft_id}"
        doc = created["document"]
        doc.update(title="轻量题卡开放思考课", objective="验证可选参考答案与静态点评", source="自编", rights="本机学习")
        chapter = doc["chapters"][0]
        chapter.update(
            title="代码边界走查",
            objective="识别空列表与空值边界",
            markdown="这是一段阅读材料。",
            knowledgeIds=["messages"],
            exercise={
                "prompt": "指出下方函数在空列表输入时的问题：\n\n```python\ndef avg(xs):\n    return sum(xs) / len(xs)\n```",
                "answer": "",
            },
        )
        assert client.post(path, json={"revision": 1, "document": doc}).status_code == 200
        preview = client.post(path + "/publication", json={"revision": 2}).json()
        assert preview["issues"] == []
        assert client.post(path + "/publish", json={"revision": 2, "token": preview["token"]}).status_code == 200

        view = client.get(f"/api/projects/{draft_id}?workspace=practice-a").json()
        ex = view["lessons"][0]["exercise"]
        assert "def avg(xs):" in ex["prompt"]
        assert not ex.get("answer")

        # Non-builtin course cannot execute code on /api/exercises/run.
        assert client.post(
            "/api/exercises/run",
            json={"project": draft_id, "step": chapter["id"], "code": "print(1)"},
        ).status_code == 422

        # Open-ended card (answer omitted) supports self_test_review.
        review_resp = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "project": draft_id,
                "packVersion": "1.0.0",
                "step": chapter["id"],
                "question": "空列表会触发 ZeroDivisionError。",
                "coachAction": "self_test_review",
            },
        )
        assert review_resp.status_code == 200, review_resp.text
        state, _ = outcome(client, review_resp.json()["runId"])
        assert state["status"] == "completed"
        assert "静态点评不等于代码实际运行验证" in state["text"]

        # 2. Legacy installed_packs snapshot with python_code/starterCode/testCode/rationale/transferPrompt loads smoothly.
        legacy_course_id = "legacy-py-pack"
        legacy_manifest = {
            "id": legacy_course_id,
            "title": "旧版 Python 代码课",
            "version": "1.0.0",
            "source": "历史发布",
            "rights": "MIT",
            "knowledgePack": "agent-development",
            "knowledgeVersion": "1.0.0",
            "starter": "starter/reading.txt",
            "question": "哪里会报错？",
            "lessons": [
                {
                    "id": "safe-sum",
                    "title": "安全求和",
                    "objective": "处理空列表",
                    "document": "lessons/safe-sum.md",
                    "knowledgeIds": ["messages"],
                    "feedback": "检查空列表分支",
                    "exercise": {
                        "kind": "python_code",
                        "prompt": "实现 safe_sum(nums) 返回列表元素之和。",
                        "starterCode": "def safe_sum(nums):\n    raise NotImplementedError\n",
                        "testCode": "def test_empty():\n    assert safe_sum([]) == 0\n",
                        "answer": "def safe_sum(nums):\n    return sum(nums) if nums else 0\n",
                        "rationale": "先处理空输入再求和。",
                        "transferPrompt": "如果包含 None 会怎样？",
                        "transferPoints": "抛出 TypeError。",
                    },
                }
            ],
        }
        legacy_snapshot = {
            "manifest.json": json.dumps(legacy_manifest, ensure_ascii=False),
            "starter/reading.txt": "legacy starter",
            "lessons/safe-sum.md": "## 旧课程正文\n内容说明。",
        }
        db_path = tmp_path / "learning.db"
        with sqlite3.connect(db_path) as conn:
            conn.execute(
                "INSERT INTO installed_packs (id, kind, version, digest, info, snapshot) VALUES (?, 'project', '1.0.0', ?, ?, ?)",
                (
                    legacy_course_id,
                    "a" * 64,
                    json.dumps({"id": legacy_course_id, "title": "旧版 Python 代码课", "version": "1.0.0", "source": "历史发布", "rights": "MIT", "kind": "project", "builtIn": False, "knowledgePack": "agent-development", "knowledgeVersion": "1.0.0"}, ensure_ascii=False),
                    json.dumps(legacy_snapshot, ensure_ascii=False),
                ),
            )
            conn.commit()

        legacy_view = client.get(f"/api/projects/{legacy_course_id}?workspace=practice-a")
        assert legacy_view.status_code == 200, legacy_view.text
        downgraded_ex = legacy_view.json()["lessons"][0]["exercise"]
        assert "实现 safe_sum(nums)" in downgraded_ex["prompt"]
        assert "```python\ndef safe_sum(nums):" in downgraded_ex["prompt"]
        assert "return sum(nums) if nums else 0" in downgraded_ex["answer"]
        assert "先处理空输入再求和。" in downgraded_ex["answer"]
        assert set(downgraded_ex.keys()) == {"prompt", "answer"}


def test_check_case_expected_actual_truncation_and_openapi_contract():
    from backend.app import exercise_checks

    # Long ASCII and CJK return values stay bounded <= 200 chars, single-line, and within OUTPUT_LIMIT.
    for expr in ('"A" * 500 + "\\n" + "B" * 500', '"中" * 500'):
        code = f"def build_messages(q, r):\n    return {expr}\n".encode("utf-8")
        cases = exercise_checks.evaluate(code, "messages")
        assert len(cases) == 2
        payload = json.dumps(cases, ensure_ascii=True)
        assert len(payload.encode("ascii")) < exercise_runner.OUTPUT_LIMIT
        for case in cases:
            assert case["passed"] is False
            assert case["detail"] == "实际结果与本步预期不一致"
            assert case["actual"] is not None
            assert len(case["actual"]) <= 200 and case["actual"].endswith("…")
            assert "\n" not in case["actual"] and "\r" not in case["actual"]

    # Objects with broken __repr__ fall back safely without crashing evaluation.
    broken_repr = (
        "class Bad:\n"
        "    def __repr__(self):\n"
        "        raise RuntimeError('boom')\n"
        "def build_messages(q, r):\n"
        "    return Bad()\n"
    ).encode("utf-8")
    broken_cases = exercise_checks.evaluate(broken_repr, "messages")
    assert all(case["actual"] == "<无法格式化>" for case in broken_cases)

    # OpenAPI CheckCase contract in frontend/openapi.json matches FastAPI app.openapi().
    exported = json.loads((Path(__file__).resolve().parents[1] / "frontend/openapi.json").read_text(encoding="utf-8"))
    assert exported["components"]["schemas"]["CheckCase"] == app.openapi()["components"]["schemas"]["CheckCase"]
