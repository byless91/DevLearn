"""Portable DevLearn zone bundle (v1) summary and privacy-scrubbed ZIP export."""
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import sqlite3
from typing import Literal
from unicodedata import category, normalize
import zipfile

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .course import (
    BUILTIN_PROJECTS,
    ContentId,
    Course,
    CourseResource,
    Manifest,
    validate_https_url,
)
from .knowledge import (
    CustomZoneDocument,
    FlexibleEdge,
    FlexibleNode,
    FlexibleSource,
    resolve_knowledge_pack,
)
from .knowledge_notes import load_default_node_doc
from .packs import resource_name

router = APIRouter(prefix="/api/zones")

BUNDLE_SCHEMA_VERSION = 1
MAX_BUNDLE_COURSES = 8
MAX_BUNDLE_ENTRIES = 160
MAX_BUNDLE_UNCOMPRESSED_BYTES = 4 * 1024 * 1024
MAX_BUNDLE_FILE_BYTES = 65_536
MAX_NODE_DOC_BYTES = 32_768

PRIVACY_NOTICE = (
    "导出包仅包含专区图谱、所选微课与已发布课程，"
    "自动剥离本机路径、API Key、学习进度、个人标签与对话记录。"
)


def _has_control_chars(value: str) -> bool:
    return any(category(ch) in {"Cc", "Cs"} for ch in value)


class BundleCourseMeta(BaseModel):
    id: ContentId
    title: str
    version: str
    lessonCount: int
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
    homepage: str | None = None
    repository: str | None = None
    tags: list[str] = Field(default_factory=list)
    exportedAt: str
    courses: list[BundleCourseMeta] = Field(default_factory=list)
    filesSha256: dict[str, str] = Field(default_factory=dict)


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
    includeNodeNotes: bool = True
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


def _load_override_notes(db, zone_id: str) -> dict[str, tuple[str, list[CourseResource]]]:
    overrides: dict[str, tuple[str, list[CourseResource]]] = {}
    for node_id, raw_md, raw_res in db.execute(
        "SELECT node_id, markdown, resources FROM knowledge_notes WHERE pack_id=?",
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
    overrides = _load_override_notes(manager.history.db, zone_id)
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
        overrides = _load_override_notes(manager.history.db, zone_id)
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
