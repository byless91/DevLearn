"""Offline maintenance commands. No server, Worker, or course code is started."""
import argparse
import os
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from .storage import CURRENT_DB_VERSION

REQUIRED = {
    "runs": "id request_key signature workspace step view",
    "progress": "workspace step status",
    "bindings": "id root identity writable",
    "file_changes": "id workspace kind before_hash after_hash previous state",
    "installed_packs": "id kind version digest info snapshot",
    "tutor_preferences": "id value",
    "knowledge_tags": "name pack_id pack_version node_id",
    "course_drafts": "id revision document published_id",
    "custom_zones": "id revision document",
    "project_digests": "scope source_type source_ref fetched_at manifest payload",
    "knowledge_notes": "pack_id node_id markdown resources updated_at",
    "tutor_sessions": "scope epoch updated_at",
    "node_mastery": "pack_id node_id mastered_at",
}


def validate(db):
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if not 13 <= version <= CURRENT_DB_VERSION:
        raise ValueError("学习库版本不支持")
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("学习库完整性校验失败")
    if db.execute("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view')").fetchone():
        raise ValueError("学习库含非预期结构")
    required = REQUIRED.copy()
    if version >= 14:
        required["knowledge_materials"] = required["knowledge_notes"]
        required["knowledge_notes"] += " legacy"
    if version >= 15:
        required["memory_cards"] = (
            "id pack_id node_id course_id step_id kind title content status source created_at updated_at"
        )
        required["knowledge_fts"] = "doc_key kind pack_id node_id title_tokens body_tokens"
    for table, names in required.items():
        columns = [row[1] for row in db.execute(f"PRAGMA table_info({table})")]
        if columns != names.split():
            raise ValueError(f"学习库表结构不匹配（{table}）")
    return version


def snapshot(source: Path, destination: Path, *, restore=False):
    if destination.exists() or not source.is_file():
        raise ValueError("源文件不存在或目标文件已存在")
    uri = source.resolve().as_uri() + "?mode=ro"
    if restore:
        # immutable ignores sidecars. Only accept standalone rollback-mode snapshots.
        with source.open("rb") as stream:
            header = stream.read(20)
        if header[18:20] != b"\x01\x01" or any(
            Path(str(source) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")
        ):
            raise ValueError("请勿直接恢复运行库或损坏文件。请先 --backup，再用 --restore 恢复独立快照。")
        uri += "&immutable=1"
    with TemporaryDirectory(dir=destination.parent, prefix=".devlearn-copy-") as temp:
        stage = Path(temp) / "snapshot.db"
        with closing(sqlite3.connect(uri, uri=True)) as src, closing(sqlite3.connect(stage)) as db:
            src.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA trusted_schema=OFF")
            if restore:
                validate(src)
            src.backup(db)
            db.execute("PRAGMA journal_mode=DELETE")
            version = validate(db)
            if restore:
                with db:
                    db.execute("UPDATE bindings SET writable=0")
                    db.execute("DELETE FROM file_changes")
                validate(db)
        # No-clobber publication on the same NTFS volume, after both connections close.
        os.link(stage, destination)
    return version


def maintenance(args):
    parser = argparse.ArgumentParser(prog="python -m backend.serve")
    operation = parser.add_mutually_exclusive_group(required=True)
    operation.add_argument("--backup", type=Path)
    operation.add_argument("--restore", type=Path)
    parser.add_argument("--into", type=Path)
    opts = parser.parse_args(args)
    if bool(opts.restore) != bool(opts.into):
        parser.error("恢复须同时指定 --restore 和 --into，备份不使用 --into")
    try:
        if opts.backup:
            directory = Path(os.environ.get("DEVLEARN_DATA_DIR") or Path.home() / ".devlearn")
            source = directory / "learning.db"
            if opts.backup.resolve().parent == directory.resolve():
                raise ValueError("请将备份保存到学习目录以外")
            version = snapshot(source, opts.backup)
            print(f"学习库 v{version} 备份完成。备份含私人数据，请妥善保管。")
        else:
            destination = opts.into
            destination.mkdir(parents=True, exist_ok=True)
            if any(destination.iterdir()):
                raise ValueError("恢复目标必须为空目录")
            version = snapshot(opts.restore, destination / "learning.db", restore=True)
            print(f"学习库 v{version} 已恢复。原练习绑定只读，请用 DEVLEARN_DATA_DIR 指向新目录试开。")
    except (OSError, ValueError, sqlite3.Error) as exc:
        raise SystemExit(f"学习库维护失败（{exc}）") from exc
