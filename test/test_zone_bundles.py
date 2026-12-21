from dataclasses import replace
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
import uuid
import zipfile

from fastapi.testclient import TestClient

from backend.app import project_sources
from backend.app.course import Manifest
from backend.app.knowledge import CustomZoneDocument
from backend.app.knowledge_notes import RESOURCES_COMMENT_RE
from backend.app.main import app
from backend.app.zone_bundles import MAX_ZIP_UPLOAD_BYTES, ZoneBundleManifest, _preview_cache
from scripts import zone_pack
from test_runs import outcome
from test_security import BASE
from test_workspaces import pair


def _verify_zip_integrity(raw_zip: bytes) -> tuple[ZoneBundleManifest, zipfile.ZipFile]:
    zf = zipfile.ZipFile(io.BytesIO(raw_zip), "r")
    names = zf.namelist()
    assert names == sorted(names), "ZIP entries must be deterministically sorted"
    assert "bundle.json" in names
    for info in zf.infolist():
        assert info.date_time == (2026, 1, 1, 0, 0, 0)
        assert (info.external_attr >> 16) == 0o644

    manifest = ZoneBundleManifest.model_validate_json(zf.read("bundle.json"))
    assert manifest.schemaVersion == 1
    non_manifest = sorted(name for name in names if name != "bundle.json")
    assert sorted(manifest.filesSha256.keys()) == non_manifest
    for rel_path in non_manifest:
        expected = manifest.filesSha256[rel_path]
        actual = hashlib.sha256(zf.read(rel_path)).hexdigest()
        assert actual == expected, f"SHA-256 mismatch for {rel_path}"
    return manifest, zf


def test_creator_build_export_round_trip(tmp_path, monkeypatch):
    source = tmp_path / "source"
    first = tmp_path / "first.zip"
    assert zone_pack.main(["init", str(source)]) == 0
    assert zone_pack.main(["validate", str(source)]) == 0
    assert zone_pack.main(["build", str(source), str(first)]) == 0
    original = first.read_bytes()
    contents = _extract_raw_files(original)
    corrupted = _build_zip_from_files({**contents, "zone/nodes/request-line.md": b"changed"})
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "learner"))

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        prefix = "/api/zones/bundles"
        graph = "/api/knowledge/graph?pack=http-workshop"
        course = "/api/projects/read-http-request?workspace=practice-a"
        node = "/api/knowledge/nodes/http-workshop/request-line"

        def preview(raw):
            response = client.post(prefix + "/preview/zip", content=raw, headers={"Content-Type": "application/zip"})
            assert response.status_code == 200, response.text
            return response.json()

        def confirm(item, mode="auto"):
            response = client.post(prefix + "/confirm", json={"token": item["token"], "mode": mode, "importMaterials": True})
            assert response.status_code == 200, response.text
            return response.json()

        pending = preview(original)
        assert (pending["nodeCount"], pending["notedNodeCount"], pending["courses"][0]["lessonCount"]) == (3, 1, 2)
        assert client.post(prefix + "/cancel", json={"token": pending["token"]}).status_code == 200
        assert client.get(graph).status_code == 404
        assert client.post(prefix + "/preview/zip", content=corrupted).status_code == 422
        assert confirm(preview(original))["courseIds"] == ["read-http-request"]
        data = client.get(course).json()
        assert [item["id"] for item in data["lessons"]] == ["read-request", "read-status"]
        assert "Host" in data["lessons"][1]["exercise"]["answer"]
        assert len(client.get(graph).json()["edges"]) == 2
        assert "请求行的三个位置" in client.get(node).json()["markdown"]
        assert client.post(node + "/append", json={"markdown": "P36_PRIVATE_ONLY"}).status_code == 200
        assert client.post("/api/progress", json={"project": "read-http-request", "step": "read-request",
                                                  "workspace": "practice-a", "packVersion": data["version"]}).status_code == 200
        export = client.post("/api/zones/http-workshop/bundle/export", json={"includeNodeNotes": True})
        assert export.status_code == 200
        exported, archive = _verify_zip_integrity(export.content)
        unpacked = tmp_path / "unpacked"
        with archive:
            archive.extractall(unpacked)
        bundle = unpacked / "bundle.json"
        bundle.write_bytes(zone_pack.json_bytes({**exported.model_dump(mode="json"),
                                                 "version": "1.0.1", "title": "HTTP 请求入门新版", "summary": "修订简介"}))
        chapter = unpacked / "courses/read-http-request/lessons/read-status.md"
        with chapter.open("a", encoding="utf-8") as stream:
            stream.write("\n若预期路径是 /guides，先对照请求中的 /guide。\n")
        before = zone_pack.source_files(unpacked)
        rebuilt = tmp_path / "rebuilt.zip"
        assert zone_pack.main(["validate", str(unpacked)]) == 0
        assert zone_pack.main(["build", str(unpacked), str(rebuilt)]) == 0
        assert zone_pack.source_files(unpacked) == before
        assert b"P36_PRIVATE_ONLY" not in b"".join(_extract_raw_files(rebuilt.read_bytes()).values())
        candidate = preview(rebuilt.read_bytes())
        assert candidate["manifest"]["title"] == "HTTP 请求入门新版"
        assert candidate["manifest"]["summary"] == "修订简介"
        assert client.post(prefix + "/cancel", json={"token": candidate["token"]}).status_code == 200
        assert client.get(graph).json()["title"] == "HTTP 请求入门"
        assert confirm(preview(rebuilt.read_bytes()), "upgrade")["version"] == "1.0.1"
        new_graph = client.get(graph).json()
        assert (new_graph["title"], new_graph["summary"]) == ("HTTP 请求入门新版", "修订简介")
        revised = client.get(course).json()
        assert revised["lessons"][0]["markdown"] == data["lessons"][0]["markdown"]
        assert "/guides" in revised["lessons"][1]["markdown"]
        assert revised["progress"]["read-request"] == "completed"
        assert "P36_PRIVATE_ONLY" in client.get(node).json()["personal"]["markdown"]


def test_creator_cli_with_redirected_legacy_encoding(tmp_path, monkeypatch):
    monkeypatch.setenv("PYTHONIOENCODING", "cp1252")
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "learner"))
    source = tmp_path / "创作源目录"
    archive = tmp_path / "专区包.zip"
    script = Path(zone_pack.__file__).resolve()

    def invoke(*args):
        return subprocess.run(
            [sys.executable, str(script), *map(str, args)],
            capture_output=True, encoding="utf-8", check=False,
        )

    result = invoke("init", source)
    assert result.returncode == 0, result.stderr
    assert "已初始化" in result.stdout
    result = invoke("validate", source)
    assert result.returncode == 0, result.stderr
    assert "校验通过" in result.stdout
    result = invoke("build", source, archive)
    assert result.returncode == 0, result.stderr
    assert archive.name in result.stdout
    with zipfile.ZipFile(archive) as bundle:
        assert "bundle.json" in bundle.namelist()
    original = archive.read_bytes()
    result = invoke("build", source, archive)
    assert result.returncode == 1
    assert "目标 ZIP 已存在" in result.stderr
    assert archive.read_bytes() == original


