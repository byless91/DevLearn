"""Standard-library FTS5 and graph queries shared by the tutor and the read-only MCP process."""
import re
import sqlite3
from collections.abc import Iterable

PREREQ_EDGE_KINDS = frozenset({"requires", "uses", "implements", "extends"})
CARD_COLS = "c.id, c.pack_id, c.node_id, c.kind, c.title, c.content, c.status"
_FTS_PART_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+|[a-z0-9_]+")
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


def tokenize_for_fts(text: str) -> str:
    tokens: list[str] = []
    for match in _FTS_PART_RE.finditer((text or "").lower()):
        part = match.group(0)
        tokens.extend([part] if part[0].isascii() or len(part) == 1 else (part[i : i + 2] for i in range(len(part) - 1)))
    return " ".join(tokens)


def build_fts_query(raw_query: str, max_tokens: int = 24) -> str:
    tokens = list(dict.fromkeys(tokenize_for_fts((raw_query or "").replace("\0", "")[:1000]).split()))[:max_tokens]
    return " OR ".join(f'"{tok}"' for tok in tokens)


def _is_informative_token(tok: str) -> bool:
    if not tok:
        return False
    if tok[0].isascii():
        return len(tok) >= 2 and tok not in _EN_STOPWORDS
    if len(tok) < 2 or tok in _ZH_STOP_BIGRAMS:
        return False
    return not any(ch in _ZH_PARTICLE_CHARS for ch in tok)


def informative_tokens(text: str) -> list[str]:
    raw = tokenize_for_fts((text or "").replace("\0", "")[:2000]).split()
    return list(dict.fromkeys(tok for tok in raw if _is_informative_token(tok)))


def build_rag_fts_query(query: str, max_tokens: int = 48) -> str:
    tokens = informative_tokens(query)
    if not tokens:
        return ""
    # Prioritize ASCII technical terms (e.g. fastapi, sqlite, tool_call_id) before CJK bigrams so long noisy queries never drop them.
    ascii_toks = [t for t in tokens if t[0].isascii()]
    cjk_toks = [t for t in tokens if not t[0].isascii()]
    chosen = (ascii_toks + cjk_toks)[:max_tokens]
    return " OR ".join(f'"{tok}"' for tok in chosen)


def graph_1hop(
    edges: Iterable[tuple[str, str, str]], seeds: set[str], valid_ids: set[str],
) -> tuple[list[str], list[str]]:
    """Return prerequisites first, keeping graph order and excluding them from other neighbors."""
    prereqs: dict[str, None] = {}
    neighbors: dict[str, None] = {}
    for source, target, kind in edges:
        other = target if source in seeds else source if target in seeds else None
        if other not in valid_ids or other in seeds:
            continue
        if source in seeds and kind in PREREQ_EDGE_KINDS:
            prereqs[other] = None
        else:
            neighbors[other] = None
    return list(prereqs), [node for node in neighbors if node not in prereqs]


def collect_fts_candidates(
    db: sqlite3.Connection, fts_query: str, *, zones: tuple[str, ...] | None = None,
    include_preferences: bool = False, card_limit: int = 16, note_limit: int = 10,
) -> list[tuple[float, str, tuple]]:
    if not fts_query:
        return []

    # Restrict the underlying rows before ranking. The derived index can be stale.
    def scope(alias: str) -> str:
        if zones is None:
            return ""
        return f" AND {alias}.pack_id IN (" + ",".join("?" for _ in zones) + ")"

    args = (fts_query, *(zones or ()))
    preferences = "" if include_preferences else " AND c.kind != 'preference'"
    cards = db.execute(
        f"SELECT {CARD_COLS}, bm25(knowledge_fts, 0, 0, 0, 0, 3.0, 1.0) AS score "
        "FROM knowledge_fts JOIN memory_cards c ON knowledge_fts.doc_key = 'card:' || c.id "
        "WHERE knowledge_fts.kind = 'card' AND c.status = 'active' "
        f"AND knowledge_fts MATCH ?{preferences}{scope('c')} "
        "ORDER BY score ASC, c.updated_at DESC, c.id DESC LIMIT ?",
        (*args, card_limit),
    ).fetchall()
    notes = db.execute(
        "SELECT n.pack_id, n.node_id, n.markdown, bm25(knowledge_fts, 0, 0, 0, 0, 3.0, 1.0) AS score "
        "FROM knowledge_fts JOIN knowledge_notes n "
        "ON knowledge_fts.doc_key = 'note:' || n.pack_id || ':' || n.node_id "
        "WHERE knowledge_fts.kind = 'note' AND n.legacy = 0 AND trim(n.markdown) != '' AND knowledge_fts MATCH ? "
        f"{scope('n')} ORDER BY score ASC, n.updated_at DESC LIMIT ?",
        (*args, note_limit),
    ).fetchall()
    merged: list[tuple[float, str, tuple]] = [(float(r[7]), "card", r[:7]) for r in cards]
    merged.extend((float(r[3]), "note", r[:3]) for r in notes)
    merged.sort(key=lambda item: item[0])
    return merged
