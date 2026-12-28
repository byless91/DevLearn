"""Author a DevLearn zone ZIP without starting the application."""
import argparse
import hashlib
import io
import json
import os
import re
import stat
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi import HTTPException
from pydantic import ValidationError

from backend.app.zone_bundles import (
    MAX_BUNDLE_ENTRIES,
    MAX_BUNDLE_UNCOMPRESSED_BYTES,
    SLUG_RE,
    _decode_bundle_utf8,
    _extract_zip_bundle_files,
    _file_size_limit,
    _is_allowed_bundle_path,
    _validate_bundle_files,
    _validate_raw_path_segments,
)


def json_bytes(data):
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def sample_files():
    guide = (ROOT / "docs/CONTENT_AUTHORING.md").read_text(encoding="utf-8")
    material = dict(re.findall(r"^<!-- sample:([a-z-]+) -->\n~~~(?:markdown|text)\n(.*?)^~~~$", guide, re.M | re.S))
    zone = "http-workshop"
    title = "HTTP 请求入门"
    summary = "用一组虚构报文辨认请求与响应"
    version = "1.0.0"
    nodes = [
        ("request-line", "请求行", "标出请求的方法、目标和 HTTP 版本。", "request"),
        ("request-headers", "请求首部", "为请求补充目标主机或可接受的表示格式等信息。", "headers"),
        ("status-code", "响应状态码", "表示服务器对请求的处理结果。", "status"),
    ]
    sources = {
        key: {"title": label, "url": "https://www.rfc-editor.org/rfc/" + section,
              "version": "2022", "rights": "协议事实参考，讲解与样例为原创"}
        for key, label, section in [
            ("request", "RFC 9112 请求行", "rfc9112.html#section-3"),
            ("headers", "RFC 9112 字段", "rfc9112.html#section-5"),
            ("status", "RFC 9112 状态行", "rfc9112.html#section-4"),
            ("not-found", "RFC 9110 的 404", "rfc9110.html#section-15.5.5"),
        ]
    }
    graph = {
        "title": title, "summary": summary, "version": version, "sources": sources,
        "nodes": [{"id": key, "title": label, "type": "concept", "summary": detail,
                   "evidence": [source, "not-found"] if key == "status-code" else [source]}
                  for key, label, detail, source in nodes],
        "edges": [
            {"id": "request-line.related_to.request-headers", "source": "request-line", "target": "request-headers",
             "kind": "related_to", "reason": "对照请求行的路径和 Host 首部，能说明请求了哪台主机上的哪个目标。",
             "evidence": ["request", "headers"]},
            {"id": "request-line.related_to.status-code", "source": "request-line", "target": "status-code",
             "kind": "related_to", "reason": "结合原请求目标和响应结果决定先核对哪个路径。",
             "evidence": ["request", "status"]},
        ],
    }
    course = {
        "id": "read-http-request", "title": "如何读懂一次 HTTP 请求", "version": version,
        "source": "DevLearn 原创样章，协议事实参考 RFC 9112 与 RFC 9110",
        "rights": "MIT", "knowledgePack": zone, "knowledgeVersion": version,
        "starter": "starter/exchange.txt", "question": "从哪一行找请求目标？",
        "lessons": [
            {"id": "read-request", "title": "先找方法和目标", "objective": "从请求中指出方法、目标和主机。",
             "document": "lessons/read-request.md", "knowledgeIds": ["request-line", "request-headers"],
             "feedback": "找出请求行的前两项，再从 Host 字段读取主机。"},
            {"id": "read-status", "title": "用状态码决定下一步", "objective": "把 404 与原请求目标联系起来。",
             "document": "lessons/read-status.md", "knowledgeIds": ["status-code"],
             "feedback": "先对照 Host 和请求目标，再考虑还缺哪些证据。",
             "exercise": {"prompt": material["prompt"].strip(), "answer": material["answer"].strip()}},
        ],
    }
    prefix = "courses/read-http-request/"
    return {
        "bundle.json": json_bytes({"schemaVersion": 1, "bundleId": zone, "zoneId": zone,
                                   "title": title, "summary": summary, "version": version,
                                   "author": "DevLearn", "license": "MIT"}),
        "zone/graph.json": json_bytes(graph),
        "zone/nodes/request-line.md": material["request-line"].encode("utf-8"),
        prefix + "manifest.json": json_bytes(course),
        prefix + "starter/exchange.txt": material["exchange"].encode("utf-8"),
        prefix + "lessons/read-request.md": material["read-request"].encode("utf-8"),
        prefix + "lessons/read-status.md": material["read-status"].encode("utf-8"),
    }


def check_path(path, *, missing_leaf=False):
    path = Path(os.path.abspath(path))
    data_dirs = [Path.home() / ".devlearn"]
    if data_dir := os.environ.get("DEVLEARN_DATA_DIR"):
        data_dirs.append(Path(os.path.abspath(data_dir)))
    if any(path.is_relative_to(data_dir) for data_dir in data_dirs):
        raise ValueError("请选择独立创作目录，不能使用 DevLearn 应用数据目录")
    for part in [*reversed(path.parents), path]:
        try:
            info = part.lstat()
        except FileNotFoundError:
            if missing_leaf and part == path:
                break
            raise ValueError("指定路径或其父目录不存在") from None
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("指定路径及其父目录不能是符号链接或重解析点")
    return path


