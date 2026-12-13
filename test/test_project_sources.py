import io
import json
import sqlite3
import uuid
from urllib.error import HTTPError, URLError

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.app import project_sources
from backend.app.main import app
from test_runs import outcome, use_digest
from test_security import BASE
from test_workspaces import pair


def test_db_v8_to_v9_migration_and_github_parser(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    profile.mkdir()
    with sqlite3.connect(profile / "learning.db") as db:
        db.executescript("""
        PRAGMA user_version=8;
        CREATE TABLE progress (workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step));
        CREATE TABLE custom_zones (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL);
        INSERT INTO progress VALUES('practice-a','tools','completed');
        """)
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.get("/api/projects/vibe-coding-starter/digest").json() is None

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (14,)
        assert db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='project_digests'"
        ).fetchone() == ("project_digests",)
        assert db.execute(
            "SELECT status FROM progress WHERE workspace='practice-a' AND step='tools'"
        ).fetchone() == ("completed",)

    repo = project_sources.parse_github_target("https://github.com/octocat/hello-world.git")
    assert (repo.owner, repo.repo, repo.kind, repo.ref, repo.subpath) == (
        "octocat", "hello-world", "repo", None, "",
    )
    tree = project_sources.parse_github_target("https://github.com/octocat/hello-world/tree/main/packages/core")
    assert (tree.kind, tree.ref, tree.subpath, tree.display_ref) == (
        "tree", "main", "packages/core", "octocat/hello-world/packages/core",
    )
    blob = project_sources.parse_github_target("https://github.com/octocat/hello-world/blob/v1.2/src/app.py")
    assert (blob.kind, blob.ref, blob.subpath) == ("blob", "v1.2", "src/app.py")

    for bad_url in (
        "http://github.com/octocat/hello-world",
        "https://gitlab.com/octocat/hello-world",
        "https://127.0.0.1/octocat/hello-world",
        "https://github.com/octocat/hello-world?tab=readme",
        "https://github.com/octocat/hello-world/tree/main/../secret",
        "https://github.com/octocat/hello-world/issues/1",
        "https://user:pass@github.com/octocat/hello-world",
        "https://github.com/only-owner",
    ):
        with pytest.raises(HTTPException) as exc:
            project_sources.parse_github_target(bad_url)
        assert exc.value.status_code == 422, bad_url

    handler = project_sources._SafeGitHubRedirectHandler()
    for bad_redirect in (
        "https://evil.example.com/payload",
        "http://127.0.0.1:8000/internal",
        "http://api.github.com/repos/octocat/hello-world",
    ):
        with pytest.raises(project_sources.SSRFRedirectError):
            handler.redirect_request(None, None, 302, "Found", {}, bad_redirect)


def test_heuristic_selector_priority_skip_and_budgets():
    files_data = {
        "README.md": b"# Demo Project\nRead me first.\n",
        "pyproject.toml": b"[project]\nname = 'demo'\n",
        "src/main.py": b"def main():\n    return 'ok'\n",
        "src/helper.py": b"def helper():\n    return 1\n",
        "node_modules/pkg/index.js": b"module.exports = {};\n",
        ".git/HEAD": b"ref: refs/heads/main\n",
        "dist/bundle.js": b"console.log('built');\n",
        "pnpm-lock.yaml": b"lockfileVersion: '9.0'\n",
        "assets/logo.png": b"\x89PNG\r\n\x1a\n",
        "src/binary.dat": b"abc\x00def",
        "src/invalid_utf8.txt": b"\xff\xfe\xfd",
        "src/huge.py": b"x" * (project_sources.MAX_FILE_BYTES + 10),
        ".env": b"DOCODE_API_KEY=must-never-leak\n",
        ".env.local": b"SECRET=local-secret\n",
        ".env.production": b"SECRET=prod-secret\n",
        ".env.example": b"DOCODE_API_KEY=replace-me\n",
        "certs/server.key": b"-----BEGIN PRIVATE KEY-----\nabc\n",
        "certs/ca.pem": b"-----BEGIN CERTIFICATE-----\nabc\n",
        "credentials.json": b'{"token":"secret"}\n',
        ".npmrc": b"//registry.npmjs.org/:_authToken=secret\n",
        "id_rsa": b"-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n",
        "secret.txt": b"do not include",
    }
    entries = [(path, len(raw)) for path, raw in files_data.items()]
    tree, selected = project_sources.select_project_files(
        entries,
        lambda rel: files_data.get(rel),
        exclude_paths=["secret.txt"],
    )
    paths = [item["path"] for item in selected]
    assert paths == ["README.md", "pyproject.toml", "src/main.py", ".env.example", "src/helper.py"]
    assert [item["reason"] for item in selected] == ["项目说明", "项目配置", "核心入口", "核心源码", "核心源码"]
    assert "node_modules" not in tree and "pnpm-lock.yaml" not in tree and "secret.txt" not in tree
    for blocked in (".env\n", ".env.local", ".env.production", "certs/server.key", "certs/ca.pem", "credentials.json", ".npmrc", "id_rsa"):
        assert blocked not in tree, blocked

    # Hard budget: <= 12 files and <= 64 KiB total bytes.
    many_data = {f"src/mod_{i:02d}.py": (f"# module {i}\n" + "a" * 7000).encode("utf-8") for i in range(20)}
    _, bounded = project_sources.select_project_files(
        [(path, len(raw)) for path, raw in many_data.items()],
        lambda rel: many_data.get(rel),
    )
    assert len(bounded) <= project_sources.MAX_FILES
    assert sum(item["bytes"] for item in bounded) <= project_sources.MAX_TOTAL_BYTES
    assert len(bounded) == 9  # 9 * ~7013 B = ~63 KiB <= 64 KiB, 10th would exceed 64 KiB