def test_creator_rejection_preserves_sources_and_output(tmp_path, capsys):
    source = tmp_path / "source"
    assert zone_pack.main(["init", str(source)]) == 0
    output = tmp_path / "output.zip"
    output.write_bytes(b"previous output")
    assert zone_pack.main(["build", str(source), str(output)]) == 1
    assert "目标 ZIP 已存在" in capsys.readouterr().err
    assert output.read_bytes() == b"previous output"
    assert zone_pack.main(["init", str(source)]) == 1
    candidate = tmp_path / "new.zip"
    lesson = source / "courses/read-http-request/lessons/read-status.md"
    original = lesson.read_bytes()

    def rejected(message):
        assert zone_pack.main(["build", str(source), str(candidate)]) == 1
        assert message in capsys.readouterr().err
        assert not candidate.exists()

    lesson.write_bytes(b"x" * 65_537)
    rejected("read-status.md 超过大小上限")
    lesson.write_bytes(original)
    extra = lesson.with_name("extra.md")
    extra.write_text("extra", encoding="utf-8")
    rejected("未声明的多余文件")
    extra.unlink()
    os.link(output, extra)
    rejected("链接")
    extra.unlink()
    graph = source / "zone/graph.json"
    original_graph = graph.read_bytes()
    changed = json.loads(original_graph)
    changed["edges"][0]["target"] = "missing"
    graph.write_bytes(zone_pack.json_bytes(changed))
    rejected("无效关系端点：request-line.related_to.request-headers")
    graph.write_bytes(original_graph)
    course = source / "courses/read-http-request/manifest.json"
    changed = json.loads(course.read_bytes())
    changed["lessons"][0]["knowledgeIds"] = ["missing"]
    course.write_bytes(zone_pack.json_bytes(changed))
    rejected("章节 read-request 引用了不存在的知识点：missing")
    changed["lessons"][0]["knowledgeIds"] = ["request-line"]
    starter = course.parent / changed["starter"]
    executable = starter.with_suffix(".py")
    starter.rename(executable)
    executable.write_text("raise RuntimeError('this text must never execute')\n", encoding="utf-8")
    changed["starter"] = "starter/exchange.py"
    course.write_bytes(zone_pack.json_bytes(changed))
    assert zone_pack.main(["build", str(source), str(candidate)]) == 0
    assert candidate.is_file() and lesson.read_bytes() == original


def _publish_python_course(client: TestClient, zone_id: str, node_id: str, title: str = "专区配套 Python 课") -> tuple[str, str]:
    created = client.post("/api/author/drafts", json={"knowledgePack": zone_id})
    assert created.status_code == 200, created.text
    draft = created.json()
    draft_id = draft["id"]
    doc = draft["document"]
    doc["title"] = title
    doc["objective"] = "掌握基础函数编写与测试"
    doc["source"] = "P16-A 自动化测试自编课程"
    doc["rights"] = "CC-BY-4.0"
    doc["chapters"][0]["title"] = "实现加法函数"
    doc["chapters"][0]["objective"] = "编写 add(a, b) 并通过单测"
    doc["chapters"][0]["markdown"] = "请补全 `add(a, b)` 返回两数之和。"
    doc["chapters"][0]["knowledgeIds"] = [node_id]
    doc["chapters"][0]["exercise"] = {
        "kind": "python_code",
        "prompt": "实现 add(a, b)",
        "starterCode": "def add(a, b):\n    raise NotImplementedError\n",
        "testCode": "def test_add():\n    assert add(2, 3) == 5\n",
        "answer": "def add(a, b):\n    return a + b\n",
        "rationale": "直接返回 a + b。",
    }
    saved = client.post(f"/api/author/drafts/{draft_id}", json={"revision": draft["revision"], "document": doc})
    assert saved.status_code == 200, saved.text
    rev = saved.json()["revision"]
    preview = client.post(f"/api/author/drafts/{draft_id}/publication", json={"revision": rev})
    assert preview.status_code == 200, preview.text
    preview_data = preview.json()
    assert preview_data["issues"] == [], preview_data
    pub = client.post(
        f"/api/author/drafts/{draft_id}/publish",
        json={"revision": rev, "token": preview_data["token"]},
    )
    assert pub.status_code == 200, pub.text
    return pub.json()["publishedId"], doc["chapters"][0]["id"]


