"""Versioned bundled checks. This process waits for its parent to grant execution."""
import asyncio
import hashlib
import json
import os
import sys
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path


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


def _read_verified(filename: str, expected: str) -> bytes | None:
    snapshot = Path(filename)
    raw = snapshot.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        return None
    snapshot.unlink()
    return raw


def main():
    if sys.stdin.buffer.read(1) != b"1":
        return 3
    args = sys.argv[1:]
    if len(args) != 3:
        return 5
    check_id, filename, expected = args
    raw = _read_verified(filename, expected)
    if raw is None:
        return 4
    with open(os.devnull, "w", encoding="utf-8") as discard, redirect_stdout(discard), redirect_stderr(discard):
        results = evaluate(raw, check_id)
    print(json.dumps(results, ensure_ascii=True), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
