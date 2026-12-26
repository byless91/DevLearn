import hashlib
import json
import logging
import shutil
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from .course import BUILTIN_PROJECT, Manifest, course_scope
from .memory import ensure_fts_ready, migrate_v14_to_v15
from .workspaces import DEMO_IDS

LOG_REASONS = {
    "cancelled", "worker_exited", "model_timeout", "provider_error", "provider_auth",
    "provider_model", "rate_limit", "provider_network", "missing_credential",
    "model_unavailable", "tool_policy", "service_interrupted", "check_timeout",
    "check_process_failed", "check_bad_result", "check_output_limit",
    "check_unavailable", "skill_unavailable", "invalid_author_result",
}

COMPACTION_LOG_REASONS = {
    "threshold", "overflow", "manual", "offline_mode", "too_short",
    "compaction_extension_failed", "compaction_aborted",
}

KNOWN_SKILL_VERSIONS: tuple[str | None, ...] = (None, "1.0.0", "1.1.0")


def pi_session_dir_name(scope: str, epoch: int, skill_version: str | None = None) -> str:
    """Deterministic Pi session folder hash matching agent/src/session.ts."""
    key_parts = [scope, epoch, skill_version] if skill_version else [scope, epoch]
    raw = json.dumps(key_parts, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _is_orphan_scope(scope: str, valid_courses: set[str], valid_zones: set[str]) -> bool:
    if scope.startswith("course:"):
        parts = scope.split(":")
        return len(parts) >= 2 and parts[1] not in valid_courses
    if scope.startswith("graph:"):
        zone_id = scope.split(":", 1)[1]
        return bool(zone_id) and zone_id not in valid_zones
    if scope.startswith("node:"):
        parts = scope.split(":")
        return len(parts) >= 2 and parts[1] not in valid_zones
    return False


def _dir_latest_mtime(path: Path) -> float:
    latest = path.stat().st_mtime
    try:
        for child in path.iterdir():
            if child.is_symlink():
                continue
            try:
                latest = max(latest, child.stat().st_mtime)
            except OSError:
                continue
    except OSError:
        pass
    return latest


CURRENT_DB_VERSION = 15


class History:
    """Only the authenticated local profile owns this database."""

    def __init__(self, directory):
        Path(directory).mkdir(parents=True, exist_ok=True)
        self.log_path = Path(directory) / "runs.jsonl"
        self.db_path = Path(directory) / "learning.db"
        self.db = sqlite3.connect(self.db_path, timeout=5)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA busy_timeout=5000")
        version = self.db.execute("PRAGMA user_version").fetchone()[0]
        if version < 0 or version > CURRENT_DB_VERSION:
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
            if version < 11:
                self.db.execute("PRAGMA user_version = 11")
                version = 11
            if version < 12:
                self.db.execute("CREATE INDEX IF NOT EXISTS idx_runs_scope_epoch ON runs(json_extract(view, '$.scope'), COALESCE(json_extract(view, '$.sessionEpoch'), 0))")
                self.db.execute("CREATE INDEX IF NOT EXISTS idx_runs_workspace_step ON runs(workspace, step)")
                self.db.execute("PRAGMA user_version = 12")
                version = 12
            if version < 13:
                self.db.execute(
                    "CREATE TABLE IF NOT EXISTS node_mastery ("
                    "pack_id TEXT NOT NULL, node_id TEXT NOT NULL, mastered_at TEXT NOT NULL, PRIMARY KEY (pack_id, node_id))"
                )
            if version < 14:
                note_cols = {r[1] for r in self.db.execute("PRAGMA table_info(knowledge_notes)")}
                if "legacy" not in note_cols:
                    self.db.execute("ALTER TABLE knowledge_notes ADD COLUMN legacy INTEGER NOT NULL DEFAULT 1")
                self.db.execute(
                    "CREATE TABLE IF NOT EXISTS knowledge_materials ("
                    "pack_id TEXT NOT NULL, node_id TEXT NOT NULL, markdown TEXT NOT NULL, "
                    "resources TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(pack_id, node_id))"
                )
                self.db.execute("PRAGMA user_version = 14")
                version = 14
            if version < 15:
                migrate_v14_to_v15(self.db)
            ensure_fts_ready(self.db)
            for rid, raw in self.db.execute(
                "SELECT id,view FROM runs WHERE json_extract(view,'$.status') IN ('starting','running','cancelling')"
            ).fetchall():
                view = json.loads(raw)
                view.update(status="failed", reason="service_interrupted", pending=None, seq=view["seq"] + 1)
                self.db.execute("UPDATE runs SET view=? WHERE id=?", (json.dumps(view), rid))
                interrupted.append(view)
        for view in interrupted:
            self.log_terminal(view)
        self.prune_old_runs()

    def prune_old_runs(self, max_total: int = 500, keep_per_scope: int = 30) -> int:
        with self.db:
            self.db.execute(
                """
                DELETE FROM runs
                WHERE rowid IN (
                    WITH ranked AS (
                        SELECT
                            rowid AS run_rowid,
                            id,
                            ROW_NUMBER() OVER (ORDER BY rowid DESC) AS global_rank,
                            ROW_NUMBER() OVER (
                                PARTITION BY COALESCE(json_extract(view, '$.scope'), workspace)
                                ORDER BY rowid DESC
                            ) AS scope_rank,
                            json_extract(view, '$.status') AS status,
                            json_extract(view, '$.proposal') AS proposal_id
                        FROM runs
                    )
                    SELECT run_rowid FROM ranked
                    WHERE global_rank > ?
                      AND scope_rank > ?
                      AND (status IS NULL OR status NOT IN ('starting', 'running', 'cancelling'))
                      AND id NOT IN (SELECT id FROM file_changes)
                      AND (proposal_id IS NULL OR proposal_id NOT IN (SELECT id FROM file_changes))
                )
                """,
                (max_total, keep_per_scope),
            )
            return int(self.db.execute("SELECT changes()").fetchone()[0])

    def knowledge_tags(self):
        return self.db.execute("""SELECT name,pack_id,pack_version,node_id FROM knowledge_tags
            ORDER BY name,pack_id,pack_version,node_id""")

    def noted_nodes(self, pack_id: str) -> list[str]:
        rows = self.db.execute(
            "SELECT node_id FROM knowledge_notes WHERE pack_id=? ORDER BY node_id",
            (pack_id,),
        ).fetchall()
        return [row[0] for row in rows]

    def mastered_nodes(self, pack_id: str) -> list[str]:
        rows = self.db.execute(
            "SELECT node_id FROM node_mastery WHERE pack_id=? ORDER BY node_id",
            (pack_id,),
        ).fetchall()
        return [row[0] for row in rows]

    def is_node_mastered(self, pack_id: str, node_id: str) -> bool:
        row = self.db.execute(
            "SELECT 1 FROM node_mastery WHERE pack_id=? AND node_id=?",
            (pack_id, node_id),
        ).fetchone()
        return row is not None

    def set_node_mastery(self, pack_id: str, node_id: str, *, mastered: bool) -> None:
        with self.db:
            if mastered:
                now = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
                self.db.execute(
                    "INSERT INTO node_mastery VALUES(?,?,?) "
                    "ON CONFLICT(pack_id, node_id) DO UPDATE SET mastered_at = excluded.mastered_at",
                    (pack_id, node_id, now),
                )
            else:
                self.db.execute(
                    "DELETE FROM node_mastery WHERE pack_id=? AND node_id=?",
                    (pack_id, node_id),
                )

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
            if run.canonical_scope and run.session_epoch is not None and not run.author_kind:
                now = datetime.now(timezone.utc).isoformat()
                self.db.execute(
                    "INSERT INTO tutor_sessions VALUES(?,?,?) "
                    "ON CONFLICT(scope) DO UPDATE SET updated_at = excluded.updated_at",
                    (run.canonical_scope, run.session_epoch, now),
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
                and not getattr(run, "compact_only", False)
                and run.body.relation is None
                and run.body.testToken is None
                and getattr(run.body, "node", None) is None
                and getattr(run.body, "graph", None) is None
            ):
                self.db.execute(
                    "INSERT INTO progress VALUES(?,?,?) ON CONFLICT(workspace,step) DO NOTHING",
                    (run.storage_scope, run.body.step, "learning"),
                )
        hits = getattr(run, "knowledge_hits", None)
        self.log_terminal(
            view,
            selection_size=len(run.body.selection.encode()),
            context_size=len(json.dumps(run.context, ensure_ascii=False).encode()),
            tool_result=run.tool_result or (run.tool["stage"] if run.tool else None),
            compaction_reason=getattr(run, "compaction_reason", None),
            knowledge_hit_count=len(hits) if hits else None,
        )

    def log_terminal(
        self, view, *, selection_size=None, context_size=None, tool_result=None,
        compaction_reason=None, knowledge_hit_count=None,
    ):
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
                else "graph" if context.get("graph")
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
            **(
                {"compactionReason": compaction_reason}
                if compaction_reason in COMPACTION_LOG_REASONS
                else {}
            ),
            **(
                {"knowledgeHitCount": knowledge_hit_count}
                if isinstance(knowledge_hit_count, int) and knowledge_hit_count > 0
                else {}
            ),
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

    def completed_lessons(self, manifests: list[Manifest]) -> set[tuple[str, str]]:
        """Only current versions and live workspaces contribute to the graph."""
        bound = {row[0] for row in self.db.execute("SELECT id FROM bindings")}
        scopes = {
            course_scope(course, workspace): course.id
            for course in manifests
            for workspace in (DEMO_IDS | bound if course.id == BUILTIN_PROJECT else DEMO_IDS)
        }
        rows = self.db.execute("SELECT workspace, step FROM progress WHERE status='completed'")
        return {(scopes[scope], step) for scope, step in rows if scope in scopes}

    def progress(self, workspace):
        return dict(
            self.db.execute(
                "SELECT step,status FROM progress WHERE workspace=?", (workspace,)
            )
        )

    def set_progress(self, workspace: str, step: str, status: Literal["completed", "learning"]):
        with self.db:
            self.db.execute(
                "INSERT INTO progress VALUES(?,?,?) "
                "ON CONFLICT(workspace,step) DO UPDATE SET status=excluded.status",
                (workspace, step, status),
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
                    "AND json_extract(view,'$.context.graph') IS NULL "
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
            "AND json_extract(view,'$.context.graph') IS NULL "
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
            "AND json_extract(view,'$.context.graph') IS NULL "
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

    def cleanup_pi_sessions(
        self,
        sessions_root: Path,
        valid_courses: set[str],
        valid_zones: set[str],
        *,
        max_archived_age_days: int = 30,
        now: float | None = None,
    ) -> int:
        current_time = time.time() if now is None else now
        cutoff = current_time - max_archived_age_days * 86400
        active_epochs: dict[str, int] = {}
        hash_to_meta: dict[str, tuple[str, int]] = {}
        orphan_scopes: set[str] = set()

        for scope, epoch in self.db.execute("SELECT scope, epoch FROM tutor_sessions").fetchall():
            ep = int(epoch)
            active_epochs[scope] = ep
            if _is_orphan_scope(scope, valid_courses, valid_zones):
                orphan_scopes.add(scope)
            for candidate_epoch in range(0, min(ep + 1, 200)):
                for skill_ver in KNOWN_SKILL_VERSIONS:
                    hash_to_meta[pi_session_dir_name(scope, candidate_epoch, skill_ver)] = (
                        scope,
                        candidate_epoch,
                    )

        for scope, epoch, skill_ver in self.db.execute(
            "SELECT DISTINCT json_extract(view,'$.scope'), "
            "COALESCE(json_extract(view,'$.sessionEpoch'), 0), "
            "json_extract(view,'$.execution.skillVersion') "
            "FROM runs WHERE json_extract(view,'$.scope') IS NOT NULL"
        ).fetchall():
            ep = int(epoch)
            active_epochs.setdefault(scope, ep)
            if ep > active_epochs[scope]:
                active_epochs[scope] = ep
            if _is_orphan_scope(scope, valid_courses, valid_zones):
                orphan_scopes.add(scope)
            skill_candidates = (
                (*KNOWN_SKILL_VERSIONS, skill_ver)
                if isinstance(skill_ver, str) and skill_ver
                else KNOWN_SKILL_VERSIONS
            )
            for sv in skill_candidates:
                hash_to_meta[pi_session_dir_name(scope, ep, sv)] = (scope, ep)

        removed = 0
        if sessions_root.is_dir():
            for entry in list(sessions_root.iterdir()):
                if entry.is_symlink() or not entry.is_dir():
                    continue
                meta = hash_to_meta.get(entry.name)
                if meta is None:
                    marker = entry / "scope.json"
                    if marker.is_file() and not marker.is_symlink():
                        try:
                            raw = json.loads(marker.read_text(encoding="utf-8"))
                            if (
                                isinstance(raw, dict)
                                and isinstance(raw.get("scope"), str)
                                and isinstance(raw.get("epoch"), int)
                                and not isinstance(raw.get("epoch"), bool)
                            ):
                                meta = (raw["scope"], raw["epoch"])
                        except (OSError, ValueError):
                            meta = None
                if meta is None:
                    continue
                scope, epoch = meta
                is_orphan = _is_orphan_scope(scope, valid_courses, valid_zones)
                is_expired_archive = (
                    not is_orphan
                    and epoch < active_epochs.get(scope, 0)
                    and _dir_latest_mtime(entry) < cutoff
                )
                if is_orphan or is_expired_archive:
                    try:
                        shutil.rmtree(entry)
                        removed += 1
                    except OSError:
                        pass

        if orphan_scopes:
            with self.db:
                for scope in orphan_scopes:
                    self.db.execute("DELETE FROM tutor_sessions WHERE scope=?", (scope,))
        return removed

    def clear_all_tutor_sessions(self, sessions_root: Path) -> int:
        removed = 0
        if sessions_root.is_dir():
            for entry in list(sessions_root.iterdir()):
                if entry.is_symlink() or not entry.is_dir():
                    continue
                try:
                    shutil.rmtree(entry)
                    removed += 1
                except OSError:
                    pass
        with self.db:
            self.db.execute("DELETE FROM runs WHERE json_extract(view,'$.context.check') IS NULL")
            self.db.execute("DELETE FROM tutor_sessions")
        return removed