def test_zone_bundle_summary_export_filtering_and_privacy_scrubbing(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    with TestClient(app, base_url=BASE) as client:
        # Unpaired access rejected with 403.
        assert client.get("/api/zones/agent-development/bundle/summary").status_code == 403
        assert client.post(
            "/api/zones/agent-development/bundle/export",
            json={},
            headers={"Origin": BASE},
        ).status_code == 403

        pair(client)

        # Bad/missing CSRF rejected with 403.
        assert client.post(
            "/api/zones/agent-development/bundle/export",
            json={},
            headers={"X-CSRF-Token": "wrong-token"},
        ).status_code == 403

        # Unknown zone returns 404.
        assert client.get("/api/zones/nonexistent-zone/bundle/summary").status_code == 404
        assert client.post("/api/zones/nonexistent-zone/bundle/export", json={}).status_code == 404

        # Invalid non-HTTPS URLs rejected with 422.
        for bad_url in ("http://example.com/repo", "javascript:alert(1)", "ftp://files.example.com/a"):
            assert client.post(
                "/api/zones/agent-development/bundle/export",
                json={"homepage": bad_url},
            ).status_code == 422
            assert client.post(
                "/api/zones/agent-development/bundle/export",
                json={"repository": bad_url},
            ).status_code == 422

        # 1. Built-in zone summary & export (agent-development).
        builtin_summary = client.get("/api/zones/agent-development/bundle/summary")
        assert builtin_summary.status_code == 200, builtin_summary.text
        bs = builtin_summary.json()
        assert bs["zoneId"] == "agent-development"
        assert bs["nodeCount"] >= 20
        assert bs["notedNodeCount"] >= 1
        assert any(c["id"] == "mini-agent" for c in bs["courses"])
        assert "不包含我的笔记" in bs["privacyNotice"]

        # Course from another zone rejected with 422.
        cross_zone = client.post(
            "/api/zones/agent-development/bundle/export",
            json={"courseIds": ["vibe-coding-starter"]},
        )
        assert cross_zone.status_code == 422

        builtin_export = client.post(
            "/api/zones/agent-development/bundle/export",
            json={
                "author": "DevLearn 维护者",
                "license": "MIT",
                "homepage": "https://github.com/byless91/DevLearn",
                "repository": "https://github.com/byless91/DevLearn",
                "tags": ["agent", "python", "agent"],
            },
        )
        assert builtin_export.status_code == 200, builtin_export.text
        assert builtin_export.headers["content-type"].startswith("application/zip")
        assert 'filename="agent-development-v1.0.0.devlearn-zone.zip"' in builtin_export.headers["content-disposition"]

        b_manifest, b_zip = _verify_zip_integrity(builtin_export.content)
        assert b_manifest.zoneId == "agent-development"
        assert b_manifest.bundleId == "agent-development"
        assert b_manifest.author == "DevLearn 维护者"
        assert b_manifest.license == "MIT"
        assert b_manifest.tags == ["agent", "python"]
        assert "zone/graph.json" in b_zip.namelist()
        assert "courses/mini-agent/manifest.json" in b_zip.namelist()
        assert "courses/mini-agent/starter/loop.py" in b_zip.namelist()
        mini_exported_manifest = Manifest.model_validate_json(b_zip.read("courses/mini-agent/manifest.json"))
        assert mini_exported_manifest.knowledgePack == "agent-development"
        assert all(lesson.checkId is None for lesson in mini_exported_manifest.lessons)
        CustomZoneDocument.model_validate_json(b_zip.read("zone/graph.json"))
        b_zip.close()

        # 2. Custom zone with edited node note (with resources), un-noted node, published Python course,
        #    project-bound node, AND an unpublished draft + full suite of private data markers.
        created_zone = client.post("/api/zones", json={"title": "分布式基础", "summary": "从共识到缓存的实战图谱"})
        assert created_zone.status_code == 200, created_zone.text
        zone = created_zone.json()
        zone_id = zone["packId"]

        course_id, first_step_id = _publish_python_course(client, zone_id, "root")

        # Update custom zone: add topic-a (no note) and project node bound to course_id.
        updated_zone = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": zone["revision"],
                "title": "分布式基础",
                "summary": "从共识到缓存的实战图谱",
                "sources": {
                    "src1": {"title": "Raft 论文", "url": "https://raft.github.io/raft.pdf"},
                },
                "nodes": [
                    {
                        "id": "root",
                        "title": "分布式基础",
                        "type": "domain",
                        "summary": "核心概念总览",
                        "evidence": ["src1"],
                    },
                    {
                        "id": "topic-a",
                        "title": "一致性协议",
                        "type": "concept",
                        "summary": "不含微课正文，不应导出占位模板",
                        "evidence": [],
                    },
                    {
                        "id": "proj-node",
                        "title": "配套实战项目",
                        "type": "project",
                        "summary": "绑定已发布课程的节点",
                        "evidence": [],
                        "projectId": course_id,
                    },
                ],
                "edges": [
                    {
                        "id": "root.contains.topic-a",
                        "source": "root",
                        "target": "topic-a",
                        "kind": "contains",
                        "reason": "领域包含核心概念",
                        "evidence": [],
                    },
                    {
                        "id": "proj-node.implements.topic-a",
                        "source": "proj-node",
                        "target": "topic-a",
                        "kind": "implements",
                        "reason": "实战巩固",
                        "evidence": [],
                    },
                ],
            },
        )
        assert updated_zone.status_code == 200, updated_zone.text

        # Save explicit micro-lesson note with resource link on `root` ONLY.
        save_note = client.put(
            f"/api/knowledge/nodes/{zone_id}/root",
            json={
                "target": "material", "revision": client.get(f"/api/knowledge/nodes/{zone_id}/root").json()["revision"],
                "markdown": "## 分布式导论\n\n先理解节点故障与网络分区。",
                "resources": [
                    {
                        "title": "Raft 可视化",
                        "url": "https://raft.github.io/",
                        "kind": "doc",
                        "note": "交互式理解选主过程",
                    }
                ],
            },
        )
        assert save_note.status_code == 200, save_note.text

        # Seed private/unpublished markers that MUST NEVER appear in exported ZIP!
        secret_api_key = "sk-SUPER-SECRET-PROVIDER-KEY-7788"
        secret_binding_path = r"C:\Users\secret_user\private_binding_dir_xyz"
        secret_tag = "SECRET_PERSONAL_TAG_442"
        secret_tutor_prompt = "SECRET_TUTOR_PROMPT_553"
        secret_digest_code = "SECRET_DIGEST_CODE_664"
        secret_draft_marker = "SECRET_UNPUBLISHED_DRAFT_885"

        # (a) Provider credentials file with fake API key
        (profile / "provider-credentials.json").write_text(
            json.dumps({"openai": secret_api_key}),
            encoding="utf-8",
        )
        # (b) Unpublished course draft in same zone
        draft_resp = client.post("/api/author/drafts", json={"knowledgePack": zone_id})
        assert draft_resp.status_code == 200
        d = draft_resp.json()
        d["document"]["title"] = f"草稿-{secret_draft_marker}"
        d["document"]["chapters"][0]["markdown"] = f"绝不能导出的草稿正文 {secret_draft_marker}"
        assert client.post(
            f"/api/author/drafts/{d['id']}",
            json={"revision": d["revision"], "document": d["document"]},
        ).status_code == 200
        # (c) Personal knowledge tag
        tag_resp = client.post(
            "/api/knowledge/tags",
            json={
                "packId": zone_id,
                "packVersion": "1.0.0",
                "nodeId": "root",
                "name": secret_tag,
                "action": "add",
            },
        )
        assert tag_resp.status_code == 200, tag_resp.text
        # (d) Tutor run history
        run_resp = client.post(
            "/api/runs",
            json={
                "project": course_id,
                "step": first_step_id,
                "workspace": "practice-a",
                "packVersion": "1.0.0",
                "question": secret_tutor_prompt,
                "key": str(uuid.uuid4()),
            },
        )
        assert run_resp.status_code == 200, run_resp.text
        outcome(client, run_resp.json()["runId"])
        # (e) Progress & personal node mastery via API, plus local binding path & project digest in SQLite
        prog_resp = client.post(
            "/api/progress",
            json={
                "workspace": "practice-a",
                "step": first_step_id,
                "packVersion": "1.0.0",
                "project": course_id,
            },
        )
        assert prog_resp.status_code == 200, prog_resp.text
        assert client.post(
            f"/api/knowledge/nodes/{zone_id}/root/mastery",
            json={"mastered": True},
        ).status_code == 200
        with sqlite3.connect(profile / "learning.db") as seed_db:
            seed_db.execute(
                "INSERT OR REPLACE INTO bindings(id, root, identity, writable) VALUES(?,?,?,?)",
                ("0" * 32, secret_binding_path, "1:2", 1),
            )
            seed_db.execute(
                "INSERT OR REPLACE INTO project_digests(scope, source_type, source_ref, fetched_at, manifest, payload) VALUES(?,?,?,?,?,?)",
                (
                    f"node:{zone_id}:root",
                    "local",
                    secret_binding_path,
                    "2026-12-06T00:00:00Z",
                    json.dumps({"tree": "secret.py"}),
                    json.dumps([{"path": "secret.py", "content": secret_digest_code}]),
                ),
            )

        # Verify custom zone summary excludes unpublished draft and un-noted fallback nodes.
        summary_resp = client.get(f"/api/zones/{zone_id}/bundle/summary")
        assert summary_resp.status_code == 200, summary_resp.text
        summary = summary_resp.json()
        assert summary["zoneId"] == zone_id
        assert summary["nodeCount"] == 3
        assert summary["notedNodeCount"] == 1
        assert summary["pythonExerciseCount"] == 1
        assert len(summary["courses"]) == 1
        assert summary["courses"][0]["id"] == course_id
        assert summary["courses"][0]["hasPythonExercise"] is True
        assert secret_draft_marker not in json.dumps(summary, ensure_ascii=False)

        # Export full custom zone (includeNodeNotes=True, default all published courses).
        export_resp = client.post(
            f"/api/zones/{zone_id}/bundle/export",
            json={
                "author": "林工",
                "license": "CC-BY-4.0",
                "version": "1.2.0",
                "homepage": "https://example.org/distributed",
                "includeNodeNotes": True,
            },
        )
        assert export_resp.status_code == 200, export_resp.text
        assert f'filename="{zone_id}-v1.2.0.devlearn-zone.zip"' in export_resp.headers["content-disposition"]

        manifest, zf = _verify_zip_integrity(export_resp.content)
        assert manifest.version == "1.2.0"
        assert manifest.author == "林工"
        assert manifest.homepage == "https://example.org/distributed"
        assert [c.id for c in manifest.courses] == [course_id]

        # Only `root` has a note file; `topic-a` and `proj-node` must NOT have auto-generated fallback files!
        node_files = [name for name in zf.namelist() if name.startswith("zone/nodes/")]
        assert node_files == ["zone/nodes/root.md"]
        root_md = zf.read("zone/nodes/root.md").decode("utf-8")
        match = RESOURCES_COMMENT_RE.match(root_md)
        assert match is not None
        parsed_res = json.loads(match.group(1))
        assert parsed_res[0]["url"] == "https://raft.github.io/"
        assert "先理解节点故障与网络分区。" in root_md

        # Course files complete and version-aligned with exported zone version.
        course_manifest = Manifest.model_validate_json(zf.read(f"courses/{course_id}/manifest.json"))
        assert course_manifest.knowledgePack == zone_id
        assert course_manifest.knowledgeVersion == "1.2.0"
        assert f"courses/{course_id}/{course_manifest.starter}" in zf.namelist()
        for lesson in course_manifest.lessons:
            assert f"courses/{course_id}/{lesson.document}" in zf.namelist()

        # Exported graph keeps proj-node.projectId because course_id was selected.
        exported_graph = CustomZoneDocument.model_validate_json(zf.read("zone/graph.json"))
        assert exported_graph.version == "1.2.0"
        proj_node = next(n for n in exported_graph.nodes if n.id == "proj-node")
        assert proj_node.projectId == course_id

        # Strict privacy scrubbing check across raw ZIP bytes AND every decompressed file!
        all_text = "\n".join(zf.read(name).decode("utf-8") for name in zf.namelist())
        for secret in (
            secret_api_key,
            secret_binding_path,
            secret_tag,
            secret_tutor_prompt,
            secret_digest_code,
            secret_draft_marker,
            "provider-credentials",
            "node_mastery",
            "masteredNodeIds",
        ):
            assert secret.encode("utf-8") not in export_resp.content, f"Leaked raw bytes: {secret}"
            assert secret not in all_text, f"Leaked text content: {secret}"
        zf.close()

        # 3. Subset filtering: includeNodeNotes=False & courseIds=[] drops notes, drops courses, and nulls projectId!
        filtered_resp = client.post(
            f"/api/zones/{zone_id}/bundle/export",
            json={
                "includeNodeNotes": False,
                "courseIds": [],
            },
        )
        assert filtered_resp.status_code == 200, filtered_resp.text
        f_manifest, f_zip = _verify_zip_integrity(filtered_resp.content)
        assert f_manifest.courses == []
        assert not any(name.startswith("zone/nodes/") for name in f_zip.namelist())
        assert not any(name.startswith("courses/") for name in f_zip.namelist())
        f_graph = CustomZoneDocument.model_validate_json(f_zip.read("zone/graph.json"))
        f_proj_node = next(n for n in f_graph.nodes if n.id == "proj-node")
        assert f_proj_node.projectId is None
        f_zip.close()

    # SQLite schema version stays 13.
    with sqlite3.connect(profile / "learning.db") as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (14,)


