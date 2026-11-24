"""Versioned bundled checks. This process waits for its parent to grant execution."""
import asyncio
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import json
import os
from pathlib import Path
import sys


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
        case _:
            raise ValueError("unknown check")


def failure_detail(error: Exception):
    if isinstance(error, SyntaxError):
        return f"语法错误（第 {error.lineno} 行）" if error.lineno else "语法错误"
    if isinstance(error, NotImplementedError):
        return "练习尚未实现"
    return "练习抛出异常：" + type(error).__name__[:60]


def evaluate(raw: bytes, check_id: str):
    code = {"__name__": "__exercise__"}
    try:
        exec(compile(raw, "loop.py", "exec"), code)
        cases = list(exercises(code, check_id))
    except Exception as error:
        return [{"name": "加载练习与检查入口", "passed": False, "detail": failure_detail(error)}]
    results = []
    for name, callback, args, expected_value in cases:
        try:
            value = callback(*args)
            if asyncio.iscoroutine(value):
                value = asyncio.run(value)
            passed = bool(value == expected_value)
            detail = None if passed else "实际结果与本步预期不一致"
        except Exception as error:
            passed = False
            detail = failure_detail(error)
        results.append({"name": name, "passed": passed, "detail": detail})
    return results


def main():
    if sys.stdin.buffer.read(1) != b"1":
        return 3
    check_id, filename, expected = sys.argv[1:]
    snapshot = Path(filename)
    raw = snapshot.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        return 4
    snapshot.unlink()
    with open(os.devnull, "w", encoding="utf-8") as discard, redirect_stdout(discard), redirect_stderr(discard):
        results = evaluate(raw, check_id)
    print(json.dumps(results, ensure_ascii=True), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
