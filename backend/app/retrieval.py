"""Hybrid graph + FTS5 personal knowledge retrieval, wiki synthesis helpers, and manual compaction."""
import hashlib
import re
import sqlite3
import uuid
from collections.abc import Iterable

from fastapi import HTTPException

from .author import parse_ai_gaps, parse_ai_json_response
from .context import (
    build_graph_context,
    build_node_context,
    js_len,
    trim_text_to_budget,
)
from .contracts import (
    KnowledgeHit,
    canonical_course_scope,
    canonical_graph_scope,
    canonical_node_scope,
)
from .knowledge import graph_for, knowledge_pack_for
from .knowledge_notes import resolve_node_study
from .memory import _load_catalog_titles, tokenize_for_fts
from .tutor_settings import SKILL, preferences, provider_config_for

MAX_PERSONAL_KNOWLEDGE_CHARS = 1800
MAX_PERSONAL_KNOWLEDGE_HITS = 6
MAX_WIKI_MARKDOWN_CHARS = 32_000
MAX_WIKI_MARKDOWN_BYTES = 32_768
MAX_WIKI_CARDS = 20
MAX_WIKI_NOTE_INPUT_CHARS = 6_000
PREREQ_EDGE_KINDS = frozenset({"requires", "uses", "implements", "extends"})
_CARD_KIND_LABELS = {"misconception": "误区", "insight": "心得", "qa": "问答", "preference": "约束"}
_WS_RE = re.compile(r"\s+")
_CARD_COLS = "c.id, c.pack_id, c.node_id, c.kind, c.title, c.content, c.status"
_ZH_PARTICLE_CHARS = frozenset("的了呢吧呀啊么啦哦嗯吗嘛哪啥咱")
_EN_STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could", "do", "for", "from",
    "has", "have", "he", "how", "i", "if", "in", "into", "is", "it", "its", "just", "me", "more",
    "my", "no", "not", "of", "on", "or", "she", "should", "so", "some", "than", "that", "the",
    "their", "then", "there", "they", "this", "to", "too", "up", "very", "was", "we", "were",
    "what", "when", "where", "which", "why", "will", "with", "would", "you", "your",
})
_ZH_STOP_BIGRAMS = frozenset({
    "什么", "怎么", "怎样", "为什", "有什", "可以", "一下", "一个", "这个", "那个", "这些", "那些",
    "自己", "我们", "你们", "他们", "请问", "帮我", "帮忙", "麻烦", "你好", "您好", "谢谢", "感谢",
    "今天", "昨天", "明天", "最近", "平时", "每天", "周末", "时候", "时间", "问题", "方法", "办法",
    "建议", "推荐", "感觉", "觉得", "好像", "应该", "需要", "想要", "希望", "知道", "了解", "学习",
    "入门", "简单", "容易", "比较", "合理", "安排", "节奏", "背景", "情况", "地方", "内容", "东西",
    "事情", "随便", "不要", "不会", "没有", "不是", "还是", "或者", "如果", "因为", "所以", "但是",
    "然后", "而且", "就是", "其实", "一般", "通常", "大概", "可能", "一定", "总是", "一直", "老是",
    "已经", "正在", "继续", "开始", "结束", "一点", "一些", "很多", "特别", "非常", "有点", "如何",
    "为何", "哪些", "哪里", "多少", "多久", "能否", "是否", "分别", "注意", "对应", "相关", "联系",
    "关系", "区别", "不同", "之间", "通过", "使用", "进行", "处理", "实现", "解决", "排查", "看看",
    "聊聊", "说说", "讲讲", "理一", "理理", "对比",
})
_CHANNEL_BASE = {
    "direct_misconception": 3.4,
    "prereq_misconception": 2.7,
    "direct_wiki": 2.2,
    "prereq_wiki": 1.7,
    "direct_other": 1.1,
    "prereq_other": 0.9,
    "neighbor_card": 0.8,
    "fts_card": 0.2,
    "fts_wiki": 0.15,
}
_CHANNEL_RANK = {name: idx for idx, name in enumerate(_CHANNEL_BASE)}