def _build_zip_from_files(files: dict[str, bytes], *, prefix: str = "") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel_path in sorted(files):
            name = f"{prefix}{rel_path}"
            info = zipfile.ZipInfo(filename=name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, files[rel_path])
    return buf.getvalue()


def _extract_raw_files(raw_zip: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
        return {name: zf.read(name) for name in zf.namelist()}


def _create_rich_custom_zone_bundle(
    tmp_path,
    monkeypatch,
    *,
    title: str = "网络协议实战",
    version: str = "1.0.0",
    note_markdown: str = "## TCP 三次握手\n\n理解 SYN、SYN-ACK 与 ACK 的状态流转。",
    course_title: str = "网络抓包 Python 课",
) -> tuple[str, str, str, bytes]:
    src_profile = tmp_path / f"src-{uuid.uuid4().hex[:8]}"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(src_profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post("/api/zones", json={"title": title, "summary": "从传输层到应用层的协议实战"})
        assert created.status_code == 200, created.text
        zone = created.json()
        zone_id = zone["packId"]

        course_id, step_id = _publish_python_course(client, zone_id, "root", title=course_title)
        updated = client.put(
            f"/api/zones/{zone_id}",
            json={
                "revision": zone["revision"],
                "title": title,
                "summary": "从传输层到应用层的协议实战",
                "sources": {
                    "rfc": {"title": "RFC 9293", "url": "https://datatracker.ietf.org/doc/html/rfc9293"},
                },
                "nodes": [
                    {
                        "id": "root",
                        "title": title,
                        "type": "domain",
                        "summary": "网络协议核心总览",
                        "evidence": ["rfc"],
                    },
                    {
                        "id": "handshake",
                        "title": "三次握手",
                        "type": "concept",
                        "summary": "建立可靠双向连接",
                        "evidence": [],
                    },
                    {
                        "id": "lab-node",
                        "title": "协议实战项目",
                        "type": "project",
                        "summary": "绑定配套 Python 课程",
                        "evidence": [],
                        "projectId": course_id,
                    },
                ],
                "edges": [
                    {
                        "id": "root.contains.handshake",
                        "source": "root",
                        "target": "handshake",
                        "kind": "contains",
                        "reason": "握手是核心机制",
                        "evidence": [],
                    },
                    {
                        "id": "lab-node.implements.handshake",
                        "source": "lab-node",
                        "target": "handshake",
                        "kind": "implements",
                        "reason": "代码验证握手逻辑",
                        "evidence": [],
                    },
                ],
            },
        )
        assert updated.status_code == 200, updated.text

        note_resp = client.put(
            f"/api/knowledge/nodes/{zone_id}/root",
            json={
                "target": "material", "revision": client.get(f"/api/knowledge/nodes/{zone_id}/root").json()["revision"],
                "markdown": note_markdown,
                "resources": [
                    {
                        "title": "TCP 状态机文档",
                        "url": "https://datatracker.ietf.org/doc/html/rfc9293",
                        "kind": "doc",
                        "note": "官方协议规范",
                    }
                ],
            },
        )
        assert note_resp.status_code == 200, note_resp.text

        exported = client.post(
            f"/api/zones/{zone_id}/bundle/export",
            json={
                "author": "协议作者",
                "license": "MIT",
                "version": version,
                "homepage": "https://github.com/octocat/net-zone",
                "repository": "https://github.com/octocat/net-zone",
                "tags": ["network", "tcp"],
                "includeNodeNotes": True,
            },
        )
        assert exported.status_code == 200, exported.text
        return zone_id, course_id, step_id, exported.content


def test_zone_bundle_zip_roundtrip_prefixed_zip_cancel_and_clone_inherits_notes(tmp_path, monkeypatch):
    zone_id, course_id, _step_id, raw_zip = _create_rich_custom_zone_bundle(tmp_path, monkeypatch)

    dest_profile = tmp_path / "dest-zip"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(dest_profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        # 1. Preview & explicit cancel removes token cleanly.
        cancel_preview = client.post(
            "/api/zones/bundles/preview/zip",
            content=raw_zip,
            headers={"Content-Type": "application/zip"},
        )
        assert cancel_preview.status_code == 200, cancel_preview.text
        cp_data = cancel_preview.json()
        assert cp_data["sourceKind"] == "zip"
        assert cp_data["conflict"] == "none"
        assert cp_data["nodeCount"] == 3
        assert cp_data["notedNodeCount"] == 1
        assert cp_data["pythonExerciseCount"] == 1
        assert len(cp_data["courses"]) == 1
        assert cp_data["courses"][0]["id"] == course_id

        cancel_resp = client.post("/api/zones/bundles/cancel", json={"token": cp_data["token"]})
        assert cancel_resp.status_code == 200, cancel_resp.text
        assert cancel_resp.json() == {"cancelled": True}
        assert client.post("/api/zones/bundles/confirm", json={"importMaterials": True, "token": cp_data["token"]}).status_code == 404

        # 2. Import ZIP wrapped in a single common top-level directory (`repo-main/...`) strips prefix cleanly!
        prefixed_zip = _build_zip_from_files(_extract_raw_files(raw_zip), prefix="net-zone-main/")
        preview = client.post(
            "/api/zones/bundles/preview/zip",
            content=prefixed_zip,
            headers={"Content-Type": "application/zip"},
        )
        assert preview.status_code == 200, preview.text
        p_data = preview.json()
        assert p_data["conflict"] == "none"

        installed_resp = client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": p_data["token"], "mode": "auto"},
        )
        assert installed_resp.status_code == 200, installed_resp.text
        installed = installed_resp.json()
        assert installed["zoneId"] == zone_id
        assert installed["title"] == "网络协议实战"
        assert installed["version"] == "1.0.0"
        assert installed["nodeCount"] == 3
        assert installed["notedNodeCount"] == 1
        assert installed["courseIds"] == [course_id]
        assert installed["upgraded"] is False

        # One-time token cannot be replayed.
        assert client.post("/api/zones/bundles/confirm", json={"importMaterials": True, "token": p_data["token"]}).status_code == 404

        # Verify restored graph, micro-lesson markdown & resources, and course.
        restored_graph = client.get(f"/api/knowledge/graph?pack={zone_id}").json()
        assert restored_graph["title"] == "网络协议实战"
        assert len(restored_graph["nodes"]) == 3
        lab_node = next(n for n in restored_graph["nodes"] if n["id"] == "lab-node")
        assert lab_node["projectId"] == course_id
        assert "root" not in restored_graph["notedNodeIds"]

        restored_note = client.get(f"/api/knowledge/nodes/{zone_id}/root").json()
        assert "理解 SYN、SYN-ACK 与 ACK 的状态流转。" in restored_note["markdown"]
        assert restored_note["hasOverride"] is True
        assert restored_note["resources"][0]["url"] == "https://datatracker.ietf.org/doc/html/rfc9293"

        restored_course = client.get(f"/api/projects/{course_id}?workspace=practice-a").json()
        assert restored_course["builtIn"] is False
        assert restored_course["knowledgePack"] == zone_id
        assert restored_course["lessons"][0]["exercise"]["kind"] == "python_code"

        # 3. Cloning the imported zone MUST inherit micro-lesson markdown & resources!
        cloned_resp = client.post("/api/zones", json={"cloneFrom": zone_id})
        assert cloned_resp.status_code == 200, cloned_resp.text
        cloned_id = cloned_resp.json()["packId"]
        assert cloned_id != zone_id
        cloned_note = client.get(f"/api/knowledge/nodes/{cloned_id}/root").json()
        assert "理解 SYN、SYN-ACK 与 ACK 的状态流转。" in cloned_note["markdown"]
        assert cloned_note["hasOverride"] is True
        assert cloned_note["resources"][0]["url"] == "https://datatracker.ietf.org/doc/html/rfc9293"

        # Cloning a built-in zone also inherits default micro-lessons into knowledge_materials.
        cloned_builtin = client.post("/api/zones", json={"cloneFrom": "agent-development"}).json()
        cloned_tools_note = client.get(f"/api/knowledge/nodes/{cloned_builtin['packId']}/tools").json()
        assert cloned_tools_note["hasOverride"] is True
        assert "一句话说人话" in cloned_tools_note["markdown"]

    with sqlite3.connect(dest_profile / "learning.db") as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (14,)


def test_zone_bundle_github_preview_and_import_offline(tmp_path, monkeypatch):
    zone_id, course_id, _step_id, raw_zip = _create_rich_custom_zone_bundle(tmp_path, monkeypatch)
    bundle_files = _extract_raw_files(raw_zip)

    # Mock GitHub responses for BOTH repo root and /tree/dev/zones/net subdir,
    # including extra non-bundle repo files (README.md, LICENSE, .gitignore) that must be ignored cleanly.
    subdir = "zones/net"
    fetched_urls: list[str] = []

    def fake_github_fetch(url: str, *, accept: str = "application/vnd.github+json", max_bytes: int = 2_000_000) -> bytes:
        fetched_urls.append(url)
        if url == "https://api.github.com/repos/octocat/net-zone":
            return json.dumps({"default_branch": "main"}).encode("utf-8")
        if url == "https://api.github.com/repos/octocat/net-zone/git/trees/main?recursive=1":
            tree = [
                {"path": "README.md", "type": "blob", "size": 120},
                {"path": "LICENSE", "type": "blob", "size": 500},
                {"path": ".github/workflows/ci.yml", "type": "blob", "size": 300},
                *(
                    {"path": rel, "type": "blob", "size": len(data)}
                    for rel, data in sorted(bundle_files.items())
                ),
            ]
            return json.dumps({"tree": tree}).encode("utf-8")
        if url.startswith("https://raw.githubusercontent.com/octocat/net-zone/main/"):
            rel = url.removeprefix("https://raw.githubusercontent.com/octocat/net-zone/main/")
            assert rel in bundle_files, f"Unexpected non-whitelist fetch: {rel}"
            return bundle_files[rel]

        if url == "https://api.github.com/repos/octocat/monorepo/git/trees/dev?recursive=1":
            tree = [
                {"path": "README.md", "type": "blob", "size": 100},
                {"path": f"{subdir}/README.md", "type": "blob", "size": 200},
                *(
                    {"path": f"{subdir}/{rel}", "type": "blob", "size": len(data)}
                    for rel, data in sorted(bundle_files.items())
                ),
            ]
            return json.dumps({"tree": tree}).encode("utf-8")
        if url.startswith(f"https://raw.githubusercontent.com/octocat/monorepo/dev/{subdir}/"):
            rel = url.removeprefix(f"https://raw.githubusercontent.com/octocat/monorepo/dev/{subdir}/")
            assert rel in bundle_files, f"Unexpected non-whitelist subdir fetch: {rel}"
            return bundle_files[rel]
        raise AssertionError(f"Unexpected GitHub URL requested: {url}")

    monkeypatch.setattr(project_sources, "github_fetch", fake_github_fetch)

    dest_profile = tmp_path / "dest-github"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(dest_profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        # 1. Repo root import (default branch resolved via /repos/octocat/net-zone).
        root_prev = client.post(
            "/api/zones/bundles/preview/github",
            json={"url": "https://github.com/octocat/net-zone"},
        )
        assert root_prev.status_code == 200, root_prev.text
        rp = root_prev.json()
        assert rp["sourceKind"] == "github"
        assert rp["sourceRef"] == "octocat/net-zone"
        assert rp["conflict"] == "none"
        assert rp["nodeCount"] == 3
        assert rp["notedNodeCount"] == 1
        assert rp["pythonExerciseCount"] == 1

        root_inst = client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": rp["token"], "mode": "auto"},
        )
        assert root_inst.status_code == 200, root_inst.text
        assert root_inst.json()["zoneId"] == zone_id
        assert root_inst.json()["courseIds"] == [course_id]

        # 2. Subdirectory import (/tree/dev/zones/net) into the same profile detects existing_custom and supports copy.
        sub_prev = client.post(
            "/api/zones/bundles/preview/github",
            json={"url": "https://github.com/octocat/monorepo/tree/dev/zones/net"},
        )
        assert sub_prev.status_code == 200, sub_prev.text
        sp = sub_prev.json()
        assert sp["sourceKind"] == "github"
        assert sp["sourceRef"] == "octocat/monorepo/zones/net"
        assert sp["conflict"] == "existing_custom"

        sub_inst = client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": sp["token"], "mode": "copy"},
        )
        assert sub_inst.status_code == 200, sub_inst.text
        copy_zone_id = sub_inst.json()["zoneId"]
        copy_course_id = sub_inst.json()["courseIds"][0]
        assert copy_zone_id != zone_id
        assert copy_course_id != course_id
        copied_note = client.get(f"/api/knowledge/nodes/{copy_zone_id}/root").json()
        assert "理解 SYN、SYN-ACK 与 ACK 的状态流转。" in copied_note["markdown"]

    assert any(u == "https://api.github.com/repos/octocat/net-zone" for u in fetched_urls)
    assert all("README.md" not in u for u in fetched_urls)


def test_zone_bundle_import_security_rejections(tmp_path, monkeypatch):
    zone_id, course_id, _step_id, valid_zip = _create_rich_custom_zone_bundle(tmp_path, monkeypatch)
    valid_files = _extract_raw_files(valid_zip)

    sec_profile = tmp_path / "sec-profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(sec_profile))
    with TestClient(app, base_url=BASE) as client:
        # Unpaired & bad CSRF rejected with 403.
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=valid_zip,
            headers={"Origin": BASE, "Content-Type": "application/zip"},
        ).status_code == 403
        pair(client)
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=valid_zip,
            headers={"Content-Type": "application/zip", "X-CSRF-Token": "wrong"},
        ).status_code == 403
        assert client.post(
            "/api/zones/bundles/preview/github",
            json={"url": "https://github.com/octocat/net-zone"},
            headers={"X-CSRF-Token": "wrong"},
        ).status_code == 403
        assert client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": str(uuid.uuid4())},
            headers={"X-CSRF-Token": "wrong"},
        ).status_code == 403

        # Unknown token & wrong-owner / expired token checks.
        assert client.post("/api/zones/bundles/confirm", json={"importMaterials": True, "token": str(uuid.uuid4())}).status_code == 404
        ok_prev = client.post(
            "/api/zones/bundles/preview/zip",
            content=valid_zip,
            headers={"Content-Type": "application/zip"},
        ).json()
        tok = uuid.UUID(ok_prev["token"])
        cache = _preview_cache(app.state.manager)
        pending = cache[tok]
        # Wrong session owner -> 404
        cache[tok] = replace(pending, owner="other-session-cookie")
        assert client.post("/api/zones/bundles/confirm", json={"importMaterials": True, "token": str(tok)}).status_code == 404
        # Expired deadline -> 410
        cache[tok] = replace(pending, deadline=time.monotonic() - 1.0)
        assert client.post("/api/zones/bundles/confirm", json={"importMaterials": True, "token": str(tok)}).status_code == 410

        # 1. Compressed upload > 2 MiB -> 422
        oversized = b"0" * (MAX_ZIP_UPLOAD_BYTES + 64)
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=oversized,
            headers={"Content-Type": "application/zip"},
        ).status_code == 422

        # 2. Zip Bomb: 70 whitelisted lesson files of 64 KiB zeroes = 4.48 MiB uncompressed, < 20 KiB compressed -> 422
        bomb_buf = io.BytesIO()
        zero_chunk = b"a" * 65_000
        with zipfile.ZipFile(bomb_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("bundle.json", valid_files["bundle.json"])
            zf.writestr("zone/graph.json", valid_files["zone/graph.json"])
            for idx in range(70):
                zf.writestr(f"courses/bomb/lessons/step-{idx}.md", zero_chunk)
        bomb_bytes = bomb_buf.getvalue()
        assert len(bomb_bytes) < 50_000
        resp_bomb = client.post(
            "/api/zones/bundles/preview/zip",
            content=bomb_bytes,
            headers={"Content-Type": "application/zip"},
        )
        assert resp_bomb.status_code == 422
        assert "4 MiB" in resp_bomb.json()["detail"]

        # 3. Path traversal (`../`), backslash, drive letter, duplicate case-insensitive path -> 422
        for bad_name in ("../evil.txt", "zone/../evil.md", "zone\\graph.json", "C:/evil.txt", "/etc/passwd"):
            bad_buf = io.BytesIO()
            with zipfile.ZipFile(bad_buf, "w") as zf:
                zf.writestr(bad_name, b"nope")
            assert client.post(
                "/api/zones/bundles/preview/zip",
                content=bad_buf.getvalue(),
                headers={"Content-Type": "application/zip"},
            ).status_code == 422

        dup_buf = io.BytesIO()
        with zipfile.ZipFile(dup_buf, "w") as zf:
            zf.writestr("bundle.json", valid_files["bundle.json"])
            zf.writestr("zone/graph.json", valid_files["zone/graph.json"])
            zf.writestr("zone/nodes/root.md", b"# a\n")
            zf.writestr("zone/nodes/ROOT.md", b"# b\n")
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=dup_buf.getvalue(),
            headers={"Content-Type": "application/zip"},
        ).status_code == 422

        # 4. Symlink entry -> 422
        sym_buf = io.BytesIO()
        with zipfile.ZipFile(sym_buf, "w") as zf:
            info = zipfile.ZipInfo("zone/nodes/root.md")
            info.external_attr = 0o120777 << 16
            zf.writestr(info, b"/etc/passwd")
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=sym_buf.getvalue(),
            headers={"Content-Type": "application/zip"},
        ).status_code == 422

        # 5. Encrypted entry flag bit -> 422
        enc_buf = io.BytesIO()
        with zipfile.ZipFile(enc_buf, "w") as zf:
            zf.writestr("bundle.json", valid_files["bundle.json"])
        enc_bytes = bytearray(enc_buf.getvalue())
        # Set general-purpose bit 0 (encrypted) in both local header (offset 6) and central dir header.
        enc_bytes[6] |= 0x01
        cd_idx = enc_bytes.find(b"PK\x01\x02")
        assert cd_idx > 0
        enc_bytes[cd_idx + 8] |= 0x01
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=bytes(enc_bytes),
            headers={"Content-Type": "application/zip"},
        ).status_code == 422

        # 6. Non-whitelist extension -> 422
        bad_ext_files = dict(valid_files)
        bad_ext_files["courses/c1/starter/evil.sh"] = b"echo hacked\n"
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=_build_zip_from_files(bad_ext_files),
            headers={"Content-Type": "application/zip"},
        ).status_code == 422

        # 7. Tampered filesSha256 (modified byte without updating hash) -> 422
        tampered_files = dict(valid_files)
        tampered_files["zone/graph.json"] = valid_files["zone/graph.json"] + b" "
        resp_tamper = client.post(
            "/api/zones/bundles/preview/zip",
            content=_build_zip_from_files(tampered_files),
            headers={"Content-Type": "application/zip"},
        )
        assert resp_tamper.status_code == 422
        assert "SHA-256" in resp_tamper.json()["detail"]

        # 8. Dangling course knowledgeIds -> 422
        dangling_files = dict(valid_files)
        cm = json.loads(dangling_files[f"courses/{course_id}/manifest.json"].decode("utf-8"))
        cm["lessons"][0]["knowledgeIds"] = ["nonexistent-node"]
        dangling_files[f"courses/{course_id}/manifest.json"] = json.dumps(cm, ensure_ascii=False).encode("utf-8")
        bm = json.loads(dangling_files["bundle.json"].decode("utf-8"))
        bm["filesSha256"][f"courses/{course_id}/manifest.json"] = hashlib.sha256(
            dangling_files[f"courses/{course_id}/manifest.json"]
        ).hexdigest()
        dangling_files["bundle.json"] = json.dumps(bm, ensure_ascii=False).encode("utf-8")
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=_build_zip_from_files(dangling_files),
            headers={"Content-Type": "application/zip"},
        ).status_code == 422

        # 9. Malformed node resource URL (http://) -> 422
        bad_res_files = dict(valid_files)
        bad_res_files["zone/nodes/root.md"] = (
            '<!-- devlearn-resources: [{"title":"Bad","url":"http://insecure.example.com","kind":"doc"}] -->\n# Hi\n'
        ).encode("utf-8")
        bm2 = json.loads(bad_res_files["bundle.json"].decode("utf-8"))
        bm2["filesSha256"]["zone/nodes/root.md"] = hashlib.sha256(bad_res_files["zone/nodes/root.md"]).hexdigest()
        bad_res_files["bundle.json"] = json.dumps(bm2, ensure_ascii=False).encode("utf-8")
        assert client.post(
            "/api/zones/bundles/preview/zip",
            content=_build_zip_from_files(bad_res_files),
            headers={"Content-Type": "application/zip"},
        ).status_code == 422

        # 10. SSRF / non-GitHub URLs rejected with 422
        for bad_url in (
            "http://127.0.0.1:8765/owner/repo",
            "https://127.0.0.1/owner/repo",
            "https://evil.example.com/owner/repo",
            "file:///etc/passwd",
            "https://github.com/octocat/repo/blob/main/bundle.json",
        ):
            assert client.post("/api/zones/bundles/preview/github", json={"url": bad_url}).status_code == 422


