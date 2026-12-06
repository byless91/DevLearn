import hashlib
import io
import json
import sqlite3
import uuid
import zipfile

from fastapi.testclient import TestClient

from backend.app.course import Manifest
from backend.app.knowledge import CustomZoneDocument
from backend.app.knowledge_notes import RESOURCES_COMMENT_RE
from backend.app.main import app
from backend.app.zone_bundles import ZoneBundleManifest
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
        assert "自动剥离" in bs["privacyNotice"]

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
        # (e) Progress via API, plus local binding path & project digest in SQLite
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

    # Zero SQLite schema migrations: PRAGMA user_version stays 12.
    with sqlite3.connect(profile / "learning.db") as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (12,)
