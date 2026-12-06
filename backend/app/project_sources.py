"""Read-only project source ingestion (GitHub HTTPS + local NTFS directory) with bounded heuristic selection."""
import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import stat
from typing import Callable, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request as UrlRequest, build_opener

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .course import ContentId, validate_https_url
from .workspaces import file_errors, identity, local_directory, metadata, pinned_root

router = APIRouter(prefix="/api/projects")

ALLOWED_GITHUB_HOSTS = {"api.github.com", "raw.githubusercontent.com"}
REQUEST_TIMEOUT = 15
MAX_FILE_BYTES = 32 * 1024
MAX_FILES = 12
MAX_TOTAL_BYTES = 64 * 1024
MAX_TREE_BYTES = 4 * 1024
MAX_API_JSON_BYTES = 2 * 1024 * 1024
MAX_LOCAL_SCAN_ENTRIES = 2000

SKIP_DIRS = {
    "node_modules", ".git", "dist", "build", ".next", ".nuxt", "target",
    ".venv", "venv", "env", "__pycache__", ".mypy_cache", ".pytest_cache",
    ".ruff_cache", ".idea", ".vscode", "coverage", ".turbo", ".cache", "vendor",
    "test-results", ".devlearn",
}
SKIP_FILES = {
    "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "poetry.lock",
    "uv.lock", "cargo.lock", "composer.lock", "gemfile.lock", "go.sum",
    "bun.lock", "bun.lockb", ".ds_store", "thumbs.db",
}
SENSITIVE_FILES = {
    ".env", ".npmrc", ".pypirc", ".netrc", ".htpasswd",
    "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
    "credentials.json", "secrets.json", "secrets.yaml", "secrets.yml",
    "service-account.json", "models.json",
}
ALLOWED_ENV_TEMPLATES = {
    ".env.example", ".env.sample", ".env.template", ".env.dist",
}
SENSITIVE_EXTS = {
    ".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx",
}
BINARY_EXTS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svg",
    ".pdf", ".zip", ".tar", ".gz", ".7z", ".rar", ".exe", ".dll", ".so",
    ".dylib", ".pyc", ".pyo", ".wasm", ".woff", ".woff2", ".ttf", ".eot",
    ".otf", ".mp4", ".mp3", ".wav", ".mov", ".avi", ".sqlite", ".db",
    ".bin", ".class", ".jar", ".map", ".min.js", ".min.css",
}
CONFIG_NAMES = {
    "package.json", "pyproject.toml", "cargo.toml", "go.mod",
    "agents.md", "claude.md", "makefile", "dockerfile", "tsconfig.json",
    "requirements.txt", "setup.py", "setup.cfg", "cmakelists.txt",
}
ENTRY_STEMS = {
    "main", "index", "app", "server", "cli", "router", "api", "routes", "mod", "lib",
}
GH_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,100}$")
GH_REF_RE = re.compile(r"^[A-Za-z0-9._/-]{1,120}$")


class SSRFRedirectError(ValueError):
    """Raised when an HTTP redirect targets a disallowed host or scheme."""


@dataclass(frozen=True)
class GitHubTarget:
    owner: str
    repo: str
    kind: Literal["repo", "tree", "blob"]
    ref: str | None
    subpath: str

    @property
    def display_ref(self) -> str:
        base = f"{self.owner}/{self.repo}"
        if self.subpath:
            return f"{base}/{self.subpath}"
        return base


class DigestFileInfo(BaseModel):
    path: str
    bytes: int
    reason: str


class ProjectDigestView(BaseModel):
    scope: str
    sourceType: Literal["github", "local"]
    sourceRef: str
    fetchedAt: str
    totalBytes: int
    tree: str
    files: list[DigestFileInfo]


