#!/usr/bin/env python3
"""Read-only DevLearn MCP tools. Run directly from a source checkout, even with -I -S."""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
from collections import deque
from contextlib import closing, contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))
from backend.app import knowledge_search as search  # noqa: E402

PROTOCOL = "2024-11-05"
SLUG = r"^[a-z][a-z0-9-]{0,39}$"
RESOURCES = re.compile(r"^\s*<!--\s*devlearn-resources:\s*\[[\s\S]*?\]\s*-->\s*")
SENSITIVE = re.compile(
    r"(?i)[a-z]:(?:\\|/(?!/))|(?<![a-z])[a-z]://|\\\\|file://|/(?:home|users|root|tmp|private|var)/"
    r"|(?<![a-z0-9])s[k]-[\w-]+|gh[pousr]_\w+|github_pat_\w+|-----BEGIN [^-]*PRIVATE KEY"
    r"|bearer\s+\S+|(?:api[-_]?key|access[-_]?token|password|secret)[\"']?\s*[:=]"
)
ID = {"type": "string", "pattern": SLUG}
TOPIC = {"zoneId": ID, "nodeId": ID}
PERSONAL = {"includePersonal": {"type": "boolean", "default": False}}


def tool(name, description, properties, required=()):
    return {"name": name, "description": description, "inputSchema": {
        "type": "object", "additionalProperties": False, "properties": properties, "required": list(required),
    }}


TOOLS = [
    tool("search_knowledge", "检索图谱与教材。获授权后可指定 includePersonal 检索个人 Wiki 与活跃卡片。", {
        "zoneId": ID, **PERSONAL, "query": {"type": "string", "minLength": 1, "maxLength": 500},
        "limit": {"type": "integer", "minimum": 1, "maximum": 20, "default": 8},
    }, ["query"]),
    tool("read_topic", "读取教材、相邻知识点和掌握状态。获授权后可指定 includePersonal 附带个人资料。",
         {**TOPIC, **PERSONAL}, TOPIC),
    tool("get_progress", "汇总知识点掌握状态和当前课程进度。个人授权开启时包含活跃误区。", {"zoneId": ID}),
    tool("trace_prerequisites", "追溯前置知识与尚未掌握的缺口。", {
        **TOPIC, "maxDepth": {"type": "integer", "minimum": 1, "maximum": 6, "default": 3},
    }, TOPIC),
]


class ToolError(Exception):
    """Only fixed messages may cross the stdio boundary."""


def validate(name, args):
    schema = next((item["inputSchema"] for item in TOOLS if item["name"] == name), None)
    if not schema:
        raise ToolError("未知工具")
    props = schema["properties"]
    if set(args) - props.keys() or set(schema["required"]) - args.keys():
        raise ToolError("参数缺失或包含不支持的参数")
    for key, value in args.items():
        spec = props[key]
        if spec["type"] == "integer":
            valid = type(value) is int and spec["minimum"] <= value <= spec["maximum"]
        elif spec["type"] == "boolean":
            valid = isinstance(value, bool)
        elif key == "query":
            valid = isinstance(value, str) and value.strip() and "\0" not in value and len(value) <= spec["maxLength"]
        else:
            valid = isinstance(value, str) and re.fullmatch(SLUG, value)
        if not valid:
            raise ToolError(f"参数 {key} 无效")


def redact(value):
    if isinstance(value, dict):
        return {key: redact(item) for key, item in value.items()}
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, str) and SENSITIVE.search(value):
        return "[已隐藏敏感内容]"
    return value


@contextmanager
def snapshot(path: Path):
    if not path.exists():
        yield None
        return
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
        db.execute("PRAGMA query_only = ON")
        db.execute("PRAGMA trusted_schema = OFF")
        db.execute("PRAGMA temp_store = MEMORY")
        db.execute("BEGIN")
        if db.execute("PRAGMA user_version").fetchone() != (15,):
            raise ToolError("学习库版本不兼容，请先由对应版本的 DevLearn 打开。")
        yield db


