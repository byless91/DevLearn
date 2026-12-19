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


def test_doc_target_ssrf_redirects_and_fetch_errors(monkeypatch):
    import ipaddress

    public_ip = [ipaddress.ip_address("93.184.216.34")]
    monkeypatch.setattr(project_sources, "doc_resolve_ips", lambda _host: public_ip)

    assert project_sources.parse_doc_target("https://docs.python.org/3/library/asyncio.html#coroutines") == (
        "https://docs.python.org/3/library/asyncio.html"
    )
    assert project_sources.parse_doc_target("https://docs.python.org:443/3/") == "https://docs.python.org:443/3/"

    # Scheme, credentials, non-443 port, localhost/.local, IP literals.
    for bad_url in (
        "http://docs.python.org/3/library/asyncio.html",
        "https://user:pass@docs.python.org/3/",
        "https://docs.python.org:8443/3/",
        "https://localhost/docs",
        "https://service.local/docs",
        "https://app.localhost/docs",
        "https://intranet/docs",
        "https://127.0.0.1/docs",
        "https://192.168.1.10/docs",
        "https://169.254.169.254/latest/meta-data/",
        "https://[::1]/docs",
        "https://8.8.8.8/docs",
        "https://docs.python.org/3/\r\nInjected: 1",
    ):
        with pytest.raises(HTTPException) as exc:
            project_sources.parse_doc_target(bad_url)
        assert exc.value.status_code == 422, bad_url

    # DNS returning private, loopback, link-local, IPv4-mapped loopback, or empty list must be rejected.
    for bad_ips in (
        [],
        [ipaddress.ip_address("127.0.0.1")],
        [ipaddress.ip_address("10.0.0.8")],
        [ipaddress.ip_address("169.254.169.254")],
        [ipaddress.ip_address("93.184.216.34"), ipaddress.ip_address("192.168.0.1")],
        [ipaddress.ip_address("::ffff:127.0.0.1")],
    ):
        monkeypatch.setattr(project_sources, "doc_resolve_ips", lambda _host, ips=bad_ips: ips)
        with pytest.raises(HTTPException) as exc:
            project_sources.parse_doc_target("https://docs.example.com/guide")
        assert exc.value.status_code == 422, bad_ips

    # Redirect handler: blocks unsafe target and caps at 3 hops.
    monkeypatch.setattr(
        project_sources,
        "doc_resolve_ips",
        lambda host: [ipaddress.ip_address("10.0.0.2")] if host == "internal.example.com" else public_ip,
    )
    for unsafe_hop in (
        "http://docs.python.org/3/",
        "https://127.0.0.1/secret",
        "https://internal.example.com/admin",
    ):
        handler = project_sources._SafeDocRedirectHandler()
        with pytest.raises(project_sources.SSRFRedirectError):
            handler.redirect_request(None, None, 302, "Found", {}, unsafe_hop)

    class _DummyReq:
        full_url = "https://docs.python.org/3/"
        type = "https"
        origin_req_host = "docs.python.org"
        unredirected_hdrs = {}
        headers = {}
        data = None

        def get_method(self):
            return "GET"

        def get_full_url(self):
            return self.full_url

    hop_handler = project_sources._SafeDocRedirectHandler(max_redirects=3)
    for hop in range(3):
        hop_handler.redirect_request(_DummyReq(), None, 302, "Found", {}, f"https://docs.python.org/hop/{hop}")
    with pytest.raises(project_sources.SSRFRedirectError):
        hop_handler.redirect_request(_DummyReq(), None, 302, "Found", {}, "https://docs.python.org/hop/4")

    # Fetch error & Content-Type & size limit mapping.
    monkeypatch.setattr(project_sources, "doc_resolve_ips", lambda _host: public_ip)
    url = "https://docs.python.org/3/library/asyncio.html"

    class _FakeResponse:
        def __init__(self, body: bytes, content_type: str, final_url: str = url):
            self._body = body
            self.headers = {"Content-Type": content_type}
            self._final_url = final_url

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def geturl(self):
            return self._final_url

        def read(self, n=-1):
            return self._body if n < 0 else self._body[:n]

    class _FakeOpener:
        def __init__(self, result):
            self.result = result

        def open(self, req, timeout=None):
            if isinstance(self.result, Exception):
                raise self.result
            return self.result

    monkeypatch.setattr(
        project_sources,
        "build_opener",
        lambda *_a, **_k: _FakeOpener(_FakeResponse(b"%PDF-1.7", "application/pdf")),
    )
    with pytest.raises(HTTPException) as pdf_exc:
        project_sources.fetch_doc_bytes(url)
    assert pdf_exc.value.status_code == 422

    monkeypatch.setattr(
        project_sources,
        "build_opener",
        lambda *_a, **_k: _FakeOpener(_FakeResponse(b"x" * (project_sources.MAX_DOC_HTML_BYTES + 10), "text/html")),
    )
    with pytest.raises(HTTPException) as big_exc:
        project_sources.fetch_doc_bytes(url)
    assert big_exc.value.status_code == 422

    for err, expected_status in (
        (HTTPError(url, 404, "Not Found", {}, io.BytesIO(b"")), 404),
        (HTTPError(url, 403, "Forbidden", {}, io.BytesIO(b"")), 422),
        (HTTPError(url, 429, "Too Many Requests", {}, io.BytesIO(b"")), 429),
        (HTTPError(url, 502, "Bad Gateway", {}, io.BytesIO(b"")), 502),
        (URLError("connection timed out"), 502),
    ):
        monkeypatch.setattr(project_sources, "build_opener", lambda *_a, e=err, **_k: _FakeOpener(e))
        with pytest.raises(HTTPException) as exc:
            project_sources.fetch_doc_bytes(url)
        assert exc.value.status_code == expected_status