def test_private_export_and_note_safe_upgrade(tmp_path, monkeypatch):
    zone, _, _, old = _create_rich_custom_zone_bundle(
        tmp_path, monkeypatch, title="协议", version="1.0.0", note_markdown="普通教材",
    )
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "learner"))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        def preview():
            response = client.post("/api/zones/bundles/preview/zip", content=old,
                                   headers={"Content-Type": "application/zip"})
            assert response.status_code == 200
            return response.json()

        def confirm(item, mode="upgrade", **options):
            return client.post("/api/zones/bundles/confirm", json={"importMaterials": True, "token": item["token"], "mode": mode, **options})

        first = preview()
        endpoint = "/api/zones/bundles/confirm"
        assert client.post(endpoint, json={"token": first["token"]}).status_code == 422
        assert client.post(endpoint, json={"token": first["token"], "replaceNotes": True}).status_code == 422
        assert confirm(first, "auto").status_code == 200
        skipped = client.post(endpoint, json={"token": preview()["token"], "mode": "copy", "importMaterials": False}).json()
        assert skipped["notedNodeCount"] == 0
        assert not client.get(f"/api/knowledge/nodes/{skipped['zoneId']}/root").json()["hasOverride"]
        path = f"/api/knowledge/nodes/{zone}/root"
        note = client.get(path).json()
        private = {"target": "personal", "markdown": "私人标记", "revision": note["personal"]["revision"],
                   "resources": [{"title": "个人链接", "url": "https://example.org/private", "kind": "doc"}]}
        assert client.put(path, json=private).status_code == 200
        assert client.post(path + "/append", json={"markdown": "导师摘记"}).status_code == 200
        material = {"target": "material", "revision": note["revision"], "markdown": "本地教材",
                    "resources": [{"title": "公开链接", "url": "https://example.org/public", "kind": "doc"}]}
        assert client.put(path, json=material).status_code == 200
        clone = client.post("/api/zones", json={"cloneFrom": zone}).json()["packId"]
        cloned = client.get(f"/api/knowledge/nodes/{clone}/root").json()
        assert cloned["personal"] == client.get(path).json()["personal"]
        for source in [zone, clone]:
            export = f"/api/zones/{source}/bundle/export"
            for options in [{}, {"includeNodeNotes": True}]:
                files = _extract_raw_files(client.post(export, json=options).content)
                assert ("zone/nodes/root.md" in files) == bool(options)
                raw = b"".join(files.values())
                for marker in ["本地教材", "example.org/public"]:
                    assert (marker.encode() in raw) == bool(options)
                for marker in ["私人标记", "导师摘记", "example.org/private"]:
                    assert marker.encode() not in raw

        first = preview()
        assert first["conflictingNotes"] == ["协议"]
        assert client.post(path + "/append", json={"markdown": "预览后新增"}).status_code == 200
        before = client.get(path).json()
        assert confirm(first, replaceMaterials=True).status_code == 409
        assert client.get(path).json() == before
        copy = confirm(preview(), "copy").json()["zoneId"]
        assert client.get(f"/api/knowledge/nodes/{copy}/root").json()["markdown"] == "普通教材"
        pending = preview()
        assert confirm(preview()).status_code == 200
        assert confirm(pending, replaceMaterials=True).status_code == 409
        assert client.get(path).json()["revision"] == before["revision"]
        assert confirm(preview(), replaceMaterials=True).status_code == 200
        assert client.get(path).json()["markdown"] == "普通教材"
        assert client.get(path).json()["personal"] == before["personal"]

        graph = client.get(f"/api/knowledge/graph?pack={zone}").json()
        payload = {k: graph[k] for k in ("title", "summary", "revision", "nodes", "edges", "sources")}
        payload["nodes"].append({"id": "extra", "title": "本地补充", "type": "concept", "summary": "附录"})
        updated = client.put(f"/api/zones/{zone}", json=payload)
        assert updated.status_code == 200, updated.text
        extra = f"/api/knowledge/nodes/{zone}/extra"
        assert client.put(extra, json={"target": "personal", "markdown": "保留", "revision": client.get(extra).json()["personal"]["revision"]}).status_code == 200
        blocked = preview()
        assert blocked["removedNotes"] == ["本地补充"]
        assert confirm(blocked, replaceMaterials=True).status_code == 409
        assert confirm(blocked, "copy").status_code == 200
        assert client.get(extra).json()["personal"]["markdown"] == "保留"