def _is_informative_token(tok: str) -> bool:
    if not tok:
        return False
    if tok[0].isascii():
        return len(tok) >= 2 and tok not in _EN_STOPWORDS
    if len(tok) < 2 or tok in _ZH_STOP_BIGRAMS:
        return False
    return not any(ch in _ZH_PARTICLE_CHARS for ch in tok)


def _extract_informative_tokens(text: str) -> list[str]:
    raw = tokenize_for_fts((text or "").replace("\0", "")[:2000]).split()
    return list(dict.fromkeys(tok for tok in raw if _is_informative_token(tok)))


def _build_rag_fts_query(query: str, max_tokens: int = 48) -> str:
    tokens = _extract_informative_tokens(query)
    if not tokens:
        return ""
    # Prioritize ASCII technical terms (e.g. fastapi, sqlite, tool_call_id) before CJK bigrams so long noisy queries never drop them.
    ascii_toks = [t for t in tokens if t[0].isascii()]
    cjk_toks = [t for t in tokens if not t[0].isascii()]
    chosen = (ascii_toks + cjk_toks)[:max_tokens]
    return " OR ".join(f'"{tok}"' for tok in chosen)


def _passes_fts_only_gate(query_tokens: set[str], title_tokens: set[str], body_tokens: set[str]) -> bool:
    if not query_tokens:
        return False
    all_hits = query_tokens & (title_tokens | body_tokens)
    if len(all_hits) >= 2:
        return True
    title_hits = query_tokens & title_tokens
    if not title_hits:
        return False
    has_tech = any(t[0].isascii() and len(t) >= 3 for t in title_hits)
    return has_tech or len(query_tokens) <= 4


def _score_domain_candidate(
    *, channel: str, card_kind: str | None, title: str, body: str,
    query_tokens: set[str], bm25_norm: float,
) -> float:
    base = _CHANNEL_BASE[channel] + (0.35 if channel == "fts_card" and card_kind == "misconception" else 0.0)
    if not query_tokens:
        return base
    title_toks = set(_extract_informative_tokens(title))
    body_toks = set(_extract_informative_tokens(body))
    title_hits = len(query_tokens & title_toks)
    body_hits = len((query_tokens & body_toks) - title_toks)
    tech_hits = sum(1 for t in (query_tokens & (title_toks | body_toks)) if t[0].isascii() and len(t) >= 3)
    overlap = min(2.4, 0.70 * title_hits + 0.35 * body_hits) + min(1.2, 0.45 * tech_hits)
    return base + overlap + 1.1 * bm25_norm


def _collapse(text: str, limit: int) -> str:
    cleaned = _WS_RE.sub(" ", text).strip()
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: max(0, limit)] if limit <= 1 else cleaned[: limit - 1].rstrip() + "…"


def trace_graph_1hop(
    manager, pack_id: str | None, seed_node_ids: Iterable[str]
) -> tuple[list[str], list[str], list[str]]:
    """Return deduplicated (direct, prereqs, neighbors) node IDs within 1 hop of seed nodes."""
    direct = list(dict.fromkeys(raw.strip() for raw in seed_node_ids if isinstance(raw, str) and raw.strip()))
    if not pack_id or not direct:
        return direct, [], []
    try:
        gview = graph_for(manager, pack_id)
    except HTTPException:
        return direct, [], []
    valid_ids, seen_direct = {node.id for node in gview.nodes}, set(direct)
    prereqs: list[str] = []
    seen_prereqs: set[str] = set()
    for edge in gview.edges:
        if (
            edge.source in seen_direct and edge.kind in PREREQ_EDGE_KINDS
            and edge.target in valid_ids and edge.target not in seen_direct and edge.target not in seen_prereqs
        ):
            seen_prereqs.add(edge.target)
            prereqs.append(edge.target)
    neighbors: list[str] = []
    seen_neighbors: set[str] = set()
    for edge in gview.edges:
        cand = edge.target if edge.source in seen_direct else (edge.source if edge.target in seen_direct else None)
        if cand and cand in valid_ids and cand not in seen_direct and cand not in seen_prereqs and cand not in seen_neighbors:
            seen_neighbors.add(cand)
            neighbors.append(cand)
    return direct, prereqs, neighbors


