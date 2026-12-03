from datetime import datetime, timezone
import json
import sqlite3
import logging
from pathlib import Path

LOG_REASONS = {
    "cancelled", "worker_exited", "model_timeout", "provider_error", "provider_auth",
    "rate_limit", "provider_network", "missing_credential", "model_unavailable",
    "tool_policy", "service_interrupted", "check_timeout", "check_process_failed",
    "check_bad_result", "check_output_limit", "check_unavailable",
    "skill_unavailable", "invalid_author_result",
}


class History:
    """Only the authenticated local profile owns this database."""

    def __init__(self, directory):
        Path(directory).mkdir(parents=True, exist_ok=True)
        self.log_path = Path(directory) / "runs.jsonl"
        self.db = sqlite3.connect(Path(directory) / "learning.db", timeout=2)
        version = self.db.execute("PRAGMA user_version").fetchone()[0]
        if version not in (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11):
            self.db.close()
            raise RuntimeError("不支持的数据库版本")
        interrupted = []
        with self.db:
            self.db.execute("""CREATE TABLE IF NOT EXISTS runs (
                id TEXT PRIMARY KEY, request_key TEXT UNIQUE NOT NULL, signature TEXT NOT NULL,
                workspace TEXT NOT NULL, step TEXT NOT NULL, view TEXT NOT NULL)""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS progress (
                workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step))""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS bindings (
                id TEXT PRIMARY KEY, root TEXT NOT NULL, identity TEXT UNIQUE NOT NULL,
                writable INTEGER NOT NULL)""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS file_changes (
                id TEXT PRIMARY KEY, workspace TEXT NOT NULL, kind TEXT NOT NULL,
                before_hash TEXT NOT NULL, after_hash TEXT NOT NULL, previous BLOB,
                state TEXT NOT NULL)""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS installed_packs (
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, version TEXT NOT NULL,
                digest TEXT NOT NULL, info TEXT NOT NULL, snapshot TEXT NOT NULL)""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS tutor_preferences (
                id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS knowledge_tags (
                name TEXT NOT NULL, pack_id TEXT NOT NULL, pack_version TEXT NOT NULL,
                node_id TEXT NOT NULL, PRIMARY KEY(name, pack_id, pack_version, node_id))""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS course_drafts (
                id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL,
                published_id TEXT)""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS custom_zones (
                id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL)""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS project_digests (
                scope TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_ref TEXT NOT NULL,
                fetched_at TEXT NOT NULL, manifest TEXT NOT NULL, payload TEXT NOT NULL)""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS knowledge_notes (
                pack_id TEXT NOT NULL, node_id TEXT NOT NULL, markdown TEXT NOT NULL,
                resources TEXT NOT NULL, updated_at TEXT NOT NULL,
                PRIMARY KEY(pack_id, node_id))""")
            self.db.execute("""CREATE TABLE IF NOT EXISTS tutor_sessions (
                scope TEXT PRIMARY KEY, epoch INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL)""")
            self.db.execute("PRAGMA user_version=11")
            for rid, raw in self.db.execute(
                "SELECT id,view FROM runs WHERE json_extract(view,'$.status') IN ('starting','running','cancelling')"
            ).fetchall():
                view = json.loads(raw)
                view.update(
                    status="failed",
                    reason="service_interrupted",
                    pending=None,
                    seq=view["seq"] + 1,
                )
                self.db.execute(
                    "UPDATE runs SET view=? WHERE id=?", (json.dumps(view), rid)
                )
                interrupted.append(view)
        for view in interrupted:
            self.log_terminal(view)

    def knowledge_tags(self):
        return self.db.execute("""SELECT name,pack_id,pack_version,node_id FROM knowledge_tags
            ORDER BY name,pack_id,pack_version,node_id""")

    def noted_nodes(self, pack_id: str) -> list[str]:
        rows = self.db.execute(
            "SELECT node_id FROM knowledge_notes WHERE pack_id=? ORDER BY node_id",
            (pack_id,),
        ).fetchall()
        return [row[0] for row in rows]

    def change_knowledge_tag(self, name, pack_id, pack_version, node_id, *, add):
        values = (name, pack_id, pack_version, node_id)
        if add:
            self.db.execute("INSERT INTO knowledge_tags VALUES(?,?,?,?) ON CONFLICT DO NOTHING", values)
        else:
            self.db.execute("""DELETE FROM knowledge_tags
                WHERE name=? AND pack_id=? AND pack_version=? AND node_id=?""", values)

    def create(self, run, signature):
        with self.db:
            self.db.execute(
                "INSERT INTO runs VALUES(?,?,?,?,?,?)",
                (
                    run.id,
                    str(run.body.key),
                    signature,
                    run.storage_scope,
                    run.body.step,
                    json.dumps(run.view(), ensure_ascii=False),
                ),
            )

    def finish(self, run):
        view = run.view()
        view.pop("proposal", None)
        with self.db:
            self.db.execute(
                "UPDATE runs SET view=? WHERE id=?",
                (json.dumps(view, ensure_ascii=False), run.id),
            )
            if (
                run.status == "completed"
                and run.body.relation is None
                and run.body.testToken is None
                and getattr(run.body, "node", None) is None
            ):
                self.db.execute(
                    "INSERT INTO progress VALUES(?,?,?) ON CONFLICT(workspace,step) DO NOTHING",
                    (run.storage_scope, run.body.step, "learning"),
                )
        self.log_terminal(
            view,
            selection_size=len(run.body.selection.encode()),
            context_size=len(json.dumps(run.context, ensure_ascii=False).encode()),
            tool_result=run.tool_result or (run.tool["stage"] if run.tool else None),
        )

    def log_terminal(self, view, *, selection_size=None, context_size=None, tool_result=None):
        execution = view.get("execution") or {}
        context = view["context"]
        metrics = view["metrics"]
        reason = view.get("reason")
        session_id = view.get("sessionId") or ""
        record = {
            "runId": view["runId"],
            "project": context["project"],
            "step": context["step"],
            "mode": view["mode"],
            "kind": (
                "author" if session_id.startswith("author/")
                else "check" if context.get("check")
                else "relation" if context.get("relation")
                else "node" if context.get("node")
                else "tutor"
            ),
            "status": view["status"],
            "provider": execution.get("provider"),
            "requestedModel": execution.get("requestedModel"),
            "model": execution.get("model"),
            "skillVersion": execution.get("skillVersion"),
            "selectionBytes": selection_size,
            "contextBytes": context_size,
            "toolResult": tool_result,
            "reason": reason if reason in LOG_REASONS else None,
            "usageSource": metrics.get("usageSource"),
            **metrics,
        }
        try:
            if self.log_path.exists() and self.log_path.stat().st_size >= 1048576:
                self.log_path.replace(self.log_path.with_suffix(".previous.jsonl"))
            with self.log_path.open("a", encoding="utf8") as stream:
                stream.write(json.dumps(record, ensure_ascii=False) + "\n")
        except OSError:
            logging.getLogger(__name__).warning("DevLearn metrics log unavailable")

    def by_key(self, key):
        row = self.db.execute(
            "SELECT signature,view FROM runs WHERE request_key=?", (str(key),)
        ).fetchone()
        return (row[0], json.loads(row[1])) if row else None

    def progress(self, workspace):
        return dict(
            self.db.execute(
                "SELECT step,status FROM progress WHERE workspace=?", (workspace,)
            )
        )

    def complete(self, workspace, step):
        with self.db:
            self.db.execute(
                "INSERT INTO progress VALUES(?,?,'completed') "
                "ON CONFLICT(workspace,step) DO UPDATE SET status=excluded.status",
                (workspace, step),
            )

    def get(self, rid):
        row = self.db.execute("SELECT view FROM runs WHERE id=?", (rid,)).fetchone()
        return json.loads(row[0]) if row else None

    def session_epoch(self, scope: str) -> int:
        row = self.db.execute(
            "SELECT epoch FROM tutor_sessions WHERE scope=?", (scope,)
        ).fetchone()
        return int(row[0]) if row else 0

    def reset_session(self, scope: str) -> int:
        now = datetime.now(timezone.utc).isoformat()
        with self.db:
            self.db.execute(
                "INSERT INTO tutor_sessions VALUES(?, 1, ?) "
                "ON CONFLICT(scope) DO UPDATE SET epoch = epoch + 1, updated_at = excluded.updated_at",
                (scope, now),
            )
            row = self.db.execute(
                "SELECT epoch FROM tutor_sessions WHERE scope=?", (scope,)
            ).fetchone()
        return int(row[0])

    def turns_for_scope(
        self,
        scope: str,
        epoch: int,
        *,
        limit: int = 20,
        legacy_workspace: str | None = None,
        legacy_kind: str = "course",
        legacy_graph_pack: str | None = None,
    ) -> list[dict]:
        clauses = ["(json_extract(view,'$.scope') = ? AND COALESCE(json_extract(view,'$.sessionEpoch'), 0) = ?)"]
        params: list = [scope, epoch]
        if epoch == 0:
            if legacy_kind == "course" and legacy_workspace is not None:
                clauses.append(
                    "(json_extract(view,'$.scope') IS NULL AND workspace = ? "
                    "AND json_extract(view,'$.context.relation') IS NULL "
                    "AND json_extract(view,'$.context.node') IS NULL)"
                )
                params.append(legacy_workspace)
            elif legacy_kind == "node" and legacy_workspace is not None:
                clauses.append(
                    "(json_extract(view,'$.scope') IS NULL AND workspace = ? "
                    "AND json_extract(view,'$.context.node') IS NOT NULL)"
                )
                params.append(legacy_workspace)
            elif legacy_kind == "graph" and legacy_graph_pack is not None:
                clauses.append(
                    "(json_extract(view,'$.scope') IS NULL "
                    "AND json_extract(view,'$.context.relation') IS NOT NULL "
                    "AND COALESCE(json_extract(view,'$.context.relation.graphId'), 'agent-development') = ?)"
                )
                params.append(legacy_graph_pack)
        sql = (
            "SELECT view FROM runs WHERE json_extract(view,'$.context.check') IS NULL "
            f"AND ({' OR '.join(clauses)}) ORDER BY rowid DESC LIMIT ?"
        )
        params.append(limit)
        rows = self.db.execute(sql, params).fetchall()
        return [json.loads(row[0]) for row in reversed(rows)]

    def recent_course(self, scope: str, epoch: int, workspace: str, step: str, *, limit: int = 20):
        turns = self.turns_for_scope(
            scope, epoch, limit=limit, legacy_workspace=workspace, legacy_kind="course"
        )
        step_row = self.db.execute(
            "SELECT view FROM runs WHERE step=? "
            "AND json_extract(view,'$.context.check') IS NULL "
            "AND json_extract(view,'$.context.relation') IS NULL "
            "AND json_extract(view,'$.context.node') IS NULL "
            "AND ((json_extract(view,'$.scope') = ? AND COALESCE(json_extract(view,'$.sessionEpoch'), 0) = ?) "
            "OR (? = 0 AND json_extract(view,'$.scope') IS NULL AND workspace = ?)) "
            "ORDER BY rowid DESC LIMIT 1",
            (step, scope, epoch, epoch, workspace),
        ).fetchone()
        progress = self.db.execute(
            "SELECT status FROM progress WHERE workspace=? AND step=?",
            (workspace, step),
        ).fetchone()
        return {
            "last": json.loads(step_row[0]) if step_row else None,
            "progress": progress[0] if progress else "new",
            "turns": turns,
            "scope": scope,
            "sessionEpoch": epoch,
        }

    def recent(self, workspace, step):
        row = self.db.execute(
            "SELECT view FROM runs WHERE workspace=? AND step=? "
            "AND json_extract(view,'$.context.relation') IS NULL "
            "AND json_extract(view,'$.context.node') IS NULL "
            "AND json_extract(view,'$.context.check') IS NULL ORDER BY rowid DESC LIMIT 1",
            (workspace, step),
        ).fetchone()
        progress = self.db.execute(
            "SELECT status FROM progress WHERE workspace=? AND step=?",
            (workspace, step),
        ).fetchone()
        return {
            "last": json.loads(row[0]) if row else None,
            "progress": progress[0] if progress else "new",
        }

    def latest_check(self, workspace, step):
        row = self.db.execute(
            "SELECT view FROM runs WHERE workspace=? AND step=? "
            "AND json_extract(view,'$.context.check') IS NOT NULL ORDER BY rowid DESC LIMIT 1",
            (workspace, step),
        ).fetchone()
        return json.loads(row[0]) if row else None