def load_zones(db, content, allowed):
    zones = {
        path.stem: json.loads(path.read_text(encoding="utf-8"))
        for path in sorted((content / "knowledge-packs").glob("*.json"))
        if allowed is None or path.stem in allowed
    }
    if db is None:
        return zones
    clause = "" if allowed is None else " AND id IN (" + ",".join("?" for _ in allowed) + ")"
    for zid, raw in db.execute("SELECT id, snapshot FROM installed_packs WHERE kind='knowledge'" + clause, allowed or ()):
        zones[zid] = json.loads(json.loads(raw)["knowledge.json"])
    for zid, raw in db.execute("SELECT id, document FROM custom_zones WHERE 1" + clause, allowed or ()):
        doc = json.loads(raw)
        if zid not in zones:
            zones[zid] = doc
            continue
        # A built-in zone's custom document extends the locked base graph.
        base = zones[zid]
        locked = {node["id"] for node in base["nodes"]}
        base["nodes"].extend(node for node in doc["nodes"] if node["id"] not in locked)
        base["edges"].extend(e for e in doc["edges"] if {e["source"], e["target"]} - locked)
    return zones


def material(db, content, zid, nid):
    if not re.fullmatch(SLUG, zid) or not re.fullmatch(SLUG, nid):
        raise ToolError("教材标识无效")
    if db is not None:
        row = db.execute("SELECT markdown FROM knowledge_materials WHERE pack_id=? AND node_id=?", (zid, nid)).fetchone()
        if row is not None:
            return row[0]
    path = content / "knowledge-docs" / zid / f"{nid}.md"
    return RESOURCES.sub("", path.read_text(encoding="utf-8-sig")).strip() if path.is_file() else ""


def mastered(db, zid):
    if db is None:
        return set()
    return {node for node, in db.execute("SELECT node_id FROM node_mastery WHERE pack_id=?", (zid,))}


def search_knowledge(db, content, zones, args, personal, scoped):
    query = args["query"].strip()
    tokens = set(search.informative_tokens(query) or search.tokenize_for_fts(query).split())
    fts = search.build_rag_fts_query(query) or search.build_fts_query(query)
    hits = []
    titles = {}

    def add(kind, zid, nid, title, body, rank=0, **extra):
        title_hits = len(tokens.intersection(search.tokenize_for_fts(title).split()))
        body_hits = len(tokens.intersection(search.tokenize_for_fts(body).split()))
        exact = 1.5 if query.lower() in title.lower() else 0.6 if query.lower() in body.lower() else 0
        score = 3 * title_hits + body_hits + exact + rank
        if score:
            text = " ".join(redact(body).split())
            hits.append((score, {"kind": kind, "zoneId": zid, "nodeId": nid, "title": title,
                                 "snippet": text if len(text) <= 220 else text[:219] + "…", **extra}))

    ranks = {}
    if db is not None and fts and zones:
        marks = ",".join("?" for _ in zones)
        ranks = {(pid, nid): 2 - rank * 0.25 for pid, nid, rank in db.execute(
            "SELECT pack_id,node_id,bm25(knowledge_fts,0,0,0,0,3,1) FROM knowledge_fts "
            f"WHERE kind='material' AND pack_id IN ({marks}) AND knowledge_fts MATCH ?", (*zones, fts),
        )}
    for zid, doc in zones.items():
        for node in doc["nodes"]:
            nid, title = node["id"], node["title"]
            titles[zid, nid] = title
            add("node", zid, nid, title, node["summary"], nodeType=node["type"])
            body = material(db, content, zid, nid)
            if body:
                add("material", zid, nid, title, body, ranks.get((zid, nid), 0))

    if personal and db is not None:
        for rank, kind, row in search.collect_fts_candidates(
            db, fts, zones=tuple(zones) if scoped else None, include_preferences=True, card_limit=40, note_limit=40,
        ):
            if kind == "card":
                cid, zid, nid, card_kind, title, body, _ = row
                if zid in zones or (not scoped and zid is None):
                    add("memory_card", zid, nid, title, body, 2 - rank * 0.25, cardId=cid, cardKind=card_kind)
            else:
                zid, nid, body = row
                if (zid, nid) in titles:
                    add("personal_wiki", zid, nid, titles[zid, nid], body, 2 - rank * 0.25)
    hits.sort(key=lambda hit: -hit[0])
    return {"query": query, "personalIncluded": personal, "authorizedZones": sorted(zones),
            "results": [item for _, item in hits[:args.get("limit", 8)]]}


