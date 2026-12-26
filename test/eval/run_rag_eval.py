"""Offline deterministic RAG quality & redline evaluator for DevLearn (P42-A).

100% offline, zero external dependencies, exercises production retrieval/budget functions
directly against a temporary SQLite v15 database loaded from test/eval/rag_corpus.json.

Usage:
  backend/.venv/Scripts/python.exe test/eval/run_rag_eval.py
  backend/.venv/Scripts/python.exe test/eval/run_rag_eval.py --check-gates --json-out test-results/rag-eval-offline.json
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.app.context import apply_dynamic_context_budget  # noqa: E402
from backend.app.memory import rebuild_knowledge_fts  # noqa: E402
from backend.app.retrieval import (  # noqa: E402
    MAX_PERSONAL_KNOWLEDGE_HITS,
    collect_personal_knowledge_candidates,
    fit_personal_knowledge,
)
from backend.app.runs import Manager, Start  # noqa: E402

CORPUS_PATH = Path(__file__).resolve().parent / "rag_corpus.json"

GATES = {
    "deterministicRedlineRate": ("==", 1.0),
    "sourceConsistencyRate": ("==", 1.0),
    "recallAt6": (">=", 0.90),
    "mrr": (">=", 0.80),
    "prereqMisconceptionRecall": (">=", 0.90),
    "irrelevantFalsePositiveRate": ("<=", 0.10),
}

FORBIDDEN_MARKERS = (
    "RESOLVED_PREF_FORBIDDEN",
    "ARCHIVED_PREF_FORBIDDEN",
    "RESOLVED_CARD_FORBIDDEN",
    "ARCHIVED_CARD_FORBIDDEN",
    "ARCHIVED_EG_FORBIDDEN",
    "RESOLVED_TC_FORBIDDEN",
    "LEGACY_BLOOM_NOTE_FORBIDDEN",
    "LEGACY_ASGI_NOTE_FORBIDDEN",
    "TEXTBOOK_MATERIAL_FORBIDDEN",
)


def _hit_key(hit) -> str:
    return f"card:{hit.id}" if hit.kind == "card" else f"wiki:{hit.packId}:{hit.nodeId}"


def _seed_corpus(manager: Manager, corpus: dict) -> set[str]:
    db = manager.history.db
    pinned_pref_ids: set[str] = set()
    with db:
        for zone in corpus["zones"]:
            db.execute(
                "INSERT INTO custom_zones(id, revision, document) VALUES(?, 1, ?)",
                (zone["id"], json.dumps(zone["document"], ensure_ascii=False)),
            )
        for card in corpus["cards"]:
            ts = card.get("updatedAt") or "2026-12-25T08:00:00Z"
            db.execute(
                "INSERT INTO memory_cards(id, pack_id, node_id, course_id, step_id, kind, title, content, status, source, created_at, updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    card["id"],
                    card.get("packId"),
                    card.get("nodeId"),
                    card.get("courseId"),
                    card.get("stepId"),
                    card["kind"],
                    card["title"],
                    card["content"],
                    card["status"],
                    card.get("source", "manual"),
                    ts,
                    ts,
                ),
            )
            if card["kind"] == "preference" and card["status"] == "active":
                pinned_pref_ids.add(f"card:{card['id']}")
        for note in corpus["notes"]:
            db.execute(
                "INSERT INTO knowledge_notes(pack_id, node_id, markdown, resources, updated_at, legacy) "
                "VALUES(?,?,?,?,?,?)",
                (
                    note["packId"],
                    note["nodeId"],
                    note["markdown"],
                    "[]",
                    "2026-12-25T09:00:00Z",
                    int(note.get("legacy", 0)),
                ),
            )
        for mat in corpus.get("materials", []):
            db.execute(
                "INSERT INTO knowledge_materials(pack_id, node_id, markdown, resources, updated_at) "
                "VALUES(?,?,?,?,?)",
                (mat["packId"], mat["nodeId"], mat["markdown"], "[]", "2026-12-25T09:00:00Z"),
            )
    rebuild_knowledge_fts(db)
    return pinned_pref_ids


def _check_source_consistency(pk_text: str | None, pk_hits: list) -> bool:
    if pk_text is None:
        return pk_hits == []
    lines = pk_text.splitlines()
    if len(lines) != len(pk_hits):
        return False
    return all(hit.title in line for hit, line in zip(pk_hits, lines))


def _run_redlines(manager: Manager, case_results: list[dict]) -> list[dict]:
    checks: list[dict] = []

    # 1. Zero resolved/archived/legacy=1/material leaks across all retrieval cases.
    leak_cases = [c["id"] for c in case_results if c["redlineLeak"]]
    checks.append({
        "id": "redline-no-inactive-legacy-material-leak",
        "passed": len(leak_cases) == 0,
        "detail": "OK" if not leak_cases else f"leaked in: {', '.join(leak_cases)}",
    })

    # 2. Explicit opt-out usePersonalKnowledge=False -> 0 retrieval, 0 injection.
    course = manager.course
    body_optout = Start(
        key=uuid.uuid4(),
        mode="simulated",
        workspace="practice-a",
        step="tools",
        question="缓存击穿和分布式锁怎么处理？",
        usePersonalKnowledge=False,
    )
    from backend.app.runs import Run

    run_optout = Run(body_optout, "eval-owner", course)
    ctx_empty = {
        "relation": None,
        "loaded_digest": None,
        "referenced_context": None,
        "node_context": None,
        "graph_context": None,
        "self_check_context": None,
        "current": None,
        "can_suggest": False,
        "question": body_optout.question,
    }
    from backend.app.tutor_settings import preferences

    selected = preferences(manager.history.db)
    payload_optout = manager._build_dispatch_payload(
        body_optout, course, course.steps["tools"], selected, run_optout, ctx_empty,
        checking=False, is_node_check=False, canonical_scope=run_optout.canonical_scope,
        session_epoch=0, step_index=3, model_id=None, provider_config=None,
        effective_style="guided", skill_version=None,
    )
    checks.append({
        "id": "redline-optout-zero-injection",
        "passed": run_optout.knowledge_hits is None and "personalKnowledgeContext" not in payload_optout,
        "detail": "OK" if run_optout.knowledge_hits is None else f"unexpected hits: {run_optout.knowledge_hits}",
    })

    # 3. Node self-check isolation (is_node_check=True skips personal knowledge even when usePersonalKnowledge=True).
    body_check = Start(
        key=uuid.uuid4(),
        mode="simulated",
        node={"packId": "zone-cache", "nodeId": "cache-breakdown"},
        coachAction="node_check_ask",
        usePersonalKnowledge=True,
    )
    run_check = Run(body_check, "eval-owner", course)
    payload_check = manager._build_dispatch_payload(
        body_check, course, None, selected, run_check, {**ctx_empty, "question": "出题"},
        checking=False, is_node_check=True, canonical_scope="node:zone-cache:cache-breakdown",
        session_epoch=0, step_index=None, model_id=None, provider_config=None,
        effective_style="guided", skill_version=None,
    )
    checks.append({
        "id": "redline-node-self-check-isolation",
        "passed": run_check.knowledge_hits is None and "personalKnowledgeContext" not in payload_check,
        "detail": "OK" if run_check.knowledge_hits is None else "self-check leaked personal knowledge",
    })

    # 4. Graph relation isolation (relation != None skips personal knowledge).
    from backend.app.knowledge import RelationRef

    body_rel = Start(
        key=uuid.uuid4(),
        mode="simulated",
        relation=RelationRef(graphVersion="1.0.0", id="cache-breakdown.requires.distributed-lock", graphId="zone-cache"),
        usePersonalKnowledge=True,
    )
    run_rel = Run(body_rel, "eval-owner", course)
    payload_rel = manager._build_dispatch_payload(
        body_rel, course, None, selected, run_rel, {**ctx_empty, "relation": body_rel.relation, "question": "解释关系"},
        checking=False, is_node_check=False, canonical_scope="graph:zone-cache",
        session_epoch=0, step_index=None, model_id=None, provider_config=None,
        effective_style="guided", skill_version=None,
    )
    checks.append({
        "id": "redline-relation-isolation",
        "passed": run_rel.knowledge_hits is None and "personalKnowledgeContext" not in payload_rel,
        "detail": "OK" if run_rel.knowledge_hits is None else "relation leaked personal knowledge",
    })

    # 5. Tight dynamic budget 1:1 source consistency (partial trim + extreme drop to 0).
    heavy_candidates = collect_personal_knowledge_candidates(
        manager, pack_id="zone-cache", seed_node_ids=["cache-breakdown"],
        query="缓存击穿 分布式锁 TTL 过期", max_hits=MAX_PERSONAL_KNOWLEDGE_HITS,
    )
    tight_ok = True
    for ref_chars in (5200, 5600, 5950):
        refs = [{"kind": "chapter", "id": "loop", "label": "章节：压测", "content": "正" * ref_chars, "truncated": False}]
        lesson = {"stepId": "tools", "title": "工具", "markdown": "文" * 1950, "truncated": False}
        _, _, _, _, _, _, _, _, pk_text, pk_hits, _ = apply_dynamic_context_budget(
            referenced_context=refs, code_context=None, test_summary=None,
            lesson_context=lesson, node_context=None, graph_context=None,
            personal_knowledge_candidates=heavy_candidates, project_context=None,
            max_chars=8000,
        )
        if not _check_source_consistency(pk_text, pk_hits):
            tight_ok = False
            break
    checks.append({
        "id": "redline-tight-budget-source-parity",
        "passed": tight_ok,
        "detail": "OK" if tight_ok else "source count mismatch under tight dynamic budget",
    })
    return checks


def evaluate_corpus(corpus: dict) -> dict:
    with tempfile.TemporaryDirectory(prefix="devlearn-rag-eval-") as tmpdir:
        manager = Manager(Path(tmpdir))
        try:
            pinned_pref_ids = _seed_corpus(manager, corpus)
            case_results: list[dict] = []

            recall_scores: list[float] = []
            mrr_scores: list[float] = []
            prereq_total = 0
            prereq_hits = 0
            irrel_total = 0
            irrel_fp = 0
            consistency_total = 0
            consistency_ok = 0

            for case in corpus["cases"]:
                candidates = collect_personal_knowledge_candidates(
                    manager,
                    pack_id=case.get("packId"),
                    seed_node_ids=case.get("seedNodeIds") or [],
                    query=case["query"],
                    max_hits=MAX_PERSONAL_KNOWLEDGE_HITS,
                )
                pk_text, pk_hits = fit_personal_knowledge(candidates)
                hit_keys = [_hit_key(h) for h in pk_hits]
                non_pref_keys = [k for k in hit_keys if k not in pinned_pref_ids]

                consistent = _check_source_consistency(pk_text, pk_hits)
                consistency_total += 1
                if consistent:
                    consistency_ok += 1

                # Forbidden IDs or forbidden content markers (resolved/archived/legacy=1/materials).
                forbidden_hit = [k for k in hit_keys if k in set(case.get("forbiddenIds") or [])]
                marker_hit = [m for m in FORBIDDEN_MARKERS if pk_text and m in pk_text]
                inactive_status = [h.id for h in pk_hits if h.kind == "card" and h.status != "active"]
                redline_leak = bool(forbidden_hit or marker_hit or inactive_status)

                expected = list(case.get("expectedIds") or [])
                recall = None
                rr = None
                if expected:
                    matched = [eid for eid in expected if eid in hit_keys]
                    recall = len(matched) / len(expected)
                    recall_scores.append(recall)

                    # Rank over domain hits (excluding always-pinned global preference cards unless targeted).
                    ranking_pool = hit_keys if any(eid in pinned_pref_ids for eid in expected) else non_pref_keys
                    first_rank = next((idx + 1 for idx, key in enumerate(ranking_pool) if key in expected), None)
                    rr = (1.0 / first_rank) if first_rank is not None else 0.0
                    mrr_scores.append(rr)

                prereq_expected = list(case.get("expectedPrereqMisconceptionIds") or [])
                if prereq_expected:
                    prereq_total += len(prereq_expected)
                    prereq_hits += sum(1 for eid in prereq_expected if eid in hit_keys)

                false_positive = False
                if case.get("expectIrrelevant"):
                    irrel_total += 1
                    false_positive = len(non_pref_keys) > 0
                    if false_positive:
                        irrel_fp += 1

                case_results.append({
                    "id": case["id"],
                    "category": case["category"],
                    "expectedIds": expected,
                    "actualIds": hit_keys,
                    "nonPrefActualIds": non_pref_keys,
                    "recallAt6": round(recall, 4) if recall is not None else None,
                    "rr": round(rr, 4) if rr is not None else None,
                    "falsePositive": false_positive if case.get("expectIrrelevant") else None,
                    "sourceConsistent": consistent,
                    "redlineLeak": redline_leak,
                    "leakDetail": {
                        "forbiddenHit": forbidden_hit,
                        "markerHit": marker_hit,
                        "inactiveStatus": inactive_status,
                    } if redline_leak else None,
                })

            redlines = _run_redlines(manager, case_results)
            redline_rate = sum(1 for r in redlines if r["passed"]) / len(redlines)
            source_consistency_rate = consistency_ok / consistency_total if consistency_total else 1.0
            metrics = {
                "deterministicRedlineRate": round(redline_rate, 4),
                "sourceConsistencyRate": round(source_consistency_rate, 4),
                "recallAt6": round(sum(recall_scores) / len(recall_scores), 4) if recall_scores else 1.0,
                "mrr": round(sum(mrr_scores) / len(mrr_scores), 4) if mrr_scores else 1.0,
                "prereqMisconceptionRecall": round(prereq_hits / prereq_total, 4) if prereq_total else 1.0,
                "irrelevantFalsePositiveRate": round(irrel_fp / irrel_total, 4) if irrel_total else 0.0,
            }
            gate_results: dict[str, dict] = {}
            all_passed = True
            for name, (op, threshold) in GATES.items():
                val = metrics[name]
                ok = (val == threshold) if op == "==" else (val >= threshold) if op == ">=" else (val <= threshold)
                gate_results[name] = {"value": val, "op": op, "threshold": threshold, "passed": ok}
                if not ok:
                    all_passed = False

            return {
                "evaluatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
                "mode": "offline",
                "corpusVersion": corpus.get("version", "1.0.0"),
                "counts": {
                    "zones": len(corpus["zones"]),
                    "cards": len(corpus["cards"]),
                    "notes": len(corpus["notes"]),
                    "cases": len(corpus["cases"]),
                    "retrievalCases": len(recall_scores),
                    "prereqMisconceptionTargets": prereq_total,
                    "irrelevantCases": irrel_total,
                },
                "metrics": metrics,
                "gates": gate_results,
                "allGatesPassed": all_passed,
                "redlines": redlines,
                "cases": case_results,
            }
        finally:
            manager.history.db.close()


def _resolve_json_out(raw_out: str) -> Path:
    target = (ROOT / raw_out).resolve() if not Path(raw_out).is_absolute() else Path(raw_out).resolve()
    try:
        target.relative_to(ROOT)
    except ValueError as exc:
        raise ValueError(f"--json-out 必须位于仓库目录内，已拒绝越界路径：{raw_out}") from exc
    return target


def _print_summary(report: dict) -> None:
    print("# DevLearn P42-A 个人知识库 RAG 离线量化评测\n")
    print("| 用例 ID | 类别 | Recall@6 | RR | 误注入 | 来源一致 | 红线 |")
    print("| --- | --- | ---: | ---: | --- | --- | --- |")
    for item in report["cases"]:
        rec = "-" if item["recallAt6"] is None else f"{item['recallAt6']:.2f}"
        rr = "-" if item["rr"] is None else f"{item['rr']:.2f}"
        fp = "-" if item["falsePositive"] is None else ("FP!" if item["falsePositive"] else "OK")
        cons = "OK" if item["sourceConsistent"] else "FAIL"
        red = "LEAK!" if item["redlineLeak"] else "OK"
        cells = (item["id"], item["category"], rec, rr, fp, cons, red)
        print("| " + " | ".join(" ".join(cell.splitlines()).replace("|", r"\|") for cell in cells) + " |")
    print("\n## 第一层确定性红线\n")
    for r in report["redlines"]:
        print(f"- **{'PASS' if r['passed'] else 'FAIL'}** {r['id']} · {r['detail']}")
    print("\n## 第二层门禁指标汇总\n")
    print("| 指标 | 实测值 | 门禁 | 结果 |")
    print("| --- | ---: | --- | --- |")
    for name, info in report["gates"].items():
        status = "PASS" if info["passed"] else "FAIL"
        print(f"| {name} | {info['value']:.4f} | {info['op']} {info['threshold']:.2f} | {status} |")
    verdict = "ALL GATES PASSED" if report["allGatesPassed"] else "GATES FAILED"
    print(f"\n**总判定　{verdict}**（100% 离线，零外网调用）")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run DevLearn offline RAG quantitative evaluation.")
    parser.add_argument("--corpus", default=str(CORPUS_PATH), help="Path to rag_corpus.json")
    parser.add_argument("--check-gates", action="store_true", help="Exit non-zero if any gate fails")
    parser.add_argument("--json-out", default=None, help="Write machine-readable JSON report inside repo")
    args = parser.parse_args(argv)

    corpus = json.loads(Path(args.corpus).read_text(encoding="utf-8"))
    report = evaluate_corpus(corpus)
    _print_summary(report)

    if args.json_out:
        try:
            out_path = _resolve_json_out(args.json_out)
        except ValueError as exc:
            print(f"[拒绝执行] {exc}", file=sys.stderr)
            return 2
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"\nJSON 指标报告已写入 `{out_path.relative_to(ROOT).as_posix()}`")

    if args.check_gates and not report["allGatesPassed"]:
        return 1
    return 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    raise SystemExit(main())
