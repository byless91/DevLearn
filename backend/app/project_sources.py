"""Read-only project and reference document ingestion (GitHub HTTPS, local NTFS directory, static HTTPS doc) with bounded selection."""
import asyncio
import ipaddress
import json
import os
import re
import secrets
import socket
import sqlite3
import stat
from dataclasses import dataclass
from datetime import datetime, timezone
from html.parser import HTMLParser
from http.client import HTTPConnection, HTTPSConnection
from pathlib import Path, PurePosixPath
from threading import Event
from typing import Callable, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import (
    HTTPHandler,
    HTTPRedirectHandler,
    HTTPSHandler,
    ProxyHandler,
    build_opener,
)
from urllib.request import Request as UrlRequest

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .course import ContentId, validate_https_url
from .workspaces import file_errors, identity, local_directory, metadata, pinned_root

router = APIRouter(prefix="/api/projects")

ALLOWED_GITHUB_HOSTS = {"api.github.com", "raw.githubusercontent.com"}
ALLOWED_DOC_CONTENT_TYPES = {"text/html", "text/plain", "text/markdown", "application/xhtml+xml"}
REQUEST_TIMEOUT = 15
PREVIEW_TTL = 120
MAX_FILE_BYTES = 32 * 1024
MAX_FILES = 12
MAX_TOTAL_BYTES = 64 * 1024
MAX_TREE_BYTES = 4 * 1024
MAX_API_JSON_BYTES = 2 * 1024 * 1024
MAX_DOC_HTML_BYTES = 512 * 1024
MAX_DOC_REDIRECTS = 3
MIN_DOC_TEXT_CHARS = 80
MAX_LOCAL_SCAN_ENTRIES = 2000
DOC_TRUNCATION_NOTE = "\n\n…（文档较长，已截取前 32 KiB 核心正文）"
DOC_EMPTY_ERROR = "未能从该网页提取有效正文（可能依赖前端脚本渲染或存在访问限制），建议在浏览器打开后复制关键段落向导师提问。"
DigestSourceType = Literal["github", "local", "doc"]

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
    sourceType: DigestSourceType
    sourceRef: str
    target: str | None = None
    fetchedAt: str
    totalBytes: int
    tree: str
    files: list[DigestFileInfo]


class ReadKey(BaseModel):
    model_config = ConfigDict(extra="forbid")
    readId: str = Field(pattern=r"^[a-f0-9-]{36}$")


class ApplyRead(ReadKey):
    token: str
    selectedPaths: list[str] | None = Field(default=None, max_length=MAX_FILES)


class ClearDigest(BaseModel):
    expected: str


class ProjectDigestSync(ReadKey):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: DigestSourceType
    target: str = Field(min_length=1, max_length=512)
    expected: str | None
    excludePaths: list[str] = Field(default_factory=list, max_length=64)


class DigestPreview(BaseModel):
    token: str
    tree: str
    totalBytes: int
    files: list[DigestFileInfo]


@dataclass
class PendingRead:
    scope: str
    version: str
    owner: str
    stop: Event
    request: ProjectDigestSync
    timer: asyncio.TimerHandle | None = None
    token: str = ""
    result: tuple[str, str, list[dict]] | None = None

    def check(self):
        if self.stop.is_set():
            raise HTTPException(409, "已取消读取")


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


def is_public_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    effective = ip.ipv4_mapped if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None else ip
    return bool(
        effective.is_global
        and not effective.is_private
        and not effective.is_loopback
        and not effective.is_link_local
        and not effective.is_multicast
        and not effective.is_reserved
        and not effective.is_unspecified
    )


