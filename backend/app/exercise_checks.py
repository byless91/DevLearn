"""Versioned bundled checks. This process waits for its parent to grant execution."""
import ast
import asyncio
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import json
import os
from pathlib import Path
import sys
import traceback
import types


def exercises(code, check_id):
    match check_id:
        case "messages":
            build = code["build_messages"]
            for title, question, reply in (
                ("保持角色与顺序", "你好", "收到"),
                ("使用实际传入的内容", "另一个问题", "另一个回复"),
            ):
                yield title, build, (question, reply), [
                    {"role": "user", "content": question},
                    {"role": "assistant", "content": reply},
                ]
        case "loop":
            run = code["run_agent"]
            question = {"role": "user", "content": "测试"}
            yield "最终答复后退出", run, ("测试", [{"text": "完成"}], 2), (
                [question, {"role": "assistant", "content": "完成"}], "final",
            )
            yield "区分响应耗尽", run, ("测试", [], 2), ([question], "responses_exhausted")
            yield "区分轮次上限", run, ("测试", [], 0), ([question], "limit")
        case "tools":
            tool = code["execute_tool"]
            yield "等待已登记的异步工具", tool, ("length", "Python"), "6"
            yield "参数随调用变化", tool, ("length", "Agent"), "5"
            yield "识别未知工具", tool, ("missing", "Python"), "unknown_tool:missing"
            yield "回填工具结果", code["run_agent"], (
                "计数", [{"tool": "length", "argument": "Python"}], 1,
            ), ([
                {"role": "user", "content": "计数"},
                {"role": "assistant", "tool": "length", "argument": "Python"},
                {"role": "tool", "content": "6"},
            ], "limit")
        case "guardrails":
            tool = code["execute_tool"]
            run = code["run_agent"]
            yield "工具异常转成错误文本", tool, ("to_int", "abc"), "tool_error:to_int:ValueError"
            yield "正常工具不受影响", tool, ("to_int", "42"), "42"
            question = {"role": "user", "content": "把 abc 转成数字"}
            call = {"tool": "to_int", "argument": "abc"}
            yield "出错后循环继续", run, (
                "把 abc 转成数字", [call, {"text": "abc 不是数字"}], 3,
            ), ([
                question,
                {"role": "assistant", **call},
                {"role": "tool", "content": "tool_error:to_int:ValueError"},
                {"role": "assistant", "content": "abc 不是数字"},
            ], "final")
            yield "轮次上限仍然刹车", lambda: _reason(run("把 abc 转成数字", [call, call, call], 2)), (), "limit"
        case "context":
            trim = code["trim_messages"]
            history = [{"role": "user", "content": f"第 {index} 条"} for index in range(1, 7)]
            yield "短对话原样保留", trim, (history[:2], 4), history[:2]
            yield "保留首条任务与最近消息", trim, (list(history), 3), [history[0], history[4], history[5]]
            yield "窗口为 1 时只留任务", trim, (list(history), 1), [history[0]]
            original = list(history)
            yield "不修改原列表", lambda: (trim(original, 2), original), (), (
                [history[0], history[5]], history,
            )
        case _:
            raise ValueError("unknown check")


async def _reason(coroutine):
    _, reason = await coroutine
    return reason


def failure_detail(error: Exception):
    if isinstance(error, SyntaxError):
        return f"语法错误（第 {error.lineno} 行）" if error.lineno else "语法错误"
    if isinstance(error, NotImplementedError):
        return "练习尚未实现"
    return "练习抛出异常：" + type(error).__name__[:60]


def _format_value(value, limit: int = 200, ascii_limit: int = 360) -> str:
    try:
        text = repr(value)
    except Exception:
        return "<无法格式化>"
    compact = " ".join(text.split())
    if len(compact) > limit:
        compact = compact[: limit - 1] + "…"
    if len(json.dumps(compact, ensure_ascii=True)) <= ascii_limit:
        return compact
    out = []
    used = 2 + 6  # surrounding quotes + trailing \u2026
    for ch in compact:
        step = len(json.dumps(ch, ensure_ascii=True)) - 2
        if used + step > ascii_limit or len(out) + 1 >= limit:
            break
        out.append(ch)
        used += step
    return "".join(out) + "…"


def evaluate(raw: bytes, check_id: str):
    code = {"__name__": "__exercise__"}
    try:
        exec(compile(raw, "loop.py", "exec"), code)
        cases = list(exercises(code, check_id))
    except Exception as error:
        return [{
            "name": "加载练习与检查入口",
            "passed": False,
            "detail": failure_detail(error),
            "expected": None,
            "actual": None,
        }]
    results = []
    for name, callback, args, expected_value in cases:
        expected_text = None
        actual_text = None
        try:
            value = callback(*args)
            if asyncio.iscoroutine(value):
                value = asyncio.run(value)
            passed = bool(value == expected_value)
            detail = None if passed else "实际结果与本步预期不一致"
            if not passed:
                expected_text = _format_value(expected_value)
                actual_text = _format_value(value)
        except Exception as error:
            passed = False
            detail = failure_detail(error)
        results.append({
            "name": name,
            "passed": passed,
            "detail": detail,
            "expected": expected_text,
            "actual": actual_text,
        })
    return results


def _clip(text: str, limit: int = 100) -> str:
    compact = " ".join(text.split())
    if len(compact) <= limit:
        return compact
    return compact[: limit - 1] + "…"


def _last_lineno(error: BaseException, filename: str) -> int | None:
    lineno = None
    for frame in traceback.extract_tb(error.__traceback__):
        if frame.filename == filename:
            lineno = frame.lineno
    return lineno