def test_doc_html_markdown_extraction_truncation_and_empty_shell():
    sample_html = """<!doctype html>
    <html>
      <head>
        <title>asyncio &mdash; Asynchronous I/O</title>
        <style>.hidden { display: none; }</style>
        <script>window.__BOOT__ = "SECRET_SCRIPT_NOISE";</script>
      </head>
      <body>
        <nav><a href="/">Home</a><a href="/index">NAV_NOISE_ITEM</a></nav>
        <main>
          <h1>asyncio — Asynchronous I/O</h1>
          <p>asyncio is a library to write concurrent code using the <code>async/await</code> syntax &amp; event loops.</p>
          <ul>
            <li>Run coroutines concurrently with TaskGroup and create_task.</li>
            <li>Control subprocesses and network IO without blocking threads.</li>
          </ul>
          <pre><code>import asyncio
async def main():
    print("hello asyncio")
asyncio.run(main())</code></pre>
        </main>
        <footer>Copyright Footer Noise</footer>
      </body>
    </html>
    """.encode("utf-8")

    title, text = project_sources.extract_doc_text(sample_html, "text/html")
    assert title == "asyncio — Asynchronous I/O"
    assert "SECRET_SCRIPT_NOISE" not in text
    assert "NAV_NOISE_ITEM" not in text
    assert "Copyright Footer Noise" not in text
    assert "# asyncio — Asynchronous I/O" in text
    assert "`async/await`" in text and "& event loops" in text
    assert "asyncio.run(main())" in text

    # JS-only shell (< 80 non-whitespace chars) is rejected with helpful 422 message.
    js_shell = b"<html><head><title>App</title></head><body><div id='root'>Loading...</div><script>boot()</script></body></html>"
    with pytest.raises(HTTPException) as empty_exc:
        project_sources.extract_doc_text(js_shell, "text/html")
    assert empty_exc.value.status_code == 422
    assert "复制关键段落" in str(empty_exc.value.detail)

    # Markdown / plain text extraction and 32 KiB truncation with notice.
    long_md = ("# Spec Guide\n\n" + ("Line with asynchronous tool execution details.\n" * 1200)).encode("utf-8")
    md_title, truncated = project_sources.extract_doc_text(long_md, "text/markdown")
    assert md_title == "Spec Guide"
    assert len(truncated.encode("utf-8")) <= project_sources.MAX_FILE_BYTES
    assert truncated.endswith(project_sources.DOC_TRUNCATION_NOTE)