def resolve_host_ips(host: str) -> list[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    seen: set[str] = set()
    ips: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    for _family, _socktype, _proto, _canonname, sockaddr in infos:
        raw_ip = str(sockaddr[0]).split("%", 1)[0]
        if raw_ip in seen:
            continue
        seen.add(raw_ip)
        ips.append(ipaddress.ip_address(raw_ip))
    return ips


# Injectable DNS resolution hook for deterministic offline unit tests.
doc_resolve_ips = resolve_host_ips


def _doc_destination(url: str) -> tuple[str, list[str]]:
    try:
        validate_https_url(url, "请输入合法的公开 HTTPS 参考文档链接")
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    parsed = urlsplit(url)
    try:
        port = parsed.port
    except ValueError as exc:
        raise HTTPException(422, "参考文档链接端口格式无效") from exc
    if port is not None and port != 443:
        raise HTTPException(422, "参考文档链接仅支持标准 HTTPS 443 端口")
    host = (parsed.hostname or "").lower().rstrip(".")
    if (
        not host
        or host == "localhost"
        or host.endswith(".localhost")
        or host.endswith(".local")
        or host.endswith(".internal")
        or "." not in host
    ):
        raise HTTPException(422, "出于安全限制，仅允许读取公开域名上的 HTTPS 参考文档")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise HTTPException(422, "出于安全限制，不支持直接读取 IP 地址链接")
    try:
        resolved = doc_resolve_ips(host)
    except (OSError, ValueError) as exc:
        raise HTTPException(422, "无法解析该文档域名，请检查链接是否正确") from exc
    if not resolved or any(not is_public_ip(ip) for ip in resolved):
        raise HTTPException(422, "出于安全限制，仅允许读取解析为公网地址的公开 HTTPS 文档")
    return url.split("#", 1)[0], [str(ip) for ip in resolved]


def parse_doc_target(url: str) -> str:
    return _doc_destination(url)[0]


class PinnedHTTPHandler(HTTPHandler, HTTPSHandler):
    """Connect directly to validated addresses while keeping the original Host and TLS name."""

    def __init__(self, resolve: Callable[[str], list[str]]):
        super().__init__()
        self.resolve = resolve

    def _open_pinned(self, request, connection):
        addresses = self.resolve(request.full_url)

        def connect(destination, timeout, source_address):
            failure = OSError("No validated destination")
            for address in addresses:
                try:
                    return socket.create_connection((address, destination[1]), timeout, source_address)
                except OSError as exc:
                    failure = exc
            raise failure

        def factory(host, **options):
            client = connection(host, **options)
            client._create_connection = connect
            return client

        return self.do_open(factory, request)

    def http_open(self, request):
        return self._open_pinned(request, HTTPConnection)

    def https_open(self, request):
        return self._open_pinned(request, HTTPSConnection)


class _SafeDocRedirectHandler(HTTPRedirectHandler):
    def __init__(self, max_redirects: int = MAX_DOC_REDIRECTS, *, destinations: dict[str, list[str]] | None = None):
        super().__init__()
        self._max_redirects = max_redirects
        self._redirects = 0
        self.destinations = destinations if destinations is not None else {}

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if self._redirects >= self._max_redirects:
            raise SSRFRedirectError(f"参考文档重定向次数过多（上限 {self._max_redirects} 次）")
        self._redirects += 1
        try:
            _, addresses = _doc_destination(newurl)
        except HTTPException as exc:
            raise SSRFRedirectError(str(exc.detail)) from exc
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is not None:
            self.destinations[redirected.full_url] = addresses
        return redirected


def fetch_doc_bytes(url: str, *, max_bytes: int = MAX_DOC_HTML_BYTES) -> tuple[bytes, str, str]:
    clean_url, addresses = _doc_destination(url)
    headers = {
        "User-Agent": "DevLearn/1.0 (+https://github.com/byless91/DevLearn)",
        "Accept": "text/html, text/markdown, text/plain;q=0.9, application/xhtml+xml;q=0.8",
    }
    req = UrlRequest(clean_url, headers=headers)
    destinations = {req.full_url: addresses}

    def pinned_destination(target: str) -> list[str]:
        return destinations.pop(target) if target in destinations else _doc_destination(target)[1]

    opener = build_opener(ProxyHandler({}), PinnedHTTPHandler(pinned_destination),
                          _SafeDocRedirectHandler(destinations=destinations))
    try:
        with opener.open(req, timeout=REQUEST_TIMEOUT) as response:
            final_url = response.geturl()
            raw_ct = response.headers.get("Content-Type", "")
            media_type = raw_ct.split(";", 1)[0].strip().lower()
            if media_type not in ALLOWED_DOC_CONTENT_TYPES:
                raise HTTPException(
                    422,
                    f"该链接返回不支持的内容类型（{media_type or '未知'}），仅支持静态网页 HTML、Markdown 或纯文本文档",
                )
            raw = response.read(max_bytes + 1)
    except HTTPException:
        raise
    except SSRFRedirectError as exc:
        raise HTTPException(422, str(exc)) from exc
    except HTTPError as exc:
        if exc.code == 404:
            raise HTTPException(404, "参考文档页面不存在（HTTP 404），请核对链接") from exc
        if exc.code in (401, 403):
            raise HTTPException(
                422,
                f"该参考文档存在访问限制（HTTP {exc.code}），建议在浏览器打开后复制关键段落向导师提问",
            ) from exc
        if exc.code == 429:
            raise HTTPException(429, "目标文档站点访问频率受限（HTTP 429），请稍后重试") from exc
        raise HTTPException(502, f"目标文档站点返回异常（HTTP {exc.code}），请稍后重试") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise HTTPException(
            502,
            "无法连接该参考文档（可能超时或网络不可达），请重试或在浏览器打开后复制关键段落提问",
        ) from exc
    if len(raw) > max_bytes:
        raise HTTPException(422, "参考文档体积超过安全读取上限（512 KiB），建议复制关键段落向导师提问")
    return raw, media_type, final_url


# Injectable fetch hook for offline unit tests.
doc_fetch = fetch_doc_bytes


_DOC_SKIP_TAGS = {"script", "style", "noscript", "svg", "nav", "header", "footer", "aside", "form", "iframe"}
_DOC_VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
_DOC_HEADING_LEVELS = {"h1": "#", "h2": "##", "h3": "###", "h4": "####"}


class _DocHTMLParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self._skip_stack: list[str] = []
        self._main_stack: list[str] = []
        self._body_depth = 0
        self._pre_depth = 0
        self._in_title = False
        self.title_parts: list[str] = []
        self.main_parts: list[str] = []
        self.body_parts: list[str] = []
        self.all_parts: list[str] = []

    def _emit(self, text: str) -> None:
        if not text:
            return
        self.all_parts.append(text)
        if self._body_depth > 0:
            self.body_parts.append(text)
        if self._main_stack:
            self.main_parts.append(text)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        if lower == "title":
            self._in_title = True
            return
        if lower == "body":
            self._body_depth += 1
        if self._skip_stack:
            if lower in _DOC_SKIP_TAGS and lower not in _DOC_VOID_TAGS:
                self._skip_stack.append(lower)
            return
        if lower in _DOC_SKIP_TAGS:
            if lower not in _DOC_VOID_TAGS:
                self._skip_stack.append(lower)
            return
        attr_map = {k.lower(): (v or "").strip().lower() for k, v in attrs}
        if lower in {"main", "article"} or attr_map.get("role") == "main":
            self._main_stack.append(lower)
        if lower in _DOC_HEADING_LEVELS:
            self._emit(f"\n\n{_DOC_HEADING_LEVELS[lower]} ")
        elif lower == "pre":
            self._pre_depth += 1
            self._emit("\n\n```\n")
        elif lower == "code" and self._pre_depth == 0:
            self._emit("`")
        elif lower == "li":
            self._emit("\n- ")
        elif lower == "blockquote":
            self._emit("\n\n> ")
        elif lower == "p":
            self._emit("\n\n")
        elif lower in {"div", "section", "tr", "dt", "dd"}:
            self._emit("\n")
        elif lower == "br":
            self._emit("\n")
        elif lower == "hr":
            self._emit("\n\n---\n\n")

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower == "title":
            self._in_title = False
            return
        if self._skip_stack:
            if lower in self._skip_stack:
                while self._skip_stack:
                    popped = self._skip_stack.pop()
                    if popped == lower:
                        break
            return
        if lower in _DOC_HEADING_LEVELS or lower in {"p", "blockquote"}:
            self._emit("\n\n")
        elif lower == "pre":
            if self._pre_depth > 0:
                self._pre_depth -= 1
                self._emit("\n```\n\n")
        elif lower == "code" and self._pre_depth == 0:
            self._emit("`")
        elif lower in {"li", "tr", "dt", "dd"}:
            self._emit("\n")
        if self._main_stack and self._main_stack[-1] == lower:
            self._main_stack.pop()
        if lower == "body" and self._body_depth > 0:
            self._body_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title_parts.append(data)
            return
        if self._skip_stack or not data:
            return
        if self._pre_depth > 0:
            self._emit(data)
        else:
            collapsed = re.sub(r"[ \t\r\n]+", " ", data)
            if collapsed:
                self._emit(collapsed)


def _clean_extracted_markdown(text: str) -> str:
    lines: list[str] = []
    in_fence = False
    for raw_line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        stripped = raw_line.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            lines.append(stripped)
            continue
        if in_fence:
            lines.append(raw_line.rstrip())
            continue
        cleaned = re.sub(r"[ \t]+", " ", raw_line).strip()
        lines.append(cleaned)
    joined = "\n".join(lines)
    joined = re.sub(r"\n{3,}", "\n\n", joined)
    return joined.strip()


def _truncate_doc_content(text: str, max_bytes: int = MAX_FILE_BYTES) -> str:
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    note_bytes = len(DOC_TRUNCATION_NOTE.encode("utf-8"))
    budget = max(64, max_bytes - note_bytes)
    prefix = encoded[:budget].decode("utf-8", errors="ignore")
    last_nl = prefix.rfind("\n")
    if last_nl >= int(len(prefix) * 0.7):
        prefix = prefix[:last_nl]
    return prefix.rstrip() + DOC_TRUNCATION_NOTE


def extract_doc_text(raw: bytes, media_type: str) -> tuple[str, str]:
    if not raw or b"\0" in raw:
        raise HTTPException(422, DOC_EMPTY_ERROR)
    try:
        decoded = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        decoded = raw.decode("utf-8", errors="replace")
    normalized = decoded.replace("\r\n", "\n").replace("\r", "\n")

    if media_type in {"text/plain", "text/markdown"}:
        title = ""
        for line in normalized.split("\n"):
            m = re.match(r"^#{1,3}\s+(.+)$", line.strip())
            if m:
                title = m.group(1).strip()
                break
        text = re.sub(r"\n{3,}", "\n\n", normalized).strip()
    else:
        parser = _DocHTMLParser()
        parser.feed(normalized)
        parser.close()
        title = re.sub(r"\s+", " ", "".join(parser.title_parts)).strip()
        main_text = _clean_extracted_markdown("".join(parser.main_parts))
        body_text = _clean_extracted_markdown("".join(parser.body_parts))
        all_text = _clean_extracted_markdown("".join(parser.all_parts))
        if len(re.sub(r"\s+", "", main_text)) >= MIN_DOC_TEXT_CHARS:
            text = main_text
        elif len(re.sub(r"\s+", "", body_text)) >= MIN_DOC_TEXT_CHARS:
            text = body_text
        else:
            text = max((main_text, body_text, all_text), key=lambda s: len(re.sub(r"\s+", "", s)))

    if len(re.sub(r"\s+", "", text)) < MIN_DOC_TEXT_CHARS:
        raise HTTPException(422, DOC_EMPTY_ERROR)
    return title, _truncate_doc_content(text, MAX_FILE_BYTES)


def _build_doc_metadata(final_url: str, title: str, media_type: str) -> tuple[str, str]:
    parsed = urlsplit(final_url)
    host = (parsed.hostname or "doc").lower()
    raw_segments = [seg for seg in parsed.path.split("/") if seg]
    clean_segments: list[str] = []
    for seg in raw_segments:
        safe = re.sub(r"[^A-Za-z0-9._-]+", "-", seg).strip("-.")
        if safe and safe not in {".", ".."}:
            clean_segments.append(safe)
    if not clean_segments:
        clean_segments = ["index"]
    last = clean_segments[-1]
    lower_last = last.lower()
    for html_ext in (".html", ".htm", ".xhtml"):
        if lower_last.endswith(html_ext) and len(last) > len(html_ext):
            last = last[:-len(html_ext)]
            lower_last = last.lower()
            break
    if not (lower_last.endswith(".md") or lower_last.endswith(".txt")):
        last = last + (".txt" if media_type == "text/plain" else ".md")
    clean_segments[-1] = last
    rel_path = _normalize_rel_path("/".join([host, *clean_segments]))
    if len(rel_path) > 120:
        rel_path = _normalize_rel_path(f"{host}/{last[:80]}")
    if not rel_path:
        rel_path = f"{host}/index.md"

    clean_title = re.sub(r"\s+", " ", title).strip()
    if len(clean_title) > 60:
        clean_title = clean_title[:59].rstrip() + "…"
    if clean_title:
        source_ref = f"{clean_title}（{host}）"
    else:
        path_part = parsed.path if parsed.path and parsed.path != "/" else ""
        source_ref = f"{host}{path_part}"
        if len(source_ref) > 90:
            source_ref = source_ref[:89].rstrip() + "…"
    return source_ref, rel_path


def sync_doc_source(target_url: str, exclude_paths: list[str], check: Callable[[], None]) -> tuple[str, str, list[dict]]:
    del exclude_paths
    check()
    clean_url = parse_doc_target(target_url)
    check()
    raw, raw_ct, final_url = doc_fetch(clean_url, max_bytes=MAX_DOC_HTML_BYTES)
    check()
    media_type = raw_ct.split(";", 1)[0].strip().lower()
    if media_type not in ALLOWED_DOC_CONTENT_TYPES:
        raise HTTPException(
            422,
            f"该链接返回不支持的内容类型（{media_type or '未知'}），仅支持静态网页 HTML、Markdown 或纯文本文档",
        )
    title, content = extract_doc_text(raw, media_type)
    source_ref, rel_path = _build_doc_metadata(final_url or clean_url, title, media_type)
    text_bytes = len(content.encode("utf-8"))
    files = [{"path": rel_path, "bytes": text_bytes, "reason": "参考文档", "content": content}]
    return source_ref, rel_path, files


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


def build_project_context(digest_view: ProjectDigestView, payload: dict, *, include_full: bool) -> dict:
    contents = {item["path"]: item["content"] for item in payload["files"]} if include_full else {}
    return {
        "sourceType": digest_view.sourceType,
        "sourceRef": "本机项目" if digest_view.sourceType == "local" else digest_view.sourceRef,
        "tree": build_tree([item.path for item in digest_view.files]),
        **({"indexOnly": True} if not include_full else {}),
        "files": [
            {
                "path": item.path,
                "reason": item.reason,
                "bytes": item.bytes,
                "content": contents.get(item.path, ""),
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


def sync_github_project(target_url: str, exclude_paths: list[str], check: Callable[[], None]) -> tuple[str, str, list[dict]]:
    check()
    parsed = parse_github_target(target_url)
    ref = parsed.ref
    if parsed.kind == "blob":
        assert ref is not None
        raw_url = (
            f"https://raw.githubusercontent.com/{quote(parsed.owner)}/{quote(parsed.repo)}/"
            f"{quote(ref, safe='/')}/{quote(parsed.subpath, safe='/')}"
        )
        check()
        raw = github_fetch(raw_url, accept="text/plain", max_bytes=MAX_FILE_BYTES + 1)
        rel = _normalize_rel_path(parsed.subpath)
        tree, files = select_project_files([(rel, len(raw))], lambda _p: raw, exclude_paths=exclude_paths)
        return parsed.display_ref, tree, files

    if ref is None:
        meta_url = f"https://api.github.com/repos/{quote(parsed.owner)}/{quote(parsed.repo)}"
        check()
        meta = json.loads(github_fetch(meta_url, accept="application/vnd.github+json", max_bytes=MAX_API_JSON_BYTES).decode("utf-8"))
        ref = str(meta.get("default_branch") or "main")

    tree_url = f"https://api.github.com/repos/{quote(parsed.owner)}/{quote(parsed.repo)}/git/trees/{quote(ref, safe='/')}?recursive=1"
    check()
    tree_data = json.loads(github_fetch(tree_url, accept="application/vnd.github+json", max_bytes=MAX_API_JSON_BYTES).decode("utf-8"))
    raw_items = tree_data.get("tree")
    if not isinstance(raw_items, list):
        raise HTTPException(502, "GitHub 目录树响应格式异常")

    prefix = f"{parsed.subpath}/" if parsed.subpath else ""
    entries: list[tuple[str, int | None]] = []
    full_map: dict[str, str] = {}
    for item in raw_items:
        check()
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
        check()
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


def sync_local_project(root_str: str, exclude_paths: list[str], check: Callable[[], None]) -> tuple[str, str, list[dict]]:
    with file_errors():
        check()
        root = local_directory(root_str)
        root_id = identity(metadata(root, directory=True))
        with pinned_root(root, root_id):
            entries: list[tuple[str, int | None]] = []
            queue: list[Path] = [root]
            scanned = 0
            while queue and scanned < MAX_LOCAL_SCAN_ENTRIES:
                check()
                current = queue.pop(0)
                try:
                    children = sorted(current.iterdir(), key=lambda p: p.name.lower())
                except OSError:
                    continue
                for child in children:
                    check()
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
                check()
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
        target=manifest.get("target"),
        fetchedAt=fetched_at,
        totalBytes=manifest["totalBytes"],
        tree=manifest["tree"],
        files=[DigestFileInfo.model_validate(item) for item in manifest["files"]],
    )
    return view, payload


def save_project_digest(
    db,
    scope: str,
    source_type: DigestSourceType,
    source_ref: str,
    tree: str,
    files: list[dict],
    target: str | None,
    expected: str | None,
) -> ProjectDigestView:
    fetched_at = datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
    total_bytes = sum(item["bytes"] for item in files)
    manifest = {
        "target": target,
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
            db.execute("BEGIN IMMEDIATE")
            check_revision(db, scope, expected)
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
        target=manifest.get("target"),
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


def check_revision(db, scope, expected):
    row = db.execute("SELECT fetched_at FROM project_digests WHERE scope=?", (scope,)).fetchone()
    if (row[0] if row else None) != expected:
        raise HTTPException(409, "项目缓存已变更，请刷新后重试")


def discard(reads, key, entry):
    if reads.get(key) is entry:
        entry.stop.set()
        del reads[key]
        if entry.timer:
            entry.timer.cancel()
        entry.result = None


async def preview(request: Request, scope: str, version: str, body: ProjectDigestSync):
    manager = request.app.state.manager
    reads = manager.digest_reads
    check_revision(manager.history.db, scope, body.expected)
    if body.readId in reads or len(reads) >= 4:
        raise HTTPException(409, "已有读取任务或未处理的预览，请先完成或放弃")
    entry = PendingRead(scope, version, request.cookies["devlearn"], Event(), body)
    reads[body.readId] = entry
    sync = {
        "github": sync_github_project,
        "local": sync_local_project,
        "doc": sync_doc_source,
    }[body.kind]
    try:
        task = asyncio.to_thread(sync, body.target, body.excludePaths, entry.check)
        result = await asyncio.wait_for(task, timeout=32)
        if await request.is_disconnected():
            raise HTTPException(409, "读取已中断")
        entry.check()
        _, tree, files = result
        token = secrets.token_urlsafe(24)
        view = DigestPreview(token=token, tree=tree, totalBytes=sum(f["bytes"] for f in files),
                             files=[DigestFileInfo.model_validate(f) for f in files])
        entry.result, entry.token = result, token
        entry.timer = asyncio.get_running_loop().call_later(PREVIEW_TTL, discard, reads, body.readId, entry)
        return view
    except TimeoutError as exc:
        raise HTTPException(504, "读取超时，请检查来源后重试") from exc
    finally:
        if not entry.result:
            discard(reads, body.readId, entry)


def pending(request: Request, scope: str, key: str):
    entry = request.app.state.manager.digest_reads.get(key)
    if not entry or entry.scope != scope or entry.owner != request.cookies["devlearn"]:
        raise HTTPException(409, "项目预览已失效，请重新读取")
    return entry


def cancel(request: Request, scope: str, body: ReadKey):
    entry = pending(request, scope, body.readId)
    discard(request.app.state.manager.digest_reads, body.readId, entry)
    return ProjectDigestRemoved()


def apply_read(request: Request, scope: str, version: str, body: ApplyRead):
    manager = request.app.state.manager
    entry = pending(request, scope, body.readId)
    if not entry.result or not secrets.compare_digest(entry.token.encode(), body.token.encode()):
        raise HTTPException(409, "请先预览当前项目")
    source, tree, files = entry.result
    selected_files = files
    partial_selection = False
    if body.selectedPaths is not None:
        normalized: list[str] = []
        seen: set[str] = set()
        for raw_path in body.selectedPaths:
            rel = _normalize_rel_path(raw_path)
            if not rel:
                raise HTTPException(422, "所选文件不在当前预览清单中")
            if rel not in seen:
                seen.add(rel)
                normalized.append(rel)
        if not normalized:
            raise HTTPException(422, "请至少保留 1 个文件")
        files_by_path = {item["path"]: item for item in files}
        if any(rel not in files_by_path for rel in normalized):
            raise HTTPException(422, "所选文件不在当前预览清单中")
        selected_set = set(normalized)
        selected_files = [item for item in files if item["path"] in selected_set]
        partial_selection = len(selected_files) < len(files)
    discard(manager.digest_reads, body.readId, entry)
    if entry.version != version:
        raise HTTPException(409, "课程或知识图谱已更新，请刷新后重试")
    spec = entry.request
    # Never reconstruct a branch or silently drop exclusions or deselected files on resync.
    target = None if (spec.excludePaths or partial_selection) else spec.target
    if partial_selection:
        tree = build_tree([item["path"] for item in selected_files])
    return save_project_digest(manager.history.db, scope, spec.kind, source, tree, selected_files, target, spec.expected)


def clear_digest(request: Request, scope: str, body: ClearDigest):
    db = request.app.state.manager.history.db
    try:
        with db:
            deleted = db.execute("DELETE FROM project_digests WHERE scope=? AND fetched_at=?", (scope, body.expected))
            if not deleted.rowcount:
                raise HTTPException(409, "项目缓存已变更，请刷新后重试")
    except sqlite3.Error as exc:
        raise HTTPException(503, "清除项目摘要失败，请重试") from exc
    return ProjectDigestRemoved()


@router.post("/{project}/digest/preview", response_model=DigestPreview)
async def preview_project(project: ContentId, body: ProjectDigestSync, request: Request):
    course = request.app.state.manager.packs.course(project)
    return await preview(request, project, course.manifest.version, body)


@router.post("/{project}/digest/cancel", response_model=ProjectDigestRemoved)
async def cancel_project(project: ContentId, body: ReadKey, request: Request):
    return cancel(request, project, body)


@router.post("/{project}/digest/apply", response_model=ProjectDigestView)
async def apply_project(project: ContentId, body: ApplyRead, request: Request):
    course = request.app.state.manager.packs.course(project)
    return apply_read(request, project, course.manifest.version, body)


@router.delete("/{project}/digest", response_model=ProjectDigestRemoved)
async def delete_project_digest(project: ContentId, request: Request, body: ClearDigest):
    request.app.state.manager.packs.course(project)
    return clear_digest(request, project, body)
