#!/usr/bin/env python3
"""Standalone, zero-dependency CLI to initialize, validate, test, compare, and build DevLearn zone bundles."""
from __future__ import annotations

import argparse
import ast
from datetime import date, datetime, timezone
import hashlib
import io
import json
import ntpath
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from typing import Any
from unicodedata import category, normalize
from urllib.parse import urlsplit
import zipfile
import zlib

# --- Contract constants (must stay 100% in sync with backend/app/zone_bundles.py, course.py, knowledge.py) ---

BUNDLE_SCHEMA_VERSION = 1
MAX_BUNDLE_COURSES = 8
MAX_BUNDLE_ENTRIES = 160
MAX_ZIP_UPLOAD_BYTES = 2 * 1024 * 1024
MAX_BUNDLE_UNCOMPRESSED_BYTES = 4 * 1024 * 1024
MAX_BUNDLE_FILE_BYTES = 65_536
MAX_NODE_DOC_BYTES = 32_768
EXERCISE_TIMEOUT_SECONDS = 5
EXERCISE_OUTPUT_LIMIT = 4096

SLUG_RE = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
SEMVER_RE = re.compile(r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")
GRAPH_SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+$")
ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
SHA256_HEX_RE = re.compile(r"^[0-9a-fA-F]{64}$")
HOSTNAME_RE = re.compile(
    r"^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$"
)
RESOURCES_COMMENT_RE = re.compile(r"^\s*<!--\s*devlearn-resources:\s*(\[[\s\S]*?\])\s*-->\s*\r?\n?")

NODE_TYPES = frozenset(
    {"domain", "concept", "framework", "library", "architecture", "pattern", "tool", "project"}
)
EDGE_KINDS = frozenset(
    {"contains", "requires", "uses", "implements", "extends", "alternative_to", "teaches", "related_to"}
)
RESOURCE_KINDS = frozenset({"github", "video", "doc"})
EXERCISE_KINDS = frozenset({"short_answer", "python_code"})
BUILTIN_ZONE_IDS = frozenset({"agent-development", "vibe-coding"})
BUILTIN_COURSE_IDS = frozenset({"mini-agent", "vibe-coding-starter"})

BUNDLE_ALLOWED_KEYS = frozenset(
    {
        "schemaVersion",
        "bundleId",
        "zoneId",
        "title",
        "summary",
        "version",
        "author",
        "license",
        "homepage",
        "repository",
        "tags",
        "exportedAt",
        "courses",
        "filesSha256",
    }
)
BUNDLE_COURSE_META_KEYS = frozenset({"id", "title", "version", "lessonCount", "hasPythonExercise"})
GRAPH_ALLOWED_KEYS = frozenset({"version", "title", "summary", "sources", "nodes", "edges"})
SOURCE_ALLOWED_KEYS = frozenset({"title", "url", "version", "verifiedAt", "rights"})
NODE_ALLOWED_KEYS = frozenset({"id", "title", "type", "summary", "evidence", "projectId"})
EDGE_ALLOWED_KEYS = frozenset({"id", "source", "target", "kind", "reason", "evidence"})
RESOURCE_ALLOWED_KEYS = frozenset({"title", "url", "kind", "note"})
MANIFEST_ALLOWED_KEYS = frozenset(
    {
        "id",
        "title",
        "version",
        "source",
        "rights",
        "starter",
        "question",
        "lessons",
        "knowledgePack",
        "knowledgeVersion",
        "resources",
    }
)
LESSON_ALLOWED_KEYS = frozenset(
    {"id", "title", "objective", "document", "knowledgeIds", "feedback", "checkId", "exercise", "resources"}
)
EXERCISE_ALLOWED_KEYS = frozenset(
    {"kind", "prompt", "answer", "rationale", "starterCode", "testCode", "transferPrompt", "transferPoints"}
)


def _json_bytes(data: Any, *, sort_keys: bool = False) -> bytes:
    return (json.dumps(data, ensure_ascii=False, indent=2, sort_keys=sort_keys) + "\n").encode("utf-8")


def _has_control_chars(value: str) -> bool:
    return any(category(ch) in {"Cc", "Cs"} for ch in value)


def _is_int_strict(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _validate_https_url(value: Any) -> str | None:
    if not isinstance(value, str):
        return "链接必须是文本"
    if (
        not value
        or len(value) > 512
        or "\\" in value
        or any(ch.isspace() or ord(ch) < 32 for ch in value)
    ):
        return "链接必须是合法的 HTTPS 地址（长度 ≤ 512，无空白或控制字符）"
    parsed = urlsplit(value)
    host = parsed.hostname or ""
    if (
        parsed.scheme != "https"
        or parsed.username is not None
        or parsed.password is not None
        or not host
        or not HOSTNAME_RE.fullmatch(host)
    ):
        return "链接必须是合法的 HTTPS 地址（含标准域名且不含账号密码）"
    return None


def _resource_name_valid(value: str, folder: str, extensions: tuple[str, ...]) -> bool:
    if not isinstance(value, str):
        return False
    return bool(
        re.fullmatch(rf"{folder}/[a-zA-Z0-9_-]{{1,48}}\.[a-z]{{2,4}}", value)
        and value.endswith(extensions)
        and not ntpath.isreserved(value.split("/")[-1])
    )


def _file_size_limit(rel_path: str) -> int:
    return MAX_NODE_DOC_BYTES if rel_path.startswith("zone/nodes/") else MAX_BUNDLE_FILE_BYTES


def _is_allowed_bundle_path(rel_path: str) -> bool:
    if rel_path in {"bundle.json", "zone/graph.json"}:
        return True
    parts = rel_path.split("/")
    if len(parts) == 3 and parts[0] == "zone" and parts[1] == "nodes":
        filename = parts[2]
        if not filename.endswith(".md") or ntpath.isreserved(filename):
            return False
        return bool(SLUG_RE.fullmatch(filename[:-3]))
    if len(parts) == 3 and parts[0] == "courses" and parts[2] == "manifest.json":
        return bool(SLUG_RE.fullmatch(parts[1]))
    if len(parts) == 4 and parts[0] == "courses" and SLUG_RE.fullmatch(parts[1]):
        if parts[2] == "starter":
            return _resource_name_valid(f"starter/{parts[3]}", "starter", (".py", ".txt", ".md"))
        if parts[2] == "lessons":
            return _resource_name_valid(f"lessons/{parts[3]}", "lessons", (".md",))
    return False


def _validate_raw_path_segments(raw_path: str, *, allow_trailing_slash: bool = False) -> list[str] | None:
    if not raw_path or "\0" in raw_path or "\\" in raw_path or raw_path.startswith("/") or ":" in raw_path:
        return None
    if _has_control_chars(raw_path):
        return None
    trimmed = raw_path[:-1] if (allow_trailing_slash and raw_path.endswith("/")) else raw_path
    if not trimmed:
        return None
    segments = trimmed.split("/")
    for seg in segments:
        if not seg or seg in {".", ".."} or ntpath.isreserved(seg):
            return None
    return segments


def _is_reparse_or_symlink(info: os.stat_result) -> bool:
    file_attrs = getattr(info, "st_file_attributes", 0)
    reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x0400)
    return stat.S_ISLNK(info.st_mode) or bool(file_attrs & reparse_flag)


def _check_safe_host_path(path: Path, *, missing_leaf: bool = False) -> Path:
    resolved = Path(os.path.abspath(path))
    data_dirs = [Path.home() / ".devlearn"]
    if env_dir := os.environ.get("DEVLEARN_DATA_DIR"):
        data_dirs.append(Path(os.path.abspath(env_dir)))
    for data_dir in data_dirs:
        if resolved.is_relative_to(data_dir):
            raise ValueError("请选择独立创作目录，不能使用 DevLearn 应用数据目录")
    for part in [*reversed(resolved.parents), resolved]:
        try:
            info = part.lstat()
        except FileNotFoundError:
            if missing_leaf and part == resolved:
                break
            raise ValueError(f"指定路径或其父目录不存在：{resolved}") from None
        if _is_reparse_or_symlink(info):
            raise ValueError(f"指定路径及其父目录不能是符号链接或重解析点：{part}")
    return resolved


class IssueCollector:
    def __init__(self) -> None:
        self.errors: list[dict[str, str]] = []
        self.warnings: list[dict[str, str]] = []

    def error(self, code: str, path: str, field: str, message: str, hint: str = "") -> None:
        self.errors.append(
            {"code": code, "path": path, "field": field, "message": message, "hint": hint}
        )

    def warn(self, code: str, path: str, field: str, message: str, hint: str = "") -> None:
        self.warnings.append(
            {"code": code, "path": path, "field": field, "message": message, "hint": hint}
        )


def _check_extra_keys(
    issues: IssueCollector,
    obj: dict[str, Any],
    allowed: frozenset[str],
    path: str,
    prefix: str = "",
) -> None:
    extra = sorted(set(obj.keys()) - allowed)
    for key in extra:
        field = f"{prefix}.{key}" if prefix else key
        issues.error(
            "extra_field",
            path,
            field,
            f"包含未声明的额外字段：{key}",
            f"移除字段 {key}；该对象仅允许：{', '.join(sorted(allowed))}",
        )


def _validate_resource_list(
    issues: IssueCollector,
    items: Any,
    path: str,
    field_prefix: str,
) -> list[dict[str, str]]:
    if not isinstance(items, list):
        issues.error("invalid_type", path, field_prefix, "学习资源列表必须是 JSON 数组", "改为 [...]")
        return []
    if len(items) > 8:
        issues.error("limit_exceeded", path, field_prefix, "学习资源链接超过 8 条上限", "精简至 ≤ 8 条")
    parsed: list[dict[str, str]] = []
    for idx, item in enumerate(items[:8]):
        prefix = f"{field_prefix}[{idx}]"
        if not isinstance(item, dict):
            issues.error("invalid_type", path, prefix, "资源条目必须是 JSON 对象", "")
            continue
        _check_extra_keys(issues, item, RESOURCE_ALLOWED_KEYS, path, prefix)
        title = item.get("title")
        if not isinstance(title, str) or not (1 <= len(title.strip()) <= 80):
            issues.error("invalid_field", path, f"{prefix}.title", "资源标题须为 1–80 字符的非空文本", "")
            title_clean = ""
        else:
            title_clean = title.strip()
        url = item.get("url")
        if isinstance(url, str):
            url_clean = url.strip()
            url_err = _validate_https_url(url_clean)
        else:
            url_clean = ""
            url_err = "链接必须是文本"
        if url_err:
            issues.error("invalid_url", path, f"{prefix}.url", url_err, "使用合法的 https:// 链接")
        kind = item.get("kind")
        kind_clean = kind.strip() if isinstance(kind, str) else ""
        if kind_clean not in RESOURCE_KINDS:
            issues.error(
                "invalid_enum",
                path,
                f"{prefix}.kind",
                f"无效的资源类型：{kind!r}",
                f"仅允许：{', '.join(sorted(RESOURCE_KINDS))}",
            )
        note = item.get("note", "")
        if not isinstance(note, str) or len(note.strip()) > 240:
            issues.error("invalid_field", path, f"{prefix}.note", "资源说明须为 ≤ 240 字符的文本", "")
            note_clean = ""
        else:
            note_clean = note.strip()
        parsed.append({"title": title_clean, "url": url_clean, "kind": kind_clean, "note": note_clean})
    return parsed


def _load_directory_files(root: Path, issues: IssueCollector) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    seen_lower: set[str] = set()
    total = 0
    pending = [root]
    while pending:
        directory = pending.pop()
        for entry in sorted(directory.iterdir(), key=lambda p: p.name):
            rel = entry.relative_to(root).as_posix()
            parts = _validate_raw_path_segments(rel)
            if parts is None:
                issues.error("invalid_path", rel, "", f"包含不安全路径或 Windows 保留名：{rel}", "仅使用安全 ASCII 路径")
                continue
            folded = rel.lower()
            if folded in seen_lower:
                issues.error("duplicate_path", rel, "", f"存在大小写冲突的重复路径：{rel}", "确保路径忽略大小写唯一")
                continue
            seen_lower.add(folded)
            info = entry.lstat()
            if _is_reparse_or_symlink(info):
                issues.error("symlink_forbidden", rel, "", f"源目录不能包含符号链接或重解析点：{rel}", "替换为普通文件或移除")
                continue
            if stat.S_ISDIR(info.st_mode):
                allowed_dir = rel in {"zone", "zone/nodes", "courses"} or (
                    len(parts) in {2, 3}
                    and parts[0] == "courses"
                    and bool(SLUG_RE.fullmatch(parts[1]))
                    and (len(parts) == 2 or parts[2] in {"lessons", "starter"})
                )
                if not allowed_dir:
                    issues.error(
                        "undeclared_directory",
                        rel,
                        "",
                        f"源目录包含未声明的目录：{rel}",
                        "仅允许 zone/、zone/nodes/、courses/<course-id>/{lessons,starter}/",
                    )
                    continue
                pending.append(entry)
                continue
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                issues.error("invalid_file_type", rel, "", f"包含硬链接或非普通文件：{rel}", "替换为独立普通文件")
                continue
            if not _is_allowed_bundle_path(rel):
                issues.error(
                    "path_not_whitelisted",
                    rel,
                    "",
                    f"文件路径不在白名单内：{rel}",
                    "移除未声明文件，或将文件改名为合法 ASCII 路径",
                )
                continue
            limit = _file_size_limit(rel)
            if info.st_size > limit:
                issues.error(
                    "file_too_large",
                    rel,
                    "",
                    f"文件 {rel} 超过大小上限（{info.st_size} > {limit} 字节）",
                    f"精简文件内容至 ≤ {limit} 字节",
                )
                continue
            with entry.open("rb") as stream:
                raw = stream.read(limit + 1)
            if len(raw) > limit:
                issues.error("file_too_large", rel, "", f"文件 {rel} 超过大小上限（> {limit} 字节）", "")
                continue
            files[rel] = raw
            total += len(raw)
    if len(files) > MAX_BUNDLE_ENTRIES:
        issues.error("too_many_entries", ".", "", f"文件数超过 {MAX_BUNDLE_ENTRIES} 个上限（当前 {len(files)}）", "")
    if total > MAX_BUNDLE_UNCOMPRESSED_BYTES:
        issues.error(
            "bundle_too_large",
            ".",
            "",
            f"解压总体积超过 4 MiB 安全上限（当前 {total} 字节）",
            "精简大章节或拆分为多个专区包",
        )
    return files


def _load_zip_files(raw_zip: bytes, issues: IssueCollector) -> dict[str, bytes]:
    if not raw_zip:
        issues.error("empty_zip", ".", "", "ZIP 文件为空", "")
        return {}
    if len(raw_zip) > MAX_ZIP_UPLOAD_BYTES:
        issues.error("zip_too_large", ".", "", f"ZIP 压缩体积超过 2 MiB 上限（{len(raw_zip)} 字节）", "")
        return {}
    try:
        archive = zipfile.ZipFile(io.BytesIO(raw_zip), mode="r")
    except (zipfile.BadZipFile, OSError, zlib.error):
        issues.error("bad_zip", ".", "", "无效的 ZIP 压缩包格式", "")
        return {}

    files: dict[str, bytes] = {}
    with archive:
        infos = archive.infolist()
        if not infos:
            issues.error("empty_zip", ".", "", "压缩包为空", "")
            return {}
        if len(infos) > MAX_BUNDLE_ENTRIES:
            issues.error("too_many_entries", ".", "", f"压缩包条目数超过 {MAX_BUNDLE_ENTRIES} 个上限", "")
            return {}

        file_entries: list[tuple[zipfile.ZipInfo, list[str]]] = []
        for info in infos:
            if info.flag_bits & 0x1:
                issues.error("encrypted_zip", info.filename, "", "不支持加密的 ZIP 压缩包", "")
                continue
            unix_mode = (info.external_attr >> 16) & 0o170000
            if unix_mode == 0o120000:
                issues.error("symlink_forbidden", info.filename, "", "压缩包不能包含符号链接条目", "")
                continue
            if info.is_dir():
                if _validate_raw_path_segments(info.filename, allow_trailing_slash=True) is None:
                    issues.error("invalid_path", info.filename, "", f"压缩包包含不安全目录路径：{info.filename}", "")
                continue
            segs = _validate_raw_path_segments(info.filename, allow_trailing_slash=False)
            if segs is None:
                issues.error("invalid_path", info.filename, "", f"压缩包包含不安全路径：{info.filename}", "")
                continue
            file_entries.append((info, segs))

        if not file_entries:
            issues.error("empty_zip", ".", "", "压缩包内未找到任何文件", "")
            return {}

        # Match backend single clean top-level folder strip
        if all(len(segs) >= 2 for _, segs in file_entries):
            top_prefixes = {segs[0] for _, segs in file_entries}
            if len(top_prefixes) == 1:
                only_prefix = next(iter(top_prefixes))
                stripped_names = {"/".join(segs[1:]) for _, segs in file_entries}
                if only_prefix not in {"zone", "courses"} and "bundle.json" in stripped_names:
                    file_entries = [(info, segs[1:]) for info, segs in file_entries]

        seen_lower: set[str] = set()
        total_uncompressed = 0
        for info, segs in file_entries:
            rel_path = "/".join(segs)
            lowered = rel_path.lower()
            if lowered in seen_lower:
                issues.error("duplicate_path", rel_path, "", f"压缩包内存在重复路径：{rel_path}", "")
                continue
            seen_lower.add(lowered)
            if not _is_allowed_bundle_path(rel_path):
                issues.error("path_not_whitelisted", rel_path, "", f"压缩包包含不在白名单内的文件路径：{rel_path}", "")
                continue
            limit = _file_size_limit(rel_path)
            chunks: list[bytes] = []
            file_bytes = 0
            try:
                with archive.open(info, mode="r") as member:
                    while True:
                        chunk = member.read(8192)
                        if not chunk:
                            break
                        file_bytes += len(chunk)
                        total_uncompressed += len(chunk)
                        if total_uncompressed > MAX_BUNDLE_UNCOMPRESSED_BYTES:
                            issues.error("bundle_too_large", rel_path, "", "专区包解压总体积超过 4 MiB 安全上限", "")
                            return files
                        if file_bytes > limit:
                            issues.error("file_too_large", rel_path, "", f"文件 {rel_path} 超过大小上限", "")
                            chunks = []
                            break
                        chunks.append(chunk)
            except (zipfile.BadZipFile, RuntimeError, OSError, zlib.error):
                issues.error("corrupt_entry", rel_path, "", f"压缩包文件 {rel_path} 损坏或无法解压", "")
                continue
            if chunks or file_bytes == 0:
                files[rel_path] = b"".join(chunks)
    return files


def _decode_utf8(rel_path: str, raw: bytes, issues: IssueCollector) -> str | None:
    limit = _file_size_limit(rel_path)
    if len(raw) > limit:
        issues.error("file_too_large", rel_path, "", f"文件 {rel_path} 超过大小上限", "")
        return None
    if b"\0" in raw:
        issues.error("null_byte", rel_path, "", f"文件 {rel_path} 包含非法空字符", "")
        return None
    try:
        return raw.decode("utf-8-sig").replace("\r\n", "\n")
    except UnicodeDecodeError:
        issues.error("invalid_utf8", rel_path, "", f"文件 {rel_path} 必须是合法的 UTF-8 文本", "")
        return None


def _parse_json_dict(rel_path: str, text: str, issues: IssueCollector) -> dict[str, Any] | None:
    try:
        obj = json.loads(text)
    except json.JSONDecodeError as exc:
        issues.error(
            "invalid_json",
            rel_path,
            "",
            f"{rel_path} 不是有效 JSON（第 {exc.lineno} 行，第 {exc.colno} 列）",
            "检查逗号、引号与括号配对",
        )
        return None
    if not isinstance(obj, dict):
        issues.error("invalid_json", rel_path, "", f"{rel_path} 必须是 JSON 对象", "")
        return None
    return obj


def _clean_manifest_text(
    issues: IssueCollector,
    obj: dict[str, Any],
    key: str,
    path: str,
    *,
    required: bool,
    min_len: int,
    max_len: int,
    default: str = "",
) -> str:
    if key not in obj:
        if required:
            issues.error("missing_field", path, key, f"缺少必填字段：{key}", "")
        return default
    raw = obj[key]
    if not isinstance(raw, str):
        issues.error("invalid_type", path, key, f"{key} 必须是文本", "")
        return default
    cleaned = normalize("NFC", raw.strip())
    if _has_control_chars(cleaned):
        issues.error("control_chars", path, key, f"字段 {key} 不能包含控制字符", "移除换行或不可见控制字符")
    if len(cleaned) < min_len or len(cleaned) > max_len:
        issues.error("invalid_length", path, key, f"字段 {key} 长度须在 {min_len}–{max_len} 字符内（当前 {len(cleaned)}）", "")
    return cleaned


def _validate_bundle_manifest(
    obj: dict[str, Any],
    files: dict[str, bytes],
    *,
    strict_derived: bool,
    issues: IssueCollector,
) -> dict[str, Any]:
    path = "bundle.json"
    _check_extra_keys(issues, obj, BUNDLE_ALLOWED_KEYS, path)

    schema_ver = obj.get("schemaVersion", BUNDLE_SCHEMA_VERSION)
    if not (_is_int_strict(schema_ver) and schema_ver == BUNDLE_SCHEMA_VERSION):
        issues.error("invalid_field", path, "schemaVersion", "schemaVersion 必须为整数 1", '设置为 "schemaVersion": 1')

    bundle_id = obj.get("bundleId")
    if not isinstance(bundle_id, str) or not SLUG_RE.fullmatch(bundle_id):
        issues.error("invalid_id", path, "bundleId", f"无效的 bundleId：{bundle_id!r}", "须匹配 ^[a-z][a-z0-9-]{0,39}$")
        bundle_id = ""

    zone_id = obj.get("zoneId")
    if not isinstance(zone_id, str) or not SLUG_RE.fullmatch(zone_id):
        issues.error("invalid_id", path, "zoneId", f"无效的 zoneId：{zone_id!r}", "须匹配 ^[a-z][a-z0-9-]{0,39}$")
        zone_id = ""
    elif zone_id in BUILTIN_ZONE_IDS:
        issues.warn(
            "builtin_zone_collision",
            path,
            "zoneId",
            f"zoneId '{zone_id}' 与内置专区重名，导入时将只能另存副本而无法覆盖升级",
            "独立新作请改用自定义 zoneId",
        )

    title = _clean_manifest_text(issues, obj, "title", path, required=True, min_len=1, max_len=64)
    summary = _clean_manifest_text(issues, obj, "summary", path, required=False, min_len=0, max_len=240, default="")

    version = obj.get("version")
    if not isinstance(version, str) or not SEMVER_RE.fullmatch(version):
        issues.error("invalid_version", path, "version", f"无效的版本号：{version!r}", "使用三段语义化版本如 1.0.0")
        version = ""

    author = _clean_manifest_text(issues, obj, "author", path, required=True, min_len=1, max_len=80)
    license_text = _clean_manifest_text(issues, obj, "license", path, required=True, min_len=1, max_len=64)

    cleaned_urls: dict[str, str | None] = {}
    for url_field in ("homepage", "repository"):
        raw_url = obj.get(url_field)
        if raw_url is None:
            cleaned_urls[url_field] = None
        elif isinstance(raw_url, str):
            stripped = raw_url.strip()
            if not stripped:
                cleaned_urls[url_field] = None
            else:
                err = _validate_https_url(stripped)
                if err:
                    issues.error("invalid_url", path, url_field, err, "改为合法 https:// 链接或删除该字段")
                cleaned_urls[url_field] = stripped
        else:
            issues.error("invalid_type", path, url_field, f"{url_field} 必须是文本或 null", "")
            cleaned_urls[url_field] = None

    raw_tags = obj.get("tags", [])
    cleaned_tags: list[str] = []
    if raw_tags is None:
        raw_tags = []
    if not isinstance(raw_tags, list):
        issues.error("invalid_type", path, "tags", "tags 必须是字符串数组", "")
    else:
        seen_tags: set[str] = set()
        for idx, item in enumerate(raw_tags):
            if not isinstance(item, str):
                issues.error("invalid_type", path, f"tags[{idx}]", "标签必须是文本", "")
                continue
            tag = normalize("NFC", item.strip())
            if not tag:
                continue
            if len(tag) > 32 or _has_control_chars(tag):
                issues.error("invalid_field", path, f"tags[{idx}]", "每个标签长度需在 1–32 字符内且不含控制字符", "")
                continue
            if tag not in seen_tags:
                seen_tags.add(tag)
                cleaned_tags.append(tag)
        if len(cleaned_tags) > 12:
            issues.error("limit_exceeded", path, "tags", "标签数量不能超过 12 个", "")

    exported_at = ""
    if strict_derived:
        exported_at = _clean_manifest_text(issues, obj, "exportedAt", path, required=True, min_len=1, max_len=64)
        raw_courses = obj.get("courses", [])
        if not isinstance(raw_courses, list) or len(raw_courses) > MAX_BUNDLE_COURSES:
            issues.error("invalid_field", path, "courses", f"courses 必须是长度 ≤ {MAX_BUNDLE_COURSES} 的数组", "")
        else:
            for idx, item in enumerate(raw_courses):
                prefix = f"courses[{idx}]"
                if not isinstance(item, dict):
                    issues.error("invalid_type", path, prefix, "课程摘要必须是 JSON 对象", "")
                    continue
                _check_extra_keys(issues, item, BUNDLE_COURSE_META_KEYS, path, prefix)
                cid = item.get("id")
                if not isinstance(cid, str) or not SLUG_RE.fullmatch(cid):
                    issues.error("invalid_id", path, f"{prefix}.id", f"无效的课程 ID：{cid!r}", "")
                ctitle = item.get("title")
                if not isinstance(ctitle, str) or not (1 <= len(ctitle) <= 80):
                    issues.error("invalid_field", path, f"{prefix}.title", "课程摘要标题须为 1–80 字符", "")
                cver = item.get("version")
                if not isinstance(cver, str) or not SEMVER_RE.fullmatch(cver):
                    issues.error("invalid_version", path, f"{prefix}.version", f"无效的课程摘要版本：{cver!r}", "")
                lcnt = item.get("lessonCount")
                if not _is_int_strict(lcnt) or not (1 <= lcnt <= 12):
                    issues.error("invalid_field", path, f"{prefix}.lessonCount", "lessonCount 须为 1–12 整数", "")
                if not isinstance(item.get("hasPythonExercise"), bool):
                    issues.error("invalid_type", path, f"{prefix}.hasPythonExercise", "hasPythonExercise 须为布尔值", "")

        raw_hashes = obj.get("filesSha256", {})
        if not isinstance(raw_hashes, dict):
            issues.error("invalid_type", path, "filesSha256", "filesSha256 必须是 JSON 对象", "")
        else:
            if len(raw_hashes) > MAX_BUNDLE_ENTRIES:
                issues.error("limit_exceeded", path, "filesSha256", "校验表条目数量超过上限", "")
            bad_hash_format = False
            for k, digest in raw_hashes.items():
                if not isinstance(k, str) or not isinstance(digest, str) or not SHA256_HEX_RE.fullmatch(digest):
                    issues.error("invalid_hash", path, f"filesSha256.{k}", f"文件摘要格式无效：{k}", "")
                    bad_hash_format = True
            if raw_hashes and not bad_hash_format:
                non_manifest = {k for k in files if k != "bundle.json"}
                expected = set(raw_hashes.keys())
                if expected != non_manifest:
                    issues.error(
                        "sha256_mismatch",
                        path,
                        "filesSha256",
                        "专区包文件列表与 filesSha256 校验表不一致",
                        "使用 devlearn_pack.py build 重新构建专区包",
                    )
                else:
                    for rel_path, expected_hash in sorted(raw_hashes.items()):
                        actual_hash = hashlib.sha256(files[rel_path]).hexdigest()
                        if actual_hash != expected_hash.lower():
                            issues.error(
                                "sha256_mismatch",
                                rel_path,
                                "filesSha256",
                                f"文件 {rel_path} 的 SHA-256 校验失败，内容可能已被篡改",
                                "使用 devlearn_pack.py build 重新构建专区包",
                            )

    return {
        "schemaVersion": BUNDLE_SCHEMA_VERSION,
        "bundleId": bundle_id,
        "zoneId": zone_id,
        "title": title,
        "summary": summary,
        "version": version,
        "author": author,
        "license": license_text,
        "homepage": cleaned_urls["homepage"],
        "repository": cleaned_urls["repository"],
        "tags": cleaned_tags,
        "exportedAt": exported_at,
    }


def _validate_graph(
    obj: dict[str, Any],
    *,
    strict_derived: bool,
    issues: IssueCollector,
) -> dict[str, Any]:
    path = "zone/graph.json"
    _check_extra_keys(issues, obj, GRAPH_ALLOWED_KEYS, path)

    if strict_derived:
        ver = obj.get("version", "1.0.0")
        if not isinstance(ver, str) or not GRAPH_SEMVER_RE.fullmatch(ver.strip()):
            issues.error("invalid_version", path, "version", f"无效的图谱版本：{ver!r}", "如 1.0.0")
        title = obj.get("title")
        if not isinstance(title, str) or not (1 <= len(title.strip()) <= 64):
            issues.error("invalid_field", path, "title", "图谱标题须为 1–64 字符", "")
        summary = obj.get("summary", "")
        if not isinstance(summary, str) or len(summary.strip()) > 240:
            issues.error("invalid_field", path, "summary", "图谱简介须为 ≤ 240 字符", "")

    raw_sources = obj.get("sources", {})
    source_keys: set[str] = set()
    if not isinstance(raw_sources, dict):
        issues.error("invalid_type", path, "sources", "sources 必须是 JSON 对象", "")
    else:
        if len(raw_sources) > 60:
            issues.error("limit_exceeded", path, "sources", "引证来源超过 60 条上限", "")
        for s_key, s_val in raw_sources.items():
            prefix = f"sources.{s_key}"
            if not isinstance(s_key, str):
                issues.error("invalid_type", path, prefix, "来源键必须是文本", "")
                continue
            source_keys.add(s_key)
            if not isinstance(s_val, dict):
                issues.error("invalid_type", path, prefix, "引证来源值必须是 JSON 对象", "")
                continue
            _check_extra_keys(issues, s_val, SOURCE_ALLOWED_KEYS, path, prefix)
            stitle = s_val.get("title")
            if not isinstance(stitle, str) or not (1 <= len(stitle.strip()) <= 160):
                issues.error("invalid_field", path, f"{prefix}.title", "来源标题须为 1–160 字符", "")
            surl = s_val.get("url")
            if isinstance(surl, str):
                err = _validate_https_url(surl.strip())
            else:
                err = "链接必须是文本"
            if err:
                issues.error("invalid_url", path, f"{prefix}.url", err, "使用合法 https:// 链接")
            sver = s_val.get("version", "自定义")
            if not isinstance(sver, str) or not (1 <= len(sver.strip()) <= 100):
                issues.error("invalid_field", path, f"{prefix}.version", "来源版本须为 1–100 字符", "")
            sdate = s_val.get("verifiedAt")
            if sdate is not None:
                if not isinstance(sdate, str):
                    issues.error("invalid_date", path, f"{prefix}.verifiedAt", "verifiedAt 须为 YYYY-MM-DD 日期字符串", "")
                else:
                    sdate_clean = sdate.strip()
                    if not ISO_DATE_RE.fullmatch(sdate_clean):
                        issues.error("invalid_date", path, f"{prefix}.verifiedAt", f"无效日期：{sdate!r}", "格式须为 YYYY-MM-DD")
                    else:
                        try:
                            date.fromisoformat(sdate_clean)
                        except ValueError:
                            issues.error("invalid_date", path, f"{prefix}.verifiedAt", f"无效日期：{sdate!r}", "格式须为 YYYY-MM-DD")
            srights = s_val.get("rights", "用户自建引证")
            if not isinstance(srights, str) or not (1 <= len(srights.strip()) <= 160):
                issues.error("invalid_field", path, f"{prefix}.rights", "来源版权说明须为 1–160 字符", "")

    raw_nodes = obj.get("nodes")
    node_ids: set[str] = set()
    parsed_nodes: list[dict[str, Any]] = []
    if not isinstance(raw_nodes, list) or not (1 <= len(raw_nodes) <= 60):
        issues.error("invalid_field", path, "nodes", "nodes 必须是包含 1–60 个节点的数组", "")
    else:
        for idx, node in enumerate(raw_nodes):
            prefix = f"nodes[{idx}]"
            if not isinstance(node, dict):
                issues.error("invalid_type", path, prefix, "节点必须是 JSON 对象", "")
                continue
            _check_extra_keys(issues, node, NODE_ALLOWED_KEYS, path, prefix)
            nid = node.get("id")
            nid_clean = nid.strip() if isinstance(nid, str) else ""
            if not isinstance(nid, str) or not SLUG_RE.fullmatch(nid_clean):
                issues.error("invalid_id", path, f"{prefix}.id", f"无效的节点 ID：{nid!r}", "须匹配 ^[a-z][a-z0-9-]{0,39}$")
            elif nid_clean in node_ids:
                issues.error("duplicate_id", path, f"{prefix}.id", f"知识节点 ID 重复：{nid_clean}", "")
            else:
                node_ids.add(nid_clean)

            ntitle = node.get("title")
            if not isinstance(ntitle, str) or not (1 <= len(ntitle.strip()) <= 64):
                issues.error("invalid_field", path, f"{prefix}.title", "节点标题须为 1–64 字符", "")

            ntype = node.get("type")
            ntype_clean = ntype.strip() if isinstance(ntype, str) else ""
            if ntype_clean not in NODE_TYPES:
                issues.error(
                    "invalid_enum",
                    path,
                    f"{prefix}.type",
                    f"无效的节点类型：{ntype!r}",
                    f"仅允许：{', '.join(sorted(NODE_TYPES))}",
                )

            nsummary = node.get("summary")
            if not isinstance(nsummary, str) or not (1 <= len(nsummary.strip()) <= 200):
                issues.error("invalid_field", path, f"{prefix}.summary", "节点摘要须为 1–200 字符", "")

            nev = node.get("evidence", [])
            if not isinstance(nev, list) or len(nev) > 4:
                issues.error("invalid_field", path, f"{prefix}.evidence", "evidence 须为最多 4 项的数组", "")
            else:
                cleaned_ev: list[str] = []
                for e_idx, ev in enumerate(nev):
                    if not isinstance(ev, str):
                        issues.error("invalid_type", path, f"{prefix}.evidence[{e_idx}]", "引证键必须是文本", "")
                    else:
                        cleaned_ev.append(ev.strip())
                if len(set(cleaned_ev)) != len(cleaned_ev):
                    issues.error("duplicate_evidence", path, f"{prefix}.evidence", f"节点 {nid_clean} 的引证键存在重复", "")
                missing_ev = sorted(set(cleaned_ev) - source_keys)
                if missing_ev:
                    issues.error(
                        "unknown_evidence",
                        path,
                        f"{prefix}.evidence",
                        f"节点 {nid_clean} 引用了不存在的来源：{missing_ev[0]}",
                        "在 zone/graph.json 的 sources 中补充该来源键",
                    )

            proj_id = node.get("projectId")
            proj_clean: str | None = None
            if proj_id is not None:
                if not isinstance(proj_id, str) or not SLUG_RE.fullmatch(proj_id.strip()):
                    issues.error("invalid_id", path, f"{prefix}.projectId", f"无效的 projectId：{proj_id!r}", "")
                else:
                    proj_clean = proj_id.strip()
                    if ntype_clean != "project":
                        issues.error(
                            "project_binding_type",
                            path,
                            f"{prefix}.projectId",
                            f"仅项目节点（type='project'）可绑定课程：{nid_clean}",
                            '将节点 type 改为 "project" 或移除 projectId',
                        )
            parsed_nodes.append({"id": nid_clean, "title": (ntitle or "").strip() if isinstance(ntitle, str) else "", "type": ntype_clean, "projectId": proj_clean})

    raw_edges = obj.get("edges", [])
    seen_edges: set[str] = set()
    if not isinstance(raw_edges, list) or len(raw_edges) > 200:
        issues.error("invalid_field", path, "edges", "edges 须为最多 200 条关系的数组", "")
    else:
        for idx, edge in enumerate(raw_edges):
            prefix = f"edges[{idx}]"
            if not isinstance(edge, dict):
                issues.error("invalid_type", path, prefix, "关系必须是 JSON 对象", "")
                continue
            _check_extra_keys(issues, edge, EDGE_ALLOWED_KEYS, path, prefix)
            eid = edge.get("id")
            eid_clean = eid.strip() if isinstance(eid, str) else ""
            if not isinstance(eid, str) or len(eid_clean) > 100:
                issues.error("invalid_field", path, f"{prefix}.id", "关系 id 须为 ≤ 100 字符的文本", "")
            src = edge.get("source")
            src_clean = src.strip() if isinstance(src, str) else ""
            if not isinstance(src, str) or not SLUG_RE.fullmatch(src_clean):
                issues.error("invalid_id", path, f"{prefix}.source", f"无效的起点节点 ID：{src!r}", "")
            tgt = edge.get("target")
            tgt_clean = tgt.strip() if isinstance(tgt, str) else ""
            if not isinstance(tgt, str) or not SLUG_RE.fullmatch(tgt_clean):
                issues.error("invalid_id", path, f"{prefix}.target", f"无效的终点节点 ID：{tgt!r}", "")
            kind = edge.get("kind")
            kind_clean = kind.strip() if isinstance(kind, str) else ""
            if kind_clean not in EDGE_KINDS:
                issues.error(
                    "invalid_enum",
                    path,
                    f"{prefix}.kind",
                    f"无效的关系类型：{kind!r}",
                    f"仅允许：{', '.join(sorted(EDGE_KINDS))}",
                )
            reason = edge.get("reason")
            if not isinstance(reason, str) or not (1 <= len(reason.strip()) <= 200):
                issues.error("invalid_field", path, f"{prefix}.reason", "关系理由须为 1–200 字符", "")

            if src_clean and tgt_clean:
                if src_clean not in node_ids or tgt_clean not in node_ids or src_clean == tgt_clean:
                    issues.error(
                        "invalid_edge_endpoint",
                        path,
                        prefix,
                        f"无效关系端点：{eid_clean or prefix}（{src_clean} -> {tgt_clean}）",
                        "source 和 target 必须均存在于 nodes 中且不能相同",
                    )
            if src_clean and kind_clean in EDGE_KINDS and tgt_clean:
                expected_id = f"{src_clean}.{kind_clean}.{tgt_clean}"
                if eid_clean != expected_id:
                    issues.error(
                        "invalid_edge_id",
                        path,
                        f"{prefix}.id",
                        f"不规范的关系 ID：{eid_clean!r}（应为 {expected_id!r}）",
                        f'将 id 改为 "{expected_id}"',
                    )
                elif expected_id in seen_edges:
                    issues.error("duplicate_edge", path, f"{prefix}.id", f"重复的关系 ID：{expected_id}", "")
                else:
                    seen_edges.add(expected_id)

            eev = edge.get("evidence", [])
            if not isinstance(eev, list) or len(eev) > 4:
                issues.error("invalid_field", path, f"{prefix}.evidence", "关系 evidence 须为最多 4 项的数组", "")
            else:
                cleaned_ev = []
                for e_idx, ev in enumerate(eev):
                    if not isinstance(ev, str):
                        issues.error("invalid_type", path, f"{prefix}.evidence[{e_idx}]", "引证键必须是文本", "")
                    else:
                        cleaned_ev.append(ev.strip())
                if len(set(cleaned_ev)) != len(cleaned_ev):
                    issues.error("duplicate_evidence", path, f"{prefix}.evidence", f"关系 {eid_clean} 的引证键存在重复", "")
                missing_ev = sorted(set(cleaned_ev) - source_keys)
                if missing_ev:
                    issues.error(
                        "unknown_evidence",
                        path,
                        f"{prefix}.evidence",
                        f"关系 {eid_clean} 引用了不存在的来源：{missing_ev[0]}",
                        "在 zone/graph.json 的 sources 中补充该来源键",
                    )

    return {"nodeIds": node_ids, "nodes": parsed_nodes, "edgeCount": len(raw_edges) if isinstance(raw_edges, list) else 0}


def _validate_exercise(
    exercise: Any,
    path: str,
    prefix: str,
    issues: IssueCollector,
) -> dict[str, Any] | None:
    if exercise is None:
        return None
    if not isinstance(exercise, dict):
        issues.error("invalid_type", path, prefix, "exercise 必须是 JSON 对象或 null", "")
        return None
    _check_extra_keys(issues, exercise, EXERCISE_ALLOWED_KEYS, path, prefix)

    kind = exercise.get("kind", "short_answer")
    if kind not in EXERCISE_KINDS:
        issues.error(
            "invalid_enum",
            path,
            f"{prefix}.kind",
            f"无效的自测题类型：{kind!r}",
            "仅允许 short_answer 或 python_code",
        )
        kind = "short_answer"

    limits = {
        "prompt": (1, 1200),
        "answer": (0, 2000),
        "rationale": (0, 2000),
        "starterCode": (0, 16_000),
        "testCode": (0, 16_000),
        "transferPrompt": (0, 600),
        "transferPoints": (0, 1200),
    }
    values: dict[str, str] = {}
    for field_name, (min_len, max_len) in limits.items():
        if field_name == "prompt" and field_name not in exercise:
            issues.error("missing_field", path, f"{prefix}.prompt", "自测题缺少必填字段 prompt", "")
            values[field_name] = ""
            continue
        raw = exercise.get(field_name, "")
        if not isinstance(raw, str):
            issues.error("invalid_type", path, f"{prefix}.{field_name}", f"{field_name} 必须是文本", "")
            values[field_name] = ""
            continue
        if "\0" in raw:
            issues.error("null_byte", path, f"{prefix}.{field_name}", "自测题内容不能包含空字符", "")
        if len(raw) < min_len or len(raw) > max_len:
            issues.error(
                "invalid_length",
                path,
                f"{prefix}.{field_name}",
                f"{field_name} 长度须在 {min_len}–{max_len} 字符内（当前 {len(raw)}）",
                "",
            )
        values[field_name] = raw

    if not values["prompt"].strip():
        issues.error("empty_field", path, f"{prefix}.prompt", "请填写题干", "")
    if kind == "short_answer":
        if not values["answer"].strip():
            issues.error("empty_field", path, f"{prefix}.answer", "简答自测必须填写参考答案", "")
    else:
        if not values["starterCode"].strip():
            issues.error("empty_field", path, f"{prefix}.starterCode", "Python 代码题必须填写初始代码 starterCode", "")
        if not values["testCode"].strip():
            issues.error("empty_field", path, f"{prefix}.testCode", "Python 代码题必须填写测试脚本 testCode", "")
        if not values["answer"].strip():
            issues.warn(
                "missing_reference_answer",
                path,
                f"{prefix}.answer",
                "Python 代码题未填写参考实现 answer，无法自动双向验证测试脚本是否可全通过",
                "建议补充完整参考实现到 answer 字段（Guided 模式下不会泄露给学习者）",
            )
    return {"kind": kind, **values}


def _validate_bundle_data(
    files: dict[str, bytes],
    *,
    strict_derived: bool,
    issues: IssueCollector,
) -> dict[str, Any]:
    if len(files) > MAX_BUNDLE_ENTRIES:
        issues.error("too_many_entries", ".", "", f"专区包文件数量超过 {MAX_BUNDLE_ENTRIES} 个上限", "")
    if sum(len(raw) for raw in files.values()) > MAX_BUNDLE_UNCOMPRESSED_BYTES:
        issues.error("bundle_too_large", ".", "", "专区包解压总体积超过 4 MiB 安全上限", "")

    if "bundle.json" not in files:
        issues.error("missing_file", "bundle.json", "", "专区包缺少 bundle.json 清单", "")
    if "zone/graph.json" not in files:
        issues.error("missing_file", "zone/graph.json", "", "专区包缺少 zone/graph.json 图谱文件", "")

    decoded: dict[str, str] = {}
    for rel_path in sorted(files):
        text = _decode_utf8(rel_path, files[rel_path], issues)
        if text is not None:
            decoded[rel_path] = text

    bundle_info: dict[str, Any] = {"zoneId": "", "bundleId": "", "version": "", "title": "", "summary": ""}
    if "bundle.json" in decoded:
        bundle_obj = _parse_json_dict("bundle.json", decoded["bundle.json"], issues)
        if bundle_obj is not None:
            bundle_info = _validate_bundle_manifest(bundle_obj, files, strict_derived=strict_derived, issues=issues)

    graph_info: dict[str, Any] = {"nodeIds": set(), "nodes": [], "edgeCount": 0}
    if "zone/graph.json" in decoded:
        graph_obj = _parse_json_dict("zone/graph.json", decoded["zone/graph.json"], issues)
        if graph_obj is not None:
            graph_info = _validate_graph(graph_obj, strict_derived=strict_derived, issues=issues)

    node_ids: set[str] = graph_info["nodeIds"]
    noted_node_ids: list[str] = []
    for rel_path in sorted(decoded):
        if not rel_path.startswith("zone/nodes/"):
            continue
        node_id = rel_path[len("zone/nodes/") : -len(".md")]
        if node_ids and node_id not in node_ids:
            issues.error(
                "unknown_node_doc",
                rel_path,
                "",
                f"微课文件 {rel_path} 对应的知识点 {node_id} 不存在于图谱中",
                "在 zone/graph.json 添加该节点或移除多余微课文件",
            )
        text = decoded[rel_path]
        body = text
        resources: list[dict[str, str]] = []
        match = RESOURCES_COMMENT_RE.match(text)
        if match:
            try:
                parsed_json = json.loads(match.group(1))
            except ValueError:
                issues.error(
                    "invalid_node_resources",
                    rel_path,
                    "devlearn-resources",
                    f"微课文件 {rel_path} 顶部资源注释 JSON 格式无效",
                    '示例：<!-- devlearn-resources: [{"title":"...","url":"https://...","kind":"doc","note":"..."}] -->',
                )
            else:
                resources = _validate_resource_list(issues, parsed_json, rel_path, "devlearn-resources")
            body = text[match.end() :]
        body_clean = body.strip()
        if body_clean or resources:
            noted_node_ids.append(node_id)
            if 0 < len(body_clean) < 20:
                issues.warn(
                    "short_node_material",
                    rel_path,
                    "",
                    f"微课 {rel_path} 正文少于 20 字符（当前 {len(body_clean)}），DevLearn「让导师考考我」将不可用",
                    "补充至少 20 字的机制讲解与示例",
                )

    course_groups: dict[str, dict[str, str]] = {}
    for rel_path, text in decoded.items():
        if not rel_path.startswith("courses/"):
            continue
        parts = rel_path.split("/", 2)
        course_groups.setdefault(parts[1], {})[parts[2]] = text

    if len(course_groups) > MAX_BUNDLE_COURSES:
        issues.error(
            "too_many_courses",
            "courses",
            "",
            f"单个专区包最多包含 {MAX_BUNDLE_COURSES} 门课程（当前 {len(course_groups)}）",
            "",
        )

    course_metas: list[dict[str, Any]] = []
    courses_detail: dict[str, dict[str, Any]] = {}
    total_python_exercises = 0
    for course_id in sorted(course_groups):
        cfiles = course_groups[course_id]
        mpath = f"courses/{course_id}/manifest.json"
        if "manifest.json" not in cfiles:
            issues.error("missing_file", mpath, "", f"课程 {course_id} 缺少 manifest.json", "")
            continue
        mobj = _parse_json_dict(mpath, cfiles["manifest.json"], issues)
        if mobj is None:
            continue
        _check_extra_keys(issues, mobj, MANIFEST_ALLOWED_KEYS, mpath)

        mid = mobj.get("id")
        if not isinstance(mid, str) or not SLUG_RE.fullmatch(mid):
            issues.error("invalid_id", mpath, "id", f"无效的课程 ID：{mid!r}", "须匹配 ^[a-z][a-z0-9-]{0,39}$")
        elif mid != course_id:
            issues.error(
                "course_id_mismatch",
                mpath,
                "id",
                f"课程目录名 {course_id} 与清单 ID {mid} 不一致",
                f'将 manifest.json 的 id 改为 "{course_id}" 或重命名目录',
            )
        if course_id in BUILTIN_COURSE_IDS:
            issues.warn(
                "builtin_course_collision",
                mpath,
                "id",
                f"课程 ID '{course_id}' 与内置课程重名，导入时将自动分配新 ID",
                "建议换用自定义课程 ID",
            )

        ctitle = mobj.get("title")
        if not isinstance(ctitle, str) or not (1 <= len(ctitle) <= 80):
            issues.error("invalid_field", mpath, "title", "课程标题须为 1–80 字符", "")
            ctitle = ""

        cver = mobj.get("version")
        if not isinstance(cver, str) or not SEMVER_RE.fullmatch(cver):
            issues.error("invalid_version", mpath, "version", f"无效的课程版本：{cver!r}", "如 1.0.0")
            cver = ""

        for field_name, max_len in (("source", 300), ("rights", 300), ("question", 500)):
            val = mobj.get(field_name)
            if not isinstance(val, str) or not (1 <= len(val) <= max_len):
                issues.error("invalid_field", mpath, field_name, f"{field_name} 须为 1–{max_len} 字符", "")

        kpack = mobj.get("knowledgePack", "agent-development")
        if not isinstance(kpack, str) or not SLUG_RE.fullmatch(kpack):
            issues.error("invalid_id", mpath, "knowledgePack", f"无效的 knowledgePack：{kpack!r}", "")
        elif bundle_info["zoneId"] and kpack != bundle_info["zoneId"]:
            issues.error(
                "zone_mismatch",
                mpath,
                "knowledgePack",
                f"课程 {course_id} 的 knowledgePack ({kpack}) 未对齐当前专区 ({bundle_info['zoneId']})",
                f'将 knowledgePack 改为 "{bundle_info["zoneId"]}"',
            )

        kver = mobj.get("knowledgeVersion", "1.0.0")
        if strict_derived and (not isinstance(kver, str) or not SEMVER_RE.fullmatch(kver)):
            issues.error("invalid_version", mpath, "knowledgeVersion", f"无效的 knowledgeVersion：{kver!r}", "")

        if "resources" in mobj:
            _validate_resource_list(issues, mobj["resources"], mpath, "resources")

        starter_rel = mobj.get("starter")
        starter_valid = isinstance(starter_rel, str) and _resource_name_valid(
            starter_rel, "starter", (".py", ".txt", ".md")
        )
        if not starter_valid:
            issues.error(
                "invalid_resource_path",
                mpath,
                "starter",
                f"课程原稿路径无效：{starter_rel!r}",
                "格式须为 starter/<ascii-name>.(py|txt|md)",
            )

        raw_lessons = mobj.get("lessons")
        lesson_rels: list[str] = []
        lesson_ids: list[str] = []
        seen_step_ids: set[str] = set()
        seen_doc_lower: set[str] = set()
        py_count = 0
        lesson_entries: list[dict[str, Any]] = []

        if not isinstance(raw_lessons, list) or not (1 <= len(raw_lessons) <= 12):
            issues.error("invalid_field", mpath, "lessons", "lessons 须包含 1–12 个章节", "")
        else:
            for idx, lesson in enumerate(raw_lessons):
                lprefix = f"lessons[{idx}]"
                if not isinstance(lesson, dict):
                    issues.error("invalid_type", mpath, lprefix, "章节必须是 JSON 对象", "")
                    continue
                _check_extra_keys(issues, lesson, LESSON_ALLOWED_KEYS, mpath, lprefix)
                lid = lesson.get("id")
                if not isinstance(lid, str) or not SLUG_RE.fullmatch(lid):
                    issues.error("invalid_id", mpath, f"{lprefix}.id", f"无效的章节 ID：{lid!r}", "")
                    lid = ""
                elif lid in seen_step_ids:
                    issues.error("duplicate_id", mpath, f"{lprefix}.id", f"课程 {course_id} 存在重复章节 ID：{lid}", "")
                else:
                    seen_step_ids.add(lid)
                    lesson_ids.append(lid)

                ltitle = lesson.get("title")
                if not isinstance(ltitle, str) or not (1 <= len(ltitle) <= 80):
                    issues.error("invalid_field", mpath, f"{lprefix}.title", "章节标题须为 1–80 字符", "")

                lobj = lesson.get("objective", "")
                if not isinstance(lobj, str) or len(lobj) > 200:
                    issues.error("invalid_field", mpath, f"{lprefix}.objective", "章节目标须为 ≤ 200 字符", "")

                lfb = lesson.get("feedback")
                if not isinstance(lfb, str) or not (1 <= len(lfb) <= 400):
                    issues.error("invalid_field", mpath, f"{lprefix}.feedback", "章节 feedback 须为 1–400 字符", "")

                lcheck = lesson.get("checkId")
                if lcheck is not None:
                    if not isinstance(lcheck, str) or not SLUG_RE.fullmatch(lcheck):
                        issues.error("invalid_id", mpath, f"{lprefix}.checkId", f"无效的 checkId：{lcheck!r}", "移除 checkId")
                    else:
                        issues.warn(
                            "privileged_check_id",
                            mpath,
                            f"{lprefix}.checkId",
                            "外部专区包不能使用内置 checkId，构建和导入时将自动剥离为 null",
                            "移除 checkId，改用 exercise.kind = 'python_code'",
                        )

                ldoc = lesson.get("document")
                if not isinstance(ldoc, str) or not _resource_name_valid(ldoc, "lessons", (".md",)):
                    issues.error(
                        "invalid_resource_path",
                        mpath,
                        f"{lprefix}.document",
                        f"章节文档路径无效：{ldoc!r}",
                        "格式须为 lessons/<ascii-name>.md",
                    )
                else:
                    if ldoc.lower() in seen_doc_lower:
                        issues.error("duplicate_doc_path", mpath, f"{lprefix}.document", f"重复的章节文档路径：{ldoc}", "")
                    else:
                        seen_doc_lower.add(ldoc.lower())
                        lesson_rels.append(ldoc)

                lkids = lesson.get("knowledgeIds", [])
                if not isinstance(lkids, list):
                    issues.error("invalid_type", mpath, f"{lprefix}.knowledgeIds", "knowledgeIds 必须是字符串数组", "")
                else:
                    for k_idx, kid in enumerate(lkids):
                        if not isinstance(kid, str):
                            issues.error("invalid_type", mpath, f"{lprefix}.knowledgeIds[{k_idx}]", "知识点 ID 必须是文本", "")
                        elif node_ids and kid not in node_ids:
                            issues.error(
                                "unknown_knowledge_id",
                                mpath,
                                f"{lprefix}.knowledgeIds[{k_idx}]",
                                f"课程 {course_id} 章节 {lid or idx} 引用了不存在的知识点：{kid}",
                                "在 zone/graph.json 添加该节点或修正 knowledgeIds",
                            )

                if "resources" in lesson:
                    _validate_resource_list(issues, lesson["resources"], mpath, f"{lprefix}.resources")

                parsed_ex = _validate_exercise(lesson.get("exercise"), mpath, f"{lprefix}.exercise", issues)
                if parsed_ex is not None and parsed_ex["kind"] == "python_code":
                    py_count += 1
                lesson_entries.append(
                    {
                        "id": lid,
                        "title": ltitle if isinstance(ltitle, str) else "",
                        "document": ldoc if isinstance(ldoc, str) else "",
                        "exercise": parsed_ex,
                    }
                )

        if starter_valid:
            expected_files = {"manifest.json", starter_rel, *lesson_rels}
            actual_files = set(cfiles.keys())
            for missing in sorted(expected_files - actual_files):
                issues.error("missing_course_file", f"courses/{course_id}/{missing}", "", f"课程 {course_id} 缺少文件：{missing}", "")
            for extra in sorted(actual_files - expected_files):
                issues.error(
                    "undeclared_course_file",
                    f"courses/{course_id}/{extra}",
                    "",
                    f"课程 {course_id} 包含未声明的多余文件：{extra}",
                    "从目录删除该文件或在 manifest.json 声明",
                )
            if starter_rel in cfiles and not cfiles[starter_rel].strip():
                issues.error("empty_file", f"courses/{course_id}/{starter_rel}", "", f"课程 {course_id} 原稿文件为空", "")
            for rel in lesson_rels:
                if rel in cfiles and not cfiles[rel].strip():
                    issues.error("empty_file", f"courses/{course_id}/{rel}", "", f"课程 {course_id} 章节文件 {rel} 为空", "")

        total_python_exercises += py_count
        meta = {
            "id": course_id,
            "title": ctitle,
            "version": cver,
            "lessonCount": len(raw_lessons) if isinstance(raw_lessons, list) else 0,
            "hasPythonExercise": py_count > 0,
        }
        course_metas.append(meta)
        courses_detail[course_id] = {
            "meta": meta,
            "lessons": lesson_entries,
            "files": cfiles,
        }

    bundled_course_ids = set(courses_detail.keys())
    for node in graph_info["nodes"]:
        pid = node.get("projectId")
        if pid is not None and pid not in bundled_course_ids:
            issues.error(
                "missing_bound_course",
                "zone/graph.json",
                f"nodes.{node['id']}.projectId",
                f"知识点 {node['id']} 绑定的课程 {pid} 不存在于当前专区包内",
                f"添加 courses/{pid}/ 课程或移除 projectId",
            )

    return {
        "bundle": bundle_info,
        "graph": graph_info,
        "notedNodeIds": noted_node_ids,
        "courses": course_metas,
        "coursesDetail": courses_detail,
        "pythonExerciseCount": total_python_exercises,
        "decoded": decoded,
    }


def load_and_validate_target(target: Path) -> tuple[str, dict[str, bytes], dict[str, Any], IssueCollector]:
    issues = IssueCollector()
    safe_target = _check_safe_host_path(target)
    if safe_target.is_dir():
        mode = "directory"
        files = _load_directory_files(safe_target, issues)
        parsed = _validate_bundle_data(files, strict_derived=False, issues=issues)
        return mode, files, parsed, issues
    if safe_target.is_file() and safe_target.suffix.lower() == ".zip":
        mode = "zip"
        files = _load_zip_files(safe_target.read_bytes(), issues)
        parsed = _validate_bundle_data(files, strict_derived=True, issues=issues)
        return mode, files, parsed, issues
    raise ValueError("目标路径必须是包含 bundle.json 的源目录或 .zip 专区包")


# --- Sample scaffolding (init) ---


def _sample_bundle_files(*, with_python: bool) -> dict[str, bytes]:
    zone = "http-workshop"
    title = "HTTP 请求入门"
    summary = "用虚构报文辨认请求行、首部与状态码，并完成可运行解析练习。" if with_python else "用一组虚构报文辨认请求与响应"
    version = "1.0.0"
    sources = {
        "request": {
            "title": "RFC 9112 请求行",
            "url": "https://www.rfc-editor.org/rfc/rfc9112.html#section-3",
            "version": "2022",
            "verifiedAt": "2026-12-22",
            "rights": "协议事实参考，讲解与样例为原创",
        },
        "headers": {
            "title": "RFC 9112 字段",
            "url": "https://www.rfc-editor.org/rfc/rfc9112.html#section-5",
            "version": "2022",
            "verifiedAt": "2026-12-22",
            "rights": "协议事实参考，讲解与样例为原创",
        },
        "status": {
            "title": "RFC 9112 状态行",
            "url": "https://www.rfc-editor.org/rfc/rfc9112.html#section-4",
            "version": "2022",
            "verifiedAt": "2026-12-22",
            "rights": "协议事实参考，讲解与样例为原创",
        },
        "not-found": {
            "title": "RFC 9110 的 404",
            "url": "https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.5",
            "version": "2022",
            "verifiedAt": "2026-12-22",
            "rights": "协议事实参考，讲解与样例为原创",
        },
    }
    nodes = [
        {
            "id": "request-line",
            "title": "请求行",
            "type": "concept",
            "summary": "标出请求的方法、目标和 HTTP 版本。",
            "evidence": ["request"],
        },
        {
            "id": "request-headers",
            "title": "请求首部",
            "type": "concept",
            "summary": "为请求补充目标主机或可接受的表示格式等信息。",
            "evidence": ["headers"],
        },
        {
            "id": "status-code",
            "title": "响应状态码",
            "type": "concept",
            "summary": "表示服务器对请求的处理结果。",
            "evidence": ["status", "not-found"],
        },
    ]
    edges = [
        {
            "id": "request-line.related_to.request-headers",
            "source": "request-line",
            "target": "request-headers",
            "kind": "related_to",
            "reason": "对照请求行的路径和 Host 首部，能说明请求了哪台主机上的哪个目标。",
            "evidence": ["request", "headers"],
        },
        {
            "id": "request-line.related_to.status-code",
            "source": "request-line",
            "target": "status-code",
            "kind": "related_to",
            "reason": "结合原请求目标和响应结果决定先核对哪个路径。",
            "evidence": ["request", "status"],
        },
    ]
    lessons: list[dict[str, Any]] = [
        {
            "id": "read-request",
            "title": "先找方法和目标",
            "objective": "从请求中指出方法、目标和主机。",
            "document": "lessons/read-request.md",
            "knowledgeIds": ["request-line", "request-headers"],
            "feedback": "找出请求行的前两项，再从 Host 字段读取主机。",
        },
        {
            "id": "read-status",
            "title": "用状态码决定下一步",
            "objective": "把 404 与原请求目标联系起来，提出一项能缩小范围的检查。",
            "document": "lessons/read-status.md",
            "knowledgeIds": ["status-code"],
            "feedback": "先对照 Host 和请求目标，再考虑还缺哪些证据。",
            "exercise": {
                "kind": "short_answer",
                "prompt": "看到 404 后，你会先核对原请求的哪两项信息？为什么还不能判断具体原因？",
                "answer": "先核对 Host（learning.example）和请求目标（/guide?lang=zh），对照预期链接。404 只描述处理结果，缺少路由或日志等证据，无法确定具体原因。",
                "rationale": "能准确指出 Host 与请求目标，并区分状态码结果与服务端根因。",
            },
        },
    ]
    files: dict[str, bytes] = {}
    prefix = "courses/read-http-request/"

    if with_python:
        lessons.append(
            {
                "id": "parse-request-line",
                "title": "动手解析 HTTP 请求行",
                "objective": "用纯 Python 标准库编写 parse_request_line，拆分方法、目标与版本并拒绝残缺行。",
                "document": "lessons/parse-request-line.md",
                "knowledgeIds": ["request-line"],
                "feedback": "核对首尾空白、段数不为 3 以及非 HTTP/ 协议前缀三个边界条件。",
                "exercise": {
                    "kind": "python_code",
                    "prompt": "实现 `parse_request_line(line: str) -> tuple[str, str, str]`：去除首尾空白后按空白拆分为 3 段 `(method, target, version)`；若段数不等于 3 或 version 不以 `HTTP/` 开头，抛出 `ValueError`。",
                    "starterCode": (
                        "def parse_request_line(line: str) -> tuple[str, str, str]:\n"
                        '    raise NotImplementedError("TODO: 拆分方法、目标与 HTTP 版本")\n'
                    ),
                    "testCode": (
                        "def test_parse_valid_get():\n"
                        '    assert parse_request_line("GET /guide?lang=zh HTTP/1.1") == ("GET", "/guide?lang=zh", "HTTP/1.1")\n'
                        "\n"
                        "def test_parse_trims_crlf():\n"
                        '    assert parse_request_line("  POST /items HTTP/1.1\\r\\n") == ("POST", "/items", "HTTP/1.1")\n'
                        "\n"
                        "def test_reject_short_line():\n"
                        "    try:\n"
                        '        parse_request_line("GET /guide")\n'
                        "    except ValueError:\n"
                        "        return\n"
                        '    raise AssertionError("段数不足 3 段时应抛出 ValueError")\n'
                        "\n"
                        "def test_reject_non_http_version():\n"
                        "    try:\n"
                        '        parse_request_line("GET /guide FTP/1.0")\n'
                        "    except ValueError:\n"
                        "        return\n"
                        '    raise AssertionError("非 HTTP/ 协议前缀时应抛出 ValueError")\n'
                    ),
                    "answer": (
                        "def parse_request_line(line: str) -> tuple[str, str, str]:\n"
                        "    parts = line.strip().split()\n"
                        '    if len(parts) != 3 or not parts[2].startswith("HTTP/"):\n'
                        '        raise ValueError("invalid request line")\n'
                        "    return parts[0], parts[1], parts[2]\n"
                    ),
                    "rationale": "先 strip 去首尾换行再按空白拆分，同时检查段数与协议前缀可挡住常见残缺行。",
                    "transferPrompt": "如果客户端发来的请求目标含未编码空格（如 `GET /my doc HTTP/1.1`），你的函数会返回什么结果？为什么 HTTP/1.1 要求空格必须转义？",
                    "transferPoints": "1. split() 会得到 4 段并触发 ValueError；2. 请求行以空格作为字段分隔符，未编码空格会破坏结构解析，需编码为 %20。",
                },
            }
        )
        files[prefix + "lessons/parse-request-line.md"] = (
            "## 把请求行拆成三元组\n\n"
            "阅读报文时我们用眼睛区分方法、目标和版本；写协议工具时则需要把规则固化为函数。\n\n"
            "请完成 `parse_request_line(line)`：\n"
            "1. 去掉首尾空白与换行；\n"
            "2. 按空白拆成恰好 3 段；\n"
            "3. 确认第 3 段以 `HTTP/` 开头，否则抛出 `ValueError`。\n"
        ).encode("utf-8")

    course = {
        "id": "read-http-request",
        "title": "如何读懂一次 HTTP 请求",
        "version": version,
        "source": "DevLearn 原创样章，协议事实参考 RFC 9112 与 RFC 9110",
        "rights": "MIT",
        "knowledgePack": zone,
        "knowledgeVersion": version,
        "starter": "starter/exchange.txt",
        "question": "从哪一行找请求目标？",
        "lessons": lessons,
    }
    graph = {"title": title, "summary": summary, "version": version, "sources": sources, "nodes": nodes, "edges": edges}

    node_doc = (
        '<!-- devlearn-resources: [{"title": "RFC 9112 请求行规范", "url": "https://www.rfc-editor.org/rfc/rfc9112.html#section-3", "kind": "doc", "note": "对照方法、请求目标与协议版本定义"}] -->\n'
        if with_python
        else ""
    ) + (
        "## 请求行的三个位置\n\n"
        "读 `GET /guide?lang=zh HTTP/1.1` 时，依次标记方法 `GET`、请求目标 `/guide?lang=zh`、协议版本 `HTTP/1.1`。"
        "目标里的 `?lang=zh` 是查询部分。目标使用路径形式时，再从下一行的 `Host` 找到主机。\n\n"
        "把 `/guide` 换成 `/intro`，再读一遍。改变的是请求目标中的路径，方法仍为 `GET`。\n"
    )

    files.update(
        {
            "bundle.json": _json_bytes(
                {
                    "schemaVersion": 1,
                    "bundleId": zone,
                    "zoneId": zone,
                    "title": title,
                    "summary": summary,
                    "version": version,
                    "author": "DevLearn",
                    "license": "MIT",
                }
            ),
            "zone/graph.json": _json_bytes(graph),
            "zone/nodes/request-line.md": node_doc.encode("utf-8"),
            prefix + "manifest.json": _json_bytes(course),
            prefix + "starter/exchange.txt": (
                "GET /guide?lang=zh HTTP/1.1\n"
                "Host: learning.example\n"
                "Accept: text/html\n\n"
                "HTTP/1.1 404 Not Found\n"
                "Content-Length: 0\n"
            ).encode("utf-8"),
            prefix + "lessons/read-request.md": (
                "## 给请求画三处标记\n\n"
                "```http\n"
                "GET /guide?lang=zh HTTP/1.1\n"
                "Host: learning.example\n"
                "Accept: text/html\n"
                "```\n\n"
                "先圈出第一行开头的 `GET`。中间的 `/guide?lang=zh` 是请求目标，问号前为路径。"
                "最后的 `HTTP/1.1` 给出协议版本。再找到 `Host`，记下 `learning.example`。"
                "`Accept` 表示客户端接受的表示格式，这里是 HTML。\n"
            ).encode("utf-8"),
            prefix + "lessons/read-status.md": (
                "## 从 404 回到原请求\n\n"
                "状态行 `HTTP/1.1 404 Not Found` 中的 `404` 表示服务端未找到目标资源的当前表示，或不愿透露它是否存在。"
                "先抄下原请求的主机和目标，然后对照手边的正确链接，检查路径是不是写成了另一个地址。\n\n"
                "如果链接吻合，只凭这一组报文还无法分辨具体原因。下一步可以使用获准查看的路由说明或日志，继续核实。\n"
            ).encode("utf-8"),
        }
    )
    return files


# --- Python exercise inspection & isolated dual-run (exact parity with backend/app/exercise_checks.py) ---


def _call_name(node: ast.AST) -> str:
    parts: list[str] = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
    return ".".join(reversed(parts))


def _call_category(name: str) -> str | None:
    if name in {"eval", "exec", "compile", "__import__", "importlib.import_module"}:
        return "dynamic"
    if name == "os.system" or name == "os.popen" or name.startswith(("os.exec", "os.spawn", "subprocess.")):
        return "command"
    if name.startswith(("socket.", "urllib.", "http.client.", "requests.", "httpx.")):
        return "network"
    if name.startswith("ctypes."):
        return "native"
    if name in {
        "open",
        "io.open",
        "shutil.rmtree",
        "shutil.copy",
        "shutil.copy2",
        "shutil.move",
        "os.open",
        "os.remove",
        "os.unlink",
        "os.rmdir",
        "os.mkdir",
        "os.makedirs",
        "os.rename",
        "os.replace",
        "os.listdir",
        "os.scandir",
        "os.chmod",
    } or name.rsplit(".", 1)[-1] in {"read_text", "read_bytes", "write_text", "write_bytes", "unlink"}:
        return "file"
    return None


def inspect_python_sources(sources: list[tuple[str, str]]) -> dict[str, Any]:
    findings: list[dict[str, Any]] = []
    syntax_errors: list[dict[str, Any]] = []
    import_warnings: list[dict[str, Any]] = []
    omitted = 0
    for source, code in sources:
        try:
            tree = ast.parse(code)
        except SyntaxError as error:
            syntax_errors.append({"source": source, "line": error.lineno or 1, "message": error.msg or "语法错误"})
            continue
        matches = {
            (node.lineno, cat)
            for node in ast.walk(tree)
            if isinstance(node, ast.Call) and (cat := _call_category(_call_name(node.func)))
        }
        for line, cat in sorted(matches):
            if len(findings) < 12:
                findings.append({"source": source, "category": cat, "line": line})
            else:
                omitted += 1
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root_mod = alias.name.split(".")[0]
                    if root_mod in {"solution", "pytest"}:
                        import_warnings.append(
                            {
                                "source": source,
                                "line": node.lineno,
                                "module": root_mod,
                                "message": (
                                    "DevLearn 自动注入 solution.py 的顶层符号，测试脚本禁止 import solution"
                                    if root_mod == "solution"
                                    else "DevLearn 以 python -I -S -B 运行（无 pytest），请直接编写 def test_*() 与 assert"
                                ),
                            }
                        )
            elif isinstance(node, ast.ImportFrom) and node.module:
                root_mod = node.module.split(".")[0]
                if root_mod in {"solution", "pytest"}:
                    import_warnings.append(
                        {
                            "source": source,
                            "line": node.lineno,
                            "module": root_mod,
                            "message": (
                                "DevLearn 自动注入 solution.py 的顶层符号，测试脚本禁止 from solution import ..."
                                if root_mod == "solution"
                                else "DevLearn 以 python -I -S -B 运行（无 pytest），请直接编写 def test_*() 与 assert"
                            ),
                        }
                    )
    return {
        "findings": findings,
        "syntaxErrors": syntax_errors,
        "importWarnings": import_warnings,
        "omitted": omitted,
    }


_ISOLATED_RUNNER_SCRIPT = r"""
import asyncio, json, os, sys, traceback, types
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

def _clip(text, limit=100):
    compact = " ".join(text.split())
    return compact if len(compact) <= limit else compact[:limit - 1] + "…"

def _last_lineno(error, filename):
    lineno = None
    for frame in traceback.extract_tb(error.__traceback__):
        if frame.filename == filename:
            lineno = frame.lineno
    return lineno

def _detail(error, stage):
    if isinstance(error, SyntaxError):
        src = "测试脚本" if (error.filename == "test_exercise.py" or stage == "test") else "代码"
        return _clip(f"{src}语法错误（第 {error.lineno} 行）" if error.lineno else f"{src}语法错误")
    if isinstance(error, NotImplementedError):
        return "练习尚未实现"
    if isinstance(error, AssertionError):
        first_line = str(error).strip().splitlines()[0].strip() if str(error).strip() else ""
        lineno = _last_lineno(error, "test_exercise.py")
        if first_line and lineno:
            return _clip(f"第 {lineno} 行断言未通过：{first_line}")
        if first_line:
            return _clip(f"断言未通过：{first_line}")
        if lineno:
            return _clip(f"断言未通过（测试脚本第 {lineno} 行）")
        return "断言未通过"
    err_name = type(error).__name__[:40]
    sol_line = _last_lineno(error, "solution.py")
    if sol_line:
        return _clip(f"运行异常：{err_name}（第 {sol_line} 行）")
    test_line = _last_lineno(error, "test_exercise.py")
    if test_line:
        return _clip(f"测试异常：{err_name}（测试脚本第 {test_line} 行）")
    return _clip(f"运行异常：{err_name}")

def evaluate_custom(solution_raw, test_raw):
    solution_ns = {"__name__": "__exercise__"}
    try:
        exec(compile(solution_raw, "solution.py", "exec"), solution_ns)
    except Exception as error:
        return [{"name": "加载练习代码", "passed": False, "detail": _detail(error, "solution")}]
    test_ns = {"__name__": "__exercise_test__"}
    for key, value in solution_ns.items():
        if not key.startswith("_"):
            test_ns[key] = value
    inherited = dict(test_ns)
    try:
        exec(compile(test_raw, "test_exercise.py", "exec"), test_ns)
    except Exception as error:
        return [{"name": "自编测试校验", "passed": False, "detail": _detail(error, "test")}]
    test_funcs = [
        (key, value)
        for key, value in test_ns.items()
        if key.startswith("test_")
        and isinstance(value, types.FunctionType)
        and (key not in inherited or value is not inherited[key])
    ][:8]
    if not test_funcs:
        return [{"name": "自编测试校验", "passed": True, "detail": None}]
    results = []
    for key, callback in test_funcs:
        try:
            outcome = callback()
            if asyncio.iscoroutine(outcome):
                asyncio.run(outcome)
            passed, detail = True, None
        except Exception as error:
            passed, detail = False, _detail(error, "test")
        results.append({"name": key[:80], "passed": passed, "detail": detail})
    return results

sol_raw = Path(sys.argv[1]).read_bytes()
test_raw = Path(sys.argv[2]).read_bytes()
with open(os.devnull, "w", encoding="utf-8") as discard, redirect_stdout(discard), redirect_stderr(discard):
    res = evaluate_custom(sol_raw, test_raw)
print(json.dumps(res, ensure_ascii=True), flush=True)
"""


def run_isolated_custom_python(solution_code: str, test_code: str) -> dict[str, Any]:
    python_exe = getattr(sys, "_base_executable", None) or sys.executable
    with TemporaryDirectory(prefix="devlearn-pack-check-") as tmpdir:
        tmp = Path(tmpdir)
        runner = tmp / "_runner.py"
        sol_file = tmp / "solution.py"
        test_file = tmp / "test_exercise.py"
        runner.write_text(_ISOLATED_RUNNER_SCRIPT, encoding="utf-8")
        sol_file.write_text(solution_code, encoding="utf-8")
        test_file.write_text(test_code, encoding="utf-8")

        env = {k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "WINDIR", "PATH"}}
        env["TEMP"] = tmpdir
        env["TMP"] = tmpdir
        env["PYTHONUTF8"] = "1"
        try:
            proc = subprocess.run(
                [python_exe, "-I", "-S", "-B", str(runner), str(sol_file), str(test_file)],
                cwd=tmpdir,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                timeout=EXERCISE_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "check_timeout", "message": "测试超时（超过 5 秒）", "cases": []}
        except OSError as exc:
            return {"ok": False, "error": "check_unavailable", "message": f"无法启动 Python 子进程：{exc}", "cases": []}

        if len(proc.stdout) > EXERCISE_OUTPUT_LIMIT:
            return {"ok": False, "error": "check_output_limit", "message": "测试输出超过 4 KiB 上限", "cases": []}
        if proc.returncode != 0:
            return {"ok": False, "error": "check_process_failed", "message": "测试进程退出异常", "cases": []}
        try:
            cases = json.loads(proc.stdout.decode("utf-8"))
            if not isinstance(cases, list) or not (1 <= len(cases) <= 8):
                raise ValueError("unexpected case count")
        except (UnicodeDecodeError, ValueError):
            return {"ok": False, "error": "check_bad_result", "message": "测试结果无法解析", "cases": []}
        return {"ok": True, "passed": all(bool(c.get("passed")) for c in cases), "cases": cases}