class ProjectDigestSync(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: Literal["github", "local"]
    target: str = Field(min_length=1, max_length=512)
    excludePaths: list[str] = Field(default_factory=list, max_length=64)


class ProjectDigestRemoved(BaseModel):
    removed: Literal[True] = True


def _normalize_rel_path(value: str) -> str:
    cleaned = value.replace("\\", "/").strip().strip("/")
    parts = [part for part in cleaned.split("/") if part]
    if not parts or any(part in {".", ".."} for part in parts):
        return ""
    return "/".join(parts)


def parse_github_target(url: str) -> GitHubTarget:
    try:
        validate_https_url(url, "请输入合法的 GitHub HTTPS 链接")
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    parsed = urlsplit(url)
    if (parsed.hostname or "").lower() != "github.com":
        raise HTTPException(422, "仅支持 https://github.com/ 公开项目链接")
    if parsed.query:
        raise HTTPException(422, "GitHub 链接暂不支持查询参数")
    parts = [part for part in parsed.path.split("/") if part]
    if len(parts) < 2:
        raise HTTPException(422, "请提供完整的 GitHub 仓库链接，例如 https://github.com/owner/repo")
    owner = parts[0]
    repo = parts[1][:-4] if parts[1].endswith(".git") and len(parts[1]) > 4 else parts[1]
    if not GH_NAME_RE.fullmatch(owner) or not GH_NAME_RE.fullmatch(repo) or owner in {".", ".."} or repo in {".", ".."}:
        raise HTTPException(422, "GitHub 仓库所有者或名称格式无效")
    if len(parts) == 2:
        return GitHubTarget(owner=owner, repo=repo, kind="repo", ref=None, subpath="")
    mode = parts[2]
    if mode not in {"tree", "blob"} or len(parts) < 4:
        raise HTTPException(422, "仅支持 GitHub 仓库根链接、/tree/<分支>/<子目录> 或 /blob/<分支>/<文件>")
    ref = parts[3]
    if not GH_REF_RE.fullmatch(ref) or ".." in ref or ref.startswith("/") or ref.endswith("/"):
        raise HTTPException(422, "GitHub 分支或引用名称无效")
    subparts = parts[4:]
    if mode == "blob" and not subparts:
        raise HTTPException(422, "GitHub 文件链接缺少文件路径")
    if any(part in {".", ".."} or any(ord(c) < 32 for c in part) for part in subparts):
        raise HTTPException(422, "GitHub 子路径包含不支持的片段")
    return GitHubTarget(owner=owner, repo=repo, kind=mode, ref=ref, subpath="/".join(subparts))


def _check_allowed_github_url(url: str) -> None:
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower()
    if (
        parsed.scheme != "https"
        or host not in ALLOWED_GITHUB_HOSTS
        or parsed.username is not None
        or parsed.password is not None
        or "\\" in url
        or any(ch.isspace() or ord(ch) < 32 for ch in url)
    ):
        raise SSRFRedirectError("仅允许访问受信任的 GitHub API 与 Raw 域名")


class _SafeGitHubRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check_allowed_github_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_github_bytes(url: str, *, accept: str = "application/vnd.github+json", max_bytes: int = MAX_API_JSON_BYTES) -> bytes:
    try:
        _check_allowed_github_url(url)
    except SSRFRedirectError as exc:
        raise HTTPException(422, str(exc)) from exc
    headers = {
        "User-Agent": "DevLearn/1.0 (+https://github.com/byless91/DevLearn)",
        "Accept": accept,
    }
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = UrlRequest(url, headers=headers)
    opener = build_opener(_SafeGitHubRedirectHandler())
    try:
        with opener.open(req, timeout=REQUEST_TIMEOUT) as response:
            final_url = response.geturl()
            _check_allowed_github_url(final_url)
            raw = response.read(max_bytes + 1)
    except SSRFRedirectError as exc:
        raise HTTPException(422, str(exc)) from exc
    except HTTPError as exc:
        if exc.code in (403, 429):
            raise HTTPException(429, "GitHub 访问频率受限，请稍后重试、配置服务端 GITHUB_TOKEN，或改用本机只读目录") from exc
        if exc.code == 404:
            raise HTTPException(404, "GitHub 仓库、分支或路径不存在（私有仓库请改用本机只读目录）") from exc
        raise HTTPException(502, f"GitHub 接口返回异常（HTTP {exc.code}），请稍后重试或改用本机只读目录") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise HTTPException(502, "无法连接 GitHub（可能超时或网络不可达），请重试或改用本机只读目录") from exc
    if len(raw) > max_bytes:
        raise HTTPException(422, "远程响应超出安全读取上限")
    return raw


# Injectable fetch hook for offline unit tests.
github_fetch = fetch_github_bytes


def is_sensitive_project_path(rel_path: str) -> bool:
    posix = PurePosixPath(rel_path)
    parts = [part.lower() for part in posix.parts]
    if not parts:
        return True
    name = parts[-1]
    if name in SENSITIVE_FILES:
        return True
    if name.startswith(".env.") and name not in ALLOWED_ENV_TEMPLATES:
        return True
    if any(name.endswith(ext) for ext in SENSITIVE_EXTS):
        return True
    return False


def is_skipped_project_path(rel_path: str) -> bool:
    posix = PurePosixPath(rel_path)
    parts = [part.lower() for part in posix.parts]
    if not parts:
        return True
    if any(part in SKIP_DIRS for part in parts[:-1]):
        return True
    name = parts[-1]
    if name in SKIP_FILES:
        return True
    if is_sensitive_project_path(rel_path):
        return True
    if any(name.endswith(ext) for ext in BINARY_EXTS):
        return True
    return False


_is_skipped_path = is_skipped_project_path


def build_project_index_context(digest_view: ProjectDigestView, payload: dict) -> dict:
    return {
        "sourceType": payload["sourceType"],
        "sourceRef": payload["sourceRef"],
        "tree": payload.get("tree", ""),
        "indexOnly": True,
        "files": [
            {
                "path": item.path,
                "reason": item.reason,
                "bytes": item.bytes,
                "content": "",
            }
            for item in digest_view.files
        ],
    }


def _rank_path(rel_path: str) -> tuple[int, int, str, str]:
    posix = PurePosixPath(rel_path)
    depth = len(posix.parts) - 1
    name_lower = posix.name.lower()
    stem_lower = posix.stem.lower()
    if depth == 0 and name_lower.startswith("readme"):
        return (0, depth, rel_path, "项目说明")
    if depth <= 1 and (name_lower in CONFIG_NAMES or name_lower.startswith("vite.config.")):
        return (1, depth, rel_path, "项目配置")
    if stem_lower in ENTRY_STEMS:
        return (2, depth, rel_path, "核心入口")
    return (3, depth, rel_path, "核心源码")


def build_tree(paths: list[str], *, max_bytes: int = MAX_TREE_BYTES) -> str:
    sorted_paths = sorted(set(paths), key=lambda p: (p.count("/"), p))
    lines: list[str] = []
    used = 0
    truncated = 0
    for index, rel in enumerate(sorted_paths):
        line = rel + "\n"
        size = len(line.encode("utf-8"))
        if used + size > max_bytes - 48:
            truncated = len(sorted_paths) - index
            break
        lines.append(rel)
        used += size
    if truncated:
        lines.append(f"...（其余 {truncated} 个文件已省略）")
    return "\n".join(lines)


def _decode_source_text(raw: bytes) -> str | None:
    if not raw or len(raw) > MAX_FILE_BYTES or b"\0" in raw:
        return None
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None
    normalized = text.replace("\r\n", "\n")
    if not normalized.strip():
        return None
    return normalized


def select_project_files(
    entries: list[tuple[str, int | None]],
    read_bytes: Callable[[str], bytes | None],
    *,
    exclude_paths: list[str] | None = None,
) -> tuple[str, list[dict]]:
    excluded = {_normalize_rel_path(item) for item in (exclude_paths or []) if _normalize_rel_path(item)}
    candidates: list[tuple[str, int | None]] = []
    tree_paths: list[str] = []
    seen: set[str] = set()
    for raw_path, size in entries:
        rel = _normalize_rel_path(raw_path)
        if not rel or rel in seen or rel in excluded or _is_skipped_path(rel):
            continue
        seen.add(rel)
        tree_paths.append(rel)
        if size is not None and (size <= 0 or size > MAX_FILE_BYTES):
            continue
        candidates.append((rel, size))

    ranked = sorted(candidates, key=lambda item: _rank_path(item[0])[:3])
    selected: list[dict] = []
    total_bytes = 0
    for rel, _ in ranked:
        if len(selected) >= MAX_FILES:
            break
        raw = read_bytes(rel)
        if raw is None:
            continue
        text = _decode_source_text(raw)
        if text is None:
            continue
        text_bytes = len(text.encode("utf-8"))
        if text_bytes > MAX_FILE_BYTES:
            continue
        if total_bytes + text_bytes > MAX_TOTAL_BYTES:
            continue
        _, _, _, reason = _rank_path(rel)
        selected.append({"path": rel, "bytes": text_bytes, "reason": reason, "content": text})
        total_bytes += text_bytes

    if not selected:
        raise HTTPException(422, "未找到可读取的文本源码文件（可能均超过 32 KiB、为二进制文件或已被排除）")
    return build_tree(tree_paths), selected


def sync_github_project(target_url: str, exclude_paths: list[str]) -> tuple[str, str, list[dict]]:
    parsed = parse_github_target(target_url)
    ref = parsed.ref
    if parsed.kind == "blob":
        assert ref is not None
        raw_url = (
            f"https://raw.githubusercontent.com/{quote(parsed.owner)}/{quote(parsed.repo)}/"
            f"{quote(ref, safe='/')}/{quote(parsed.subpath, safe='/')}"
        )
        raw = github_fetch(raw_url, accept="text/plain", max_bytes=MAX_FILE_BYTES + 1)
        rel = _normalize_rel_path(parsed.subpath)
        tree, files = select_project_files([(rel, len(raw))], lambda _p: raw, exclude_paths=exclude_paths)
        return parsed.display_ref, tree, files

    if ref is None:
        meta_url = f"https://api.github.com/repos/{quote(parsed.owner)}/{quote(parsed.repo)}"
        meta = json.loads(github_fetch(meta_url, accept="application/vnd.github+json", max_bytes=MAX_API_JSON_BYTES).decode("utf-8"))
        ref = str(meta.get("default_branch") or "main")

    tree_url = f"https://api.github.com/repos/{quote(parsed.owner)}/{quote(parsed.repo)}/git/trees/{quote(ref, safe='/')}?recursive=1"
    tree_data = json.loads(github_fetch(tree_url, accept="application/vnd.github+json", max_bytes=MAX_API_JSON_BYTES).decode("utf-8"))
    raw_items = tree_data.get("tree")
    if not isinstance(raw_items, list):
        raise HTTPException(502, "GitHub 目录树响应格式异常")

    prefix = f"{parsed.subpath}/" if parsed.subpath else ""
    entries: list[tuple[str, int | None]] = []
    full_map: dict[str, str] = {}
    for item in raw_items:
        if not isinstance(item, dict) or item.get("type") != "blob":
            continue
        full_path = _normalize_rel_path(str(item.get("path") or ""))
        if not full_path:
            continue
        if prefix:
            if not full_path.startswith(prefix):
                continue
            rel = full_path[len(prefix):]
        else:
            rel = full_path
        if not rel:
            continue
        size = item.get("size")
        entries.append((rel, int(size) if isinstance(size, int) else None))
        full_map[rel] = full_path

    if not entries:
        raise HTTPException(404, "GitHub 目标路径下未找到文件，请检查分支或子目录路径")

    def read_remote(rel: str) -> bytes | None:
        full_path = full_map.get(rel, rel)
        raw_url = (
            f"https://raw.githubusercontent.com/{quote(parsed.owner)}/{quote(parsed.repo)}/"
            f"{quote(ref, safe='/')}/{quote(full_path, safe='/')}"
        )
        try:
            return github_fetch(raw_url, accept="text/plain", max_bytes=MAX_FILE_BYTES + 1)
        except HTTPException as exc:
            if exc.status_code == 422:
                return None
            raise

    tree, files = select_project_files(entries, read_remote, exclude_paths=exclude_paths)
    return parsed.display_ref, tree, files


def sync_local_project(root_str: str, exclude_paths: list[str]) -> tuple[str, str, list[dict]]:
    with file_errors():
        root = local_directory(root_str)
        root_id = identity(metadata(root, directory=True))
        with pinned_root(root, root_id):
            entries: list[tuple[str, int | None]] = []
            queue: list[Path] = [root]
            scanned = 0
            while queue and scanned < MAX_LOCAL_SCAN_ENTRIES:
                current = queue.pop(0)
                try:
                    children = sorted(current.iterdir(), key=lambda p: p.name.lower())
                except OSError:
                    continue
                for child in children:
                    if scanned >= MAX_LOCAL_SCAN_ENTRIES:
                        break
                    scanned += 1
                    try:
                        info = child.lstat()
                    except OSError:
                        continue
                    rel = child.relative_to(root).as_posix()
                    name_lower = child.name.lower()
                    if stat.S_ISDIR(info.st_mode):
                        if name_lower in SKIP_DIRS:
                            continue
                        try:
                            metadata(child, directory=True)
                        except HTTPException:
                            continue
                        queue.append(child)
                    else:
                        try:
                            file_meta = metadata(child, directory=False)
                        except HTTPException:
                            continue
                        entries.append((rel, file_meta.st_size))

            def read_local(rel: str) -> bytes | None:
                target = root / Path(rel)
                try:
                    initial = metadata(target, directory=False)
                    with target.open("rb") as stream:
                        opened = os.fstat(stream.fileno())
                        if identity(initial) != identity(opened) or opened.st_nlink != 1:
                            return None
                        raw = stream.read(MAX_FILE_BYTES + 1)
                        final = metadata(target, directory=False)
                        if (
                            identity(initial) != identity(final)
                            or final.st_size != opened.st_size
                            or final.st_mtime_ns != opened.st_mtime_ns
                        ):
                            return None
                    return raw
                except (OSError, HTTPException):
                    return None

            tree, files = select_project_files(entries, read_local, exclude_paths=exclude_paths)
            return str(root), tree, files


def load_project_digest(db, scope: str) -> tuple[ProjectDigestView, dict] | None:
    row = db.execute(
        "SELECT source_type, source_ref, fetched_at, manifest, payload FROM project_digests WHERE scope=?",
        (scope,),
    ).fetchone()
    if row is None:
        return None
    source_type, source_ref, fetched_at, raw_manifest, raw_payload = row
    manifest = json.loads(raw_manifest)
    payload = json.loads(raw_payload)
    view = ProjectDigestView(
        scope=scope,
        sourceType=source_type,
        sourceRef=source_ref,
        fetchedAt=fetched_at,
        totalBytes=manifest["totalBytes"],
        tree=manifest["tree"],
        files=[DigestFileInfo.model_validate(item) for item in manifest["files"]],
    )
    return view, payload


def save_project_digest(
    db,
    scope: str,
    source_type: Literal["github", "local"],
    source_ref: str,
    tree: str,
    files: list[dict],
) -> ProjectDigestView:
    fetched_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    total_bytes = sum(item["bytes"] for item in files)
    manifest = {
        "totalBytes": total_bytes,
        "tree": tree,
        "files": [{"path": item["path"], "bytes": item["bytes"], "reason": item["reason"]} for item in files],
    }
    payload = {
        "sourceType": source_type,
        "sourceRef": source_ref,
        "tree": tree,
        "files": [{"path": item["path"], "reason": item["reason"], "content": item["content"]} for item in files],
    }
    try:
        with db:
            db.execute(
                """INSERT INTO project_digests VALUES(?,?,?,?,?,?)
                ON CONFLICT(scope) DO UPDATE SET
                    source_type=excluded.source_type,
                    source_ref=excluded.source_ref,
                    fetched_at=excluded.fetched_at,
                    manifest=excluded.manifest,
                    payload=excluded.payload""",
                (
                    scope,
                    source_type,
                    source_ref,
                    fetched_at,
                    json.dumps(manifest, ensure_ascii=False),
                    json.dumps(payload, ensure_ascii=False),
                ),
            )
    except sqlite3.Error as exc:
        raise HTTPException(503, "保存项目摘要失败，请重试") from exc
    return ProjectDigestView(
        scope=scope,
        sourceType=source_type,
        sourceRef=source_ref,
        fetchedAt=fetched_at,
        totalBytes=total_bytes,
        tree=tree,
        files=[DigestFileInfo.model_validate(item) for item in manifest["files"]],
    )


@router.get("/{project}/digest", response_model=ProjectDigestView | None)
async def get_project_digest(project: ContentId, request: Request):
    manager = request.app.state.manager
    manager.packs.course(project)
    loaded = load_project_digest(manager.history.db, project)
    return loaded[0] if loaded else None


@router.post("/{project}/digest/sync", response_model=ProjectDigestView)
async def sync_project_digest(project: ContentId, body: ProjectDigestSync, request: Request):
    manager = request.app.state.manager
    manager.packs.course(project)
    if body.kind == "github":
        source_ref, tree, files = await asyncio.to_thread(sync_github_project, body.target, body.excludePaths)
    else:
        source_ref, tree, files = await asyncio.to_thread(sync_local_project, body.target, body.excludePaths)
    return save_project_digest(manager.history.db, project, body.kind, source_ref, tree, files)


@router.delete("/{project}/digest", response_model=ProjectDigestRemoved)
async def delete_project_digest(project: ContentId, request: Request):
    manager = request.app.state.manager
    manager.packs.course(project)
    try:
        with manager.history.db:
            manager.history.db.execute("DELETE FROM project_digests WHERE scope=?", (project,))
    except sqlite3.Error as exc:
        raise HTTPException(503, "清除项目摘要失败，请重试") from exc
    return ProjectDigestRemoved()
