"""P11-D tests: unbound page exercise runner and custom Python code exercises."""
import hashlib
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app import exercise_runner
from backend.app.course import EXERCISE_EDITS, PACK_DIR
from backend.app.main import app
from test_security import BASE
from test_workspaces import pair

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

        # Reject null bytes, invalid step, unknown project, and read-only non-python course.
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


def test_custom_python_exercise_draft_test_publish_and_run(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    starter_code = (
        "def add(a, b):\n"
        "    # TODO: return sum\n"
        "    raise NotImplementedError\n\n"
        "async def double_async(x):\n"
        "    return x * 2\n"
    )
    solution_code = (
        "def add(a, b):\n"
        "    return a + b\n\n"
        "async def double_async(x):\n"
        "    return x * 2\n"
    )
    named_test_code = (
        "def test_add_positive():\n"
        "    assert add(2, 3) == 5\n\n"
        "async def test_double_async():\n"
        "    assert await double_async(4) == 8\n"
    )
    top_level_assert_code = (
        "x = add(2, 3)\n"
        "assert x == 5, '两数之和应为 5'\n"
    )

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        path = f"{DRAFTS}/{draft_id}"
        doc = created["document"]
        doc.update(title="Python 代码练习课", objective="验证自编 Python 单文件练习", source="自编原创", rights="本机学习")
        chapter = doc["chapters"][0]
        chapter.update(
            title="实现加法函数",
            objective="补全 add 并通过测试",
            markdown="阅读要求后在页面编辑器补全 `add(a, b)`。",
            knowledgeIds=["python"],
            exercise={
                "kind": "python_code",
                "prompt": "实现 add(a, b) 返回两数之和。",
                "starterCode": "",
                "testCode": "",
            },
        )
        saved_incomplete = client.post(path, json={"revision": 1, "document": doc})
        assert saved_incomplete.status_code == 200, saved_incomplete.text

        # Publication issues must flag missing starterCode & testCode, while answer/rationale stay optional.
        issues_resp = client.post(path + "/publication", json={"revision": 2}).json()
        issue_fields = {issue["field"] for issue in issues_resp["issues"]}
        assert {"starterCode", "testCode"} <= issue_fields
        assert "answer" not in issue_fields
        assert "rationale" not in issue_fields

        # Fill starterCode & testCode (leave answer & rationale empty to confirm optionality).
        chapter["exercise"]["starterCode"] = starter_code
        chapter["exercise"]["testCode"] = named_test_code
        saved = client.post(path, json={"revision": 2, "document": doc})
        assert saved.status_code == 200, saved.text
        assert saved.json()["document"]["chapters"][0]["exercise"]["kind"] == "python_code"

        # Author test-python rejects untrustedCustomTest=False and null bytes.
        assert client.post(
            path + "/test-python",
            json={"code": solution_code, "testCode": named_test_code, "trustedCustomTest": False},
        ).status_code == 422
        assert client.post(
            path + "/test-python",
            json={"code": "x='\0'", "testCode": named_test_code, "trustedCustomTest": True},
        ).status_code == 422

        # Author test-python runs both sync and async def test_*() in definition order.
        named_res = client.post(
            path + "/test-python",
            json={"code": solution_code, "testCode": named_test_code, "trustedCustomTest": True},
        )
        assert named_res.status_code == 200, named_res.text
        named_body = named_res.json()
        assert named_body["checkId"] == "custom-python"
        assert named_body["passed"] is True
        assert [c["name"] for c in named_body["cases"]] == ["test_add_positive", "test_double_async"]

        # Top-level assert style: passing and failing with line number & bounded detail.
        assert_pass = client.post(
            path + "/test-python",
            json={"code": solution_code, "testCode": top_level_assert_code, "trustedCustomTest": True},
        )
        assert assert_pass.status_code == 200, assert_pass.text
        assert assert_pass.json()["passed"] is True
        assert assert_pass.json()["cases"] == [{
            "name": "自编测试校验",
            "passed": True,
            "detail": None,
            "expected": None,
            "actual": None,
        }]

        assert_fail = client.post(
            path + "/test-python",
            json={"code": "def add(a, b):\n    return a - b\n", "testCode": top_level_assert_code, "trustedCustomTest": True},
        )
        assert assert_fail.status_code == 200, assert_fail.text
        fail_case = assert_fail.json()["cases"][0]
        assert fail_case["passed"] is False
        assert "第 2 行" in (fail_case["detail"] or "")
        assert "两数之和应为 5" in (fail_case["detail"] or "")
        assert len(fail_case["detail"] or "") <= 100

        # Publish and verify CourseView preserves custom python exercise.
        preview = client.post(path + "/publication", json={"revision": 3})
        assert preview.status_code == 200, preview.text
        assert preview.json()["issues"] == []
        published = client.post(
            path + "/publish",
            json={"revision": 3, "token": preview.json()["token"]},
        )
        assert published.status_code == 200, published.text

        view = client.get(f"/api/projects/{draft_id}?workspace=practice-a").json()
        ex = view["lessons"][0]["exercise"]
        assert ex["kind"] == "python_code"
        assert ex["starterCode"] == starter_code
        assert ex["testCode"] == named_test_code

        # Learner run rejects trustedCustomTest=False, fails on starter, passes on solution.
        rejected = client.post(
            "/api/exercises/run",
            json={"project": draft_id, "step": chapter["id"], "code": solution_code, "trustedCustomTest": False},
        )
        assert rejected.status_code == 422
        assert "来源可信" in rejected.json()["detail"]

        consent = {"packVersion": view["version"], "testDigest": hashlib.sha256(named_test_code.encode()).hexdigest()}
        request = {"project": draft_id, "step": chapter["id"], "code": solution_code, "trustedCustomTest": True}
        with patch("backend.app.main.execute_custom_check") as executor:
            for stale in [{}, {**consent, "testDigest": "0" * 64}, {**consent, "packVersion": "0.1.0"}]:
                assert client.post("/api/exercises/run", json={**request, **stale}).status_code == 409
            executor.assert_not_called()
        starter_run = client.post(
            "/api/exercises/run",
            json={**request, **consent, "code": starter_code},
        )
        assert starter_run.status_code == 200, starter_run.text
        assert starter_run.json()["passed"] is False
        assert starter_run.json()["cases"][0]["passed"] is False
        assert starter_run.json()["cases"][1]["passed"] is True

        solved_run = client.post(
            "/api/exercises/run",
            json={**request, **consent},
        )
        assert solved_run.status_code == 200, solved_run.text
        assert solved_run.json()["passed"] is True
        assert all(case["passed"] for case in solved_run.json()["cases"])

        # Timeout guard on custom python tests.
        monkeypatch.setattr(exercise_runner, "TIMEOUT", 1.0)
        hang_run = client.post(
            path + "/test-python",
            json={"code": "def add(a, b):\n    while True:\n        pass\n", "testCode": named_test_code, "trustedCustomTest": True},
        )
        assert hang_run.status_code == 422
        assert "超时" in hang_run.json()["detail"]
        assert client.post("/api/exercises/run", json={**request, **consent}).json()["passed"]
        script = named_test_code + "\n# 第二题"
        doc["chapters"].append({**chapter, "id": "second", "exercise": {**chapter["exercise"], "testCode": script}})
        assert client.post(path, json={"revision": 3, "document": doc}).status_code == 200
        token = client.post(path + "/publication", json={"revision": 4}).json()["token"]
        assert client.post(path + "/publish", json={"revision": 4, "token": token}).status_code == 200
        assert client.post("/api/exercises/run", json={**request, **consent}).status_code == 409
        second = {**request, **consent, "step": "second", "packVersion": "1.0.1"}
        assert client.post("/api/exercises/run", json=second).status_code == 409
        second["testDigest"] = hashlib.sha256(script.encode()).hexdigest()
        assert client.post("/api/exercises/run", json=second).json()["passed"]


def test_short_answer_backward_compatibility(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        path = f"{DRAFTS}/{draft_id}"
        doc = created["document"]
        doc.update(title="经典简答阅读课", objective="验证历史简答题兼容", source="自编", rights="本机学习")
        chapter = doc["chapters"][0]
        chapter.update(
            title="简答章节",
            objective="理解简答题校验",
            markdown="这是一段阅读材料。",
            knowledgeIds=["messages"],
            exercise={"prompt": "为什么保留简答题？", "answer": "", "rationale": ""},
        )
        assert client.post(path, json={"revision": 1, "document": doc}).status_code == 200
        issues = client.post(path + "/publication", json={"revision": 2}).json()["issues"]
        issue_fields = {issue["field"] for issue in issues}
        assert "answer" in issue_fields
        assert "rationale" not in issue_fields

        legacy_exercise = {
            "prompt": "为什么保留简答题？",
            "answer": "兼顾阅读理解和概念复述",
            "rationale": "并非每章都适合写代码",
        }
        chapter["exercise"] = legacy_exercise
        assert client.post(path, json={"revision": 2, "document": doc}).status_code == 200
        preview = client.post(path + "/publication", json={"revision": 3}).json()
        assert preview["issues"] == []
        assert client.post(path + "/publish", json={"revision": 3, "token": preview["token"]}).status_code == 200

        view = client.get(f"/api/projects/{draft_id}?workspace=practice-a").json()
        assert view["lessons"][0]["exercise"] == legacy_exercise
        assert client.post(
            "/api/exercises/run",
            json={"project": draft_id, "step": chapter["id"], "code": "print(1)", "trustedCustomTest": True},
        ).status_code == 422


def test_check_case_expected_actual_truncation_and_openapi_contract():
    import json
    from pathlib import Path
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