# --- Build & Upgrade check ---


def build_bundle_bytes(root: Path) -> tuple[bytes, dict[str, Any], IssueCollector]:
    mode, files, parsed, issues = load_and_validate_target(root)
    if mode != "directory":
        raise ValueError("build 需要包含 bundle.json 的源目录，而不是 .zip 文件")
    if issues.errors:
        return b"", parsed, issues

    graph_raw = json.loads(parsed["decoded"]["zone/graph.json"])
    bundle_info = parsed["bundle"]

    out_files: dict[str, bytes] = dict(files)
    graph_raw["title"] = bundle_info["title"]
    graph_raw["summary"] = bundle_info["summary"]
    graph_raw["version"] = bundle_info["version"]
    out_files["zone/graph.json"] = _json_bytes(graph_raw)

    for rel in sorted(list(out_files)):
        if rel.startswith("courses/") and rel.endswith("/manifest.json"):
            cobj = json.loads(parsed["decoded"][rel])
            cobj["knowledgeVersion"] = bundle_info["version"]
            for lesson in cobj.get("lessons", []):
                if isinstance(lesson, dict) and "checkId" in lesson:
                    lesson.pop("checkId", None)
            out_files[rel] = _json_bytes(cobj)

    exported_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    files_sha256 = {
        rel: hashlib.sha256(data).hexdigest() for rel, data in sorted(out_files.items()) if rel != "bundle.json"
    }
    manifest_out: dict[str, Any] = {
        "schemaVersion": BUNDLE_SCHEMA_VERSION,
        "bundleId": bundle_info["bundleId"],
        "zoneId": bundle_info["zoneId"],
        "title": bundle_info["title"],
        "summary": bundle_info["summary"],
        "version": bundle_info["version"],
        "author": bundle_info["author"],
        "license": bundle_info["license"],
        "homepage": bundle_info["homepage"],
        "repository": bundle_info["repository"],
        "tags": bundle_info["tags"],
        "exportedAt": exported_at,
        "courses": parsed["courses"],
        "filesSha256": files_sha256,
    }
    # Match ZoneBundleManifest.model_dump(mode="json") key layout (including nullable homepage/repository).
    out_files["bundle.json"] = _json_bytes(manifest_out, sort_keys=True)

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        for rel_path in sorted(out_files):
            zinfo = zipfile.ZipInfo(filename=rel_path, date_time=(2026, 1, 1, 0, 0, 0))
            zinfo.compress_type = zipfile.ZIP_DEFLATED
            zinfo.external_attr = 0o644 << 16
            archive.writestr(zinfo, out_files[rel_path])
    raw_zip = buffer.getvalue()

    # Final in-memory round-trip verification
    verify_issues = IssueCollector()
    verify_files = _load_zip_files(raw_zip, verify_issues)
    verify_parsed = _validate_bundle_data(verify_files, strict_derived=True, issues=verify_issues)
    if verify_issues.errors:
        return b"", verify_parsed, verify_issues
    return raw_zip, verify_parsed, issues


