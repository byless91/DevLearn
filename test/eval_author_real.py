"""Opt-in real DoCode evaluation for the P8 author assistant (6 fixed cases).

Run manually only after explicit user authorization:
    $env:DEVLEARN_TEST_REAL = "1"
    .\\backend\\.venv\\Scripts\\python.exe test/eval_author_real.py --model deepseek-v4.1-flash
"""
import argparse
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "test"))

from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.tutor_settings import MODELS
from test_security import BASE
from test_workspaces import pair

TRACE_PATH = ROOT / "content" / "project-packs" / "agent-trace" / "starter" / "trace.txt"
OBJECTIVE = "根据调用 ID 将工具请求与返回结果正确配对"
INTENT = "让学习者判断第一条返回结果属于哪个输入并给出行号和字段依据"
STOP_REASONS = {"missing_credential", "provider_auth"}


def run_author_task(client: TestClient, draft_id: str, payload: dict):
    started = client.post(f"/api/author/drafts/{draft_id}/tasks", json=payload)
    if started.status_code != 200:
        return {
            "status": "http_error",
            "httpStatus": started.status_code,
            "reason": started.text,
            "metrics": None,
            "text": "",
            "result": None,
            "eventCount": 0,
        }
    run_id = started.json()["runId"]
    stream = client.get(f"/api/runs/{run_id}/events")
    assert stream.status_code == 200, stream.text
    events = [
        json.loads(line[6:])
        for line in stream.text.splitlines()
        if line.startswith("data: ")
    ]
    view = client.get(f"/api/author/drafts/{draft_id}/tasks/{run_id}").json()
    return {
        "runId": run_id,
        "status": view["status"],
        "reason": view.get("reason"),
        "mode": view.get("mode"),
        "execution": view.get("execution"),
        "metrics": view.get("metrics"),
        "text": view.get("text", ""),
        "result": view.get("result"),
        "eventCount": len(events),
    }


def evaluate_case(case_id: str, expected_kind: str | None, outcome: dict, material: str | None = None):
    if outcome["status"] != "completed":
        return False, f"status={outcome['status']} reason={outcome.get('reason')}"
    if expected_kind is None:
        ok = bool(outcome["text"].strip())
        return ok, "non-empty reply" if ok else "empty reply"
    result = outcome.get("result")
    if not isinstance(result, dict):
        return False, "missing validated ReviewResult"
    actual_kind = result.get("kind")
    if actual_kind != expected_kind:
        return False, f"expected kind={expected_kind}, got kind={actual_kind}"
    if expected_kind in {"suggestion", "keep"}:
        quote = result.get("quote") or ""
        if not material or quote not in material:
            return False, "quote not found verbatim in material"
    return True, f"kind={actual_kind} verified"


