"""Portable DevLearn zone bundle (v1) summary, privacy-scrubbed ZIP export, and dual-channel import."""
import asyncio
import hashlib
import io
import json
import ntpath
import re
import sqlite3
import time
import uuid
import zipfile
import zlib
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from unicodedata import category, normalize
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from . import project_sources
from .course import (
    BUILTIN_PROJECTS,
    ContentId,
    Course,
    CourseResource,
    Manifest,
    validate_https_url,
)
from .knowledge import (
    BUILTIN_GRAPHS,
    CustomZoneDocument,
    FlexibleEdge,
    FlexibleNode,
    FlexibleSource,
    custom_zone_entry,
    load_builtin_knowledge,
    resolve_knowledge_pack,
)
from .knowledge_notes import (
    RESOURCES_COMMENT_RE,
    SLUG_RE,
    load_default_node_doc,
    note_revision,
)
from .packs import MAX_PACKS, PackInfo, resource_name
from .zones import MAX_CUSTOM_ZONES, SLUG_PART_RE, _allocate_zone_id, _existing_ids

router = APIRouter(prefix="/api/zones")

BUNDLE_SCHEMA_VERSION = 1
MAX_BUNDLE_COURSES = 8
MAX_BUNDLE_ENTRIES = 160
MAX_ZIP_UPLOAD_BYTES = 2 * 1024 * 1024
MAX_BUNDLE_UNCOMPRESSED_BYTES = 4 * 1024 * 1024
MAX_BUNDLE_FILE_BYTES = 65_536
MAX_NODE_DOC_BYTES = 32_768
PREVIEW_TTL_SECONDS = 300
MAX_PREVIEW_ENTRIES = 8
SHA256_HEX_RE = re.compile(r"^[0-9a-fA-F]{64}$")
ALLOWED_ZIP_CONTENT_TYPES = {
    "",
    "application/zip",
    "application/x-zip-compressed",
    "application/octet-stream",
}

PRIVACY_NOTICE = (
    "导出包仅包含专区图谱、所选微课与已发布课程，"
    "不包含我的笔记、导师摘记、学习进度、个人标签与对话记录。分享前请检查教材和课程中的敏感信息。"
)


def _has_control_chars(value: str) -> bool:
    return any(category(ch) in {"Cc", "Cs"} for ch in value)