def test_doc_source_preview_apply_replace_cancel_and_tutor_reference(tmp_path, monkeypatch):
    import ipaddress
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    monkeypatch.setattr(
        project_sources,
        "doc_resolve_ips",
        lambda _host: [ipaddress.ip_address("93.184.216.34")],
    )

    doc_url = "https://docs.python.org/3/library/asyncio.html"
    doc_html = """<!doctype html>
    <html>
      <head><title>asyncio — Asynchronous I/O</title></head>
      <body>
        <main>
          <h1>asyncio — Asynchronous I/O</h1>
          <p>Coroutines declared with the async/await syntax are the preferred way of writing asyncio applications in Python.</p>
          <p>Use asyncio.run(main()) to execute the top-level coroutine entry point and manage the event loop cleanly.</p>
        </main>
      </body>
    </html>
    """.encode("utf-8")

    monkeypatch.setattr(
        project_sources,
        "doc_fetch",
        lambda url, *, max_bytes=project_sources.MAX_DOC_HTML_BYTES: (doc_html, "text/html; charset=utf-8", url),
    )
    monkeypatch.setattr(
        project_sources,
        "github_fetch",
        lambda url, **_k: (
            b'{"default_branch":"main"}'
            if url.endswith("/demo/repo")
            else b'{"tree":[{"path":"README.md","type":"blob","size":24}]}'
            if "git/trees" in url
            else b"# Old GitHub Repo\nNotes.\n"
        ),
    )

    path = "/api/projects/mini-agent/digest"
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        # First apply a GitHub digest, then atomically replace it with a static doc digest.
        old_gh = use_digest(client, path, {"kind": "github", "target": "https://github.com/demo/repo"})
        assert old_gh.status_code == 200, old_gh.text
        assert old_gh.json()["sourceType"] == "github"

        applied = use_digest(client, path, {"kind": "doc", "target": doc_url})
        assert applied.status_code == 200, applied.text
        digest = applied.json()
        assert digest["sourceType"] == "doc"
        assert digest["sourceRef"] == "asyncio — Asynchronous I/O（docs.python.org）"
        assert digest["target"] == doc_url
        assert len(digest["files"]) == 1
        doc_rel_path = digest["files"][0]["path"]
        assert doc_rel_path == "docs.python.org/3/library/asyncio.md"
        assert digest["files"][0]["reason"] == "参考文档"

        # Offline tutor run with @ reference to the extracted doc file.
        run_resp = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": "practice-a",
                "step": "tools",
                "packVersion": "1.0.0",
                "question": "asyncio.run 在工具调用里怎么用？",
                "projectDigestVersion": digest["fetchedAt"],
                "references": [{"kind": "project_file", "id": doc_rel_path}],
            },
        )
        assert run_resp.status_code == 200, run_resp.text
        state, _ = outcome(client, run_resp.json()["runId"])
        assert state["status"] == "completed"
        assert state["context"]["projectDigest"]["sourceType"] == "doc"
        assert doc_rel_path in state["text"]
        assert "已读取参考文档" in state["text"]

        # Cancel during an in-flight doc preview leaves existing digest intact.
        called, release = Event(), Event()

        def slow_doc_fetch(url, *, max_bytes=project_sources.MAX_DOC_HTML_BYTES):
            called.set()
            assert release.wait(5)
            return doc_html, "text/html", url

        monkeypatch.setattr(project_sources, "doc_fetch", slow_doc_fetch)
        with ThreadPoolExecutor() as pool:
            read = {"readId": str(uuid.uuid4())}
            fut = pool.submit(
                client.post,
                path + "/preview",
                json={**read, "kind": "doc", "target": doc_url, "expected": digest["fetchedAt"]},
            )
            try:
                assert called.wait(5)
                assert client.post(path + "/cancel", json=read).status_code == 200
            finally:
                release.set()
            assert fut.result().status_code == 409
            assert client.get(path).json() == digest

    # Persists across server restart.
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        reloaded = client.get(path).json()
        assert reloaded["sourceType"] == "doc"
        assert reloaded["files"][0]["path"] == "docs.python.org/3/library/asyncio.md"