def init_source(path):
    path = check_path(path, missing_leaf=True)
    files = sample_files()
    if path.exists():
        if not path.is_dir() or any(path.iterdir()):
            raise ValueError("初始化要求新目录或空目录")
    else:
        path.mkdir()
    for rel, raw in files.items():
        target = path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as stream:
            stream.write(raw)


def source_files(root):
    root = check_path(root)
    if not root.is_dir():
        raise ValueError("源路径必须是包含 bundle.json 的目录")
    files = {}
    seen = set()
    total = 0
    pending = [root]
    while pending:
        directory = pending.pop()
        for path in directory.iterdir():
            rel = path.relative_to(root).as_posix()
            parts = _validate_raw_path_segments(rel)
            folded = rel.lower()
            if folded in seen:
                raise ValueError(f"存在重复路径：{rel}")
            seen.add(folded)
            info = path.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError(f"源目录不能包含符号链接或重解析点：{rel}")
            if stat.S_ISDIR(info.st_mode):
                if rel not in {"zone", "zone/nodes", "courses"} and not (
                    len(parts) in {2, 3} and parts[0] == "courses" and SLUG_RE.fullmatch(parts[1])
                    and (len(parts) == 2 or parts[2] in {"lessons", "starter"})
                ):
                    raise ValueError(f"源目录包含未声明的目录：{rel}")
                pending.append(path)
                continue
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not _is_allowed_bundle_path(rel):
                raise ValueError(f"源目录包含未声明的文件、链接或非普通文件：{rel}")
            limit = _file_size_limit(rel)
            if info.st_size > limit:
                raise ValueError(f"文件 {rel} 超过大小上限")
            with path.open("rb") as stream:
                raw = stream.read(limit + 1)
            if len(raw) > limit:
                raise ValueError(f"文件 {rel} 超过大小上限")
            files[rel] = raw
            total += len(raw)
            if len(files) > MAX_BUNDLE_ENTRIES or total > MAX_BUNDLE_UNCOMPRESSED_BYTES:
                raise ValueError("源目录文件数或总体积超过专区包上限")
    return files


def json_object(files, rel):
    if rel not in files:
        raise ValueError(f"缺少文件：{rel}")
    try:
        result = json.loads(_decode_bundle_utf8(rel, files[rel]))
    except json.JSONDecodeError as exc:
        raise ValueError(f"{rel} 不是有效 JSON（第 {exc.lineno} 行，第 {exc.colno} 列）") from None
    if not isinstance(result, dict):
        raise ValueError(f"{rel} 必须是 JSON 对象")
    return result


def compile_zip(files):
    manifest = json_object(files, "bundle.json")
    manifest["exportedAt"] = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    manifest["courses"] = []
    manifest["filesSha256"] = {}
    graph = json_object(files, "zone/graph.json")
    for field in ("title", "version"):
        if field not in manifest:
            raise ValueError(f"bundle.json 缺少 {field}")
        graph[field] = manifest[field]
    graph["summary"] = manifest.get("summary", "")
    files["zone/graph.json"] = json_bytes(graph)
    for rel in list(files):
        if rel.startswith("courses/") and rel.endswith("/manifest.json"):
            course = json_object(files, rel)
            course["knowledgeVersion"] = manifest["version"]
            files[rel] = json_bytes(course)
    files["bundle.json"] = json_bytes(manifest)
    parsed = _validate_bundle_files(files)
    manifest["courses"] = [item.meta.model_dump(mode="json") for item in parsed.courses]
    manifest["filesSha256"] = {
        rel: hashlib.sha256(data).hexdigest() for rel, data in sorted(files.items()) if rel != "bundle.json"
    }
    files["bundle.json"] = json_bytes(manifest)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for rel, raw in sorted(files.items()):
            archive.writestr(rel, raw)
    result = buffer.getvalue()
    _validate_bundle_files(_extract_zip_bundle_files(result))
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description="离线初始化、校验和构建 DevLearn 专区包")
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("init", "validate", "build"):
        sub = commands.add_parser(command)
        sub.add_argument("source", type=Path)
        if command == "build":
            sub.add_argument("output", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == "init":
            init_source(args.source)
            print("已初始化 HTTP 请求样章。")
            return 0
        if args.command == "build":
            output = check_path(args.output, missing_leaf=True)
            if output.suffix.lower() != ".zip" or output.is_relative_to(Path(os.path.abspath(args.source))):
                raise ValueError("请在源目录之外指定新的 .zip 文件")
            if output.exists():
                raise ValueError("目标 ZIP 已存在，请指定新文件")
        raw = compile_zip(source_files(args.source))
        if args.command == "build":
            with output.open("xb") as stream:
                try:
                    stream.write(raw)
                    stream.flush()
                except OSError:
                    stream.close()
                    output.unlink()
                    raise
            print(f"已构建专区包：{output.name}（{len(raw)} 字节）。")
        else:
            print("校验通过。")
        return 0
    except (ValueError, HTTPException, OSError) as exc:
        message = exc.detail if isinstance(exc, HTTPException) else exc.strerror if isinstance(exc, OSError) else str(exc)
        cause = exc.__cause__
        if isinstance(cause, ValidationError) and message.startswith("zone/graph.json"):
            error = cause.errors(include_input=False)[0]
            if not error["loc"] and error["type"] == "value_error":
                message = "zone/graph.json 校验失败：" + error["msg"].removeprefix("Value error, ")
        print(f"专区包操作失败：{message}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    # Keep localized CLI output readable when Windows redirects the streams.
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper) and not stream.isatty():
            stream.reconfigure(encoding="utf-8", errors=stream.errors)
    sys.exit(main())
