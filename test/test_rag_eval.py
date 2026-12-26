"""Offline unit & gate tests for P42-A upgraded RAG retrieval and run_rag_eval.py."""

from __future__ import annotations

import json
import subprocess
import sys
import uuid
from pathlib import Path

from fastapi.testclient import TestClient
from test_security import BASE
from test_workspaces import pair

from backend.app.main import app
from backend.app.retrieval import (
    collect_personal_knowledge_candidates,
    fit_personal_knowledge,
)
from backend.app.runs import Manager

ROOT = Path(__file__).resolve().parents[1]


def test_p42a_high_density_insights_do_not_crowd_out_prereq_misconception_or_cross_zone_fts(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        z = client.post("/api/zones", json={"title": "高密度竞争区", "summary": "验证多通道竞争打分"}).json()
        z_id = z["packId"]
        assert client.put(
            f"/api/zones/{z_id}",
            json={
                "revision": z["revision"],
                "title": "高密度竞争区",
                "summary": "验证多通道竞争打分",
                "sources": {},
                "nodes": [
                    {"id": "cur", "title": "缓存击穿", "type": "concept", "summary": "热点 Key 过期", "evidence": []},
                    {"id": "pre", "title": "分布式锁", "type": "pattern", "summary": "互斥重建锁", "evidence": []},
                ],
                "edges": [
                    {
                        "id": "cur.requires.pre",
                        "source": "cur",
                        "target": "pre",
                        "kind": "requires",
                        "reason": "击穿需要分布式锁互斥保护",
                        "evidence": [],
                    }
                ],
            },
        ).status_code == 200

        # 2 active preferences + 5 generic current-node insights (would saturate naive sequential Top-6).
        for idx in range(1, 3):
            assert client.post("/api/memory/cards", json={
                "kind": "preference",
                "title": f"全局约束{idx}",
                "content": f"约束正文{idx}：先给最小反例。",
            }).status_code == 200
        for idx in range(1, 6):
            assert client.post("/api/memory/cards", json={
                "kind": "insight",
                "packId": z_id,
                "nodeId": "cur",
                "title": f"日常日志心得{idx}",
                "content": f"平时开发调试记录第{idx}条，和看板命名与终端颜色有关。",
            }).status_code == 200

        # 1-hop prereq misconception + strongly relevant cross-zone FTS5 card.
        prereq_card = client.post("/api/memory/cards", json={
            "kind": "misconception",
            "packId": z_id,
            "nodeId": "pre",
            "title": "分布式锁异常漏释放死锁",
            "content": "重建抛异常时忘了在 finally 里用 Lua token 原子释放分布式锁导致死锁。",
        }).json()
        cross_card = client.post("/api/memory/cards", json={
            "kind": "misconception",
            "packId": "agent-development",
            "nodeId": "tools",
            "title": "SQLite BEGIN IMMEDIATE 嵌套事务错",
            "content": "外层 with db 事务里重复 BEGIN IMMEDIATE 会触发嵌套事务异常。",
        }).json()

    manager = Manager(profile)
    try:
        cands = collect_personal_knowledge_candidates(
            manager,
            pack_id=z_id,
            seed_node_ids=["cur"],
            query="缓存击穿重建用分布式锁死锁，另外 SQLite BEGIN IMMEDIATE 嵌套事务报错怎么查？",
        )
        pk_text, pk_hits = fit_personal_knowledge(cands)
        assert pk_text is not None
        hit_ids = [h.id for h in pk_hits]
        assert len(pk_hits) == 6
        assert prereq_card["id"] in hit_ids
        assert cross_card["id"] in hit_ids
        # Both pinned preferences remain preserved.
        assert sum(1 for h in pk_hits if h.matchReason == "学习约束") == 2
    finally:
        manager.history.db.close()


def test_p42a_irrelevant_chitchat_blocks_fts5_false_positives(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.post("/api/memory/cards", json={
            "kind": "preference",
            "title": "极简要点",
            "content": "回答尽量简洁。",
        }).status_code == 200
        for idx, (title, content) in enumerate((
            ("排查方法建议", "遇到问题时先想一下有什么简单的方法可以验证，不要着急。"),
            ("学习节奏复盘", "每天学习结束可以随便回顾一下今天的内容，保持好感觉。"),
            ("对话历史与阅读建议", "入门时先了解整体结构和背景再深入，推荐按模块阅读历史消息。"),
        ), start=1):
            assert client.post("/api/memory/cards", json={
                "kind": "insight",
                "packId": "agent-development",
                "nodeId": "messages",
                "title": f"{title}{idx}",
                "content": content,
            }).status_code == 200

    manager = Manager(profile)
    try:
        for chitchat in (
            "你好，今天天气怎么样，可以随便聊一下吗？",
            "请问番茄炒蛋怎么炒才不会太酸，有什么简单的方法？",
            "想了解一下明朝海运的历史背景，有什么入门书单推荐吗？",
        ):
            cands = collect_personal_knowledge_candidates(
                manager, pack_id=None, seed_node_ids=[], query=chitchat,
            )
            _, hits = fit_personal_knowledge(cands)
            non_pref = [h for h in hits if h.cardKind != "preference"]
            assert non_pref == [], f"Unexpected false positive for {chitchat!r}: {non_pref}"
    finally:
        manager.history.db.close()


def test_p42a_run_rag_eval_cli_passes_all_gates_and_guards_json_out(monkeypatch):
    monkeypatch.setenv("PYTHONIOENCODING", "cp1252")
    out_rel = f"test-results/_unit-rag-eval-{uuid.uuid4().hex}.json"
    out_abs = ROOT / out_rel
    try:
        proc = subprocess.run(
            [
                sys.executable,
                str(ROOT / "test" / "eval" / "run_rag_eval.py"),
                "--check-gates",
                "--json-out",
                out_rel,
            ],
            cwd=str(ROOT),
            capture_output=True,
            encoding="utf-8",
            check=False,
        )
        assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        assert proc.stdout.startswith("# DevLearn P42-A 个人知识库 RAG 离线量化评测\n")
        assert "| 用例 ID | 类别 | Recall@6 | RR | 误注入 | 来源一致 | 红线 |\n| --- |" in proc.stdout
        assert "## 第一层确定性红线\n\n- **PASS**" in proc.stdout
        assert "## 第二层门禁指标汇总\n\n| 指标 | 实测值 | 门禁 | 结果 |\n| --- |" in proc.stdout
        assert "ALL GATES PASSED" in proc.stdout

        report = json.loads(out_abs.read_text(encoding="utf-8"))
        assert report["allGatesPassed"] is True
        assert all(f"| {name} |" in proc.stdout for name in report["gates"])
        m = report["metrics"]
        assert m["deterministicRedlineRate"] == 1.0
        assert m["sourceConsistencyRate"] == 1.0
        assert m["recallAt6"] >= 0.90
        assert m["mrr"] >= 0.80
        assert m["prereqMisconceptionRecall"] >= 0.90
        assert m["irrelevantFalsePositiveRate"] <= 0.10

        # Path traversal outside repo root MUST be rejected with exit code 2.
        bad = subprocess.run(
            [sys.executable, str(ROOT / "test" / "eval" / "run_rag_eval.py"), "--json-out", "../outside-rag.json"],
            cwd=str(ROOT),
            capture_output=True,
            encoding="utf-8",
            check=False,
        )
        assert bad.returncode == 2
        assert "拒绝执行" in bad.stderr
    finally:
        if out_abs.exists():
            out_abs.unlink()