def _semver_tuple(ver: str) -> tuple[int, int, int] | None:
    if not SEMVER_RE.fullmatch(ver):
        return None
    parts = ver.split(".")
    return int(parts[0]), int(parts[1]), int(parts[2])


def compare_upgrade(old_target: Path, new_target: Path) -> dict[str, Any]:
    _, _, old_parsed, old_issues = load_and_validate_target(old_target)
    _, _, new_parsed, new_issues = load_and_validate_target(new_target)

    blocking_risks: list[dict[str, str]] = []
    warnings: list[dict[str, str]] = []

    if old_issues.errors:
        blocking_risks.append({"code": "invalid_old_bundle", "message": f"旧版存在 {len(old_issues.errors)} 处校验错误"})
    if new_issues.errors:
        blocking_risks.append({"code": "invalid_new_bundle", "message": f"新版存在 {len(new_issues.errors)} 处校验错误"})

    old_b = old_parsed["bundle"]
    new_b = new_parsed["bundle"]
    zone_id_changed = bool(old_b["zoneId"] != new_b["zoneId"])
    bundle_id_changed = bool(old_b["bundleId"] != new_b["bundleId"])
    if zone_id_changed:
        blocking_risks.append(
            {
                "code": "zone_id_changed",
                "message": f"zoneId 从 '{old_b['zoneId']}' 变为 '{new_b['zoneId']}'，接收方将无法覆盖升级",
            }
        )
    if bundle_id_changed:
        warnings.append(
            {
                "code": "bundle_id_changed",
                "message": f"bundleId 从 '{old_b['bundleId']}' 变为 '{new_b['bundleId']}'，建议保持稳定",
            }
        )

    old_ver_t = _semver_tuple(old_b["version"])
    new_ver_t = _semver_tuple(new_b["version"])
    version_not_bumped = bool(old_ver_t and new_ver_t and new_ver_t <= old_ver_t)
    if version_not_bumped:
        warnings.append(
            {
                "code": "version_not_bumped",
                "message": f"专区版本未递增（旧 {old_b['version']} -> 新 {new_b['version']}）",
            }
        )

    old_nodes: set[str] = old_parsed["graph"]["nodeIds"]
    new_nodes: set[str] = new_parsed["graph"]["nodeIds"]
    removed_nodes = sorted(old_nodes - new_nodes)
    added_nodes = sorted(new_nodes - old_nodes)
    if removed_nodes:
        blocking_risks.append(
            {
                "code": "removed_nodes",
                "message": f"删除了旧知识点节点：{', '.join(removed_nodes)}（若接收方有教材或私人笔记，覆盖升级将被 409 拦截）",
            }
        )

    old_dec = old_parsed["decoded"]
    new_dec = new_parsed["decoded"]
    all_node_docs = sorted(
        {k for k in old_dec if k.startswith("zone/nodes/")} | {k for k in new_dec if k.startswith("zone/nodes/")}
    )
    changed_node_docs = [k for k in all_node_docs if old_dec.get(k) != new_dec.get(k)]

    old_courses = old_parsed["coursesDetail"]
    new_courses = new_parsed["coursesDetail"]
    removed_courses = sorted(set(old_courses) - set(new_courses))
    added_courses = sorted(set(new_courses) - set(old_courses))
    if removed_courses:
        warnings.append(
            {
                "code": "removed_courses",
                "message": f"新版不再包含旧课程：{', '.join(removed_courses)}（接收端已安装旧课程不会自动删除）",
            }
        )

    course_changes: dict[str, Any] = {}
    for cid in sorted(set(old_courses) & set(new_courses)):
        oc = old_courses[cid]
        nc = new_courses[cid]
        old_lids = {l["id"]: l for l in oc["lessons"] if l["id"]}
        new_lids = {l["id"]: l for l in nc["lessons"] if l["id"]}
        rem_l = sorted(set(old_lids) - set(new_lids))
        add_l = sorted(set(new_lids) - set(old_lids))
        kept_l = sorted(set(old_lids) & set(new_lids))
        changed_l = [
            lid
            for lid in kept_l
            if oc["files"].get(old_lids[lid]["document"]) != nc["files"].get(new_lids[lid]["document"])
            or old_lids[lid]["exercise"] != new_lids[lid]["exercise"]
        ]
        if rem_l:
            warnings.append(
                {
                    "code": "removed_lessons",
                    "message": f"课程 {cid} 删除或改名了章节：{', '.join(rem_l)}（这些章节的学习进度在升版时不会迁移）",
                }
            )
        course_changes[cid] = {
            "oldVersion": oc["meta"]["version"],
            "newVersion": nc["meta"]["version"],
            "removedLessons": rem_l,
            "addedLessons": add_l,
            "keptLessons": kept_l,
            "changedLessons": changed_l,
        }

    return {
        "ok": len(blocking_risks) == 0,
        "safeForInPlaceUpgrade": len(blocking_risks) == 0,
        "zoneIdChanged": zone_id_changed,
        "bundleIdChanged": bundle_id_changed,
        "oldVersion": old_b["version"],
        "newVersion": new_b["version"],
        "versionNotBumped": version_not_bumped,
        "removedNodes": removed_nodes,
        "addedNodes": added_nodes,
        "changedNodeDocs": changed_node_docs,
        "removedCourses": removed_courses,
        "addedCourses": added_courses,
        "courseChanges": course_changes,
        "blockingRisks": blocking_risks,
        "warnings": warnings,
    }