def _collect_fts_candidates(db: sqlite3.Connection, query: str) -> list[tuple[float, str, tuple]]:
    fts_query = _build_rag_fts_query(query)
    if not fts_query:
        return []
    cards = db.execute(
        f"SELECT {_CARD_COLS}, bm25(knowledge_fts, 0, 0, 0, 0, 3.0, 1.0) AS score "
        "FROM knowledge_fts JOIN memory_cards c ON knowledge_fts.doc_key = 'card:' || c.id "
        "WHERE knowledge_fts.kind = 'card' AND c.status = 'active' AND c.kind != 'preference' "
        "AND knowledge_fts MATCH ? ORDER BY score ASC, c.updated_at DESC, c.id DESC LIMIT 16",
        (fts_query,),
    ).fetchall()
    notes = db.execute(
        "SELECT n.pack_id, n.node_id, n.markdown, bm25(knowledge_fts, 0, 0, 0, 0, 3.0, 1.0) AS score "
        "FROM knowledge_fts JOIN knowledge_notes n "
        "ON knowledge_fts.doc_key = 'note:' || n.pack_id || ':' || n.node_id "
        "WHERE knowledge_fts.kind = 'note' AND n.legacy = 0 AND trim(n.markdown) != '' AND knowledge_fts MATCH ? "
        "ORDER BY score ASC, n.updated_at DESC LIMIT 10",
        (fts_query,),
    ).fetchall()
    merged: list[tuple[float, str, tuple]] = [(float(r[7]), "card", r[:7]) for r in cards]
    merged.extend((float(r[3]), "note", r[:3]) for r in notes)
    merged.sort(key=lambda item: item[0])
    return merged