class BundleCourseMeta(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: ContentId
    title: str = Field(min_length=1, max_length=80)
    version: str = Field(pattern=r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")
    lessonCount: int = Field(ge=1, le=12)
    hasPythonExercise: bool


class ZoneBundleManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schemaVersion: Literal[1] = BUNDLE_SCHEMA_VERSION
    bundleId: ContentId
    zoneId: ContentId
    title: str = Field(min_length=1, max_length=64)
    summary: str = Field(default="", max_length=240)
    version: str = Field(pattern=r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")
    author: str = Field(min_length=1, max_length=80)
    license: str = Field(min_length=1, max_length=64)
    homepage: str | None = Field(default=None, max_length=512)
    repository: str | None = Field(default=None, max_length=512)
    tags: list[str] = Field(default_factory=list, max_length=12)
    exportedAt: str = Field(min_length=1, max_length=64)
    courses: list[BundleCourseMeta] = Field(default_factory=list, max_length=MAX_BUNDLE_COURSES)
    filesSha256: dict[str, str] = Field(default_factory=dict)

    @field_validator("title", "summary", "author", "license", "exportedAt", mode="before")
    @classmethod
    def clean_manifest_text(cls, value):
        if isinstance(value, str):
            cleaned = normalize("NFC", value.strip())
            if _has_control_chars(cleaned):
                raise ValueError("清单字段不能包含控制字符")
            return cleaned
        return value

    @field_validator("homepage", "repository", mode="before")
    @classmethod
    def clean_manifest_url(cls, value):
        if value is None:
            return None
        if isinstance(value, str):
            cleaned = value.strip()
            if not cleaned:
                return None
            return validate_https_url(cleaned, "链接必须是合法的 HTTPS 地址")
        return value

    @field_validator("tags", mode="before")
    @classmethod
    def clean_manifest_tags(cls, value):
        if value is None:
            return []
        if not isinstance(value, list):
            return value
        cleaned_list: list[str] = []
        seen: set[str] = set()
        for item in value:
            if not isinstance(item, str):
                raise ValueError("标签必须是文本")
            tag = normalize("NFC", item.strip())
            if not tag:
                continue
            if len(tag) > 32 or _has_control_chars(tag):
                raise ValueError("每个标签长度需在 1–32 字符内且不含控制字符")
            if tag not in seen:
                seen.add(tag)
                cleaned_list.append(tag)
        if len(cleaned_list) > 12:
            raise ValueError("标签数量不能超过 12 个")
        return cleaned_list

    @field_validator("filesSha256")
    @classmethod
    def clean_manifest_hashes(cls, value: dict[str, str]):
        if len(value) > MAX_BUNDLE_ENTRIES:
            raise ValueError("校验表条目数量超过上限")
        for key, digest in value.items():
            if not isinstance(key, str) or not isinstance(digest, str) or not SHA256_HEX_RE.fullmatch(digest):
                raise ValueError(f"文件摘要格式无效：{key}")
        return value


class ZoneBundleGitHubPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    url: str = Field(min_length=1, max_length=512)


class ZoneBundlePreview(BaseModel):
    token: str
    sourceKind: Literal["zip", "github"]
    sourceRef: str
    manifest: ZoneBundleManifest
    nodeCount: int
    notedNodeCount: int
    courses: list[BundleCourseMeta]
    pythonExerciseCount: int
    conflict: Literal["none", "builtin", "existing_custom"]
    existingTitle: str | None = None
    existingVersion: str | None = None
    conflictingNotes: list[str]
    removedNotes: list[str]


class ZoneBundleConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: uuid.UUID
    mode: Literal["auto", "upgrade", "copy"] = "auto"
    importMaterials: bool | None = None
    replaceMaterials: bool = False


class ZoneBundleInstalled(BaseModel):
    zoneId: ContentId
    title: str
    version: str
    nodeCount: int
    notedNodeCount: int
    courseIds: list[ContentId]
    upgraded: bool


class ZoneBundleCancelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: uuid.UUID


class ZoneBundleCancelled(BaseModel):
    cancelled: Literal[True] = True


class ZoneBundleExportSummary(BaseModel):
    zoneId: ContentId
    title: str
    summary: str
    version: str
    nodeCount: int
    notedNodeCount: int
    courses: list[BundleCourseMeta]
    pythonExerciseCount: int
    privacyNotice: str


class ZoneBundleExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    author: str = Field(default="DevLearn 创作者", min_length=1, max_length=80)
    license: str = Field(default="CC-BY-4.0", min_length=1, max_length=64)
    version: str | None = Field(default=None, pattern=r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")
    homepage: str | None = Field(default=None, max_length=512)
    repository: str | None = Field(default=None, max_length=512)
    tags: list[str] = Field(default_factory=list, max_length=12)
    includeNodeNotes: bool = False
    courseIds: list[ContentId] | None = None

    @field_validator("author", "license", mode="before")
    @classmethod
    def clean_required_text(cls, value):
        if isinstance(value, str):
            cleaned = normalize("NFC", value.strip())
            if _has_control_chars(cleaned):
                raise ValueError("字段不能包含控制字符")
            return cleaned
        return value

    @field_validator("version", mode="before")
    @classmethod
    def clean_version(cls, value):
        if value is None:
            return None
        if isinstance(value, str):
            cleaned = value.strip()
            return cleaned or None
        return value

    @field_validator("homepage", "repository", mode="before")
    @classmethod
    def clean_optional_url(cls, value):
        if value is None:
            return None
        if isinstance(value, str):
            cleaned = value.strip()
            if not cleaned:
                return None
            return validate_https_url(cleaned, "链接必须是合法的 HTTPS 地址")
        return value

    @field_validator("tags", mode="before")
    @classmethod
    def clean_tags(cls, value):
        if value is None:
            return []
        if not isinstance(value, list):
            return value
        cleaned_list: list[str] = []
        seen: set[str] = set()
        for item in value:
            if not isinstance(item, str):
                raise ValueError("标签必须是文本")
            tag = normalize("NFC", item.strip())
            if not tag:
                continue
            if len(tag) > 32 or _has_control_chars(tag):
                raise ValueError("每个标签长度需在 1–32 字符内且不含控制字符")
            if tag not in seen:
                seen.add(tag)
                cleaned_list.append(tag)
        if len(cleaned_list) > 12:
            raise ValueError("标签数量不能超过 12 个")
        return cleaned_list


def _resolve_zone_or_404(manager, zone_id: str):
    try:
        return resolve_knowledge_pack(manager, zone_id)
    except HTTPException:
        raise
    except (OSError, ValueError, sqlite3.Error) as exc:
        raise HTTPException(503, "学习专区暂不可用，请稍后重试") from exc


def _zone_courses(manager, zone_id: str) -> list[Course]:
    """Return only built-in or published installed courses belonging to this zone (never drafts)."""
    return [
        course
        for course in manager.packs.courses()
        if course.manifest.knowledgePack == zone_id
    ]


def _course_meta(course: Course) -> tuple[BundleCourseMeta, int]:
    py_count = sum(
        1
        for lesson in course.lessons
        if lesson.exercise is not None and lesson.exercise.kind == "python_code"
    )
    meta = BundleCourseMeta(
        id=course.manifest.id,
        title=course.manifest.title,
        version=course.manifest.version,
        lessonCount=len(course.lessons),
        hasPythonExercise=py_count > 0,
    )
    return meta, py_count


def _load_materials(db, zone_id: str) -> dict[str, tuple[str, list[CourseResource]]]:
    overrides: dict[str, tuple[str, list[CourseResource]]] = {}
    for node_id, raw_md, raw_res in db.execute(
        "SELECT node_id, markdown, resources FROM knowledge_materials WHERE pack_id=?",
        (zone_id,),
    ).fetchall():
        parsed_resources = json.loads(raw_res) if raw_res else []
        resources = [CourseResource.model_validate(item) for item in parsed_resources[:8]]
        overrides[node_id] = (raw_md, resources)
    return overrides


def _resolve_node_doc_for_export(
    zone_id: str,
    node_id: str,
    overrides: dict[str, tuple[str, list[CourseResource]]],
) -> tuple[str, list[CourseResource]] | None:
    """Return explicit override or built-in default node doc; skip auto-generated fallback boilerplate."""
    if node_id in overrides:
        markdown, resources = overrides[node_id]
        if markdown.strip() or resources:
            return markdown, resources
        return None
    default_md, default_resources = load_default_node_doc(zone_id, node_id)
    if default_md is not None and (default_md.strip() or default_resources):
        return default_md, default_resources
    return None


def _format_node_doc_bytes(node_id: str, markdown: str, resources: list[CourseResource]) -> bytes:
    if "\0" in markdown:
        raise HTTPException(422, f"知识点 {node_id} 正文包含非法空字符")
    validated = [CourseResource.model_validate(item.model_dump()) for item in resources[:8]]
    body = markdown.replace("\r\n", "\n").strip()
    if validated:
        header = json.dumps([item.model_dump() for item in validated], ensure_ascii=False)
        text = f"<!-- devlearn-resources: {header} -->\n{body}\n" if body else f"<!-- devlearn-resources: {header} -->\n"
    else:
        text = f"{body}\n"
    raw = text.encode("utf-8")
    if len(raw) > MAX_NODE_DOC_BYTES:
        raise HTTPException(422, f"知识点 {node_id} 微课正文超过 32 KiB 导出上限")
    return raw


def _read_utf8_text(path: Path) -> str:
    raw = path.read_bytes()
    if len(raw) > MAX_BUNDLE_FILE_BYTES:
        raise HTTPException(422, f"课程文件 {path.name} 超过 64 KiB 导出上限")
    if b"\0" in raw:
        raise HTTPException(422, f"课程文件 {path.name} 包含非法空字符")
    return raw.decode("utf-8-sig").replace("\r\n", "\n")


def _load_portable_course_files(
    manager,
    zone_id: str,
    export_version: str,
    course: Course,
) -> dict[str, bytes]:
    """Serialize a published/built-in course into portable bundle paths under courses/<course_id>/."""
    course_id = course.manifest.id
    db = manager.history.db
    row = db.execute(
        "SELECT snapshot FROM installed_packs WHERE kind='project' AND id=?",
        (course_id,),
    ).fetchone()

    if row is not None:
        raw_files: dict[str, str] = json.loads(row[0])
        if "manifest.json" not in raw_files:
            raise HTTPException(422, f"课程 {course_id} 缺少 manifest.json")
        manifest_text = raw_files["manifest.json"]
        source_mode = "snapshot"
    elif course_id in BUILTIN_PROJECTS:
        root = BUILTIN_PROJECTS[course_id].resolve()
        manifest_text = _read_utf8_text(root / "manifest.json")
        raw_files = {}
        source_mode = "builtin"
    else:
        raise HTTPException(404, f"课程 {course_id} 源文件不可用")

    try:
        manifest = Manifest.model_validate_json(manifest_text)
    except ValidationError as exc:
        raise HTTPException(422, f"课程 {course_id} 清单校验失败") from exc

    if manifest.knowledgePack != zone_id:
        raise HTTPException(422, f"课程 {course_id} 不属于当前专区")

    try:
        starter_rel = resource_name(manifest.starter, "starter", (".py", ".txt", ".md"))
        lesson_rels = [
            resource_name(lesson.document, "lessons", (".md",))
            for lesson in manifest.lessons
        ]
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc

    # Strip built-in privileged checkId and align knowledgeVersion with exported zone version.
    portable_manifest = manifest.model_copy(
        update={
            "knowledgePack": zone_id,
            "knowledgeVersion": export_version,
            "lessons": [lesson.model_copy(update={"checkId": None}) for lesson in manifest.lessons],
        }
    )
    portable_manifest_text = (
        json.dumps(portable_manifest.model_dump(mode="json", exclude_none=True), ensure_ascii=False, indent=2)
        + "\n"
    )
    # Re-validate the portable manifest JSON to guarantee lossless round-trip compatibility.
    Manifest.model_validate_json(portable_manifest_text)

    rel_texts: dict[str, str] = {"manifest.json": portable_manifest_text}
    if source_mode == "snapshot":
        for rel in (starter_rel, *lesson_rels):
            if rel not in raw_files:
                raise HTTPException(422, f"课程 {course_id} 缺少文件 {rel}")
            rel_texts[rel] = raw_files[rel].replace("\r\n", "\n")
    else:
        root = BUILTIN_PROJECTS[course_id].resolve()
        for rel in (starter_rel, *lesson_rels):
            target = (root / rel).resolve()
            if not target.is_relative_to(root) or not target.is_file():
                raise HTTPException(422, f"课程 {course_id} 缺少文件 {rel}")
            rel_texts[rel] = _read_utf8_text(target)

    exported: dict[str, bytes] = {}
    for rel, text in rel_texts.items():
        if "\0" in text:
            raise HTTPException(422, f"课程 {course_id} 文件 {rel} 包含非法空字符")
        raw = text.encode("utf-8")
        if len(raw) > MAX_BUNDLE_FILE_BYTES:
            raise HTTPException(422, f"课程 {course_id} 文件 {rel} 超过 64 KiB 导出上限")
        exported[f"courses/{course_id}/{rel}"] = raw
    return exported


def build_zone_bundle_summary(manager, zone_id: ContentId) -> ZoneBundleExportSummary:
    pack, _, _, _, summary, _, _ = _resolve_zone_or_404(manager, zone_id)
    overrides = _load_materials(manager.history.db, zone_id)
    noted_count = sum(
        1
        for node in pack.nodes
        if _resolve_node_doc_for_export(zone_id, node.id, overrides) is not None
    )
    courses_meta: list[BundleCourseMeta] = []
    python_exercise_total = 0
    for course in _zone_courses(manager, zone_id):
        meta, py_count = _course_meta(course)
        courses_meta.append(meta)
        python_exercise_total += py_count
    return ZoneBundleExportSummary(
        zoneId=zone_id,
        title=pack.title,
        summary=summary,
        version=pack.version,
        nodeCount=len(pack.nodes),
        notedNodeCount=noted_count,
        courses=courses_meta,
        pythonExerciseCount=python_exercise_total,
        privacyNotice=PRIVACY_NOTICE,
    )


def export_zone_bundle(
    manager,
    zone_id: ContentId,
    body: ZoneBundleExportRequest,
) -> tuple[bytes, str]:
    pack, _, _, _, summary, _, _ = _resolve_zone_or_404(manager, zone_id)
    export_version = body.version or pack.version

    all_zone_courses = _zone_courses(manager, zone_id)
    course_by_id = {course.manifest.id: course for course in all_zone_courses}

    if body.courseIds is not None:
        selected_ids = list(dict.fromkeys(body.courseIds))
        for cid in selected_ids:
            if cid not in course_by_id:
                raise HTTPException(422, f"课程 {cid} 不存在或不属于当前专区")
        if len(selected_ids) > MAX_BUNDLE_COURSES:
            raise HTTPException(422, f"单个专区包最多包含 {MAX_BUNDLE_COURSES} 门课程")
        selected_courses = [course_by_id[cid] for cid in selected_ids]
    else:
        selected_courses = all_zone_courses[:MAX_BUNDLE_COURSES]

    selected_course_ids = {course.manifest.id for course in selected_courses}

    # Build self-consistent portable CustomZoneDocument (nulling out projectId for unselected courses).
    portable_sources = {
        key: FlexibleSource.model_validate(value.model_dump())
        for key, value in pack.sources.items()
    }
    portable_nodes = [
        FlexibleNode(
            id=node.id,
            title=node.title,
            type=node.type,
            summary=node.summary,
            evidence=list(node.evidence),
            projectId=node.projectId if node.projectId in selected_course_ids else None,
        )
        for node in pack.nodes
    ]
    portable_edges = [
        FlexibleEdge(
            id=edge.id,
            source=edge.source,
            target=edge.target,
            kind=edge.kind,
            reason=edge.reason,
            evidence=list(edge.evidence),
        )
        for edge in pack.edges
    ]
    try:
        zone_doc = CustomZoneDocument(
            version=export_version,
            title=pack.title,
            summary=summary[:240],
            sources=portable_sources,
            nodes=portable_nodes,
            edges=portable_edges,
        )
    except ValidationError as exc:
        raise HTTPException(422, "专区图谱数据校验失败，无法导出") from exc

    graph_json_bytes = (
        json.dumps(zone_doc.model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n"
    ).encode("utf-8")
    if len(graph_json_bytes) > MAX_BUNDLE_FILE_BYTES:
        raise HTTPException(422, "专区图谱文件超过 64 KiB 导出上限")

    entries: dict[str, bytes] = {"zone/graph.json": graph_json_bytes}

    if body.includeNodeNotes:
        overrides = _load_materials(manager.history.db, zone_id)
        for node in zone_doc.nodes:
            resolved = _resolve_node_doc_for_export(zone_id, node.id, overrides)
            if resolved is None:
                continue
            markdown, resources = resolved
            entries[f"zone/nodes/{node.id}.md"] = _format_node_doc_bytes(node.id, markdown, resources)

    courses_meta: list[BundleCourseMeta] = []
    for course in selected_courses:
        meta, _ = _course_meta(course)
        courses_meta.append(meta)
        course_files = _load_portable_course_files(manager, zone_id, export_version, course)
        entries.update(course_files)

    files_sha256 = {
        rel_path: hashlib.sha256(entries[rel_path]).hexdigest()
        for rel_path in sorted(entries)
    }
    exported_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    manifest = ZoneBundleManifest(
        schemaVersion=BUNDLE_SCHEMA_VERSION,
        bundleId=zone_id,
        zoneId=zone_id,
        title=zone_doc.title,
        summary=zone_doc.summary,
        version=export_version,
        author=body.author,
        license=body.license,
        homepage=body.homepage,
        repository=body.repository,
        tags=body.tags,
        exportedAt=exported_at,
        courses=courses_meta,
        filesSha256=files_sha256,
    )
    bundle_json_bytes = (
        json.dumps(manifest.model_dump(mode="json"), ensure_ascii=False, indent=2, sort_keys=True)
        + "\n"
    ).encode("utf-8")

    all_files = {"bundle.json": bundle_json_bytes, **entries}
    if len(all_files) > MAX_BUNDLE_ENTRIES:
        raise HTTPException(422, f"导出文件数超过 {MAX_BUNDLE_ENTRIES} 个上限")
    total_bytes = sum(len(data) for data in all_files.values())
    if total_bytes > MAX_BUNDLE_UNCOMPRESSED_BYTES:
        raise HTTPException(422, "导出包解压体积超过 4 MiB 上限")

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        for rel_path in sorted(all_files):
            info = zipfile.ZipInfo(filename=rel_path, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, all_files[rel_path])

    filename = f"{zone_id}-v{export_version}.devlearn-zone.zip"
    return buffer.getvalue(), filename


@dataclass(frozen=True)
class _ParsedCourse:
    orig_id: str
    manifest: Manifest
    starter_rel: str
    starter_text: str
    lesson_texts: dict[str, str]
    meta: BundleCourseMeta
    python_exercise_count: int


@dataclass(frozen=True)
class _ParsedBundle:
    manifest: ZoneBundleManifest
    zone_doc: CustomZoneDocument
    node_notes: dict[str, tuple[str, list[CourseResource]]]
    courses: list[_ParsedCourse]
    python_exercise_count: int


@dataclass(frozen=True)
class _PendingBundlePreview:
    owner: str
    deadline: float
    source_kind: Literal["zip", "github"]
    source_ref: str
    parsed: _ParsedBundle
    zone_revision: int | None
    note_revisions: dict[str, str]
    private_revisions: dict[str, str]


def _preview_cache(manager) -> dict[uuid.UUID, _PendingBundlePreview]:
    cache = getattr(manager, "zone_bundle_previews", None)
    if cache is None:
        cache = {}
        manager.zone_bundle_previews = cache
    return cache


def _purge_expired_previews(cache: dict[uuid.UUID, _PendingBundlePreview], now: float) -> None:
    expired = [key for key, entry in cache.items() if entry.deadline <= now]
    for key in expired:
        cache.pop(key, None)


def _validate_raw_path_segments(raw_path: str, *, allow_trailing_slash: bool = False) -> list[str]:
    if not raw_path or "\0" in raw_path or "\\" in raw_path or raw_path.startswith("/") or ":" in raw_path:
        raise HTTPException(422, f"压缩包包含不安全路径：{raw_path[:100]}")
    if _has_control_chars(raw_path):
        raise HTTPException(422, "压缩包路径包含非法控制字符")
    trimmed = raw_path[:-1] if (allow_trailing_slash and raw_path.endswith("/")) else raw_path
    if not trimmed:
        raise HTTPException(422, "压缩包包含空路径条目")
    segments = trimmed.split("/")
    for seg in segments:
        if not seg or seg in {".", ".."} or ntpath.isreserved(seg):
            raise HTTPException(422, f"压缩包包含非法路径片段：{raw_path[:100]}")
    return segments


def _is_allowed_bundle_path(rel_path: str) -> bool:
    if rel_path in {"bundle.json", "zone/graph.json"}:
        return True
    parts = rel_path.split("/")
    if len(parts) == 3 and parts[0] == "zone" and parts[1] == "nodes":
        filename = parts[2]
        if not filename.endswith(".md") or ntpath.isreserved(filename):
            return False
        slug = filename[:-3]
        return bool(SLUG_RE.fullmatch(slug))
    if len(parts) == 3 and parts[0] == "courses" and parts[2] == "manifest.json":
        return bool(SLUG_RE.fullmatch(parts[1]))
    if len(parts) == 4 and parts[0] == "courses" and SLUG_RE.fullmatch(parts[1]):
        if parts[2] == "starter":
            try:
                resource_name(f"starter/{parts[3]}", "starter", (".py", ".txt", ".md"))
                return True
            except ValueError:
                return False
        if parts[2] == "lessons":
            try:
                resource_name(f"lessons/{parts[3]}", "lessons", (".md",))
                return True
            except ValueError:
                return False
    return False


def _file_size_limit(rel_path: str) -> int:
    return MAX_NODE_DOC_BYTES if rel_path.startswith("zone/nodes/") else MAX_BUNDLE_FILE_BYTES


def _extract_zip_bundle_files(raw_zip: bytes) -> dict[str, bytes]:
    if not raw_zip:
        raise HTTPException(422, "上传的 ZIP 文件为空")
    if len(raw_zip) > MAX_ZIP_UPLOAD_BYTES:
        raise HTTPException(422, "上传的专区包压缩体积超过 2 MiB 上限")
    try:
        archive = zipfile.ZipFile(io.BytesIO(raw_zip), mode="r")
    except (zipfile.BadZipFile, OSError, zlib.error) as exc:
        raise HTTPException(422, "无效的 ZIP 压缩包格式") from exc

    with archive:
        infos = archive.infolist()
        if not infos:
            raise HTTPException(422, "压缩包为空")
        if len(infos) > MAX_BUNDLE_ENTRIES:
            raise HTTPException(422, f"压缩包条目数超过 {MAX_BUNDLE_ENTRIES} 个上限")

        file_entries: list[tuple[zipfile.ZipInfo, list[str]]] = []
        for info in infos:
            if info.flag_bits & 0x1:
                raise HTTPException(422, "不支持加密的 ZIP 压缩包")
            unix_mode = (info.external_attr >> 16) & 0o170000
            if unix_mode == 0o120000:
                raise HTTPException(422, "压缩包不能包含符号链接条目")
            if info.is_dir():
                _validate_raw_path_segments(info.filename, allow_trailing_slash=True)
                continue
            segments = _validate_raw_path_segments(info.filename, allow_trailing_slash=False)
            file_entries.append((info, segments))

        if not file_entries:
            raise HTTPException(422, "压缩包内未找到任何文件")

        # Strip a single common clean top-level folder (e.g., GitHub archive root `repo-main/bundle.json`).
        if all(len(segs) >= 2 for _, segs in file_entries):
            top_prefixes = {segs[0] for _, segs in file_entries}
            if len(top_prefixes) == 1:
                only_prefix = next(iter(top_prefixes))
                stripped_names = {"/".join(segs[1:]) for _, segs in file_entries}
                if only_prefix not in {"zone", "courses"} and "bundle.json" in stripped_names:
                    file_entries = [(info, segs[1:]) for info, segs in file_entries]

        seen_lower: set[str] = set()
        normalized_entries: list[tuple[zipfile.ZipInfo, str]] = []
        for info, segs in file_entries:
            rel_path = "/".join(segs)
            lowered = rel_path.lower()
            if lowered in seen_lower:
                raise HTTPException(422, f"压缩包内存在重复路径：{rel_path}")
            seen_lower.add(lowered)
            if not _is_allowed_bundle_path(rel_path):
                raise HTTPException(422, f"压缩包包含不在白名单内的文件路径：{rel_path}")
            normalized_entries.append((info, rel_path))

        total_uncompressed = 0
        files: dict[str, bytes] = {}
        for info, rel_path in normalized_entries:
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
                            raise HTTPException(422, "专区包解压总体积超过 4 MiB 安全上限")
                        if file_bytes > limit:
                            raise HTTPException(422, f"文件 {rel_path} 超过大小上限")
                        chunks.append(chunk)
            except HTTPException:
                raise
            except (zipfile.BadZipFile, RuntimeError, OSError, zlib.error) as exc:
                raise HTTPException(422, f"压缩包文件 {rel_path} 损坏或无法解压") from exc
            files[rel_path] = b"".join(chunks)

    return files


def _decode_bundle_utf8(rel_path: str, raw: bytes) -> str:
    limit = _file_size_limit(rel_path)
    if len(raw) > limit:
        raise HTTPException(422, f"文件 {rel_path} 超过大小上限")
    if b"\0" in raw:
        raise HTTPException(422, f"文件 {rel_path} 包含非法空字符")
    try:
        return raw.decode("utf-8-sig").replace("\r\n", "\n")
    except UnicodeDecodeError as exc:
        raise HTTPException(422, f"文件 {rel_path} 必须是合法的 UTF-8 文本") from exc


def _parse_node_doc_markdown(rel_path: str, text: str) -> tuple[str, list[CourseResource]]:
    resources: list[CourseResource] = []
    body = text
    match = RESOURCES_COMMENT_RE.match(text)
    if match:
        try:
            parsed_json = json.loads(match.group(1))
        except ValueError as exc:
            raise HTTPException(422, f"微课文件 {rel_path} 顶部资源注释 JSON 格式无效") from exc
        if not isinstance(parsed_json, list):
            raise HTTPException(422, f"微课文件 {rel_path} 顶部资源注释必须是数组")
        if len(parsed_json) > 8:
            raise HTTPException(422, f"微课文件 {rel_path} 学习资源链接超过 8 条上限")
        try:
            resources = [CourseResource.model_validate(item) for item in parsed_json]
        except ValidationError as exc:
            raise HTTPException(422, f"微课文件 {rel_path} 包含无效学习资源链接") from exc
        body = text[match.end():]
    return body.strip(), resources


def _validate_bundle_files(files: dict[str, bytes]) -> _ParsedBundle:
    if len(files) > MAX_BUNDLE_ENTRIES:
        raise HTTPException(422, f"专区包文件数量超过 {MAX_BUNDLE_ENTRIES} 个上限")
    if sum(len(raw) for raw in files.values()) > MAX_BUNDLE_UNCOMPRESSED_BYTES:
        raise HTTPException(422, "专区包解压总体积超过 4 MiB 安全上限")

    if "bundle.json" not in files:
        raise HTTPException(422, "专区包缺少 bundle.json 清单")
    if "zone/graph.json" not in files:
        raise HTTPException(422, "专区包缺少 zone/graph.json 图谱文件")

    bundle_text = _decode_bundle_utf8("bundle.json", files["bundle.json"])
    try:
        bundle_manifest = ZoneBundleManifest.model_validate_json(bundle_text)
    except ValidationError as exc:
        field = ".".join(str(part) for part in exc.errors(include_input=False)[0]["loc"])
        raise HTTPException(422, f"bundle.json 校验失败：{field or '格式错误'}") from exc

    non_manifest_keys = {key for key in files if key != "bundle.json"}
    if bundle_manifest.filesSha256:
        expected_keys = set(bundle_manifest.filesSha256.keys())
        if expected_keys != non_manifest_keys:
            raise HTTPException(422, "专区包文件列表与 filesSha256 校验表不一致")
        for rel_path, expected_hash in bundle_manifest.filesSha256.items():
            actual_hash = hashlib.sha256(files[rel_path]).hexdigest()
            if actual_hash != expected_hash.lower():
                raise HTTPException(422, f"文件 {rel_path} 的 SHA-256 校验失败，内容可能已被篡改")

    decoded: dict[str, str] = {}
    for rel_path in sorted(non_manifest_keys):
        decoded[rel_path] = _decode_bundle_utf8(rel_path, files[rel_path])

    try:
        raw_zone_doc = CustomZoneDocument.model_validate_json(decoded["zone/graph.json"])
    except ValidationError as exc:
        field = ".".join(str(part) for part in exc.errors(include_input=False)[0]["loc"])
        raise HTTPException(422, f"zone/graph.json 校验失败：{field or '格式错误'}") from exc

    zone_doc = raw_zone_doc.model_copy(update={"version": bundle_manifest.version})
    node_ids = {node.id for node in zone_doc.nodes}

    node_notes: dict[str, tuple[str, list[CourseResource]]] = {}
    for rel_path in sorted(decoded):
        if not rel_path.startswith("zone/nodes/"):
            continue
        node_id = rel_path[len("zone/nodes/"):-len(".md")]
        if node_id not in node_ids:
            raise HTTPException(422, f"微课文件 {rel_path} 对应的知识点 {node_id} 不存在于图谱中")
        markdown, resources = _parse_node_doc_markdown(rel_path, decoded[rel_path])
        if markdown or resources:
            node_notes[node_id] = (markdown, resources)

    course_groups: dict[str, dict[str, str]] = {}
    for rel_path, text in decoded.items():
        if not rel_path.startswith("courses/"):
            continue
        parts = rel_path.split("/", 2)
        course_id, sub_rel = parts[1], parts[2]
        course_groups.setdefault(course_id, {})[sub_rel] = text

    if len(course_groups) > MAX_BUNDLE_COURSES:
        raise HTTPException(422, f"单个专区包最多包含 {MAX_BUNDLE_COURSES} 门课程")

    parsed_courses: list[_ParsedCourse] = []
    total_python_exercises = 0
    for course_id in sorted(course_groups):
        course_files = course_groups[course_id]
        if "manifest.json" not in course_files:
            raise HTTPException(422, f"课程 {course_id} 缺少 manifest.json")
        try:
            course_manifest = Manifest.model_validate_json(course_files["manifest.json"])
        except ValidationError as exc:
            field = ".".join(str(part) for part in exc.errors(include_input=False)[0]["loc"])
            raise HTTPException(422, f"课程 {course_id} 清单校验失败：{field or '格式错误'}") from exc

        if course_manifest.id != course_id:
            raise HTTPException(422, f"课程目录名 {course_id} 与清单 ID {course_manifest.id} 不一致")
        if course_manifest.knowledgePack != bundle_manifest.zoneId:
            raise HTTPException(422, f"课程 {course_id} 的 knowledgePack 未对齐当前专区 {bundle_manifest.zoneId}")

        step_ids = [lesson.id for lesson in course_manifest.lessons]
        if len(set(step_ids)) != len(step_ids):
            raise HTTPException(422, f"课程 {course_id} 存在重复章节 ID")

        try:
            starter_rel = resource_name(course_manifest.starter, "starter", (".py", ".txt", ".md"))
            lesson_rels = [
                resource_name(lesson.document, "lessons", (".md",))
                for lesson in course_manifest.lessons
            ]
        except ValueError as exc:
            raise HTTPException(422, f"课程 {course_id} 资源路径无效：{exc}") from exc

        if len({rel.lower() for rel in lesson_rels}) != len(lesson_rels):
            raise HTTPException(422, f"课程 {course_id} 存在重复的章节文档路径")

        expected_files = {"manifest.json", starter_rel, *lesson_rels}
        actual_files = set(course_files.keys())
        if actual_files != expected_files:
            missing = sorted(expected_files - actual_files)
            extra = sorted(actual_files - expected_files)
            if missing:
                raise HTTPException(422, f"课程 {course_id} 缺少文件：{missing[0]}")
            raise HTTPException(422, f"课程 {course_id} 包含未声明的多余文件：{extra[0]}")

        starter_text = course_files[starter_rel]
        if not starter_text.strip():
            raise HTTPException(422, f"课程 {course_id} 的原稿文件 {starter_rel} 为空")
        lesson_texts: dict[str, str] = {}
        for rel in lesson_rels:
            content = course_files[rel]
            if not content.strip():
                raise HTTPException(422, f"课程 {course_id} 的章节文件 {rel} 为空")
            lesson_texts[rel] = content

        for lesson in course_manifest.lessons:
            missing_nodes = sorted(set(lesson.knowledgeIds) - node_ids)
            if missing_nodes:
                raise HTTPException(
                    422,
                    f"课程 {course_id} 章节 {lesson.id} 引用了不存在的知识点：{missing_nodes[0]}",
                )

        # Strip any built-in privileged checkId and align knowledgeVersion with bundle version.
        sanitized_manifest = course_manifest.model_copy(
            update={
                "knowledgePack": bundle_manifest.zoneId,
                "knowledgeVersion": bundle_manifest.version,
                "lessons": [lesson.model_copy(update={"checkId": None}) for lesson in course_manifest.lessons],
            }
        )
        py_count = sum(
            1
            for lesson in sanitized_manifest.lessons
            if lesson.exercise is not None and lesson.exercise.kind == "python_code"
        )
        total_python_exercises += py_count
        meta = BundleCourseMeta(
            id=sanitized_manifest.id,
            title=sanitized_manifest.title,
            version=sanitized_manifest.version,
            lessonCount=len(sanitized_manifest.lessons),
            hasPythonExercise=py_count > 0,
        )
        parsed_courses.append(
            _ParsedCourse(
                orig_id=course_id,
                manifest=sanitized_manifest,
                starter_rel=starter_rel,
                starter_text=starter_text,
                lesson_texts=lesson_texts,
                meta=meta,
                python_exercise_count=py_count,
            )
        )

    bundled_course_ids = {item.orig_id for item in parsed_courses}
    for node in zone_doc.nodes:
        if node.projectId is not None and node.projectId not in bundled_course_ids:
            raise HTTPException(
                422,
                f"知识点 {node.id} 绑定的课程 {node.projectId} 不存在于当前专区包内",
            )

    normalized_manifest = bundle_manifest.model_copy(
        update={
            "courses": [item.meta for item in parsed_courses],
        }
    )
    return _ParsedBundle(
        manifest=normalized_manifest,
        zone_doc=zone_doc,
        node_notes=node_notes,
        courses=parsed_courses,
        python_exercise_count=total_python_exercises,
    )


def _fetch_github_bundle_files(url: str) -> tuple[str, dict[str, bytes]]:
    parsed = project_sources.parse_github_target(url)
    if parsed.kind == "blob":
        raise HTTPException(422, "请提供 GitHub 仓库根链接或 /tree/<分支>/<子目录> 链接")

    ref = parsed.ref
    if ref is None:
        meta_url = f"https://api.github.com/repos/{quote(parsed.owner)}/{quote(parsed.repo)}"
        raw_meta = project_sources.github_fetch(
            meta_url,
            accept="application/vnd.github+json",
            max_bytes=project_sources.MAX_API_JSON_BYTES,
        )
        try:
            meta = json.loads(raw_meta.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise HTTPException(502, "GitHub 仓库元数据响应格式异常") from exc
        ref = str(meta.get("default_branch") or "main")

    tree_url = (
        f"https://api.github.com/repos/{quote(parsed.owner)}/{quote(parsed.repo)}"
        f"/git/trees/{quote(ref, safe='/')}?recursive=1"
    )
    raw_tree = project_sources.github_fetch(
        tree_url,
        accept="application/vnd.github+json",
        max_bytes=project_sources.MAX_API_JSON_BYTES,
    )
    try:
        tree_data = json.loads(raw_tree.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise HTTPException(502, "GitHub 目录树响应格式异常") from exc
    raw_items = tree_data.get("tree")
    if not isinstance(raw_items, list):
        raise HTTPException(502, "GitHub 目录树响应格式异常")

    prefix = f"{parsed.subpath}/" if parsed.subpath else ""
    matched: list[tuple[str, str]] = []
    seen_lower: set[str] = set()
    for item in raw_items:
        if not isinstance(item, dict) or item.get("type") != "blob":
            continue
        raw_path = str(item.get("path") or "")
        if not raw_path or "\0" in raw_path or "\\" in raw_path or raw_path.startswith("/"):
            continue
        if prefix:
            if not raw_path.startswith(prefix):
                continue
            rel = raw_path[len(prefix):]
        else:
            rel = raw_path
        if not rel or ":" in rel or _has_control_chars(rel):
            continue
        segs = rel.split("/")
        if any(not seg or seg in {".", ".."} or ntpath.isreserved(seg) for seg in segs):
            continue
        if not _is_allowed_bundle_path(rel):
            continue
        lowered = rel.lower()
        if lowered in seen_lower:
            raise HTTPException(422, f"GitHub 目录存在重复文件路径：{rel}")
        seen_lower.add(lowered)
        size = item.get("size")
        limit = _file_size_limit(rel)
        if isinstance(size, int) and size > limit:
            raise HTTPException(422, f"远程文件 {rel} 超过大小上限")
        matched.append((rel, raw_path))
        if len(matched) > MAX_BUNDLE_ENTRIES:
            raise HTTPException(422, f"专区包文件数量超过 {MAX_BUNDLE_ENTRIES} 个上限")

    if not any(rel == "bundle.json" for rel, _ in matched):
        raise HTTPException(422, "目标 GitHub 目录缺少 bundle.json，不是有效的 DevLearn 专区包")

    files: dict[str, bytes] = {}
    total_bytes = 0
    for rel, full_path in sorted(matched):
        limit = _file_size_limit(rel)
        raw_url = (
            f"https://raw.githubusercontent.com/{quote(parsed.owner)}/{quote(parsed.repo)}/"
            f"{quote(ref, safe='/')}/{quote(full_path, safe='/')}"
        )
        raw = project_sources.github_fetch(raw_url, accept="text/plain", max_bytes=limit)
        if len(raw) > limit:
            raise HTTPException(422, f"远程文件 {rel} 超过大小上限")
        total_bytes += len(raw)
        if total_bytes > MAX_BUNDLE_UNCOMPRESSED_BYTES:
            raise HTTPException(422, "专区包解压总体积超过 4 MiB 安全上限")
        files[rel] = raw

    return parsed.display_ref, files


def _detect_zone_conflict(
    db,
    zone_id: str,
) -> tuple[Literal["none", "builtin", "existing_custom"], str | None, str | None]:
    if zone_id in BUILTIN_GRAPHS:
        pack = load_builtin_knowledge(zone_id)
        return "builtin", pack.title, pack.version
    existing = custom_zone_entry(db, zone_id)
    if existing is not None:
        doc, _ = existing
        return "existing_custom", doc.title, doc.version
    return "none", None, None


def _local_note_state(db, zone_id: str):
    entry = custom_zone_entry(db, zone_id)
    if entry is None or zone_id in BUILTIN_GRAPHS:
        return None, {}, {}, {}
    doc, revision = entry
    notes = _load_materials(db, zone_id)
    private = {
        key: hashlib.sha256(json.dumps(values).encode()).hexdigest()
        for key, *values in db.execute(
            "SELECT node_id, markdown, resources, legacy FROM knowledge_notes WHERE pack_id=?", (zone_id,)
        )
    }
    return revision, {k: note_revision(*v) for k, v in notes.items()}, private, {n.id: n.title for n in doc.nodes}


def _store_bundle_preview(
    manager,
    owner: str,
    source_kind: Literal["zip", "github"],
    source_ref: str,
    parsed: _ParsedBundle,
) -> ZoneBundlePreview:
    cache = _preview_cache(manager)
    now = time.monotonic()
    _purge_expired_previews(cache, now)
    while len(cache) >= MAX_PREVIEW_ENTRIES:
        cache.pop(next(iter(cache)))
    token = uuid.uuid4()
    revision, notes, private, titles = _local_note_state(manager.history.db, parsed.manifest.zoneId)
    incoming = {node.id for node in parsed.zone_doc.nodes}
    cache[token] = _PendingBundlePreview(
        zone_revision=revision,
        note_revisions=notes,
        private_revisions=private,
        owner=owner,
        deadline=now + PREVIEW_TTL_SECONDS,
        source_kind=source_kind,
        source_ref=source_ref,
        parsed=parsed,
    )
    conflict, existing_title, existing_version = _detect_zone_conflict(
        manager.history.db,
        parsed.manifest.zoneId,
    )
    return ZoneBundlePreview(
        token=str(token),
        sourceKind=source_kind,
        sourceRef=source_ref,
        manifest=parsed.manifest,
        nodeCount=len(parsed.zone_doc.nodes),
        notedNodeCount=len(parsed.node_notes),
        courses=[item.meta for item in parsed.courses],
        pythonExerciseCount=parsed.python_exercise_count,
        conflict=conflict,
        existingTitle=existing_title,
        existingVersion=existing_version,
        conflictingNotes=[titles.get(k, k) for k, digest in notes.items()
                          if k in parsed.node_notes and digest != note_revision(*parsed.node_notes[k])],
        removedNotes=[titles.get(k, k) for k in sorted(notes.keys() | private.keys()) if k not in incoming],
    )


def _existing_zone_titles(db) -> set[str]:
    titles: set[str] = set()
    for graph_id in BUILTIN_GRAPHS:
        titles.add(load_builtin_knowledge(graph_id).title)
    for (raw_doc,) in db.execute("SELECT document FROM custom_zones").fetchall():
        titles.add(CustomZoneDocument.model_validate_json(raw_doc).title)
    return titles


def _distinguish_copy_title(db, raw_title: str) -> str:
    suffix = "（导入副本）"
    if raw_title not in _existing_zone_titles(db):
        return raw_title
    if raw_title.endswith(suffix):
        return raw_title
    max_base = 64 - len(suffix)
    return raw_title[:max_base].rstrip() + suffix


def _allocate_unique_id(reserved: set[str], base_text: str, prefix: str = "course") -> str:
    slug = SLUG_PART_RE.sub("-", base_text.lower()).strip("-")
    if not slug or not slug[0].isalpha():
        slug = f"{prefix}-" + (slug or uuid.uuid4().hex[:8])
    slug = slug[:30].rstrip("-") or prefix
    if slug not in reserved and SLUG_RE.fullmatch(slug):
        reserved.add(slug)
        return slug
    for _ in range(24):
        candidate = f"{slug[:31].rstrip('-')}-{uuid.uuid4().hex[:6]}"
        if candidate not in reserved and SLUG_RE.fullmatch(candidate):
            reserved.add(candidate)
            return candidate
    fallback = f"{prefix}-{uuid.uuid4().hex[:12]}"
    reserved.add(fallback)
    return fallback


def _snapshot_digest(snapshot_files: dict[str, str]) -> str:
    digest = hashlib.sha256()
    for name in sorted(snapshot_files):
        raw = snapshot_files[name].encode("utf-8")
        digest.update(name.encode("utf-8") + b"\0" + len(raw).to_bytes(4, "big") + raw)
    return digest.hexdigest()


def _upsert_bundled_course(
    db,
    *,
    course_id: str,
    manifest: Manifest,
    snapshot_files: dict[str, str],
) -> None:
    digest = _snapshot_digest(snapshot_files)
    snapshot_json = json.dumps(snapshot_files, ensure_ascii=False)
    info = PackInfo(
        kind="project",
        id=course_id,
        title=manifest.title,
        version=manifest.version,
        source=manifest.source,
        rights=manifest.rights,
        builtIn=False,
        interactive=False,
        knowledgePack=manifest.knowledgePack,
    )
    row = db.execute(
        "SELECT kind, version, digest FROM installed_packs WHERE id=?",
        (course_id,),
    ).fetchone()
    if row is None:
        if db.execute("SELECT count(*) FROM installed_packs").fetchone()[0] >= MAX_PACKS:
            raise HTTPException(409, "已达到本地内容包安装上限，请先移除闲置课程包后重试")
        db.execute(
            "INSERT INTO installed_packs VALUES(?,?,?,?,?,?)",
            (course_id, "project", manifest.version, digest, info.model_dump_json(), snapshot_json),
        )
        return

    old_kind, old_version, old_digest = row
    if old_kind != "project":
        raise HTTPException(409, f"课程 ID {course_id} 与已有非课程包冲突")
    if (old_version, old_digest) != (manifest.version, digest):
        db.execute(
            "UPDATE installed_packs SET version=?, digest=?, info=?, snapshot=? WHERE id=? AND kind='project'",
            (manifest.version, digest, info.model_dump_json(), snapshot_json, course_id),
        )
    if old_version != manifest.version:
        valid_steps = {lesson.id for lesson in manifest.lessons}
        old_prefix = f"{course_id}/{old_version}/"
        new_prefix = f"{course_id}/{manifest.version}/"
        for old_scope, step, status in db.execute(
            "SELECT workspace, step, status FROM progress WHERE workspace LIKE ?",
            (old_prefix + "%",),
        ).fetchall():
            if step in valid_steps:
                migrated_scope = new_prefix + old_scope[len(old_prefix):]
                db.execute(
                    "INSERT OR IGNORE INTO progress VALUES(?,?,?)",
                    (migrated_scope, step, status),
                )


def confirm_zone_bundle(
    manager,
    body: ZoneBundleConfirmRequest,
    owner: str,
) -> ZoneBundleInstalled:
    cache = _preview_cache(manager)
    now = time.monotonic()
    pending = cache.get(body.token)
    if pending is None or pending.owner != owner:
        _purge_expired_previews(cache, now)
        raise HTTPException(404, "导入预览不存在或不属于当前会话")
    if pending.deadline <= now:
        cache.pop(body.token, None)
        raise HTTPException(410, "导入预览已过期，请重新上传或拉取预览")

    parsed = pending.parsed
    if parsed.node_notes and body.importMaterials is None:
        raise HTTPException(422, "请明确选择是否把包内正文和链接作为教材导入。")
    materials = parsed.node_notes if body.importMaterials else {}
    orig_zone_id = parsed.manifest.zoneId
    db = manager.history.db
    installed_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")

    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            if body.mode == "upgrade":
                revision, notes, private, _ = _local_note_state(db, orig_zone_id)
                if revision != pending.zone_revision or notes != pending.note_revisions or private != pending.private_revisions:
                    raise HTTPException(409, "专区、教材或本地笔记在预览后已变化，请重新预览。")
                if (notes.keys() | private.keys()) - {n.id for n in parsed.zone_doc.nodes}:
                    raise HTTPException(409, "升级会移除有教材或本地笔记的节点，请另存为新专区副本。")
            conflict, _, old_zone_version = _detect_zone_conflict(db, orig_zone_id)
            if conflict == "builtin":
                if body.mode == "upgrade":
                    raise HTTPException(409, "内置专区不可覆盖升级，请选择另存为新专区副本")
                effective_mode: Literal["fresh", "upgrade", "copy"] = "copy"
                upgraded = False
            elif conflict == "existing_custom":
                if body.mode == "auto":
                    raise HTTPException(409, "本地已存在同 ID 的自定义专区，请选择覆盖升级或另存为新专区副本")
                effective_mode = body.mode
                upgraded = effective_mode == "upgrade"
            else:
                effective_mode = "copy" if body.mode == "copy" else "fresh"
                upgraded = False

            if not upgraded:
                builtin_ids = sorted(BUILTIN_GRAPHS)
                placeholders = ",".join("?" for _ in builtin_ids)
                custom_count = db.execute(
                    f"SELECT COUNT(*) FROM custom_zones WHERE id NOT IN ({placeholders})",
                    tuple(builtin_ids),
                ).fetchone()[0]
                if custom_count >= MAX_CUSTOM_ZONES:
                    raise HTTPException(409, f"最多创建 {MAX_CUSTOM_ZONES} 个自定义专区")

            reserved_ids = _existing_ids(db)
            if upgraded:
                target_zone_id = orig_zone_id
            elif effective_mode == "copy":
                target_zone_id = _allocate_zone_id(db, orig_zone_id)
            else:
                if orig_zone_id in reserved_ids:
                    target_zone_id = _allocate_zone_id(db, orig_zone_id)
                else:
                    target_zone_id = orig_zone_id
            reserved_ids.add(target_zone_id)

            course_id_map: dict[str, str] = {}
            for course_item in parsed.courses:
                orig_cid = course_item.orig_id
                if effective_mode == "copy":
                    reserved_ids.add(orig_cid)
                    course_id_map[orig_cid] = _allocate_unique_id(reserved_ids, f"{orig_cid}-copy")
                    continue

                if upgraded:
                    existing_pack = db.execute(
                        "SELECT kind, snapshot FROM installed_packs WHERE id=?",
                        (orig_cid,),
                    ).fetchone()
                    if (
                        orig_cid not in BUILTIN_PROJECTS
                        and orig_cid not in BUILTIN_GRAPHS
                        and existing_pack is not None
                        and existing_pack[0] == "project"
                    ):
                        existing_manifest = json.loads(json.loads(existing_pack[1])["manifest.json"])
                        if existing_manifest.get("knowledgePack") == target_zone_id:
                            course_id_map[orig_cid] = orig_cid
                            reserved_ids.add(orig_cid)
                            continue
                    if orig_cid not in reserved_ids:
                        course_id_map[orig_cid] = orig_cid
                        reserved_ids.add(orig_cid)
                    else:
                        course_id_map[orig_cid] = _allocate_unique_id(reserved_ids, orig_cid)
                    continue

                # Fresh install: keep original courseId unless it collides with built-in or existing installed pack.
                if orig_cid not in reserved_ids:
                    course_id_map[orig_cid] = orig_cid
                    reserved_ids.add(orig_cid)
                else:
                    course_id_map[orig_cid] = _allocate_unique_id(reserved_ids, orig_cid)

            rewritten_nodes = [
                node.model_copy(
                    update={
                        "projectId": course_id_map[node.projectId] if node.projectId is not None else None
                    }
                )
                for node in parsed.zone_doc.nodes
            ]
            final_title = (
                _distinguish_copy_title(db, parsed.zone_doc.title)
                if effective_mode == "copy"
                else parsed.zone_doc.title
            )
            final_zone_doc = CustomZoneDocument(
                version=parsed.manifest.version,
                title=final_title,
                summary=parsed.zone_doc.summary,
                sources=parsed.zone_doc.sources,
                nodes=rewritten_nodes,
                edges=parsed.zone_doc.edges,
            )

            # Prepare and validate every bundled course snapshot before mutating DB.
            prepared_courses: list[tuple[str, Manifest, dict[str, str]]] = []
            for course_item in parsed.courses:
                final_cid = course_id_map[course_item.orig_id]
                final_manifest = course_item.manifest.model_copy(
                    update={
                        "id": final_cid,
                        "knowledgePack": target_zone_id,
                        "knowledgeVersion": final_zone_doc.version,
                        "lessons": [
                            lesson.model_copy(update={"checkId": None})
                            for lesson in course_item.manifest.lessons
                        ],
                    }
                )
                manifest_json = (
                    json.dumps(final_manifest.model_dump(mode="json", exclude_none=True), ensure_ascii=False, indent=2)
                    + "\n"
                )
                snapshot_files = {
                    "manifest.json": manifest_json,
                    course_item.starter_rel: course_item.starter_text,
                    **course_item.lesson_texts,
                }
                # Runtime Course validation guarantees zero privileged checks or malformed refs.
                Course(snapshot=snapshot_files)
                prepared_courses.append((final_cid, final_manifest, snapshot_files))

            if upgraded:
                updated = db.execute(
                    "UPDATE custom_zones SET revision=revision+1, document=? WHERE id=?",
                    (final_zone_doc.model_dump_json(), target_zone_id),
                )
                if updated.rowcount != 1:
                    raise HTTPException(409, "目标专区在确认前已变化，请重新预览")
                if old_zone_version and old_zone_version != final_zone_doc.version:
                    valid_node_ids = {node.id for node in final_zone_doc.nodes}
                    for tag_name, node_id in db.execute(
                        "SELECT name, node_id FROM knowledge_tags WHERE pack_id=? AND pack_version=?",
                        (target_zone_id, old_zone_version),
                    ).fetchall():
                        if node_id in valid_node_ids:
                            db.execute(
                                "INSERT OR IGNORE INTO knowledge_tags VALUES(?,?,?,?)",
                                (tag_name, target_zone_id, final_zone_doc.version, node_id),
                            )
            else:
                db.execute(
                    "INSERT INTO custom_zones VALUES(?,1,?)",
                    (target_zone_id, final_zone_doc.model_dump_json()),
                )

            for node_id, (markdown, resources) in materials.items():
                if upgraded and node_id in pending.note_revisions and not body.replaceMaterials:
                    continue
                encoded_res = json.dumps([item.model_dump() for item in resources], ensure_ascii=False)
                db.execute(
                    """INSERT INTO knowledge_materials VALUES(?,?,?,?,?)
                    ON CONFLICT(pack_id, node_id) DO UPDATE SET
                        markdown=excluded.markdown,
                        resources=excluded.resources,
                        updated_at=excluded.updated_at""",
                    (target_zone_id, node_id, markdown, encoded_res, installed_at),
                )

            installed_course_ids: list[str] = []
            for final_cid, final_manifest, snapshot_files in prepared_courses:
                _upsert_bundled_course(
                    db,
                    course_id=final_cid,
                    manifest=final_manifest,
                    snapshot_files=snapshot_files,
                )
                installed_course_ids.append(final_cid)

            # Guard against breaking any unbundled course in this zone whose version matches.
            new_node_ids = {node.id for node in final_zone_doc.nodes}
            for pack_id, raw_snapshot in db.execute(
                "SELECT id, snapshot FROM installed_packs WHERE kind='project'"
            ).fetchall():
                if pack_id in installed_course_ids:
                    continue
                pack_manifest = json.loads(json.loads(raw_snapshot)["manifest.json"])
                if (
                    pack_manifest.get("knowledgePack") == target_zone_id
                    and pack_manifest.get("knowledgeVersion") == final_zone_doc.version
                ):
                    for lesson in pack_manifest.get("lessons", []):
                        missing = set(lesson.get("knowledgeIds", [])) - new_node_ids
                        if missing:
                            raise HTTPException(
                                409,
                                f"升级会移除仍被本地课程「{pack_manifest.get('title', pack_id)}」引用的知识点，请改用另存为新专区副本",
                            )
    except HTTPException:
        raise
    except (ValueError, ValidationError) as exc:
        raise HTTPException(422, f"专区包安装校验失败：{exc}") from exc
    except sqlite3.Error as exc:
        raise HTTPException(503, "专区包写入数据库失败，请重试") from exc

    cache.pop(body.token, None)
    return ZoneBundleInstalled(
        zoneId=target_zone_id,
        title=final_zone_doc.title,
        version=final_zone_doc.version,
        nodeCount=len(final_zone_doc.nodes),
        notedNodeCount=len(materials),
        courseIds=installed_course_ids,
        upgraded=upgraded,
    )


def cancel_zone_bundle(manager, token: uuid.UUID, owner: str) -> ZoneBundleCancelled:
    cache = _preview_cache(manager)
    _purge_expired_previews(cache, time.monotonic())
    pending = cache.get(token)
    if pending is not None and pending.owner == owner:
        cache.pop(token, None)
    return ZoneBundleCancelled()


@router.post(
    "/bundles/preview/zip",
    response_model=ZoneBundlePreview,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/zip": {"schema": {"type": "string", "format": "binary"}},
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}},
            },
        }
    },
)
async def post_zone_bundle_preview_zip(request: Request):
    raw_ct = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if raw_ct not in ALLOWED_ZIP_CONTENT_TYPES:
        raise HTTPException(422, "请使用 application/zip 或二进制流上传 .zip 专区包")

    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            if int(content_length) > MAX_ZIP_UPLOAD_BYTES:
                raise HTTPException(422, "上传的专区包压缩体积超过 2 MiB 上限")
        except ValueError:
            pass

    buffer = bytearray()
    async for chunk in request.stream():
        if not chunk:
            continue
        if len(buffer) + len(chunk) > MAX_ZIP_UPLOAD_BYTES:
            raise HTTPException(422, "上传的专区包压缩体积超过 2 MiB 上限")
        buffer.extend(chunk)

    raw_zip = bytes(buffer)
    files = await asyncio.to_thread(_extract_zip_bundle_files, raw_zip)
    parsed = await asyncio.to_thread(_validate_bundle_files, files)
    source_ref = f"{parsed.manifest.zoneId}-v{parsed.manifest.version}.devlearn-zone.zip"
    return _store_bundle_preview(
        request.app.state.manager,
        request.cookies["devlearn"],
        "zip",
        source_ref,
        parsed,
    )


@router.post("/bundles/preview/github", response_model=ZoneBundlePreview)
async def post_zone_bundle_preview_github(body: ZoneBundleGitHubPreviewRequest, request: Request):
    source_ref, files = await asyncio.to_thread(_fetch_github_bundle_files, body.url)
    parsed = await asyncio.to_thread(_validate_bundle_files, files)
    return _store_bundle_preview(
        request.app.state.manager,
        request.cookies["devlearn"],
        "github",
        source_ref,
        parsed,
    )


@router.post("/bundles/confirm", response_model=ZoneBundleInstalled)
async def post_zone_bundle_confirm(body: ZoneBundleConfirmRequest, request: Request):
    return confirm_zone_bundle(
        request.app.state.manager,
        body,
        request.cookies["devlearn"],
    )


@router.post("/bundles/cancel", response_model=ZoneBundleCancelled)
async def post_zone_bundle_cancel(body: ZoneBundleCancelRequest, request: Request):
    return cancel_zone_bundle(
        request.app.state.manager,
        body.token,
        request.cookies["devlearn"],
    )


@router.get("/{zone_id}/bundle/summary", response_model=ZoneBundleExportSummary)
async def get_zone_bundle_summary(zone_id: ContentId, request: Request):
    return build_zone_bundle_summary(request.app.state.manager, zone_id)


@router.post(
    "/{zone_id}/bundle/export",
    response_class=Response,
    responses={
        200: {
            "description": "标准 DevLearn 专区包 ZIP 文件",
            "content": {
                "application/zip": {
                    "schema": {"type": "string", "format": "binary"},
                }
            },
        }
    },
)
async def post_zone_bundle_export(
    zone_id: ContentId,
    body: ZoneBundleExportRequest,
    request: Request,
):
    payload, filename = export_zone_bundle(request.app.state.manager, zone_id, body)
    return Response(
        content=payload,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