def course_progress(db, content, zones):
    manifests = [json.loads((content / "project-packs" / cid / "manifest.json").read_text(encoding="utf-8"))
                 for cid in ("mini-agent", "vibe-coding-starter")]
    workspaces = {"practice-a", "practice-b"}
    bound = set()
    if db is not None:
        manifests.extend(json.loads(raw) for raw, in db.execute(
            """SELECT json_extract(snapshot, '$."manifest.json"') FROM installed_packs WHERE kind='project' ORDER BY id"""
        ))
        bound = {bid for bid, in db.execute("SELECT id FROM bindings")}
    for mf in manifests:
        zid = mf.get("knowledgePack", "agent-development")
        if zid not in zones:
            continue
        cid = mf["id"]
        steps = {step["id"] for step in mf["lessons"]}
        scopes = workspaces | bound if cid == "mini-agent" else {f"{cid}/{mf['version']}/{ws}" for ws in workspaces}
        completed, learning = set(), set()
        if db is not None:
            for scope in scopes:
                for step, status in db.execute("SELECT step,status FROM progress WHERE workspace=?", (scope,)):
                    if step in steps:
                        (completed if status == "completed" else learning).add(step)
        yield {"courseId": cid, "title": mf["title"], "zoneId": zid, "totalLessons": len(steps),
               "completedSteps": sorted(completed), "learningSteps": sorted(learning - completed)}


def get_progress(db, content, zones, personal):
    result = {"zones": [], "courses": list(course_progress(db, content, zones))}
    for zid, doc in sorted(zones.items()):
        ids = [node["id"] for node in doc["nodes"]]
        learned = mastered(db, zid)
        result["zones"].append({
            "zoneId": zid, "title": doc["title"], "totalNodes": len(ids),
            "masteredNodeIds": [nid for nid in ids if nid in learned],
            "unmasteredNodeIds": [nid for nid in ids if nid not in learned],
        })
    if personal and db is not None:
        marks = ",".join("?" for _ in zones)
        result["activeMisconceptions"] = [
            {"zoneId": zid, "nodeId": nid, "title": title, "content": body}
            for zid, nid, title, body in db.execute(
                "SELECT pack_id,node_id,title,content FROM memory_cards WHERE status='active' "
                f"AND kind='misconception' AND pack_id IN ({marks}) ORDER BY updated_at DESC,id DESC LIMIT 30", tuple(zones),
            )
        ]
    return result


def trace_prerequisites(nodes, edges, learned, start, limit):
    chain = []
    visited = {start}
    queue = deque([(start, 0)])
    while queue:
        source, depth = queue.popleft()
        if depth >= limit:
            continue
        links = ((e["source"], e["target"], e["kind"]) for e in edges)
        targets, _ = search.graph_1hop(links, {source}, set(nodes) - visited)
        for target in targets:
            edge = next(e for e in edges if e["source"] == source and e["target"] == target
                        and e["kind"] in search.PREREQ_EDGE_KINDS)
            chain.append({"depth": depth + 1, "nodeId": target, "title": nodes[target]["title"],
                          "type": nodes[target]["type"], "fromNodeId": source, "edgeKind": edge["kind"],
                          "reason": edge["reason"], "mastered": target in learned})
            visited.add(target)
            queue.append((target, depth + 1))
    return {"maxDepth": limit, "prerequisites": chain, "missingPrerequisites": [p for p in chain if not p["mastered"]]}


def topic(db, content, doc, args, personal, trace):
    zid, nid = args["zoneId"], args["nodeId"]
    nodes = {node["id"]: node for node in doc["nodes"]}
    if nid not in nodes:
        raise ToolError("未找到知识点")
    learned = mastered(db, zid)
    node = nodes[nid]
    result = {"zoneId": zid, "nodeId": nid, "title": node["title"], "mastered": nid in learned}
    if trace:
        return result | trace_prerequisites(nodes, doc["edges"], learned, nid, args.get("maxDepth", 3))
    neighbors = []
    for edge in doc["edges"]:
        source, target = edge["source"], edge["target"]
        other = target if source == nid else source if target == nid else None
        if other in nodes:
            neighbors.append({"direction": "outgoing" if source == nid else "incoming", "edgeKind": edge["kind"],
                              "nodeId": other, "title": nodes[other]["title"], "type": nodes[other]["type"],
                              "reason": edge["reason"]})
    result.update(zoneTitle=doc["title"], type=node["type"], summary=node["summary"],
                  materialMarkdown=material(db, content, zid, nid), neighbors=neighbors)
    if personal and db is not None:
        row = db.execute("SELECT markdown FROM knowledge_notes WHERE pack_id=? AND node_id=? AND legacy=0",
                         (zid, nid)).fetchone()
        result["personalWikiMarkdown"] = row[0] if row else ""
        result["activeCards"] = [
            {"id": cid, "kind": kind, "title": title, "content": text, "updatedAt": updated}
            for cid, kind, title, text, updated in db.execute(
                "SELECT id,kind,title,content,updated_at FROM memory_cards "
                "WHERE pack_id=? AND node_id=? AND status='active' ORDER BY updated_at DESC,id DESC LIMIT 20", (zid, nid),
            )
        ]
    return result