# --- CLI entrypoints ---


def _emit(payload: dict[str, Any], *, as_json: bool, lines: list[str]) -> None:
    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        for line in lines:
            print(line)


def cmd_init(args: argparse.Namespace) -> int:
    target = _check_safe_host_path(args.source, missing_leaf=True)
    if target.exists():
        if not target.is_dir() or any(target.iterdir()):
            raise ValueError("初始化要求新目录或空目录")
    else:
        target.mkdir()
    files = _sample_bundle_files(with_python=bool(args.with_python))
    for rel, raw in files.items():
        dest = target / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as stream:
            stream.write(raw)
    payload = {
        "ok": True,
        "directory": str(target),
        "withPython": bool(args.with_python),
        "fileCount": len(files),
        "files": sorted(files.keys()),
    }
    _emit(
        payload,
        as_json=args.json,
        lines=[
            f"已初始化 DevLearn 专区样例：{target}（共 {len(files)} 个文件"
            + ("，含 Python 代码题与微课资源头" if args.with_python else "")
            + "）。"
        ],
    )
    return 0


def cmd_validate(args: argparse.Namespace) -> int:
    mode, files, parsed, issues = load_and_validate_target(args.target)
    ok = len(issues.errors) == 0
    payload = {
        "ok": ok,
        "target": str(args.target),
        "mode": mode,
        "summary": {
            "zoneId": parsed["bundle"]["zoneId"],
            "version": parsed["bundle"]["version"],
            "fileCount": len(files),
            "nodeCount": len(parsed["graph"]["nodeIds"]),
            "edgeCount": parsed["graph"]["edgeCount"],
            "notedNodeCount": len(parsed["notedNodeIds"]),
            "courseCount": len(parsed["courses"]),
            "pythonExerciseCount": parsed["pythonExerciseCount"],
        },
        "errors": issues.errors,
        "warnings": issues.warnings,
    }
    lines = []
    if ok:
        lines.append(
            f"校验通过（{mode}）：专区 {parsed['bundle']['zoneId']} v{parsed['bundle']['version']}，"
            f"{len(parsed['graph']['nodeIds'])} 个节点、{len(parsed['courses'])} 门课程、"
            f"{parsed['pythonExerciseCount']} 道 Python 题。"
        )
    else:
        lines.append(f"校验失败，共发现 {len(issues.errors)} 处错误：")
        for idx, err in enumerate(issues.errors, 1):
            loc = f"{err['path']}:{err['field']}" if err["field"] else err["path"]
            hint = f" | 建议：{err['hint']}" if err["hint"] else ""
            lines.append(f"  {idx}. [{err['code']}] {loc} -> {err['message']}{hint}")
    for warn in issues.warnings:
        loc = f"{warn['path']}:{warn['field']}" if warn["field"] else warn["path"]
        lines.append(f"  [WARN:{warn['code']}] {loc} -> {warn['message']}")
    _emit(payload, as_json=args.json, lines=lines)
    return 0 if ok else 1