def fit_personal_knowledge(
    candidates: list[tuple[KnowledgeHit, str]], max_chars: int = MAX_PERSONAL_KNOWLEDGE_CHARS,
) -> tuple[str | None, list[KnowledgeHit]]:
    if not candidates or max_chars <= 0:
        return None, []
    lines: list[str] = []
    kept: list[KnowledgeHit] = []
    used, total = 0, len(candidates)
    for idx, (hit, raw_body) in enumerate(candidates):
        tag = f"卡片·{_CARD_KIND_LABELS.get(hit.cardKind or '', '记忆')}" if hit.kind == "card" else "个人Wiki"
        header = f"[{tag}｜{hit.matchReason}] {hit.title}："
        header_len = js_len(header)
        sep_len = 1 if lines else 0
        avail = max_chars - used - sep_len - header_len
        if avail < 24:
            break
        fair_share = max(180, (max_chars - used) // max(1, total - idx) - header_len - 2)
        item_cap = min(avail, 440 if hit.kind == "wiki" else 340, max(fair_share, min(avail, 220)))
        body = _collapse(raw_body, item_cap)
        if not body:
            continue
        entry = header + body
        while used + sep_len + js_len(entry) > max_chars and len(body) > 24:
            excess = used + sep_len + js_len(entry) - max_chars
            body = _collapse(raw_body, max(24, len(body) - max(1, excess)))
            entry = header + body
        if used + sep_len + js_len(entry) > max_chars:
            break
        lines.append(entry)
        kept.append(hit)
        used += sep_len + js_len(entry)
    return ("\n".join(lines), kept) if lines else (None, [])


def _make_card_hit(row: tuple, match_reason: str) -> KnowledgeHit:
    cid, c_pack, c_node, c_kind, title, content, status = row
    return KnowledgeHit(
        kind="card", id=cid, packId=c_pack, nodeId=c_node, title=title,
        cardKind=c_kind, status=status, matchReason=match_reason, excerpt=_collapse(content, 160),
    )


def _make_wiki_hit(w_pack: str, w_node: str, markdown: str, title: str, match_reason: str) -> KnowledgeHit:
    return KnowledgeHit(
        kind="wiki", id=f"{w_pack}:{w_node}", packId=w_pack, nodeId=w_node,
        title=title, matchReason=match_reason, excerpt=_collapse(markdown, 160),
    )


def _upsert_pool_entry(
    pool: dict[str, dict], pinned_keys: set[str], seq_ref: list[int],
    *, key: str, hit: KnowledgeHit, body: str, channel: str, bm25_norm: float = 0.0,
) -> None:
    if key in pinned_keys or not body.strip():
        return
    existing = pool.get(key)
    if existing is not None:
        existing["bm25"] = max(existing["bm25"], bm25_norm)
        if _CHANNEL_RANK[channel] < _CHANNEL_RANK[existing["channel"]]:
            existing["channel"], existing["hit"] = channel, hit
        return
    seq_ref[0] += 1
    pool[key] = {"hit": hit, "body": body, "channel": channel, "bm25": bm25_norm, "seq": seq_ref[0]}


def _collect_pinned_preferences(db: sqlite3.Connection, max_hits: int) -> tuple[list[tuple[KnowledgeHit, str]], set[str]]:
    pinned: list[tuple[KnowledgeHit, str]] = []
    pinned_keys: set[str] = set()
    for row in db.execute(
        f"SELECT {_CARD_COLS} FROM memory_cards c "
        "WHERE c.kind='preference' AND c.status='active' ORDER BY c.updated_at DESC, c.id DESC LIMIT 2"
    ):
        if not row[5].strip() or len(pinned) >= max_hits:
            continue
        pinned_keys.add(f"card:{row[0]}")
        pinned.append((_make_card_hit(row, "学习约束"), row[5]))
    return pinned, pinned_keys


def _collect_graph_pool(
    db: sqlite3.Connection, pack_id: str | None, direct: list[str], prereqs: list[str],
    neighbors: list[str], node_titles: dict[tuple[str, str], str], pinned_keys: set[str],
) -> tuple[dict[str, dict], list[int]]:
    pool: dict[str, dict] = {}
    seq_ref = [0]
    if not pack_id:
        return pool, seq_ref

    def add_group(
        node_ids: list[str], misc_ch: str, misc_reason: str, wiki_ch: str, wiki_reason: str,
        other_ch: str, other_reason: str,
    ) -> None:
        for nid in node_ids[:8]:
            for row in db.execute(
                f"SELECT {_CARD_COLS} FROM memory_cards c "
                "WHERE c.pack_id=? AND c.node_id=? AND c.status='active' AND c.kind='misconception' "
                "ORDER BY c.updated_at DESC, c.id DESC LIMIT 6",
                (pack_id, nid),
            ):
                _upsert_pool_entry(pool, pinned_keys, seq_ref, key=f"card:{row[0]}", hit=_make_card_hit(row, misc_reason), body=row[5], channel=misc_ch)
            note = db.execute(
                "SELECT markdown FROM knowledge_notes WHERE pack_id=? AND node_id=? AND legacy=0 AND trim(markdown)!=''",
                (pack_id, nid),
            ).fetchone()
            if note and note[0].strip():
                title = node_titles.get((pack_id, nid), nid)
                _upsert_pool_entry(pool, pinned_keys, seq_ref, key=f"wiki:{pack_id}:{nid}", hit=_make_wiki_hit(pack_id, nid, note[0], title, wiki_reason), body=note[0], channel=wiki_ch)
            for row in db.execute(
                f"SELECT {_CARD_COLS} FROM memory_cards c "
                "WHERE c.pack_id=? AND c.node_id=? AND c.status='active' "
                "AND c.kind NOT IN ('preference','misconception') ORDER BY c.updated_at DESC, c.id DESC LIMIT 6",
                (pack_id, nid),
            ):
                _upsert_pool_entry(pool, pinned_keys, seq_ref, key=f"card:{row[0]}", hit=_make_card_hit(row, other_reason), body=row[5], channel=other_ch)

    add_group(direct, "direct_misconception", "本节误区", "direct_wiki", "个人 Wiki", "direct_other", "关联记忆")
    add_group(prereqs, "prereq_misconception", "前置误区", "prereq_wiki", "前置 Wiki", "prereq_other", "前置记忆")
    for nid in neighbors[:8]:
        for row in db.execute(
            f"SELECT {_CARD_COLS} FROM memory_cards c "
            "WHERE c.pack_id=? AND c.node_id=? AND c.status='active' AND c.kind!='preference' "
            "ORDER BY c.updated_at DESC, c.id DESC LIMIT 3",
            (pack_id, nid),
        ):
            _upsert_pool_entry(pool, pinned_keys, seq_ref, key=f"card:{row[0]}", hit=_make_card_hit(row, "邻接图谱"), body=row[5], channel="neighbor_card")
    return pool, seq_ref


def collect_personal_knowledge_candidates(
    manager, *, pack_id: str | None, seed_node_ids: Iterable[str], query: str,
    max_hits: int = MAX_PERSONAL_KNOWLEDGE_HITS,
) -> list[tuple[KnowledgeHit, str]]:
    """Collect active memory cards & personal wikis across bounded channels, score & deduplicate to Top-K."""
    if max_hits <= 0:
        return []
    db = manager.history.db
    _, node_titles = _load_catalog_titles(db)
    direct, prereqs, neighbors = trace_graph_1hop(manager, pack_id, seed_node_ids)
    query_tokens = set(_extract_informative_tokens(query))

    pinned, pinned_keys = _collect_pinned_preferences(db, max_hits)
    domain_slots = max(0, max_hits - len(pinned))
    if domain_slots == 0:
        return pinned

    pool, seq_ref = _collect_graph_pool(db, pack_id, direct, prereqs, neighbors, node_titles, pinned_keys)

    if query_tokens:
        for raw_bm25, kind, row in _collect_fts_candidates(db, query):
            bm25_norm = min(1.0, max(0.0, -raw_bm25) / 10.0)
            if kind == "card":
                key, title, body = f"card:{row[0]}", row[4], row[5]
                if key in pool or _passes_fts_only_gate(
                    query_tokens, set(_extract_informative_tokens(title)), set(_extract_informative_tokens(body))
                ):
                    reason = "跨课记忆" if (pack_id and row[1] and row[1] != pack_id) else "相关记忆"
                    _upsert_pool_entry(pool, pinned_keys, seq_ref, key=key, hit=_make_card_hit(row, reason), body=body, channel="fts_card", bm25_norm=bm25_norm)
            else:
                key, title, body = f"wiki:{row[0]}:{row[1]}", node_titles.get((row[0], row[1]), row[1]), row[2]
                if key in pool or _passes_fts_only_gate(
                    query_tokens, set(_extract_informative_tokens(title)), set(_extract_informative_tokens(body))
                ):
                    _upsert_pool_entry(pool, pinned_keys, seq_ref, key=key, hit=_make_wiki_hit(row[0], row[1], body, title, "相关 Wiki"), body=body, channel="fts_wiki", bm25_norm=bm25_norm)

    scored = sorted(
        pool.items(),
        key=lambda item: (
            -_score_domain_candidate(
                channel=item[1]["channel"],
                card_kind=item[1]["hit"].cardKind,
                title=item[1]["hit"].title,
                body=item[1]["body"],
                query_tokens=query_tokens,
                bm25_norm=item[1]["bm25"],
            ),
            _CHANNEL_RANK[item[1]["channel"]],
            item[1]["seq"],
        ),
    )
    return pinned + [(entry["hit"], entry["body"]) for _, entry in scored[:domain_slots]]


def retrieve_personal_knowledge(
    manager, *, pack_id: str | None, seed_node_ids: Iterable[str], query: str,
    max_chars: int = MAX_PERSONAL_KNOWLEDGE_CHARS, max_hits: int = MAX_PERSONAL_KNOWLEDGE_HITS,
) -> tuple[str | None, list[KnowledgeHit]]:
    """Retrieve active memory cards and personal wiki notes via 4-way graph + FTS5 ranking."""
    candidates = collect_personal_knowledge_candidates(
        manager, pack_id=pack_id, seed_node_ids=seed_node_ids, query=query, max_hits=max_hits,
    )
    return fit_personal_knowledge(candidates, max_chars=max_chars)


def build_personal_wiki_input(manager, pack_id: str, node_id: str) -> tuple[dict, int, str]:
    node_view, _ = resolve_node_study(manager, pack_id, node_id)
    existing_note = node_view.personal.markdown.strip()
    cards = manager.history.db.execute(
        "SELECT kind, status, title, content FROM memory_cards WHERE pack_id=? AND node_id=? AND status!='archived' "
        "ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, updated_at DESC, id DESC LIMIT ?",
        (pack_id, node_id, MAX_WIKI_CARDS),
    ).fetchall()
    if not existing_note and not cards:
        raise HTTPException(422, "当前知识点尚无个人笔记或关联记忆卡片，请先记录笔记或卡片后再整理。")
    _, prereqs, _ = trace_graph_1hop(manager, pack_id, [node_id])
    try:
        titles = {n.id: n.title for n in graph_for(manager, pack_id).nodes}
    except HTTPException:
        titles = {}
    payload = {
        "kind": "personal_wiki",
        "packTitle": node_view.packTitle,
        "nodeTitle": node_view.title,
        "nodeSummary": node_view.summary,
        "prereqTitles": [titles.get(nid, nid) for nid in prereqs[:8]],
        "existingNote": trim_text_to_budget(existing_note, MAX_WIKI_NOTE_INPUT_CHARS),
        "cards": [{"kind": k, "status": s, "title": t, "content": c} for k, s, t, c in cards],
    }
    return payload, (1 if existing_note else 0) + len(cards), node_view.personal.revision


def checked_personal_wiki(text: str, *, source_count: int, current_revision: str) -> dict:
    parsed, kind, summary = parse_ai_json_response(
        text, allowed_keys={"kind", "markdown", "summary", "gaps"},
        invalid_kind_message="无效的个人 Wiki 整理结果类型",
        valid_kinds=("wiki", "insufficient"), message_key="summary",
    )
    gaps = parse_ai_gaps(parsed)
    base = {"summary": summary, "gaps": gaps, "sourceCount": source_count, "currentRevision": current_revision}
    if kind == "insufficient":
        return {"kind": "insufficient", "markdown": "", **base}
    raw_md = parsed.get("markdown")
    if not isinstance(raw_md, str) or "\0" in raw_md:
        raise ValueError("缺少有效个人 Wiki 正文")
    markdown = raw_md.replace("\r\n", "\n").strip()
    if not markdown or len(markdown) > MAX_WIKI_MARKDOWN_CHARS or len(markdown.encode("utf-8")) > MAX_WIKI_MARKDOWN_BYTES:
        raise ValueError("个人 Wiki 正文为空或超过容量上限")
    return {"kind": "wiki", "markdown": markdown, **base}


async def compact_session(manager, body, owner: str) -> dict:
    from .runs import Run, Start

    if body.node is not None and body.graph is not None:
        raise HTTPException(422, "不能同时指定知识点与知识图谱会话")
    async with manager.lock:
        node_brief, graph_brief = None, None
        if body.node is not None:
            course = manager.course
            node_view, _ = resolve_node_study(manager, body.node.packId, body.node.nodeId)
            node_brief, _ = build_node_context(node_view, markdown=node_view.markdown)
            canonical_scope = canonical_node_scope(node_brief["packId"], node_brief["nodeId"])
            step_title = node_brief["title"]
        elif body.graph is not None:
            course = manager.course
            knowledge_pack_for(manager, body.graph.packId)
            graph_brief, _ = build_graph_context(manager, body.graph)
            canonical_scope, step_title = canonical_graph_scope(graph_brief["packId"]), graph_brief.get("nodeTitle")
        else:
            manager.workspaces.require(body.workspace)
            course = manager.packs.course(body.project)
            if not course.built_in and not body.workspace.startswith("practice-"):
                raise HTTPException(422, "导入课程仅使用演示工作区")
            if body.packVersion is not None and body.packVersion != course.manifest.version:
                raise HTTPException(409, "课程版本已更新，请重新加载课程")
            if body.step not in course.steps:
                raise HTTPException(422, "课程步骤不存在")
            canonical_scope = canonical_course_scope(course.manifest.id, course.manifest.version, body.workspace)
            step_title = course.steps[body.step].title
        if manager.active:
            raise HTTPException(409, "当前已有执行中的任务，请等待完成或取消后再整理")
        session_epoch, selected = manager.history.session_epoch(canonical_scope), preferences(manager.history.db)
        is_course = body.node is None and body.graph is None
        synth_body = Start(
            key=uuid.uuid4(), mode=body.mode, workspace=body.workspace,
            step=body.step if is_course else "tools",
            packVersion=course.manifest.version if is_course else None,
            project=body.project if is_course else None,
            node=body.node, graph=body.graph, teachingStyle=body.teachingStyle, usePersonalKnowledge=False,
        )
        if body.mode == "real":
            await manager.ensure_worker()
        manager.prune_finished()
        run = Run(
            synth_body, owner, course, None, node_brief, graph_brief,
            canonical_scope=canonical_scope, session_epoch=session_epoch, question_text=None, step_title=step_title,
        )
        run.compact_only = True
        signature = hashlib.sha256(f"compact:{run.id}".encode()).hexdigest()
        if body.mode == "simulated":
            try:
                manager.history.create(run, signature)
            except sqlite3.Error as exc:
                raise HTTPException(503, "无法保存整理任务，请检查应用数据目录") from exc
            manager.runs[run.id] = run
            run.record("started", {})
            run.record("compaction", {"stage": "start", "compacted": False, "reason": "manual"})
            run.record("compaction", {"stage": "end", "compacted": False, "reason": "offline_mode"})
            run.record("delta", {"text": "当前为离线演示模式，无法调用模型整理会话上下文。请在「导师设置」配置并切换至真实模型后再试。"})
            run.record("completed", {})
            try:
                manager.history.finish(run)
            except sqlite3.Error:
                pass
            return run.view()

        guided = body.teachingStyle == "guided" if body.teachingStyle is not None else selected.skillEnabled
        skill_version = SKILL["version"] if (selected.skillEnabled and guided) else None
        model_id, provider_config = selected.modelId, provider_config_for(selected)
        run.execution = {
            "provider": selected.provider, "requestedModel": model_id, "model": None, "skillVersion": skill_version,
        }
        run.pricing = (selected.inputPricePer1M, selected.outputPricePer1M, selected.priceCurrency)
        try:
            manager.history.create(run, signature)
        except sqlite3.Error as exc:
            raise HTTPException(503, "无法保存整理任务，请检查应用数据目录") from exc
        manager.runs[run.id], manager.active = run, run.id
        await manager.dispatch_worker(
            run, mode="real", context=run.context, question="", exercise=False, compactOnly=True,
            sessionScope=canonical_scope, sessionEpoch=session_epoch, modelId=model_id, providerConfig=provider_config,
            **({"skillVersion": skill_version} if skill_version else {}),
        )
        return run.view()