def test_github_fetch_error_mapping(monkeypatch):
    class FailingOpener:
        def __init__(self, error):
            self.error = error

        def open(self, req, timeout=None):
            raise self.error

    url = "https://api.github.com/repos/octocat/hello-world"
    monkeypatch.setattr(
        project_sources,
        "build_opener",
        lambda *_a, **_k: FailingOpener(HTTPError(url, 429, "Too Many Requests", {}, io.BytesIO(b""))),
    )
    with pytest.raises(HTTPException) as rate_exc:
        project_sources.fetch_github_bytes(url)
    assert rate_exc.value.status_code == 429

    monkeypatch.setattr(
        project_sources,
        "build_opener",
        lambda *_a, **_k: FailingOpener(HTTPError(url, 404, "Not Found", {}, io.BytesIO(b""))),
    )
    with pytest.raises(HTTPException) as not_found_exc:
        project_sources.fetch_github_bytes(url)
    assert not_found_exc.value.status_code == 404

    monkeypatch.setattr(
        project_sources,
        "build_opener",
        lambda *_a, **_k: FailingOpener(URLError("timed out")),
    )
    with pytest.raises(HTTPException) as net_exc:
        project_sources.fetch_github_bytes(url)
    assert net_exc.value.status_code == 502

    monkeypatch.setattr(
        project_sources,
        "build_opener",
        lambda *_a, **_k: FailingOpener(project_sources.SSRFRedirectError("blocked")),
    )
    with pytest.raises(HTTPException) as ssrf_exc:
        project_sources.fetch_github_bytes(url)
    assert ssrf_exc.value.status_code == 422