def cmd_test_exercises(args: argparse.Namespace) -> int:
    mode, _, parsed, issues = load_and_validate_target(args.target)
    if issues.errors:
        payload = {"ok": False, "mode": mode, "validationErrors": issues.errors, "exercises": []}
        _emit(payload, as_json=args.json, lines=[f"源包存在 {len(issues.errors)} 处结构错误，请先运行 validate 修复。"])
        return 1

    exercises_report: list[dict[str, Any]] = []
    all_ok = True
    for cid, cdetail in sorted(parsed["coursesDetail"].items()):
        for lesson in cdetail["lessons"]:
            ex = lesson.get("exercise")
            if not ex or ex.get("kind") != "python_code":
                continue
            sources: list[tuple[str, str]] = [
                ("starterCode", ex["starterCode"]),
                ("testCode", ex["testCode"]),
            ]
            if ex["answer"].strip():
                sources.append(("answer", ex["answer"]))
            inspection = inspect_python_sources(sources)
            item_ok = len(inspection["syntaxErrors"]) == 0 and len(inspection["importWarnings"]) == 0
            item_errors: list[str] = []
            item_warnings: list[str] = []
            if inspection["syntaxErrors"]:
                item_errors.append("存在 Python 语法错误")
            if inspection["importWarnings"]:
                item_errors.append("存在与 DevLearn 执行契约冲突的导入语句（solution/pytest）")
            if inspection["findings"]:
                item_warnings.append(f"AST 预检命中 {len(inspection['findings'])} 处敏感调用（运行时会触发安全提示）")

            starter_run = None
            reference_run = None
            if args.run_code:
                starter_run = run_isolated_custom_python(ex["starterCode"], ex["testCode"])
                if not starter_run.get("ok"):
                    item_ok = False
                    item_errors.append(f"初始代码运行异常：{starter_run.get('message')}")
                elif starter_run.get("passed"):
                    item_ok = False
                    item_errors.append("初始代码 starterCode 竟然全部通过测试，未能区分待实现能力")

                if ex["answer"].strip():
                    reference_run = run_isolated_custom_python(ex["answer"], ex["testCode"])
                    if not reference_run.get("ok"):
                        item_ok = False
                        item_errors.append(f"参考实现运行异常：{reference_run.get('message')}")
                    elif not reference_run.get("passed"):
                        failed = [c["name"] for c in reference_run.get("cases", []) if not c.get("passed")]
                        item_ok = False
                        item_errors.append(f"参考实现未全部通过测试（失败用例：{', '.join(failed)}）")
                else:
                    item_warnings.append("未填写参考实现 answer，已跳过参考实现通过性校验")

            if not item_ok:
                all_ok = False
            exercises_report.append(
                {
                    "courseId": cid,
                    "lessonId": lesson["id"],
                    "ok": item_ok,
                    "inspection": inspection,
                    "executed": bool(args.run_code),
                    "starterRun": starter_run,
                    "referenceRun": reference_run,
                    "errors": item_errors,
                    "warnings": item_warnings,
                }
            )

    payload = {
        "ok": all_ok,
        "target": str(args.target),
        "executed": bool(args.run_code),
        "exerciseCount": len(exercises_report),
        "exercises": exercises_report,
    }
    lines = [
        f"Python 代码题检查{'通过' if all_ok else '失败'}（共 {len(exercises_report)} 题，"
        + ("已执行隔离双向试跑" if args.run_code else "仅只读静态 AST 检查；传入 --run-code 可在授权后执行双向试跑")
        + "）。"
    ]
    for rep in exercises_report:
        status = "PASS" if rep["ok"] else "FAIL"
        lines.append(f"  [{status}] {rep['courseId']}/{rep['lessonId']}")
        for err in rep["errors"]:
            lines.append(f"    - ERROR: {err}")
        for warn in rep["warnings"]:
            lines.append(f"    - WARN: {warn}")
    _emit(payload, as_json=args.json, lines=lines)
    return 0 if all_ok else 1


