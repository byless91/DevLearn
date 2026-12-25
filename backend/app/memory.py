"""Personal memory cards, zero-trigger Chinese/English FTS5 index, and lifecycle hooks."""
from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterable
from contextlib import nullcontext
from datetime import datetime, timezone
from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .contracts import State
from .course import ContentId, StepId
from .knowledge import BUILTIN_GRAPHS, NodeId

router = APIRouter(prefix="/api/memory")

MemoryKind = Literal["misconception", "insight", "qa", "preference"]
MemoryStatus = Literal["active", "resolved", "archived"]
MemorySource = Literal["manual", "self_test_review", "tutor_selection", "tutor_reply", "compaction"]

FTS_COLUMNS = ("doc_key", "kind", "pack_id", "node_id", "title_tokens", "body_tokens")
_FTS_DDL = (
    "CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5("
    "doc_key UNINDEXED, kind UNINDEXED, pack_id UNINDEXED, node_id UNINDEXED, title_tokens, body_tokens)"
)
_FTS_PART_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+|[a-z0-9_]+")
_CARD_SELECT = (
    "c.id, c.pack_id, c.node_id, c.course_id, c.step_id, c.kind, c.title, "
    "c.content, c.status, c.source, c.created_at, c.updated_at"
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _excerpt(text: str, limit: int = 160) -> str:
    compact = " ".join((text or "").split())
    return compact if len(compact) <= limit else compact[: max(0, limit - 1)].rstrip() + "…"


def _opt_str(value: str | None) -> str | None:
    return (value or "").replace("\0", "").strip() or None


def tokenize_for_fts(text: str) -> str:
    tokens: list[str] = []
    for match in _FTS_PART_RE.finditer((text or "").lower()):
        part = match.group(0)
        tokens.extend([part] if part[0].isascii() or len(part) == 1 else (part[i : i + 2] for i in range(len(part) - 1)))
    return " ".join(tokens)


def build_fts_query(raw_query: str, max_tokens: int = 24) -> str:
    tokens = list(dict.fromkeys(tokenize_for_fts((raw_query or "").replace("\0", "")[:1000]).split()))[:max_tokens]
    return " OR ".join(f'"{tok}"' for tok in tokens)


def _load_catalog_titles(db: sqlite3.Connection) -> tuple[dict[str, str], dict[tuple[str, str], str]]:
    pack_titles: dict[str, str] = {}
    node_titles: dict[tuple[str, str], str] = {}
    sources: list[tuple[str, Any]] = list(BUILTIN_GRAPHS.items())
    sources.extend(db.execute("SELECT id, document FROM custom_zones").fetchall())
    sources.extend(db.execute("SELECT id, snapshot FROM installed_packs WHERE kind='knowledge'").fetchall())
    for pack_id, payload in sources:
        try:
            raw = payload if isinstance(payload, str) else payload.read_text(encoding="utf-8")
            doc = json.loads(raw)
            if isinstance(doc, dict) and "knowledge.json" in doc:
                doc = json.loads(doc["knowledge.json"])
            if not isinstance(doc, dict):
                continue
            pack_titles[pack_id] = str(doc.get("title") or pack_id)
            for node in doc.get("nodes", []):
                if isinstance(nid := node.get("id"), str) and nid:
                    node_titles[(pack_id, nid)] = str(node.get("title") or nid)
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return pack_titles, node_titles


def delete_fts_doc(db: sqlite3.Connection, doc_key: str) -> None:
    db.execute("DELETE FROM knowledge_fts WHERE doc_key = ?", (doc_key,))


def upsert_fts_doc(
    db: sqlite3.Connection, doc_key: str, kind: Literal["card", "note", "material"],
    pack_id: str | None, node_id: str | None, title: str, body: str,
) -> None:
    delete_fts_doc(db, doc_key)
    title_tokens, body_tokens = tokenize_for_fts(title), tokenize_for_fts(body)
    if title_tokens or body_tokens:
        db.execute(
            "INSERT INTO knowledge_fts(doc_key, kind, pack_id, node_id, title_tokens, body_tokens) VALUES(?,?,?,?,?,?)",
            (doc_key, kind, pack_id or "", node_id or "", title_tokens, body_tokens),
        )


def sync_node_doc_fts(
    db: sqlite3.Connection, kind: Literal["note", "material"], pack_id: str, node_id: str, title: str, markdown: str
) -> None:
    doc_key = f"{kind}:{pack_id}:{node_id}"
    if (markdown or "").strip():
        upsert_fts_doc(db, doc_key, kind, pack_id, node_id, title or node_id, markdown)
    else:
        delete_fts_doc(db, doc_key)


def rebuild_knowledge_fts(db: sqlite3.Connection) -> None:
    _, node_titles = _load_catalog_titles(db)
    with (nullcontext() if db.in_transaction else db):
        db.execute("DELETE FROM knowledge_fts")
        for cid, pid, nid, title, content in db.execute("SELECT id, pack_id, node_id, title, content FROM memory_cards"):
            upsert_fts_doc(db, f"card:{cid}", "card", pid, nid, title, content)
        for kind, table in (("note", "knowledge_notes"), ("material", "knowledge_materials")):
            for pid, nid, md in db.execute(f"SELECT pack_id, node_id, markdown FROM {table} WHERE trim(markdown) != ''"):
                sync_node_doc_fts(db, kind, pid, nid, node_titles.get((pid, nid), nid), md)


def migrate_v14_to_v15(db: sqlite3.Connection) -> None:
    db.execute(
        "CREATE TABLE IF NOT EXISTS memory_cards ("
        "id TEXT PRIMARY KEY, pack_id TEXT, node_id TEXT, course_id TEXT, step_id TEXT, "
        "kind TEXT NOT NULL CHECK(kind IN ('misconception','insight','qa','preference')), "
        "title TEXT NOT NULL, content TEXT NOT NULL, "
        "status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','resolved','archived')), "
        "source TEXT NOT NULL DEFAULT 'manual', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
    )
    db.execute("CREATE INDEX IF NOT EXISTS idx_memory_cards_node ON memory_cards(pack_id, node_id, status)")
    db.execute("CREATE INDEX IF NOT EXISTS idx_memory_cards_kind_status ON memory_cards(kind, status, updated_at)")
    db.execute(_FTS_DDL)
    rebuild_knowledge_fts(db)
    db.execute("PRAGMA user_version = 15")


def ensure_fts_ready(db: sqlite3.Connection) -> None:
    try:
        cols = tuple(r[1] for r in db.execute("PRAGMA table_info(knowledge_fts)"))
        fts_count = int(db.execute("SELECT count(*) FROM knowledge_fts").fetchone()[0]) if cols == FTS_COLUMNS else -1
    except sqlite3.Error:
        fts_count = -1
    if fts_count < 0:
        with (nullcontext() if db.in_transaction else db):
            db.execute("DROP TABLE IF EXISTS knowledge_fts")
            db.execute(_FTS_DDL)
            rebuild_knowledge_fts(db)
    elif fts_count == 0 and any(
        db.execute(q).fetchone()
        for q in ("SELECT 1 FROM memory_cards LIMIT 1", "SELECT 1 FROM knowledge_notes WHERE trim(markdown)!='' LIMIT 1", "SELECT 1 FROM knowledge_materials WHERE trim(markdown)!='' LIMIT 1")
    ):
        rebuild_knowledge_fts(db)


def sync_pack_docs_fts(
    db: sqlite3.Connection, zone_id: str, nodes: Iterable[Any],
    materials: Iterable[tuple[str, str]], *, include_notes: bool = False,
) -> None:
    titles = {node.id: node.title for node in nodes}
    if include_notes:
        for nid, md in db.execute(
            "SELECT node_id, markdown FROM knowledge_notes WHERE pack_id=? AND trim(markdown)!=''", (zone_id,)
        ):
            sync_node_doc_fts(db, "note", zone_id, nid, titles.get(nid, nid), md)
    for nid, md in materials:
        sync_node_doc_fts(db, "material", zone_id, nid, titles.get(nid, nid), md)


def _refresh_cards_fts(db: sqlite3.Connection, card_ids: list[str]) -> None:
    if card_ids:
        ph = ",".join("?" for _ in card_ids)
        for cid, pid, nid, title, content in db.execute(
            f"SELECT id, pack_id, node_id, title, content FROM memory_cards WHERE id IN ({ph})", tuple(card_ids)
        ):
            upsert_fts_doc(db, f"card:{cid}", "card", pid, nid, title, content)


def unbind_courses_memory(db: sqlite3.Connection, course_ids: Iterable[str]) -> None:
    if ids := sorted({cid for cid in course_ids if cid}):
        ph = ",".join("?" for _ in ids)
        db.execute(f"UPDATE memory_cards SET course_id = NULL, step_id = NULL WHERE course_id IN ({ph})", tuple(ids))


def unbind_nodes_memory(db: sqlite3.Connection, pack_id: str, node_ids: Iterable[str]) -> None:
    ids = sorted({nid for nid in node_ids if nid})
    if not ids:
        return
    for nid in ids:
        delete_fts_doc(db, f"note:{pack_id}:{nid}")
        delete_fts_doc(db, f"material:{pack_id}:{nid}")
    ph = ",".join("?" for _ in ids)
    affected = [r[0] for r in db.execute(f"SELECT id FROM memory_cards WHERE pack_id=? AND node_id IN ({ph})", (pack_id, *ids))]
    if affected:
        db.execute(f"UPDATE memory_cards SET node_id = NULL WHERE pack_id=? AND node_id IN ({ph})", (pack_id, *ids))
        _refresh_cards_fts(db, affected)


def unbind_zone_memory(db: sqlite3.Connection, pack_id: str, removed_course_ids: Iterable[str] = ()) -> None:
    db.execute("DELETE FROM knowledge_fts WHERE kind IN ('note', 'material') AND pack_id = ?", (pack_id,))
    affected = [r[0] for r in db.execute("SELECT id FROM memory_cards WHERE pack_id = ?", (pack_id,))]
    if affected:
        db.execute("UPDATE memory_cards SET pack_id = NULL, node_id = NULL WHERE pack_id = ?", (pack_id,))
        _refresh_cards_fts(db, affected)
    unbind_courses_memory(db, removed_course_ids)


class MemoryModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _OptionalLinks(MemoryModel):
    packId: ContentId | None = None
    nodeId: NodeId | None = None
    courseId: ContentId | None = None
    stepId: StepId | None = None

    @model_validator(mode="before")
    @classmethod
    def _clean_ids(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        for key in ("packId", "nodeId", "courseId", "stepId"):
            if isinstance(val := out.get(key), str):
                if "\0" in val:
                    raise ValueError("关联标识不能包含空字符")
                out[key] = val.strip() or None
        return out


def _clean_text(value: str, label: str) -> str:
    if "\0" in value or not (cleaned := value.strip()):
        raise ValueError(f"记忆卡片{label}不能为空或包含空字符")
    return cleaned


class MemoryCardCreate(_OptionalLinks):
    title: str = Field(min_length=1, max_length=120)
    content: str = Field(min_length=1, max_length=1000)
    kind: MemoryKind = "insight"
    status: MemoryStatus = "active"
    source: MemorySource = "manual"

    @model_validator(mode="after")
    def _validate_card(self):
        self.title, self.content = _clean_text(self.title, "标题"), _clean_text(self.content, "内容")
        if self.nodeId is not None and self.packId is None:
            raise ValueError("指定 nodeId 时必须同时指定 packId")
        return self


class MemoryCardUpdate(_OptionalLinks):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    content: str | None = Field(default=None, min_length=1, max_length=1000)
    kind: MemoryKind | None = None
    status: MemoryStatus | None = None

    @model_validator(mode="after")
    def _validate_patch(self):
        for name in ("title", "content", "kind", "status"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} 不能为空")
        if self.title is not None:
            self.title = _clean_text(self.title, "标题")
        if self.content is not None:
            self.content = _clean_text(self.content, "内容")
        if {"nodeId", "packId"} <= self.model_fields_set and self.nodeId is not None and self.packId is None:
            raise ValueError("指定 nodeId 时必须同时指定 packId")
        return self


class MemoryCardView(MemoryModel):
    id: str
    packId: str | None = None
    nodeId: str | None = None
    courseId: str | None = None
    stepId: str | None = None
    kind: MemoryKind
    title: str
    content: str
    status: MemoryStatus
    source: MemorySource
    createdAt: str
    updatedAt: str
    packTitle: str | None = None
    nodeTitle: str | None = None
    courseTitle: str | None = None
    snippet: str | None = None


class MemoryCardDeleted(MemoryModel):
    deleted: Literal[True] = True
    id: str


class MemoryWikiSummary(MemoryModel):
    packId: str
    packTitle: str
    nodeId: str
    nodeTitle: str
    updatedAt: str
    excerpt: str
    cardCount: int
    activeMisconceptionCount: int
    legacy: bool


class MemoryCounts(MemoryModel):
    total: int
    active: int
    resolved: int
    archived: int
    misconception: int
    insight: int
    qa: int
    preference: int
    wikiCount: int


class MemoryOverviewView(MemoryModel):
    cards: list[MemoryCardView]
    wikis: list[MemoryWikiSummary]
    counts: MemoryCounts


def _card_views(manager, rows: list[tuple]) -> list[MemoryCardView]:
    pack_titles, node_titles = _load_catalog_titles(manager.history.db)
    course_titles = {m.id: m.title for m in manager.packs.course_manifests()}
    return [
        MemoryCardView(
            id=r[0], packId=r[1], nodeId=r[2], courseId=r[3], stepId=r[4], kind=r[5],
            title=r[6], content=r[7], status=r[8], source=r[9], createdAt=r[10], updatedAt=r[11],
            packTitle=pack_titles.get(r[1]) if r[1] else None,
            nodeTitle=node_titles.get((r[1], r[2])) if r[1] and r[2] else None,
            courseTitle=course_titles.get(r[3]) if r[3] else None, snippet=_excerpt(r[7], 160),
        )
        for r in rows
    ]


def list_memory_cards(
    manager, *, q: str = "", kind: MemoryKind | None = None, status: MemoryStatus | None = None,
    pack_id: str | None = None, node_id: str | None = None, course_id: str | None = None, limit: int = 100,
) -> list[MemoryCardView]:
    db, raw_q = manager.history.db, _opt_str(q) or ""
    pairs = (("c.kind", kind), ("c.status", status), ("c.pack_id", _opt_str(pack_id)), ("c.node_id", _opt_str(node_id)), ("c.course_id", _opt_str(course_id)))
    filters, params = [f"{c}=?" for c, v in pairs if v is not None], [v for _, v in pairs if v is not None]
    if raw_q:
        if not (fts_query := build_fts_query(raw_q)):
            return []
        rows = db.execute(
            f"SELECT {_CARD_SELECT} FROM knowledge_fts JOIN memory_cards c ON knowledge_fts.doc_key='card:'||c.id "
            f"WHERE knowledge_fts.kind='card' AND knowledge_fts MATCH ?{(' AND ' + ' AND '.join(filters)) if filters else ''} "
            "ORDER BY bm25(knowledge_fts,0,0,0,0,3.0,1.0) ASC, c.updated_at DESC, c.id DESC LIMIT ?",
            [fts_query, *params, limit],
        ).fetchall()
    else:
        where = f" WHERE {' AND '.join(filters)}" if filters else ""
        rows = db.execute(f"SELECT {_CARD_SELECT} FROM memory_cards c{where} ORDER BY c.updated_at DESC, c.id DESC LIMIT ?", [*params, limit]).fetchall()
    return _card_views(manager, rows)


def _list_memory_wikis(
    db: sqlite3.Connection, *, pack_id: str | None, q: str,
    pack_titles: dict[str, str], node_titles: dict[tuple[str, str], str],
) -> list[MemoryWikiSummary]:
    stats = {
        (p, n): (int(tc or 0), int(mc or 0))
        for p, n, tc, mc in db.execute(
            "SELECT pack_id, node_id, SUM(status!='archived'), SUM(status='active' AND kind='misconception') "
            "FROM memory_cards WHERE pack_id IS NOT NULL AND node_id IS NOT NULL GROUP BY pack_id, node_id"
        )
    }
    if raw_q := (_opt_str(q) or ""):
        if not (fts_query := build_fts_query(raw_q)):
            return []
        rows = db.execute(
            "SELECT n.pack_id, n.node_id, n.markdown, n.updated_at, n.legacy FROM knowledge_fts JOIN knowledge_notes n "
            "ON knowledge_fts.doc_key='note:'||n.pack_id||':'||n.node_id WHERE knowledge_fts.kind='note' AND trim(n.markdown)!='' "
            f"AND knowledge_fts MATCH ?{' AND n.pack_id=?' if pack_id else ''} ORDER BY bm25(knowledge_fts,0,0,0,0,3.0,1.0) ASC, n.updated_at DESC",
            [fts_query, *([pack_id] if pack_id else [])],
        ).fetchall()
    else:
        rows = db.execute(
            f"SELECT pack_id, node_id, markdown, updated_at, legacy FROM knowledge_notes WHERE trim(markdown)!=''{' AND pack_id=?' if pack_id else ''} ORDER BY updated_at DESC, pack_id, node_id",
            ([pack_id] if pack_id else []),
        ).fetchall()
    return [
        MemoryWikiSummary(
            packId=p, packTitle=pack_titles.get(p, p), nodeId=n, nodeTitle=node_titles.get((p, n), n), updatedAt=ts,
            excerpt=_excerpt(md, 180), cardCount=stats.get((p, n), (0, 0))[0], activeMisconceptionCount=stats.get((p, n), (0, 0))[1], legacy=bool(leg),
        )
        for p, n, md, ts, leg in rows
    ]


@router.get("/cards", response_model=list[MemoryCardView])
async def get_memory_cards(
    request: Request, q: str = "", kind: MemoryKind | None = None, status: MemoryStatus | None = None,
    packId: str | None = None, nodeId: str | None = None, courseId: str | None = None,
    limit: int = Query(default=100, ge=1, le=200),
):
    return list_memory_cards(request.app.state.manager, q=q, kind=kind, status=status, pack_id=packId, node_id=nodeId, course_id=courseId, limit=limit)


@router.post("/cards", response_model=MemoryCardView)
async def create_memory_card(body: MemoryCardCreate, request: Request):
    manager = request.app.state.manager
    db, cid, now = manager.history.db, "mem-" + uuid4().hex, _utc_now()
    row = (cid, body.packId, body.nodeId, body.courseId, body.stepId, body.kind, body.title, body.content, body.status, body.source, now, now)
    try:
        with db:
            db.execute("INSERT INTO memory_cards VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", row)
            upsert_fts_doc(db, f"card:{cid}", "card", body.packId, body.nodeId, body.title, body.content)
    except sqlite3.Error as exc:
        raise HTTPException(503, "保存记忆卡片失败，请重试") from exc
    return _card_views(manager, [row])[0]


@router.put("/cards/{card_id}", response_model=MemoryCardView)
async def update_memory_card(card_id: str, body: MemoryCardUpdate, request: Request):
    manager, db = request.app.state.manager, request.app.state.manager.history.db
    existing = db.execute(f"SELECT {_CARD_SELECT} FROM memory_cards c WHERE c.id = ?", (card_id,)).fetchone()
    if existing is None:
        raise HTTPException(404, "记忆卡片不存在")
    fields = body.model_fields_set
    vals = [getattr(body, n) if n in fields else existing[i] for i, n in enumerate(("packId", "nodeId", "courseId", "stepId", "kind", "title", "content", "status"), 1)]
    if "packId" in fields and vals[0] is None and "nodeId" not in fields:
        vals[1] = None
    if vals[1] is not None and vals[0] is None:
        raise HTTPException(422, "指定 nodeId 时必须同时指定 packId")
    updated_at = _utc_now()
    row = (card_id, *vals, existing[9], existing[10], updated_at)
    try:
        with db:
            db.execute("UPDATE memory_cards SET pack_id=?,node_id=?,course_id=?,step_id=?,kind=?,title=?,content=?,status=?,updated_at=? WHERE id=?", (*vals, updated_at, card_id))
            upsert_fts_doc(db, f"card:{card_id}", "card", vals[0], vals[1], vals[5], vals[6])
    except sqlite3.Error as exc:
        raise HTTPException(503, "更新记忆卡片失败，请重试") from exc
    return _card_views(manager, [row])[0]


@router.delete("/cards/{card_id}", response_model=MemoryCardDeleted)
async def delete_memory_card(card_id: str, request: Request):
    db = request.app.state.manager.history.db
    try:
        with db:
            if db.execute("DELETE FROM memory_cards WHERE id = ?", (card_id,)).rowcount != 1:
                raise HTTPException(404, "记忆卡片不存在")
            delete_fts_doc(db, f"card:{card_id}")
    except HTTPException:
        raise
    except sqlite3.Error as exc:
        raise HTTPException(503, "删除记忆卡片失败，请重试") from exc
    return MemoryCardDeleted(id=card_id)


@router.get("/overview", response_model=MemoryOverviewView)
async def get_memory_overview(
    request: Request, packId: str | None = None, q: str = "", kind: MemoryKind | None = None, status: MemoryStatus | None = None
):
    manager, scope_pack = request.app.state.manager, _opt_str(packId)
    db, (pack_titles, node_titles), pack_args = manager.history.db, _load_catalog_titles(manager.history.db), ([scope_pack] if scope_pack else [])
    cards = list_memory_cards(manager, q=q, kind=kind, status=status, pack_id=scope_pack, limit=200)
    wikis = _list_memory_wikis(db, pack_id=scope_pack, q=q, pack_titles=pack_titles, node_titles=node_titles)
    stats = db.execute(
        "SELECT COUNT(*), SUM(status='active'), SUM(status='resolved'), SUM(status='archived'), "
        "SUM(kind='misconception'), SUM(kind='insight'), SUM(kind='qa'), SUM(kind='preference') "
        f"FROM memory_cards{' WHERE pack_id=?' if scope_pack else ''}", pack_args,
    ).fetchone()
    wiki_count = int(db.execute(f"SELECT COUNT(*) FROM knowledge_notes WHERE trim(markdown)!=''{' AND pack_id=?' if scope_pack else ''}", pack_args).fetchone()[0])
    counts = MemoryCounts(
        total=int(stats[0] or 0), active=int(stats[1] or 0), resolved=int(stats[2] or 0), archived=int(stats[3] or 0),
        misconception=int(stats[4] or 0), insight=int(stats[5] or 0), qa=int(stats[6] or 0), preference=int(stats[7] or 0), wikiCount=wiki_count,
    )
    return MemoryOverviewView(cards=cards, wikis=wikis, counts=counts)


class PersonalWikiRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["simulated", "real"] = "simulated"


class PersonalWikiResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["wiki", "insufficient"]
    markdown: str
    summary: str
    gaps: list[str] = Field(default_factory=list)
    sourceCount: int = Field(ge=0)
    currentRevision: str


class PersonalWikiTaskView(State):
    result: PersonalWikiResult | None = None


def _personal_wiki_run(request: Request, pack_id: ContentId, node_id: NodeId, run_id: str):
    run = request.app.state.manager.runs.get(run_id)
    if (
        not run
        or run.author_kind != "personal_wiki"
        or run.context.get("project") != f"node:{pack_id}:{node_id}"
        or run.owner != request.cookies.get("devlearn")
    ):
        raise HTTPException(404, "个人 Wiki 整理任务不存在")
    return run


@router.post("/wiki/{pack_id}/{node_id}/synthesize", response_model=PersonalWikiTaskView)
async def start_personal_wiki_synthesis(
    pack_id: ContentId, node_id: NodeId, body: PersonalWikiRequest, request: Request
):
    from .retrieval import build_personal_wiki_input, checked_personal_wiki

    manager = request.app.state.manager

    def prepare():
        payload, source_count, revision = build_personal_wiki_input(manager, pack_id, node_id)
        return payload, lambda text: PersonalWikiResult(
            **checked_personal_wiki(text, source_count=source_count, current_revision=revision)
        )

    run = await manager.start_author(
        request.cookies["devlearn"], f"node:{pack_id}:{node_id}", "personal_wiki", 1, prepare, mode=body.mode
    )
    return PersonalWikiTaskView(**run.view(), result=run.author_result)


@router.get("/wiki/{pack_id}/{node_id}/tasks/{run_id}", response_model=PersonalWikiTaskView)
async def get_personal_wiki_task(
    pack_id: ContentId, node_id: NodeId, run_id: str, request: Request
):
    run = _personal_wiki_run(request, pack_id, node_id, run_id)
    return PersonalWikiTaskView(**run.view(), result=run.author_result)