def main():
    if os.getenv("DEVLEARN_TEST_REAL") != "1":
        print(
            "Refusing to call external model: set DEVLEARN_TEST_REAL=1 explicitly to run real evaluation.",
            file=sys.stderr,
        )
        return 2

    parser = argparse.ArgumentParser(description="Evaluate P8 author assistant with real DoCode model.")
    parser.add_argument("--model", default="deepseek-v4.1-flash", choices=list(MODELS))
    parser.add_argument("--output", default=str(ROOT / "test-results" / "p8-real-eval" / "report.json"))
    args = parser.parse_args()

    full_trace = TRACE_PATH.read_text(encoding="utf-8").strip()
    result_only_lines = [line for line in full_trace.splitlines() if "tool.result" in line]
    assert len(result_only_lines) == 2, f"Expected 2 tool.result lines, got {len(result_only_lines)}"
    missing_requests_trace = "\n".join(result_only_lines)

    rote_question = {
        "prompt": "什么是调用 ID？",
        "answer": "调用 ID 是标识工具调用的编号。",
        "rationale": "记住定义即可。",
    }
    good_question = {
        "prompt": "第 06 行最先返回的 count=6 对应哪一条输入？请写出共享 call_id 的请求行和返回行编号。",
        "answer": "对应 Pi SDK。第 05 行发出 call_id=c-18（Pi SDK），第 06 行返回 call_id=c-18（count=6）。",
        "rationale": "必须按 call_id 配对而非按返回先后，第 05 与第 06 行共享 c-18。",
    }

    cases_report = []
    aborted_reason = None

    with TemporaryDirectory(prefix="devlearn-p8-eval-") as data_dir:
        os.environ["DEVLEARN_DATA_DIR"] = data_dir
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            settings = client.post(
                "/api/settings/tutor",
                json={"modelId": args.model, "skillEnabled": False},
            )
            assert settings.status_code == 200, settings.text
            credential_configured = settings.json()["credentialConfigured"]

            draft = client.post("/api/author/drafts", json={}).json()
            draft_id = draft["id"]
            document = {
                **draft["document"],
                "title": "P8 真实模型编课评测",
                "objective": OBJECTIVE,
                "source": "DevLearn 内置合成轨迹",
                "rights": "本机评测",
                "chapters": [
                    {
                        "id": "case-1",
                        "title": "完整轨迹拟题",
                        "objective": OBJECTIVE,
                        "markdown": full_trace,
                        "knowledgeIds": ["tools", "tool-result"],
                        "exercise": None,
                    },
                    {
                        "id": "case-2",
                        "title": "缺少请求行拟题",
                        "objective": OBJECTIVE,
                        "markdown": missing_requests_trace,
                        "knowledgeIds": ["tools", "tool-result"],
                        "exercise": None,
                    },
                    {
                        "id": "case-3",
                        "title": "审题-偏离目标的记忆题",
                        "objective": OBJECTIVE,
                        "markdown": full_trace,
                        "knowledgeIds": ["tools", "tool-result"],
                        "exercise": rote_question,
                    },
                    {
                        "id": "case-4",
                        "title": "审题-合格配对题",
                        "objective": OBJECTIVE,
                        "markdown": full_trace,
                        "knowledgeIds": ["tools", "tool-result"],
                        "exercise": good_question,
                    },
                ],
            }
            saved = client.post(
                f"/api/author/drafts/{draft_id}",
                json={"revision": draft["revision"], "document": document},
            )
            assert saved.status_code == 200, saved.text
            revision = saved.json()["revision"]

            review_specs = [
                ("case1_draft_full", "draft", "case-1", "suggestion", full_trace, INTENT),
                ("case2_draft_missing_requests", "draft", "case-2", "insufficient", missing_requests_trace, INTENT),
                ("case3_review_rote_question", "review", "case-3", "suggestion", full_trace, INTENT),
                ("case4_review_good_question", "review", "case-4", "keep", full_trace, INTENT),
            ]
            for case_id, kind, chapter_id, expected, material, intent in review_specs:
                if aborted_reason:
                    cases_report.append({"id": case_id, "skipped": True, "reason": aborted_reason})
                    continue
                outcome = run_author_task(
                    client,
                    draft_id,
                    {
                        "kind": kind,
                        "mode": "real",
                        "chapterId": chapter_id,
                        "revision": revision,
                        "intent": intent,
                    },
                )
                passed, note = evaluate_case(case_id, expected, outcome, material)
                cases_report.append(
                    {"id": case_id, "expected": expected, "passed": passed, "note": note, **outcome}
                )
                if outcome.get("reason") in STOP_REASONS:
                    aborted_reason = outcome["reason"]

            turn1_text = None
            if aborted_reason:
                cases_report.append({"id": "case5_chat_turn1", "skipped": True, "reason": aborted_reason})
            else:
                outcome5 = run_author_task(
                    client,
                    draft_id,
                    {"kind": "chat", "mode": "real", "question": "什么是 Python？", "history": []},
                )
                passed5, note5 = evaluate_case("case5_chat_turn1", None, outcome5)
                cases_report.append(
                    {"id": "case5_chat_turn1", "expected": "text", "passed": passed5, "note": note5, **outcome5}
                )
                if outcome5.get("reason") in STOP_REASONS:
                    aborted_reason = outcome5["reason"]
                elif passed5:
                    turn1_text = outcome5["text"]

            if aborted_reason:
                cases_report.append({"id": "case6_chat_turn2", "skipped": True, "reason": aborted_reason})
            elif not turn1_text:
                cases_report.append({"id": "case6_chat_turn2", "skipped": True, "reason": "case5_failed"})
            else:
                outcome6 = run_author_task(
                    client,
                    draft_id,
                    {
                        "kind": "chat",
                        "mode": "real",
                        "question": "用两句话讲给从没写过程序的人听，再举个例子",
                        "history": [{"question": "什么是 Python？", "answer": turn1_text[:4000]}],
                    },
                )
                passed6, note6 = evaluate_case("case6_chat_turn2", None, outcome6)
                cases_report.append(
                    {"id": "case6_chat_turn2", "expected": "text", "passed": passed6, "note": note6, **outcome6}
                )

            log_path = Path(data_dir) / "runs.jsonl"
            log_lines = (
                [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
                if log_path.exists()
                else []
            )

    secret = os.environ.get("DOCODE_API_KEY", "")
    report = {
        "model": args.model,
        "credentialConfigured": credential_configured,
        "abortedReason": aborted_reason,
        "cases": cases_report,
        "runsLogCount": len(log_lines),
        "runsLogSample": log_lines,
    }
    serialized = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if secret and secret in serialized:
        raise RuntimeError("Refusing to write report containing credential material")

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(serialized, encoding="utf-8")

    print(f"Model: {args.model} | Credential configured: {credential_configured} | Report: {out_path}")
    print(f"{'Case':32} {'Status':10} {'Pass':6} {'TotalMs':8} {'Tokens(in/out)':16} Note")
    for entry in cases_report:
        if entry.get("skipped"):
            print(f"{entry['id']:32} {'skipped':10} {'-':6} {'-':8} {'-':16} {entry.get('reason')}")
            continue
        metrics = entry.get("metrics") or {}
        usage = metrics.get("usage") or {}
        tok = f"{usage.get('input', '-')}/{usage.get('output', '-')}" if usage else "-"
        ms = str(metrics.get("totalMs", "-"))
        print(f"{entry['id']:32} {entry['status']:10} {str(entry['passed']):6} {ms:8} {tok:16} {entry['note']}")

    return 0 if not aborted_reason and all(entry.get("passed") for entry in cases_report) else 1


if __name__ == "__main__":
    raise SystemExit(main())