def cmd_check_upgrade(args: argparse.Namespace) -> int:
    report = compare_upgrade(args.old, args.new)
    lines = [
        f"升级检查{'通过（可安全覆盖升级）' if report['ok'] else '发现阻断风险'}："
        f"版本 {report['oldVersion']} -> {report['newVersion']}"
    ]
    for risk in report["blockingRisks"]:
        lines.append(f"  [BLOCK:{risk['code']}] {risk['message']}")
    for warn in report["warnings"]:
        lines.append(f"  [WARN:{warn['code']}] {warn['message']}")
    _emit(report, as_json=args.json, lines=lines)
    return 0 if report["ok"] else 1


def cmd_build(args: argparse.Namespace) -> int:
    source = _check_safe_host_path(args.source)
    output = _check_safe_host_path(args.output, missing_leaf=True)
    if output.suffix.lower() != ".zip" or output.is_relative_to(source):
        raise ValueError("请在源目录之外指定新的 .zip 文件")
    if output.exists():
        raise ValueError("目标 ZIP 已存在，请指定新文件")

    raw_zip, parsed, issues = build_bundle_bytes(source)
    if issues.errors:
        payload = {"ok": False, "errors": issues.errors, "warnings": issues.warnings}
        lines = [f"构建中止，源目录存在 {len(issues.errors)} 处校验错误："]
        for idx, err in enumerate(issues.errors, 1):
            loc = f"{err['path']}:{err['field']}" if err["field"] else err["path"]
            lines.append(f"  {idx}. [{err['code']}] {loc} -> {err['message']}")
        _emit(payload, as_json=args.json, lines=lines)
        return 1

    with output.open("xb") as stream:
        try:
            stream.write(raw_zip)
            stream.flush()
        except OSError:
            stream.close()
            output.unlink(missing_ok=True)
            raise

    sha256_hex = hashlib.sha256(raw_zip).hexdigest()
    payload = {
        "ok": True,
        "output": str(output),
        "bytes": len(raw_zip),
        "sha256": sha256_hex,
        "zoneId": parsed["bundle"]["zoneId"],
        "version": parsed["bundle"]["version"],
        "courseCount": len(parsed["courses"]),
        "nodeCount": len(parsed["graph"]["nodeIds"]),
        "warnings": issues.warnings,
    }
    _emit(
        payload,
        as_json=args.json,
        lines=[f"已构建专区包：{output.name}（{len(raw_zip)} 字节，SHA-256: {sha256_hex[:16]}...）。"],
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="devlearn_pack.py",
        description="零依赖离线初始化、校验、题测、升级检查与构建 DevLearn 专区包（纯 Python 标准库）",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init", help="在空目录初始化标准 DevLearn 专区包骨架")
    p_init.add_argument("source", type=Path, help="目标源目录（须为新目录或空目录）")
    p_init.add_argument("--with-python", action="store_true", help="额外包含标准 Python 代码题、迁移支架与微课资源头")
    p_init.add_argument("--json", action="store_true", help="输出机器可读 JSON")

    p_val = sub.add_parser("validate", help="一次性全量校验源目录或 .zip 专区包")
    p_val.add_argument("target", type=Path, help="源目录或 .zip 路径")
    p_val.add_argument("--json", action="store_true", help="输出机器可读 JSON")

    p_test = sub.add_parser("test-exercises", help="检查 Python 代码题（默认仅只读 AST 预检）")
    p_test.add_argument("target", type=Path, help="源目录或 .zip 路径")
    p_test.add_argument("--run-code", action="store_true", help="经作者授权后，以 python -I -S -B 执行双向隔离试跑")
    p_test.add_argument("--json", action="store_true", help="输出机器可读 JSON")

    p_up = sub.add_parser("check-upgrade", help="比对旧包与新包，识别 ID 变动、节点删除与进度迁移风险")
    p_up.add_argument("old", type=Path, help="旧版源目录或 .zip 路径")
    p_up.add_argument("new", type=Path, help="新版源目录或 .zip 路径")
    p_up.add_argument("--json", action="store_true", help="输出机器可读 JSON")

    p_build = sub.add_parser("build", help="全量校验并构建确定性 .devlearn-zone.zip")
    p_build.add_argument("source", type=Path, help="包含 bundle.json 的源目录")
    p_build.add_argument("output", type=Path, help="输出 .zip 路径（须在源目录外且不存在）")
    p_build.add_argument("--json", action="store_true", help="输出机器可读 JSON")

    return parser


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except (OSError, ValueError):
                pass
    parser = build_parser()
    args = parser.parse_args(argv)
    handlers = {
        "init": cmd_init,
        "validate": cmd_validate,
        "test-exercises": cmd_test_exercises,
        "check-upgrade": cmd_check_upgrade,
        "build": cmd_build,
    }
    try:
        return handlers[args.command](args)
    except (ValueError, OSError) as exc:
        msg = exc.strerror if isinstance(exc, OSError) and exc.strerror else str(exc)
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False, indent=2))
        else:
            print(f"专区包操作失败：{msg}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