def test_github_sync_mock_repo_tree_blob_and_restart(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    responses = {
        "https://api.github.com/repos/demo/agent": json.dumps({"default_branch": "main"}).encode("utf-8"),
        "https://api.github.com/repos/demo/agent/git/trees/main?recursive=1": json.dumps({
            "tree": [
                {"path": "README.md", "type": "blob", "size": 30},
                {"path": "package.json", "type": "blob", "size": 40},
                {"path": "src/index.ts", "type": "blob", "size": 45},
                {"path": "src/util.ts", "type": "blob", "size": 35},
                {"path": "node_modules/x/a.js", "type": "blob", "size": 20},
                {"path": "package-lock.json", "type": "blob", "size": 200},
            ]
        }).encode("utf-8"),
        "https://raw.githubusercontent.com/demo/agent/main/README.md": b"# Demo Agent\nOverview.\n",
        "https://raw.githubusercontent.com/demo/agent/main/package.json": b'{"name":"demo-agent"}\n',
        "https://raw.githubusercontent.com/demo/agent/main/src/index.ts": b"export function run() { return 1; }\n",
        "https://raw.githubusercontent.com/demo/agent/main/src/util.ts": b"export const version = '1.0';\n",
    }

    def fake_fetch(url: str, *, accept: str = "", max_bytes: int = 0) -> bytes:
        if url not in responses:
            raise HTTPException(404, "not found")
        return responses[url]

    monkeypatch.setattr(project_sources, "github_fetch", fake_fetch)

    with TestClient(app, base_url=BASE) as client:
        assert client.post(
            "/api/projects/vibe-coding-starter/digest/preview",
            json={"kind": "github", "target": "https://github.com/demo/agent"},
            headers={"Origin": BASE},
        ).status_code == 403
        pair(client)
        assert client.post(
            "/api/projects/vibe-coding-starter/digest/preview",
            json={"kind": "github", "target": "https://github.com/demo/agent"},
            headers={"X-CSRF-Token": "invalid"},
        ).status_code == 403

        # 1. Full repo sync
        repo_sync = use_digest(
            client, "/api/projects/vibe-coding-starter/digest",
            json={"kind": "github", "target": "https://github.com/demo/agent"},
        )
        assert repo_sync.status_code == 200, repo_sync.text
        digest = repo_sync.json()
        assert digest["sourceType"] == "github"
        assert digest["sourceRef"] == "demo/agent"
        assert [f["path"] for f in digest["files"]] == [
            "README.md", "package.json", "src/index.ts", "src/util.ts",
        ]

        # 2. Subdirectory (/tree/<ref>/<subpath>) sync
        tree_sync = use_digest(
            client, "/api/projects/vibe-coding-starter/digest",
            json={"kind": "github", "target": "https://github.com/demo/agent/tree/main/src"},
        )
        assert tree_sync.status_code == 200, tree_sync.text
        tree_digest = tree_sync.json()
        assert tree_digest["sourceRef"] == "demo/agent/src"
        assert tree_digest["target"] == "https://github.com/demo/agent/tree/main/src"
        assert [f["path"] for f in tree_digest["files"]] == ["index.ts", "util.ts"]

        # 3. Single file (/blob/<ref>/<filepath>) sync
        blob_sync = use_digest(
            client, "/api/projects/vibe-coding-starter/digest",
            json={"kind": "github", "target": "https://github.com/demo/agent/blob/main/src/index.ts"},
        )
        assert blob_sync.status_code == 200, blob_sync.text
        blob_digest = blob_sync.json()
        assert [f["path"] for f in blob_digest["files"]] == ["src/index.ts"]

    # Persists across server restart
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        loaded = client.get("/api/projects/vibe-coding-starter/digest")
        assert loaded.status_code == 200
        assert loaded.json()["files"] == blob_digest["files"]
        removed = client.request("DELETE", "/api/projects/vibe-coding-starter/digest", json={"expected": client.get("/api/projects/vibe-coding-starter/digest").json()["fetchedAt"]})
        assert removed.status_code == 200 and removed.json() == {"removed": True}
        assert client.get("/api/projects/vibe-coding-starter/digest").json() is None


def test_local_readonly_sync_persists_and_guides_offline_tutor(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    sample = tmp_path / "sample-repo"
    (sample / "src").mkdir(parents=True)
    (sample / "node_modules" / "dep").mkdir(parents=True)
    (sample / "README.md").write_text("# Sample Repo\nArchitecture notes.\n", encoding="utf-8")
    (sample / "package.json").write_text('{"name":"sample-repo"}\n', encoding="utf-8")
    (sample / "src" / "main.py").write_text("def run_loop():\n    return 'ready'\n", encoding="utf-8")
    (sample / "node_modules" / "dep" / "index.js").write_text("module.exports = 1;\n", encoding="utf-8")
    (sample / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n", encoding="utf-8")
    (sample / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (sample / "secret.env").write_text("TOKEN=secret\n", encoding="utf-8")

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        synced = use_digest(
            client, "/api/projects/vibe-coding-starter/digest",
            json={"kind": "local", "target": str(sample), "excludePaths": ["secret.env"]},
        )
        assert synced.status_code == 200, synced.text
        digest = synced.json()
        assert digest["sourceType"] == "local"
        assert [f["path"] for f in digest["files"]] == ["README.md", "package.json", "src/main.py"]

        # Offline tutor run attaches metadata-only projectDigest and cites read files.
        run_resp = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "project": "vibe-coding-starter",
                "step": "spec-first",
                "workspace": "practice-a",
                "packVersion": "1.0.0",
                "question": "帮我按项目源码梳理入口结构",
            },
        )
        assert run_resp.status_code == 200, run_resp.text
        state, _ = outcome(client, run_resp.json()["runId"])
        assert state["status"] == "completed"
        assert state["context"]["projectDigest"]["fileCount"] == 3
        assert "README.md" in state["text"] and "src/main.py" in state["text"]


def test_author_resources_link_driven_publish_and_optional_real_mode_boundary(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(profile))
    monkeypatch.delenv("DOCODE_API_KEY", raising=False)
    sample = tmp_path / "course-project"
    sample.mkdir()
    (sample / "README.md").write_text("# Link Course Repo\n", encoding="utf-8")

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post("/api/author/drafts", json={"knowledgePack": "agent-development"})
        assert created.status_code == 200, created.text
        draft = created.json()
        doc = draft["document"]
        doc["title"] = "项目链接驱动实战课"
        doc["objective"] = "结合开源仓库与视频讲解拆解架构。"
        # Leave source/rights empty on purpose to verify link-driven defaults!
        doc["source"] = ""
        doc["rights"] = ""
        doc["resources"] = [
            {
                "title": "主示例仓库",
                "url": "https://github.com/octocat/hello-world",
                "kind": "github",
                "note": "重点看入口循环",
            },
            {
                "title": "拆解视频",
                "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "kind": "video",
                "note": "第 12 分钟讲调度",
            },
        ]
        doc["chapters"][0]["title"] = "定位主入口"
        doc["chapters"][0]["objective"] = "读完仓库入口说明并定位主循环入口。"
        doc["chapters"][0]["markdown"] = "先浏览项目说明与核心入口文件，梳理调用主线。"
        doc["chapters"][0]["knowledgeIds"] = ["loop"]
        doc["chapters"][0]["exercise"] = {
            "prompt": "阅读仓库说明后，第一步应定位哪个核心文件？",
            "answer": "先读 README.md，再定位主入口文件。",
            "rationale": "正文提示先浏览项目说明与核心入口文件。",
        }
        doc["chapters"][0]["resources"] = [
            {
                "title": "架构参考文档",
                "url": "https://docs.python.org/3/",
                "kind": "doc",
                "note": "参考标准库章节",
            }
        ]
        saved = client.post(
            f"/api/author/drafts/{draft['id']}",
            json={"revision": draft["revision"], "document": doc},
        )
        assert saved.status_code == 200, saved.text
        saved_rev = saved.json()["revision"]
        preview = client.post(
            f"/api/author/drafts/{draft['id']}/publication",
            json={"revision": saved_rev},
        )
        assert preview.status_code == 200, preview.text
        preview_data = preview.json()
        assert preview_data["issues"] == [], preview_data["issues"]
        assert preview_data["pack"]["source"]
        assert preview_data["pack"]["rights"]
        published = client.post(
            f"/api/author/drafts/{draft['id']}/publish",
            json={"revision": saved_rev, "token": preview_data["token"]},
        )
        assert published.status_code == 200, published.text
        slug = published.json()["publishedId"]
        version = preview_data["pack"]["version"]

        course = client.get(f"/api/projects/{slug}?workspace=practice-a").json()
        assert len(course["resources"]) == 2
        assert len(course["lessons"][0]["resources"]) == 1
        assert course["lessons"][0]["resources"][0]["kind"] == "doc"

        # Sync local digest to the newly published custom course.
        assert use_digest(
            client, f"/api/projects/{slug}/digest",
            json={"kind": "local", "target": str(sample)},
        ).status_code == 200

        base_req = {
            "project": slug,
            "step": course["lessons"][0]["id"],
            "workspace": "practice-a",
            "packVersion": version,
        }
        # Optional mode="real" is accepted on custom courses; intercept worker.send to verify start payload with zero external calls.
        manager = app.state.manager
        starts = []
        original_send = manager.worker.send

        async def capture_send(kind, **fields):
            if kind == "start":
                starts.append(fields)
                return
            return await original_send(kind, **fields)

        monkeypatch.setattr(manager.worker, "send", capture_send)
        real_resp = client.post(
            "/api/runs",
            json={**base_req, "key": str(uuid.uuid4()), "mode": "real", "question": "请结合项目源码说明入口"},
        )
        assert real_resp.status_code == 200, real_resp.text
        rid = real_resp.json()["runId"]
        assert len(starts) == 1
        assert starts[0]["mode"] == "real"
        assert starts[0]["readOnlyCourse"] is True
        assert starts[0]["question"] == "请结合项目源码说明入口"
        assert [f["path"] for f in starts[0]["projectContext"]["files"]] == ["README.md"]
        client.portal.call(
            lambda: manager.receive({"runId": rid, "type": "failed", "payload": {"reason": "missing_credential"}})
        )
        real_state, _ = outcome(client, rid)
        assert real_state["status"] == "failed"
        assert real_state["reason"] == "missing_credential"
        assert real_state["context"]["projectDigest"]["fileCount"] == 1
        monkeypatch.setattr(manager.worker, "send", original_send)

        # Security boundaries stay strictly enforced on custom courses.
        for forbidden in (
            {"mode": "real", "exercise": True},
            {"exercise": True},
            {"testToken": str(uuid.uuid4())},
            {"disk": {"revision": "0" * 64, "tutorMode": "assist"}},
            {"mode": "real", "relation": {"from": "loop", "to": "tools", "kind": "uses"}},
        ):
            assert client.post(
                "/api/runs",
                json={**base_req, "key": str(uuid.uuid4()), **forbidden},
            ).status_code == 422

        # Removing the custom course also cleans up its project_digests row.
        removed = client.post(
            f"/api/packs/{slug}/remove",
            json={"kind": "project", "version": version},
        )
        assert removed.status_code == 200

    with sqlite3.connect(profile / "learning.db") as db:
        assert db.execute("SELECT COUNT(*) FROM project_digests WHERE scope=?", (slug,)).fetchone() == (0,)


def test_read_is_staged_scoped_single_use_and_conflict_safe(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "data"))
    sample = tmp_path / "项目 A"
    sample.mkdir()
    (sample / "README.md").write_text("PRIVATE_MARKER", encoding="utf8")
    path = "/api/projects/mini-agent/digest"
    node = "/api/knowledge/nodes/agent-development/tools/digest"
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        def stage(where, expected=None):
            read = {"readId": str(uuid.uuid4())}
            response = client.post(where + "/preview", json={
                **read, "kind": "local", "target": str(sample), "expected": expected,
            })
            assert response.status_code == 200, response.text
            assert "PRIVATE_MARKER" not in response.text and "README.md" in response.text
            return {**read, "token": response.json()["token"]}

        assert client.post(path + "/sync", json={"kind": "local", "target": str(sample)}).status_code in (404, 405)
        a, b = stage(path), stage(path)
        assert client.get(path).json() is None
        assert client.post(node + "/apply", json=a).status_code == 409
        assert client.post(path + "/apply", json={**a, "token": "invalid"}).status_code == 409
        original = client.post(path + "/apply", json=a).json()
        assert original["target"] == str(sample)
        assert client.post(path + "/apply", json=a).status_code == 409
        assert client.post(path + "/apply", json=b).status_code == 409
        discard = stage(path, original["fetchedAt"])
        assert client.post(path + "/cancel", json={"readId": discard["readId"]}).status_code == 200
        assert client.post(path + "/apply", json=discard).status_code == 409
        assert client.request("DELETE", path, json={"expected": "stale"}).status_code == 409
        assert client.get(path).json() == original
        updated = client.post(path + "/apply", json=stage(path, original["fetchedAt"])).json()
        assert updated["fetchedAt"] != original["fetchedAt"]
        monkeypatch.setattr(project_sources, "PREVIEW_TTL", 0)
        expired = stage(path, updated["fetchedAt"])
        assert client.post(path + "/apply", json=expired).status_code == 409
        assert client.get(path).json() == updated
        assert client.post("/api/runs", json={
            "key": str(uuid.uuid4()), "workspace": "practice-a", "step": "messages",
            "question": "核对", "includeFullProjectDigest": True, "projectDigestVersion": original["fetchedAt"],
        }).status_code == 409


def test_cancel_during_github_fetch_drops_late_results(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "data"))
    called, release = Event(), Event()
    urls = []

    def fetch(url, **kwargs):
        urls.append(url)
        called.set()
        assert release.wait(5)
        return b'{"default_branch":"main"}'

    monkeypatch.setattr(project_sources, "github_fetch", fetch)
    path = "/api/knowledge/nodes/agent-development/tools/digest"
    with TestClient(app, base_url=BASE) as client, ThreadPoolExecutor() as pool:
        pair(client)
        old = tmp_path / "source"
        old.mkdir()
        (old / "README.md").write_text("old")
        current = use_digest(client, path, {"kind":"local", "target":str(old)}).json()
        read = {"readId":str(uuid.uuid4())}
        result = pool.submit(client.post, path + "/preview", json={
            **read, "kind":"github", "target":"https://github.com/demo/tools", "expected":current["fetchedAt"],
        })
        try:
            assert called.wait(5)
            assert client.post(path + "/cancel", json=read).status_code == 200
        finally:
            release.set()
        assert result.result().status_code == 409
        assert len(urls) == 1 and not app.state.manager.digest_reads
        assert client.get(path).json() == current