def test_zone_bundle_conflict_upgrade_copy_and_builtin_protection(tmp_path, monkeypatch):
    zone_id, course_id, step_id, zip_v1 = _create_rich_custom_zone_bundle(
        tmp_path,
        monkeypatch,
        title="网络协议实战",
        version="1.0.0",
        note_markdown="## v1 笔记\n\n初始版本说明。",
    )

    # Build a v1.2.0 bundle for the SAME zone_id & course_id (with updated note, summary, and course v1.2.0).
    v2_files = _extract_raw_files(zip_v1)
    g2 = json.loads(v2_files["zone/graph.json"].decode("utf-8"))
    g2["version"] = "1.2.0"
    g2["summary"] = "v1.2.0 升级后的协议图谱"
    v2_files["zone/graph.json"] = (json.dumps(g2, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    v2_files["zone/nodes/root.md"] = "## v1.2 升级笔记\n\n新增拥塞控制章节说明。\n".encode("utf-8")
    c2 = json.loads(v2_files[f"courses/{course_id}/manifest.json"].decode("utf-8"))
    c2["version"] = "1.2.0"
    c2["knowledgeVersion"] = "1.2.0"
    v2_files[f"courses/{course_id}/manifest.json"] = (json.dumps(c2, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    b2 = json.loads(v2_files["bundle.json"].decode("utf-8"))
    b2["version"] = "1.2.0"
    b2["summary"] = "v1.2.0 升级后的协议图谱"
    b2["courses"][0]["version"] = "1.2.0"
    b2["filesSha256"] = {
        k: hashlib.sha256(v).hexdigest()
        for k, v in sorted(v2_files.items())
        if k != "bundle.json"
    }
    v2_files["bundle.json"] = (json.dumps(b2, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    zip_v2 = _build_zip_from_files(v2_files)

    profile = tmp_path / "conflict-profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        # Install v1.0.0 first.
        p1 = client.post(
            "/api/zones/bundles/preview/zip",
            content=zip_v1,
            headers={"Content-Type": "application/zip"},
        ).json()
        i1 = client.post("/api/zones/bundles/confirm", json={"importMaterials": True, "token": p1["token"], "mode": "auto"})
        assert i1.status_code == 200, i1.text

        # Record learner progress, personal knowledge tag AND personal node mastery on v1.0.0.
        assert client.post(
            "/api/progress",
            json={"workspace": "practice-a", "step": step_id, "packVersion": "1.0.0", "project": course_id},
        ).status_code == 200
        assert client.post(
            "/api/knowledge/tags",
            json={"packId": zone_id, "packVersion": "1.0.0", "nodeId": "root", "name": "高频面试", "action": "add"},
        ).status_code == 200
        assert client.post(
            f"/api/knowledge/nodes/{zone_id}/root/mastery",
            json={"mastered": True},
        ).status_code == 200

        # Preview v1.2.0 -> existing_custom conflict.
        p2 = client.post(
            "/api/zones/bundles/preview/zip",
            content=zip_v2,
            headers={"Content-Type": "application/zip"},
        )
        assert p2.status_code == 200, p2.text
        p2_data = p2.json()
        assert p2_data["conflict"] == "existing_custom"
        assert p2_data["existingTitle"] == "网络协议实战"
        assert p2_data["existingVersion"] == "1.0.0"

        # mode="auto" rejected with 409 (and token remains valid so user can pick upgrade/copy).
        assert client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": p2_data["token"], "mode": "auto"},
        ).status_code == 409

        # mode="upgrade" succeeds, increments revision, updates note/version, AND preserves progress & tags!
        up = client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": p2_data["token"], "mode": "upgrade", "replaceMaterials": True},
        )
        assert up.status_code == 200, up.text
        up_data = up.json()
        assert up_data["zoneId"] == zone_id
        assert up_data["upgraded"] is True
        assert up_data["version"] == "1.2.0"
        assert up_data["courseIds"] == [course_id]

        upgraded_graph = client.get(f"/api/knowledge/graph?pack={zone_id}").json()
        assert upgraded_graph["revision"] == 2
        assert upgraded_graph["version"] == "1.2.0"
        assert upgraded_graph["summary"] == "v1.2.0 升级后的协议图谱"
        assert upgraded_graph["masteredNodeIds"] == ["root"]
        upgraded_note = client.get(f"/api/knowledge/nodes/{zone_id}/root").json()
        assert upgraded_note["mastered"] is True
        assert "新增拥塞控制章节说明。" in upgraded_note["markdown"]

        upgraded_course = client.get(f"/api/projects/{course_id}?workspace=practice-a").json()
        assert upgraded_course["version"] == "1.2.0"
        assert upgraded_course["progress"][step_id] == "completed"

        tags = client.get("/api/knowledge/tags").json()
        assert any(
            g["name"] == "高频面试"
            and any(n["packId"] == zone_id and n["packVersion"] == "1.2.0" and n["nodeId"] == "root" for n in g["nodes"])
            for g in tags
        )

        # mode="copy" on existing_custom allocates fresh zoneId + courseId and remaps knowledgePack & node.projectId.
        p3 = client.post(
            "/api/zones/bundles/preview/zip",
            content=zip_v2,
            headers={"Content-Type": "application/zip"},
        ).json()
        assert p3["conflict"] == "existing_custom"
        copied = client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": p3["token"], "mode": "copy"},
        )
        assert copied.status_code == 200, copied.text
        cp_inst = copied.json()
        assert cp_inst["upgraded"] is False
        assert cp_inst["zoneId"] != zone_id
        assert cp_inst["title"] == "网络协议实战（导入副本）"
        assert len(cp_inst["courseIds"]) == 1
        assert cp_inst["courseIds"][0] != course_id

        cp_graph = client.get(f"/api/knowledge/graph?pack={cp_inst['zoneId']}").json()
        assert cp_graph["title"] == "网络协议实战（导入副本）"
        assert cp_graph["masteredNodeIds"] == []
        cp_lab_node = next(n for n in cp_graph["nodes"] if n["id"] == "lab-node")
        assert cp_lab_node["projectId"] == cp_inst["courseIds"][0]
        cp_course = client.get(f"/api/projects/{cp_inst['courseIds'][0]}?workspace=practice-a").json()
        assert cp_course["knowledgePack"] == cp_inst["zoneId"]

        # Built-in zone protection: export built-in agent-development -> preview reports conflict="builtin",
        # mode="upgrade" rejected with 409, mode="auto" cleanly creates a copy without touching built-in zone/course!
        builtin_zip = client.post(
            "/api/zones/agent-development/bundle/export",
            json={"author": "内置导出", "license": "MIT"},
        ).content
        bp = client.post(
            "/api/zones/bundles/preview/zip",
            content=builtin_zip,
            headers={"Content-Type": "application/zip"},
        )
        assert bp.status_code == 200, bp.text
        bp_data = bp.json()
        assert bp_data["conflict"] == "builtin"
        assert bp_data["existingTitle"] == "Agent 开发"
        assert client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": bp_data["token"], "mode": "upgrade"},
        ).status_code == 409

        bi = client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": bp_data["token"], "mode": "auto"},
        )
        assert bi.status_code == 200, bi.text
        bi_data = bi.json()
        assert bi_data["upgraded"] is False
        assert bi_data["zoneId"] != "agent-development"
        assert bi_data["title"] == "Agent 开发（导入副本）"
        assert all(cid != "mini-agent" for cid in bi_data["courseIds"])
        bi_graph = client.get(f"/api/knowledge/graph?pack={bi_data['zoneId']}").json()
        assert bi_graph["title"] == "Agent 开发（导入副本）"

        # Exporting & copying an already-suffixed zone must NOT double-append "（导入副本）".
        re_zip = client.post(
            f"/api/zones/{bi_data['zoneId']}/bundle/export",
            json={"author": "再次导出", "license": "MIT", "courseIds": []},
        ).content
        re_prev = client.post(
            "/api/zones/bundles/preview/zip",
            content=re_zip,
            headers={"Content-Type": "application/zip"},
        ).json()
        re_copy = client.post(
            "/api/zones/bundles/confirm",
            json={"importMaterials": True, "token": re_prev["token"], "mode": "copy"},
        )
        assert re_copy.status_code == 200, re_copy.text
        assert re_copy.json()["title"] == "Agent 开发（导入副本）"

        # Built-in mini-agent remains interactive builtIn=True while imported copy is non-builtIn!
        orig_mini = client.get("/api/projects/mini-agent?workspace=practice-a").json()
        assert orig_mini["builtIn"] is True
        copied_mini = client.get(f"/api/projects/{bi_data['courseIds'][0]}?workspace=practice-a").json()
        assert copied_mini["builtIn"] is False
        assert copied_mini["knowledgePack"] == bi_data["zoneId"]

    with sqlite3.connect(profile / "learning.db") as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (14,)