def test_preview_apply_selective_paths_validation_recovery_and_target_semantics(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    sample = tmp_path / "selective-repo"
    (sample / "src").mkdir(parents=True)
    (sample / "README.md").write_text("# Selective Repo\nOverview.\n", encoding="utf-8")
    (sample / "package.json").write_text('{"name":"selective-repo"}\n', encoding="utf-8")
    (sample / "src" / "main.py").write_text("def run():\n    return 42\n", encoding="utf-8")

    path = "/api/projects/vibe-coding-starter/digest"
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        read_id = str(uuid.uuid4())
        preview_resp = client.post(
            path + "/preview",
            json={"readId": read_id, "kind": "local", "target": str(sample), "expected": None},
        )
        assert preview_resp.status_code == 200, preview_resp.text
        preview_data = preview_resp.json()
        token = preview_data["token"]
        assert [f["path"] for f in preview_data["files"]] == ["README.md", "package.json", "src/main.py"]

        # 1. Empty selectedPaths returns 422 and preserves pending preview.
        empty_resp = client.post(
            path + "/apply",
            json={"readId": read_id, "token": token, "selectedPaths": []},
        )
        assert empty_resp.status_code == 422
        assert "请至少保留 1 个文件" in empty_resp.json()["detail"]

        # 2. Unknown or traversal path returns 422 and preserves pending preview.
        unknown_resp = client.post(
            path + "/apply",
            json={"readId": read_id, "token": token, "selectedPaths": ["README.md", "src/missing.py"]},
        )
        assert unknown_resp.status_code == 422
        assert "不在当前预览清单中" in unknown_resp.json()["detail"]

        bad_path_resp = client.post(
            path + "/apply",
            json={"readId": read_id, "token": token, "selectedPaths": ["../escape.txt"]},
        )
        assert bad_path_resp.status_code == 422

        # 3. Retry with valid subset (with duplicate & out-of-order) succeeds using the same pending preview.
        subset_resp = client.post(
            path + "/apply",
            json={"readId": read_id, "token": token, "selectedPaths": ["src/main.py", "README.md", "README.md"]},
        )
        assert subset_resp.status_code == 200, subset_resp.text
        subset_digest = subset_resp.json()
        assert [f["path"] for f in subset_digest["files"]] == ["README.md", "src/main.py"]
        assert subset_digest["tree"].splitlines() == ["README.md", "src/main.py"]
        expected_bytes = sum(f["bytes"] for f in preview_data["files"] if f["path"] in {"README.md", "src/main.py"})
        assert subset_digest["totalBytes"] == expected_bytes
        assert subset_digest["target"] is None
        assert client.get(path).json() == subset_digest

        # 4. Selecting all previewed files keeps target for resync.
        read_id_all = str(uuid.uuid4())
        preview_all = client.post(
            path + "/preview",
            json={"readId": read_id_all, "kind": "local", "target": str(sample), "expected": subset_digest["fetchedAt"]},
        )
        assert preview_all.status_code == 200, preview_all.text
        all_resp = client.post(
            path + "/apply",
            json={
                "readId": read_id_all,
                "token": preview_all.json()["token"],
                "selectedPaths": ["README.md", "package.json", "src/main.py"],
            },
        )
        assert all_resp.status_code == 200, all_resp.text
        all_digest = all_resp.json()
        assert [f["path"] for f in all_digest["files"]] == ["README.md", "package.json", "src/main.py"]
        assert all_digest["target"] == str(sample)

        # 5. Omitted selectedPaths remains 100% backward compatible.
        read_id_compat = str(uuid.uuid4())
        preview_compat = client.post(
            path + "/preview",
            json={"readId": read_id_compat, "kind": "local", "target": str(sample), "expected": all_digest["fetchedAt"]},
        )
        assert preview_compat.status_code == 200, preview_compat.text
        compat_resp = client.post(
            path + "/apply",
            json={"readId": read_id_compat, "token": preview_compat.json()["token"]},
        )
        assert compat_resp.status_code == 200, compat_resp.text
        compat_digest = compat_resp.json()
        assert [f["path"] for f in compat_digest["files"]] == ["README.md", "package.json", "src/main.py"]
        assert compat_digest["target"] == str(sample)