def call_tool(config, name, args):
    validate(name, args)
    zid = args.get("zoneId")
    if zid and config.zone is not None and zid not in config.zone:
        raise ToolError("无权访问专区")
    scope = (zid,) if zid else config.zone
    personal = config.allow_personal and args.get("includePersonal", False)
    content = config.content_dir
    with snapshot(config.data_dir / "learning.db") as db:
        zones = load_zones(db, content, scope)
        if zid and zid not in zones:
            raise ToolError("未找到专区")
        if name == "search_knowledge":
            data = search_knowledge(db, content, zones, args, personal, scope is not None)
        elif name == "get_progress":
            data = get_progress(db, content, zones, config.allow_personal)
        else:
            data = topic(db, content, zones[zid], args, personal, name == "trace_prerequisites")
    return redact(data | {"personalDataAuthorized": config.allow_personal})


def error(code, message):
    return {"error": {"code": code, "message": message}}


def handle_rpc(config, request):
    method = request["method"]
    params = request.get("params", {})
    if not isinstance(params, dict):
        return error(-32602, "Invalid params")
    if method == "initialize":
        if not isinstance(params.get("protocolVersion", PROTOCOL), str):
            return error(-32602, "Invalid protocol version")
        return {"result": {"protocolVersion": PROTOCOL, "capabilities": {"tools": {}},
                           "serverInfo": {"name": "devlearn-mcp", "version": "1.0.0"}}}
    if method == "ping":
        return {"result": {}}
    if method == "tools/list":
        return {"result": {"tools": TOOLS}}
    if method != "tools/call":
        return error(-32601, "Method not found")
    args = params.get("arguments", {})
    if not isinstance(params.get("name"), str) or not isinstance(args, dict):
        return error(-32602, "Invalid params")
    try:
        text = json.dumps(call_tool(config, params["name"], args), ensure_ascii=False)
        failed = False
    except ToolError as exc:
        text, failed = str(exc), True
    except (sqlite3.Error, OSError, ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError):
        text, failed = "只读查询失败，请检查学习库及教材文件后重试。", True
    return {"result": {"content": [{"type": "text", "text": text}], "isError": failed}}


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--data-dir", type=Path, default=os.environ.get("DEVLEARN_DATA_DIR") or Path.home() / ".devlearn")
    parser.add_argument("--content-dir", type=Path, default=ROOT / "content")
    parser.add_argument("--zone", action="append")
    parser.add_argument("--allow-personal", action="store_true", default=os.environ.get("DEVLEARN_MCP_ALLOW_PERSONAL") == "1")
    config = parser.parse_args()
    config.data_dir = config.data_dir.expanduser().resolve()
    raw = config.zone or [os.environ.get("DEVLEARN_MCP_ZONES", "")]
    if config.zone or raw[0]:
        config.zone = tuple(z.strip() for item in raw for z in item.split(","))
        if not all(re.fullmatch(SLUG, z) for z in config.zone):
            parser.error("Invalid zone ID")

    for line in sys.stdin.buffer:
        req_id = None
        try:
            request = json.loads(line.decode("utf-8"))
        except (ValueError, RecursionError):
            reply = error(-32700, "Parse error")
        else:
            if not isinstance(request, dict) or request.get("jsonrpc") != "2.0" or not isinstance(request.get("method"), str):
                reply = error(-32600, "Invalid Request")
            elif "id" not in request:
                continue
            elif type(request["id"]) not in (str, int) or redact(request["id"]) != request["id"]:
                reply = error(-32600, "Invalid request ID")
            else:
                req_id = request["id"]
                reply = handle_rpc(config, request)
        payload = json.dumps({"jsonrpc": "2.0", "id": req_id, **reply})
        sys.stdout.buffer.write(payload.encode("utf-8") + b"\n")
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