def custom_failure_detail(error: Exception, stage: str) -> str:
    if isinstance(error, SyntaxError):
        source = "测试脚本" if (error.filename == "test_exercise.py" or stage == "test") else "代码"
        return _clip(f"{source}语法错误（第 {error.lineno} 行）" if error.lineno else f"{source}语法错误")
    if isinstance(error, NotImplementedError):
        return "练习尚未实现"
    if isinstance(error, AssertionError):
        first_line = str(error).strip().splitlines()[0].strip() if str(error).strip() else ""
        lineno = _last_lineno(error, "test_exercise.py")
        if first_line and lineno:
            return _clip(f"第 {lineno} 行断言未通过：{first_line}")
        if first_line:
            return _clip(f"断言未通过：{first_line}")
        if lineno:
            return _clip(f"断言未通过（测试脚本第 {lineno} 行）")
        return "断言未通过"
    err_name = type(error).__name__[:40]
    sol_line = _last_lineno(error, "solution.py")
    if sol_line:
        return _clip(f"运行异常：{err_name}（第 {sol_line} 行）")
    test_line = _last_lineno(error, "test_exercise.py")
    if test_line:
        return _clip(f"测试异常：{err_name}（测试脚本第 {test_line} 行）")
    return _clip(f"运行异常：{err_name}")


def evaluate_custom(solution_raw: bytes, test_raw: bytes):
    solution_ns = {"__name__": "__exercise__"}
    try:
        exec(compile(solution_raw, "solution.py", "exec"), solution_ns)
    except Exception as error:
        return [{"name": "加载练习代码", "passed": False, "detail": custom_failure_detail(error, "solution")}]
    test_ns = {"__name__": "__exercise_test__"}
    for key, value in solution_ns.items():
        if not key.startswith("_"):
            test_ns[key] = value
    inherited = dict(test_ns)
    try:
        exec(compile(test_raw, "test_exercise.py", "exec"), test_ns)
    except Exception as error:
        return [{"name": "自编测试校验", "passed": False, "detail": custom_failure_detail(error, "test")}]
    test_funcs = [
        (key, value)
        for key, value in test_ns.items()
        if key.startswith("test_")
        and isinstance(value, types.FunctionType)
        and (key not in inherited or value is not inherited[key])
    ][:8]
    if not test_funcs:
        return [{"name": "自编测试校验", "passed": True, "detail": None}]
    results = []
    for key, callback in test_funcs:
        try:
            outcome = callback()
            if asyncio.iscoroutine(outcome):
                asyncio.run(outcome)
            passed = True
            detail = None
        except Exception as error:
            passed = False
            detail = custom_failure_detail(error, "test")
        results.append({"name": key[:80], "passed": passed, "detail": detail})
    return results


def _read_verified(filename: str, expected: str) -> bytes | None:
    snapshot = Path(filename)
    raw = snapshot.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        return None
    snapshot.unlink()
    return raw


def _call_name(node):
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
    return ".".join(reversed(parts))


def _call_category(name):
    if name in {"eval", "exec", "compile", "__import__", "importlib.import_module"}:
        return "dynamic"
    if name == "os.system" or name == "os.popen" or name.startswith(("os.exec", "os.spawn", "subprocess.")):
        return "command"
    if name.startswith(("socket.", "urllib.", "http.client.", "requests.", "httpx.")):
        return "network"
    if name.startswith("ctypes."):
        return "native"
    if name in {
        "open", "io.open", "shutil.rmtree", "shutil.copy", "shutil.copy2", "shutil.move",
        "os.open", "os.remove", "os.unlink", "os.rmdir", "os.mkdir", "os.makedirs",
        "os.rename", "os.replace", "os.listdir", "os.scandir", "os.chmod",
    } or name.rsplit(".", 1)[-1] in {"read_text", "read_bytes", "write_text", "write_bytes", "unlink"}:
        return "file"
    return None


def inspect_python(sources):
    findings = []
    syntax_errors = []
    omitted = 0
    for source, code in sources:
        try:
            tree = ast.parse(code)
        except SyntaxError as error:
            syntax_errors.append({"source": source, "line": error.lineno or 1})
            continue
        matches = {
            (node.lineno, category)
            for node in ast.walk(tree)
            if isinstance(node, ast.Call) and (category := _call_category(_call_name(node.func)))
        }
        for line, category in sorted(matches):
            if len(findings) < 12:
                findings.append({"source": source, "category": category, "line": line})
            else:
                omitted += 1
    return {"findings": findings, "syntaxErrors": syntax_errors, "omitted": omitted}


def main():
    if sys.stdin.buffer.read(1) != b"1":
        return 3
    args = sys.argv[1:]
    if args == ["inspect-python"]:
        results = inspect_python(json.loads(sys.stdin.buffer.read()))
    elif len(args) == 5 and args[0] == "custom-python":
        _, sol_file, sol_expected, test_file, test_expected = args
        sol_raw = _read_verified(sol_file, sol_expected)
        test_raw = _read_verified(test_file, test_expected)
        if sol_raw is None or test_raw is None:
            return 4
        with open(os.devnull, "w", encoding="utf-8") as discard, redirect_stdout(discard), redirect_stderr(discard):
            results = evaluate_custom(sol_raw, test_raw)
    elif len(args) == 3:
        check_id, filename, expected = args
        raw = _read_verified(filename, expected)
        if raw is None:
            return 4
        with open(os.devnull, "w", encoding="utf-8") as discard, redirect_stdout(discard), redirect_stderr(discard):
            results = evaluate(raw, check_id)
    else:
        return 5
    print(json.dumps(results, ensure_ascii=True), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
