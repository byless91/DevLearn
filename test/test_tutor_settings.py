import http.server
import json
import sqlite3
import threading
import uuid

from fastapi.testclient import TestClient
from test_runs import outcome
from test_security import BASE
from test_workspaces import pair

from backend.app.main import app
from backend.app.tutor_settings import CREDENTIALS_FILENAME, DOCODE_ENDPOINT, docode_key

CONFIG = "/api/settings/tutor"
TEST_ENDPOINT = "/api/settings/tutor/test"
FLASH = "deepseek-v4.1-flash"
GLM = "glm-5.3-flashx"


def _start_stub_server(handler_cls):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


def test_probe_connects_only_to_resolved_public_addresses(monkeypatch):
    import http.client
    import ipaddress
    import socket
    import ssl

    import pytest

    from backend.app import tutor_settings

    checked = []
    connected = []

    def no_network(destination, *_args):
        connected.append(destination)
        raise OSError("local test intercept")

    def inspect_tls(connection):
        assert connection.host == "models.example.org"
        assert connection._context.check_hostname and connection._context.verify_mode == ssl.CERT_REQUIRED
        connection._create_connection((connection.host, connection.port), connection.timeout, None)

    monkeypatch.setattr(http.client.HTTPSConnection, "connect", inspect_tls)
    monkeypatch.setattr(socket, "create_connection", no_network)

    def resolve(host):
        checked.append(host)
        return [ipaddress.ip_address("93.184.216.34"), ipaddress.ip_address("2606:4700::1111")]

    monkeypatch.setattr(tutor_settings, "resolve_host_ips", resolve)
    assert not tutor_settings._probe_models_sync("https://models.example.org:444/v1", "probe-fixture").ok
    assert checked == ["models.example.org"]
    assert connected == [("93.184.216.34", 444), ("2606:4700::1111", 444)]
    for addresses in ([], ["93.184.216.34", "10.0.0.8"]):
        monkeypatch.setattr(tutor_settings, "resolve_host_ips", lambda _host: list(map(ipaddress.ip_address, addresses)))
        with pytest.raises(tutor_settings.ProviderSSRFError):
            tutor_settings._probe_models_sync("https://models.example.org/v1", "probe-fixture")
    assert len(connected) == 2


def test_model_and_skill_preferences_stay_local(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    fake = "sk-P4_SECRET_SERVER_FIXTURE_9a2f"
    monkeypatch.setenv("DOCODE_API_KEY", fake)
    with TestClient(app, base_url=BASE) as client:
        assert client.get(CONFIG).status_code == 403
        pair(client)
        loaded = client.get(CONFIG).json()
        assert loaded["credentialConfigured"] is True
        assert loaded["credentialSource"] == "env"
        assert loaded["credentialMask"] == "sk-••••9a2f"
        assert loaded["provider"] == "do-code"
        assert loaded["providerLabel"] == "DoCode"
        assert [preset["id"] for preset in loaded["presets"]] == [
            "openai", "deepseek", "ollama", "do-code", "custom",
        ]
        assert loaded["skill"]["id"] == "guided-hints"
        assert loaded["skill"]["version"] == "1.1.0"
        assert loaded["preferences"] == {
            "provider": "do-code",
            "baseUrl": DOCODE_ENDPOINT,
            "modelId": FLASH,
            "contextWindow": 32768,
            "skillEnabled": True,
            "expressionStyle": "plain",
            "inputPricePer1M": None,
            "outputPricePer1M": None,
            "priceCurrency": "CNY",
        }
        assert [item["id"] for item in loaded["models"]] == [FLASH, GLM]
        assert {item["gateway"] for item in loaded["models"]} == {"untested"}
        assert fake not in json.dumps(loaded)
        assert client.post(CONFIG, json={"modelId": "   "}).status_code == 422
        assert client.post(CONFIG, json={"baseUrl": "http://example.invalid/v1"}).status_code == 422
        assert client.post(CONFIG, json={"modelId": GLM}, headers={"X-CSRF-Token": "wrong"}).status_code == 403
        saved = client.post(CONFIG, json={"modelId": GLM, "skillEnabled": True})
        assert saved.status_code == 200 and fake not in saved.text
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.get(CONFIG).json()["preferences"] == {
            "provider": "do-code",
            "baseUrl": DOCODE_ENDPOINT,
            "modelId": GLM,
            "contextWindow": 32768,
            "skillEnabled": True,
            "expressionStyle": "plain",
            "inputPricePer1M": None,
            "outputPricePer1M": None,
            "priceCurrency": "CNY",
        }
        report = client.post("/api/runs", json={"key": str(uuid.uuid4()), "selection": "P4_PRIVATE_MARKER"})
        state, events = outcome(client, report.json()["runId"])
        assert fake not in json.dumps([state, events])
        assert "可观察结果" in state["text"]
        assert state["execution"]["skillVersion"] == "1.1.0" and state["execution"]["model"] is None
        client.post(CONFIG, json={"modelId": GLM, "skillEnabled": False})
        report = client.post("/api/runs", json={"key": str(uuid.uuid4())})
        state, _ = outcome(client, report.json()["runId"])
        assert "先验证一个可观察结果" not in state["text"]
        log = (tmp_path / "profile/runs.jsonl").read_text(encoding="utf-8")
        assert all(marker not in log for marker in (fake, "P4_PRIVATE_MARKER"))
        assert all(json.loads(line)["cost"] is None for line in log.splitlines())


def test_credential_uses_exact_endpoint_and_literal_only(tmp_path, monkeypatch):
    from pathlib import Path
    monkeypatch.delenv("DOCODE_API_KEY", raising=False)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    directory = tmp_path / ".pi" / "agent"
    directory.mkdir(parents=True)
    path = directory / "models.json"
    assert docode_key() is None
    cases = [
        ("https://example.invalid", "fixture", None),
        ("https://docode.cc/v1", "!must-not-run", None),
        ("https://docode.cc/v1", "$MUST_NOT_RESOLVE", None),
        ("https://docode.cc/v1", "fixture-literal", "fixture-literal"),
    ]
    for url, key, expected in cases:
        path.write_text(json.dumps({"providers": {"do-code": {"baseUrl": url, "apiKey": key}}}))
        assert docode_key() == expected


def test_legacy_preferences_row_isolated_credentials_and_ssrf_validation(tmp_path, monkeypatch):
    data_dir = tmp_path / "profile"
    data_dir.mkdir(parents=True)
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(data_dir))
    for env_key in ("OPENAI_API_KEY", "DEEPSEEK_API_KEY", "DOCODE_API_KEY", "DEVLEARN_API_KEY"):
        monkeypatch.delenv(env_key, raising=False)

    # Seed a legacy tutor_preferences row with only {modelId, skillEnabled}.
    with sqlite3.connect(data_dir / "learning.db") as db:
        db.executescript(
            """
            PRAGMA user_version=11;
            CREATE TABLE tutor_preferences (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
            INSERT INTO tutor_preferences VALUES(1, '{"modelId":"glm-5.3-flashx","skillEnabled":false}');
            """
        )

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.portal.call(
            lambda: app.state.manager.history.db.execute("PRAGMA user_version").fetchone()[0]
        ) == 15

        loaded = client.get(CONFIG).json()
        assert loaded["skill"]["id"] == "guided-hints"
        assert loaded["skill"]["version"] == "1.1.0"
        assert loaded["preferences"] == {
            "provider": "do-code",
            "baseUrl": DOCODE_ENDPOINT,
            "modelId": GLM,
            "contextWindow": 32768,
            "skillEnabled": False,
            "expressionStyle": "plain",
            "inputPricePer1M": None,
            "outputPricePer1M": None,
            "priceCurrency": "CNY",
        }

        # SSRF & scheme rejections -> 422
        disallowed_urls = [
            "",
            "   ",
            "file:///etc/passwd",
            "ftp://example.com/v1",
            "javascript:alert(1)",
            "http://api.openai.com/v1",
            "http://192.168.1.10:8000/v1",
            "https://user:pass@api.openai.com/v1",
            "https://api.openai.com/v1?foo=bar",
            "https://api.openai.com/v1#frag",
            "https://169.254.169.254/latest/meta-data",
            "https://10.0.0.1/v1",
            "https://172.16.0.5/v1",
            "https://192.168.1.2/v1",
            "https://127.0.0.1:8080/v1",
            "https://[::1]/v1",
            "https://[fc00::1]/v1",
            "https://localhost/v1",
            "https://metadata.google.internal/v1",
        ]
        for bad_url in disallowed_urls:
            resp = client.post(
                CONFIG,
                json={"provider": "custom", "baseUrl": bad_url, "modelId": "demo-model", "skillEnabled": True},
            )
            assert resp.status_code == 422, f"Expected 422 for {bad_url!r}, got {resp.status_code}"

        # Reject invalid API keys
        for bad_key in ("!cmd", "$ENV_REF", "sk-has space"):
            resp = client.post(
                CONFIG,
                json={"provider": "openai", "modelId": "gpt-4.1-mini", "apiKey": bad_key},
            )
            assert resp.status_code == 422, f"Expected 422 for key {bad_key!r}"

        # Save OpenAI API key -> stored ONLY in provider-credentials.json, NEVER in learning.db or HTTP response.
        secret_openai = "sk-p15a-openai-secret-42fe"
        saved = client.post(
            CONFIG,
            json={
                "provider": "openai",
                "baseUrl": "https://api.openai.com/v1/",
                "modelId": "gpt-4.1-mini",
                "contextWindow": 128000,
                "skillEnabled": True,
                "apiKey": secret_openai, "rememberKey": True,
            },
        )
        assert saved.status_code == 200, saved.text
        assert secret_openai not in saved.text
        body = saved.json()
        assert body["preferences"]["baseUrl"] == "https://api.openai.com/v1"
        assert body["provider"] == "openai"
        assert body["providerLabel"] == "OpenAI"
        assert body["credentialConfigured"] is True
        assert body["credentialSource"] == "saved"
        assert body["credentialMask"] == "sk-••••42fe"

        creds_file = data_dir / CREDENTIALS_FILENAME
        assert creds_file.exists()
        assert secret_openai not in creds_file.read_text(encoding="utf-8")
        db_raw = client.portal.call(
            lambda: app.state.manager.history.db.execute("SELECT value FROM tutor_preferences WHERE id=1").fetchone()[0]
        )
        assert secret_openai not in db_raw
        assert "apiKey" not in db_raw

        # Switch to Ollama (local loopback) -> optional_local with credentialConfigured=True
        ollama = client.post(
            CONFIG,
            json={
                "provider": "ollama",
                "baseUrl": "http://127.0.0.1:11434/v1/",
                "modelId": "qwen2.5:7b",
                "skillEnabled": True,
            },
        )
        assert ollama.status_code == 200, ollama.text
        ollama_json = ollama.json()
        assert ollama_json["credentialConfigured"] is True
        assert ollama_json["credentialSource"] == "optional_local"
        assert ollama_json["credentialMask"] is None

        # Switch back to OpenAI and clear saved API key
        cleared = client.post(
            CONFIG,
            json={"provider": "openai", "modelId": "gpt-4.1-mini", "clearApiKey": True},
        )
        assert cleared.status_code == 200
        cleared_json = cleared.json()
        assert cleared_json["credentialConfigured"] is False
        assert cleared_json["credentialSource"] == "none"
        assert cleared_json["credentialMask"] is None
        assert json.loads(creds_file.read_text(encoding="utf-8"))["version"] == 2


def test_key_lifetime_migration_and_damaged_file(tmp_path, monkeypatch):
    from backend.app import tutor_settings as settings
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("OPENAI_API_KEY", "fixture-env-only")
    path = tmp_path / CREDENTIALS_FILENAME
    local = {"provider": "custom", "baseUrl": "http://LOCALHOST:43311/v1/", "modelId": "local"}
    token = "fixture-memory-only-1111"
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.post(CONFIG, json={**local, "apiKey": token}).json()["credentialSource"] == "temporary"
        assert not path.exists()
        assert c.post(CONFIG, json={**local, "provider": "openai"}).json()["credentialSource"] == "optional_local"
        assert c.post(CONFIG, json={**local, "baseUrl": "http://localhost:43311/v2"}).json()["credentialSource"] == "optional_local"
        assert c.post(CONFIG, json=local).json()["credentialSource"] == "temporary"
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.get(CONFIG).json()["credentialSource"] == "optional_local"
        keys = {"custom": "fixture-legacy-1111", "openai": "fixture-legacy-2222"}
        original = json.dumps({"keys": keys})
        path.write_text(original)
        assert set(c.get(CONFIG).json()["legacyProviders"]) == set(keys)
        assert c.get(CONFIG).json()["credentialSource"] == "optional_local"
        assert c.post(CONFIG, json={**local, "apiKey": token, "rememberKey": True}).status_code == 409
        migrate = CONFIG + "/legacy"
        assert c.post(migrate, json={"endpoints": {"custom": local["baseUrl"]}}).status_code == 422
        mapping = {"endpoints": {"custom": local["baseUrl"], "openai": "https://api.openai.com/v1"}}
        with monkeypatch.context() as scoped:
            def unavailable(*args, **kwargs):
                raise OSError()
            scoped.setattr(settings, "_dpapi", unavailable)
            assert c.post(migrate, json=mapping).status_code == 503
            assert path.read_text() == original
            assert c.post(CONFIG, json={**local, "apiKey": token}).status_code == 200
            assert c.post(CONFIG, json={**local, "clearApiKey": True}).status_code == 200
        assert c.post(migrate, json=mapping).json()["credentialSource"] == "saved"
        assert all(v not in path.read_text() for v in keys.values())
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.get(CONFIG).json()["credentialMask"].endswith("1111")
        assert c.post(CONFIG, json={**local, "clearApiKey": True}).json()["credentialSource"] == "optional_local"
        assert c.post(CONFIG, json={"provider": "openai"}).json()["credentialMask"].endswith("2222")
        path.write_text("damaged")
        assert c.get(CONFIG).json()["credentialWarning"]
        assert c.post(CONFIG, json={**local, "apiKey": token, "rememberKey": True}).status_code == 409
        assert path.read_text() == "damaged"
        path.write_text(original)
        assert c.post(CONFIG + "/legacy", json={"clearAll": True}).status_code == 200
        assert not path.exists()


def test_connection_probe_and_real_worker_end_to_end_via_local_stub(tmp_path, monkeypatch):
    data_dir = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(data_dir))
    for env_key in ("OPENAI_API_KEY", "DEEPSEEK_API_KEY", "DOCODE_API_KEY", "DEVLEARN_API_KEY"):
        monkeypatch.delenv(env_key, raising=False)

    expected_secret = "sk-local-stub-secret-77bb"
    seen_auths: list[str | None] = []
    requests = []
    data_dir.mkdir()
    with sqlite3.connect(data_dir / "learning.db") as seed:
        seed.execute("CREATE TABLE knowledge_notes (pack_id TEXT, node_id TEXT, markdown TEXT, "
                     "resources TEXT, updated_at TEXT, PRIMARY KEY(pack_id,node_id))")
        seed.execute("INSERT INTO knowledge_notes VALUES('agent-development','tools',?,?, 'now')",
                     ("旧库私人标记", json.dumps([{"title": "私人网址", "kind": "doc",
                                               "url": "https://example.org/private"}])))
    seed.close()

    class StubHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_GET(self):
            auth = self.headers.get("Authorization")
            seen_auths.append(auth)
            if self.path == "/redirect/models":
                self.send_response(302)
                self.send_header("Location", "https://169.254.169.254/latest/meta-data")
                self.end_headers()
                return
            if self.path == "/v1/models":
                if auth != f"Bearer {expected_secret}":
                    self.send_response(401)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": f"bad key {auth}"}).encode("utf-8"))
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(
                    json.dumps({"data": [{"id": "stub-alpha"}, {"id": "stub-beta"}]}).encode("utf-8")
                )
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            parsed = json.loads(raw) if raw else {}
            auth = self.headers.get("Authorization")
            seen_auths.append(auth)
            if self.path == "/redirect/chat/completions":
                self.send_response(307)
                self.send_header("Location", "/v1/chat/completions")
                self.end_headers()
                return
            if self.path == "/v1/chat/completions" and auth == f"Bearer {expected_secret}":
                requests.append(json.dumps(parsed, ensure_ascii=False))
                is_author = "提出学习目标、知识点关联与缺失概念建议" in json.dumps(parsed.get("messages", []), ensure_ascii=False)
                content = (
                    json.dumps(
                        {
                            "kind": "suggestion",
                            "feedback": "桩模型章节建议：依据原文配对。",
                            "objective": "配对请求 B 与结果 B",
                            "knowledgeLinks": [
                                {"nodeId": "tools", "reason": "原文描述请求与结果配对。", "quote": "请求 B 对应结果 B。"}
                            ],
                            "missingConcepts": [],
                        },
                        ensure_ascii=False,
                    )
                    if is_author
                    else "本地桩模型实时流式回答成功。"
                )
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.end_headers()
                chunk1 = {
                    "id": "chatcmpl-1",
                    "object": "chat.completion.chunk",
                    "created": 1700000000,
                    "model": parsed.get("model", "stub-alpha"),
                    "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
                }
                chunk2 = {
                    "id": "chatcmpl-1",
                    "object": "chat.completion.chunk",
                    "created": 1700000000,
                    "model": parsed.get("model", "stub-alpha"),
                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 18, "completion_tokens": 9, "total_tokens": 27},
                }
                self.wfile.write(f"data: {json.dumps(chunk1, ensure_ascii=False)}\n\n".encode("utf-8"))
                self.wfile.write(f"data: {json.dumps(chunk2, ensure_ascii=False)}\n\n".encode("utf-8"))
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()
                return
            self.send_response(401)
            self.end_headers()

    server, port = _start_stub_server(StubHandler)
    other, second = _start_stub_server(StubHandler)
    try:
        stub_base = f"http://127.0.0.1:{port}/v1"
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            # CSRF protection on /test
            assert client.post(
                TEST_ENDPOINT, json={"provider": "custom", "baseUrl": stub_base}, headers={"X-CSRF-Token": "bad"}
            ).status_code == 403

            # SSRF redirect blocked -> 422
            redir = client.post(
                TEST_ENDPOINT,
                json={"provider": "custom", "baseUrl": f"http://127.0.0.1:{port}/redirect"},
            )
            assert redir.status_code == 422

            # 401 auth failure (never leaks key)
            bad_probe = client.post(
                TEST_ENDPOINT,
                json={"provider": "custom", "baseUrl": stub_base, "apiKey": "sk-wrong-key-9999"},
            )
            assert bad_probe.status_code == 200
            bad_data = bad_probe.json()
            assert bad_data["ok"] is False and bad_data["status"] == 401
            assert "sk-wrong-key-9999" not in bad_probe.text

            # 200 success with sampleModels
            ok_probe = client.post(
                TEST_ENDPOINT,
                json={"provider": "custom", "baseUrl": stub_base, "apiKey": expected_secret},
            )
            assert ok_probe.status_code == 200
            ok_data = ok_probe.json()
            assert ok_data["ok"] is True and ok_data["status"] == 200
            assert ok_data["sampleModels"] == ["stub-alpha", "stub-beta"]
            assert expected_secret not in ok_probe.text

            # Unreachable port -> ok=False, status=None
            down_probe = client.post(
                TEST_ENDPOINT,
                json={"provider": "ollama", "baseUrl": "http://127.0.0.1:1/v1"},
            )
            assert down_probe.status_code == 200
            assert down_probe.json()["ok"] is False and down_probe.json()["status"] is None

            # Save custom provider + key AFTER worker is already running -> immediate effect without worker restart!
            save_resp = client.post(
                CONFIG,
                json={
                    "provider": "custom",
                    "baseUrl": stub_base,
                    "modelId": "stub-alpha",
                    "contextWindow": 65536,
                    "skillEnabled": False,
                    "apiKey": expected_secret,
                },
            )
            assert save_resp.status_code == 200, save_resp.text

            # Real tutor run through real Node Worker + Pi SDK 1.6.0
            run_resp = client.post(
                "/api/runs",
                json={"key": str(uuid.uuid4()), "mode": "real", "question": "测试真实自定义端点"},
            )
            assert run_resp.status_code == 200, run_resp.text
            run_state, _ = outcome(client, run_resp.json()["runId"])
            assert run_state["status"] == "completed", run_state
            assert run_state["text"] == "本地桩模型实时流式回答成功。"
            assert run_state["execution"]["provider"] == "custom"
            assert run_state["execution"]["model"] == "stub-alpha"
            assert expected_secret not in json.dumps(run_state)

            redirect_config = {"provider": "custom", "baseUrl": f"http://localhost:{port}/redirect",
                               "modelId": "stub-alpha", "apiKey": expected_secret}
            assert client.post(CONFIG, json=redirect_config).status_code == 200
            received = len(requests)
            redirect_call = client.post("/api/runs", json={
                "key": str(uuid.uuid4()), "mode": "real", "question": "模型拒绝跳转",
            })
            assert outcome(client, redirect_call.json()["runId"])[0]["status"] == "failed"
            assert len(requests) == received
            assert client.post(CONFIG, json={**redirect_config, "baseUrl": stub_base}).status_code == 200

            path = "/api/knowledge/nodes/agent-development/tools"
            node = client.get(path).json()
            assert node["personal"]["legacy"]
            assert client.put(path, json={"target": "material", "revision": node["revision"],
                                          "markdown": "可分享教材标记"}).status_code == 200
            assert client.post(path + "/append", json={"markdown": "个人导师摘记"}).status_code == 200
            for context in [{"node": {"packId": "agent-development", "nodeId": "tools"}},
                            {"references": [{"kind": "node", "id": "tools", "packId": "agent-development"}]}]:
                count = len(requests)
                result = client.post("/api/runs", json={
                    "key": str(uuid.uuid4()), "mode": "real", "question": "解释这个概念", **context,
                })
                assert result.status_code == 200, result.text
                assert outcome(client, result.json()["runId"])[0]["status"] == "completed"
                assert len(requests) > count and "可分享教材标记" in requests[-1]
                for marker in ["私人网址", "旧库私人标记", "example.org/private", "个人导师摘记", expected_secret]:
                    assert marker not in "".join(requests[count:])

            project = tmp_path / "P32_PRIVATE_LOCAL_ROOT"
            project.mkdir()
            (project / "README.md").write_text("P32_README_BODY", encoding="utf-8")
            (project / "main.py").write_text("P32_SELECTED_BODY", encoding="utf-8")
            omitted = "P32_OMITTED_FILE.md"
            (project / omitted).write_text("P32_OMITTED_BODY", encoding="utf-8")
            manager = app.state.manager
            original_send = manager.worker.send
            starts = []

            async def record_start(kind, **fields):
                if kind == "start":
                    starts.append({key: value for key, value in fields.items() if key != "runtimeKey"})
                return await original_send(kind, **fields)

            monkeypatch.setattr(manager.worker, "send", record_start)
            for digest_path, context in [
                ("/api/projects/mini-agent/digest", {}),
                (path + "/digest", {"node": {"packId": "agent-development", "nodeId": "tools"}}),
            ]:
                read_id = str(uuid.uuid4())
                preview = client.post(digest_path + "/preview", json={
                    "readId": read_id, "kind": "local", "target": str(project), "expected": None,
                })
                assert preview.status_code == 200, preview.text
                assert omitted in preview.json()["tree"]
                applied = client.post(digest_path + "/apply", json={
                    "readId": read_id, "token": preview.json()["token"],
                    "selectedPaths": ["README.md", "main.py"],
                })
                assert applied.status_code == 200 and omitted not in applied.json()["tree"]
                assert applied.json()["sourceRef"] == str(project)
                for legacy in (False, True):
                    if legacy:
                        with sqlite3.connect(data_dir / "learning.db") as db:
                            db.execute(
                                "UPDATE project_digests SET payload=json_set(payload, '$.tree', ?), "
                                "manifest=json_set(manifest, '$.tree', ?) WHERE scope=?",
                                (omitted, omitted, applied.json()["scope"]),
                            )
                        assert omitted in client.get(digest_path).json()["tree"]
                    for options in ({}, {"includeFullProjectDigest": True},
                                    {"references": [{"kind": "project_file", "id": "main.py"}]}):
                        call = client.post("/api/runs", json={
                            "key": str(uuid.uuid4()), "mode": "real",
                            "question": "核对项目读取范围", **context, **options,
                        })
                        assert call.status_code == 200, call.text
                        state, _ = outcome(client, call.json()["runId"])
                        assert state["status"] == "completed"
                        assert state["context"]["projectDigest"]["sourceRef"] == str(project)
                        start = starts[-1]
                        assert "projectDigest" not in start["context"]
                        sent = json.dumps(start, ensure_ascii=False)
                        for data in (sent, requests[-1]):
                            assert "本机项目" in data and "main.py" in data and "README.md" in data
                            assert all(marker not in data for marker in (project.name, omitted, "P32_OMITTED_BODY"))
                            assert ("P32_SELECTED_BODY" in data) is bool(options)
                            assert ("P32_README_BODY" in data) is bool(options.get("includeFullProjectDigest"))
            monkeypatch.setattr(manager.worker, "send", original_send)

            # Offline author review returns honest insufficient with NO fake exercise; real review returns adoptable suggestion!
            draft = client.post("/api/author/drafts", json={}).json()
            draft_id = draft["id"]
            doc = draft["document"]
            ch = doc["chapters"][0]
            ch.update(title="核对", objective="配对请求和返回", markdown="请求 B 对应结果 B。")
            assert client.post(f"/api/author/drafts/{draft_id}", json={"revision": 1, "document": doc}).status_code == 200

            sim_run = client.post(
                f"/api/author/drafts/{draft_id}/tasks",
                json={"kind": "chapter_assist", "mode": "simulated", "chapterId": ch["id"], "revision": 2},
            )
            assert sim_run.status_code == 200
            sim_state, _ = outcome(client, sim_run.json()["runId"])
            sim_detail = client.get(f"/api/author/drafts/{draft_id}/tasks/{sim_state['runId']}").json()
            assert sim_detail["status"] == "completed"
            assert sim_detail["chapterAssistResult"]["kind"] == "insufficient"
            assert sim_detail["chapterAssistResult"]["knowledgeLinks"] == []

            real_author = client.post(
                f"/api/author/drafts/{draft_id}/tasks",
                json={"kind": "chapter_assist", "mode": "real", "chapterId": ch["id"], "revision": 2},
            )
            assert real_author.status_code == 200
            real_state, _ = outcome(client, real_author.json()["runId"])
            real_detail = client.get(f"/api/author/drafts/{draft_id}/tasks/{real_state['runId']}").json()
            assert real_detail["status"] == "completed", real_detail
            assert real_detail["chapterAssistResult"]["kind"] == "suggestion"
            assert real_detail["chapterAssistResult"]["objective"] == "配对请求 B 与结果 B"
            assert real_detail["execution"]["provider"] == "custom"
            assert real_detail["execution"]["model"] == "stub-alpha"

            # Verify runs.jsonl NEVER contains the API key.
            raw_log = (data_dir / "runs.jsonl").read_text(encoding="utf-8")
            assert expected_secret not in raw_log
            assert all(expected_secret.encode() not in p.read_bytes() for p in data_dir.rglob("*") if p.is_file())
            # Neither probe nor Pi (tutor and author) may carry the first endpoint's key to a second port.
            destination = {"provider": "custom", "baseUrl": f"http://127.0.0.1:{second}/v1", "modelId": "stub-alpha"}
            assert client.post(CONFIG, json=destination).json()["credentialSource"] == "optional_local"
            seen_auths.clear()
            assert not client.post(TEST_ENDPOINT, json={}).json()["ok"]
            for url, body in [
                ("/api/runs", {"key": str(uuid.uuid4()), "mode": "real", "question": "换地址"}),
                (f"/api/author/drafts/{draft_id}/tasks", {"kind": "chapter_assist", "mode": "real", "chapterId": ch["id"], "revision": 2}),
            ]:
                run = client.post(url, json=body).json()
                assert outcome(client, run["runId"])[0]["status"] == "failed"
            assert len(seen_auths) >= 3 and all(expected_secret not in (auth or "") for auth in seen_auths)
    finally:
        other.shutdown()
        other.server_close()
        server.shutdown()
        server.server_close()


def test_inflight_model_freeze_and_metrics_recovery(tmp_path, monkeypatch):
    data = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(data))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        manager = app.state.manager
        original = manager.worker.send
        starts = []

        async def substitute(kind, **fields):
            if kind == "start":
                starts.append(fields)
                return
            return await original(kind, **fields)

        monkeypatch.setattr(manager.worker, "send", substitute)

        def event(kind, **payload):
            rid = starts[-1]["runId"]
            client.portal.call(lambda: manager.receive({"runId": rid, "type": kind, "payload": payload}))

        def start():
            response = client.post("/api/runs", json={"key": str(uuid.uuid4()), "mode": "real"})
            assert response.status_code == 200, response.text
            return response.json()["runId"]

        client.post(CONFIG, json={"modelId": FLASH, "skillEnabled": True})
        first = start()
        client.post(CONFIG, json={"modelId": GLM, "skillEnabled": False})
        assert starts[0]["modelId"] == FLASH and starts[0]["skillVersion"] == "1.1.0"
        assert starts[0]["providerConfig"]["provider"] == "do-code"
        event("session", piSession="offline-fixture", model=FLASH)
        event("usage", usage={"input": 5, "output": 2, "cacheRead": 1, "cacheWrite": 0}, cost=None, usageSource="pi")
        event("failed", reason="provider_auth")
        event("completed")
        first_state, _ = outcome(client, first)
        assert first_state["reason"] == "provider_auth" and first_state["metrics"]["usageSource"] == "pi"
        assert first_state["execution"]["model"] == FLASH

        second = start()
        assert starts[1]["modelId"] == GLM and "skillVersion" not in starts[1]
        async def timeout():
            await manager.stop_slow(second, timed_out=True)
        client.portal.call(timeout)
        second_state, _ = outcome(client, second)
        assert second_state["reason"] == "model_timeout"
        assert second_state["execution"]["model"] is None

        recovered = start()
        event("session", piSession="offline-fixture", model=GLM)
        event("delta", text="P4 simulated fixture reply")
        event("completed")
        recovered_state, _ = outcome(client, recovered)
        assert recovered_state["execution"]["model"] == GLM and recovered_state["metrics"]["usage"] is None
        records = [json.loads(line) for line in (data / "runs.jsonl").read_text().splitlines()]
        assert [item["runId"] for item in records] == [first, second, recovered]
        assert [item["requestedModel"] for item in records] == [FLASH, GLM, GLM]
        assert all("P4 simulated fixture reply" not in str(item) for item in records)


def test_log_rotation_and_failed_append_do_not_hide_success(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        log = tmp_path / "runs.jsonl"
        log.write_bytes(b" " * 1_048_576)
        response = client.post("/api/runs", json={"key": str(uuid.uuid4())})
        state, _ = outcome(client, response.json()["runId"])
        assert state["status"] == "completed"
        assert (tmp_path / "runs.previous.jsonl").stat().st_size == 1_048_576
        log.unlink()
        log.mkdir()
        response = client.post("/api/runs", json={"key": str(uuid.uuid4())})
        state, _ = outcome(client, response.json()["runId"])
        assert state["status"] == "completed"


def test_p34b_expression_style_persistence_validation_and_worker_dispatch(tmp_path, monkeypatch):
    data_dir = tmp_path / "profile"
    data_dir.mkdir(parents=True)
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(data_dir))
    for env_key in ("OPENAI_API_KEY", "DEEPSEEK_API_KEY", "DOCODE_API_KEY", "DEVLEARN_API_KEY"):
        monkeypatch.delenv(env_key, raising=False)

    # Seed legacy tutor_preferences row missing expressionStyle -> must default seamlessly to "plain".
    with sqlite3.connect(data_dir / "learning.db") as db:
        db.executescript(
            """
            PRAGMA user_version=11;
            CREATE TABLE tutor_preferences (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
            INSERT INTO tutor_preferences VALUES(1, '{"provider":"do-code","baseUrl":"https://docode.cc/v1","modelId":"deepseek-v4.1-flash","contextWindow":32768,"skillEnabled":true}');
            """
        )

    expected_secret = "local-p34b-stub-secret-88cc"
    captured_systems: list[str] = []

    class ExprStubHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            parsed = json.loads(raw) if raw else {}
            if self.path != "/v1/chat/completions" or self.headers.get("Authorization") != f"Bearer {expected_secret}":
                self.send_response(401)
                self.end_headers()
                return
            sys_msgs = "\n".join(
                str(m.get("content", ""))
                for m in parsed.get("messages", [])
                if m.get("role") in ("system", "developer")
            )
            captured_systems.append(sys_msgs)
            is_author = "提出学习目标、知识点关联与缺失概念建议" in json.dumps(parsed.get("messages", []), ensure_ascii=False)
            content = (
                json.dumps(
                    {
                        "kind": "suggestion",
                        "feedback": "桩模型章节建议。",
                        "objective": "说明每轮循环如何把工具结果回填给模型",
                        "knowledgeLinks": [
                            {
                                "nodeId": "tools",
                                "reason": "原文明确描述工具结果回填给模型。",
                                "quote": "每轮循环都要把工具结果回填给模型。",
                            }
                        ],
                        "missingConcepts": [],
                    },
                    ensure_ascii=False,
                )
                if is_author
                else "先看核心结论：本轮请求必须携带历史消息。"
            )
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.end_headers()
            chunk1 = {
                "id": "chatcmpl-p34b",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": parsed.get("model", "stub-expr"),
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
            }
            chunk2 = {
                "id": "chatcmpl-p34b",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": parsed.get("model", "stub-expr"),
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30},
            }
            self.wfile.write(f"data: {json.dumps(chunk1, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.write(f"data: {json.dumps(chunk2, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()

    server, port = _start_stub_server(ExprStubHandler)
    try:
        stub_base = f"http://127.0.0.1:{port}/v1"
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            loaded = client.get(CONFIG).json()
            assert loaded["preferences"]["expressionStyle"] == "plain"

            # Reject invalid expressionStyle values -> 422
            for bad in ("verbose", "", 123, None):
                resp = client.post(
                    CONFIG,
                    json={
                        "provider": "custom",
                        "baseUrl": stub_base,
                        "modelId": "stub-expr",
                        "skillEnabled": True,
                        "expressionStyle": bad,
                    },
                )
                assert resp.status_code == 422, f"Expected 422 for expressionStyle={bad!r}, got {resp.status_code}"

            # Advance course session epoch to 1, save custom provider + temporary key + concise expressionStyle
            reset_res = client.post("/api/sessions/reset", json={"kind": "course", "workspace": "practice-a"})
            assert reset_res.status_code == 200
            epoch_before = reset_res.json()["sessionEpoch"]
            assert epoch_before == 1

            saved_concise = client.post(
                CONFIG,
                json={
                    "provider": "custom",
                    "baseUrl": stub_base,
                    "modelId": "stub-expr",
                    "contextWindow": 32768,
                    "skillEnabled": True,
                    "expressionStyle": "concise",
                    "apiKey": expected_secret,
                },
            )
            assert saved_concise.status_code == 200, saved_concise.text
            assert saved_concise.json()["preferences"]["expressionStyle"] == "concise"
            assert saved_concise.json()["credentialSource"] == "temporary"
            provider_id_custom = saved_concise.json()["providerIdentity"]
            assert provider_id_custom.startswith("real:custom:")
            assert expected_secret not in provider_id_custom
            assert stub_base not in provider_id_custom
            assert provider_id_custom != loaded["providerIdentity"]

            # Updating expressionStyle to deep without passing apiKey preserves temporary key, skillEnabled, and session epoch!
            saved_deep = client.post(
                CONFIG,
                json={
                    "provider": "custom",
                    "baseUrl": stub_base,
                    "modelId": "stub-expr",
                    "contextWindow": 32768,
                    "skillEnabled": True,
                    "expressionStyle": "deep",
                },
            )
            assert saved_deep.status_code == 200, saved_deep.text
            assert saved_deep.json()["preferences"]["expressionStyle"] == "deep"
            assert saved_deep.json()["preferences"]["skillEnabled"] is True
            assert saved_deep.json()["credentialSource"] == "temporary"
            assert saved_deep.json()["credentialMask"] == "••••88cc"
            hist_after = client.get("/api/history?workspace=practice-a&step=messages").json()
            assert hist_after["sessionEpoch"] == epoch_before

            # Intercept Worker start payloads while still forwarding to real Worker + local OpenAI stub
            manager = app.state.manager
            original_send = manager.worker.send
            starts: list[dict] = []

            async def spy_send(kind, **fields):
                if kind == "start":
                    starts.append({k: v for k, v in fields.items() if k != "runtimeKey"})
                return await original_send(kind, **fields)

            monkeypatch.setattr(manager.worker, "send", spy_send)

            # 1) Guided + Skill + concise -> expressionStyle reaches Worker & appears AFTER dynamic context
            assert client.post(
                CONFIG,
                json={
                    "provider": "custom",
                    "baseUrl": stub_base,
                    "modelId": "stub-expr",
                    "contextWindow": 32768,
                    "skillEnabled": True,
                    "expressionStyle": "concise",
                },
            ).status_code == 200
            r1 = client.post(
                "/api/runs",
                json={
                    "key": str(uuid.uuid4()),
                    "mode": "real",
                    "step": "messages",
                    "teachingStyle": "guided",
                    "question": "模型为什么不记得我的名字？",
                },
            )
            assert r1.status_code == 200, r1.text
            assert outcome(client, r1.json()["runId"])[0]["status"] == "completed"
            assert starts[-1]["expressionStyle"] == "concise"
            sys1 = captured_systems[-1]
            assert "</lesson_markdown_context>" in sys1
            assert sys1.index("</lesson_markdown_context>") < sys1.index("当前表达偏好：只看重点（concise）")

            # 2) Direct + deep -> deep preset AFTER dynamic context, NO old 5-item overloaded direct policy
            assert client.post(
                CONFIG,
                json={
                    "provider": "custom",
                    "baseUrl": stub_base,
                    "modelId": "stub-expr",
                    "contextWindow": 32768,
                    "skillEnabled": True,
                    "expressionStyle": "deep",
                },
            ).status_code == 200
            r2 = client.post(
                "/api/runs",
                json={
                    "key": str(uuid.uuid4()),
                    "mode": "real",
                    "step": "messages",
                    "teachingStyle": "direct",
                    "question": "直接解释一下为什么消息列表需要 role 字段？",
                },
            )
            assert r2.status_code == 200, r2.text
            assert outcome(client, r2.json()["runId"])[0]["status"] == "completed"
            assert starts[-1]["expressionStyle"] == "deep"
            sys2 = captured_systems[-1]
            assert sys2.index("</lesson_markdown_context>") < sys2.index("当前表达偏好：深入原理（deep）")
            assert "核心原理、关键边界与排查结论，并给出简短可直接对照的代码示例或核对清单" not in sys2
            assert "仅在学习者明确要求详细时再展开" not in sys2
            assert "主动展开底层机理" in sys2

            # 3) Guided exercise + deep -> preserves strict anti-leak priority
            r3 = client.post(
                "/api/runs",
                json={
                    "key": str(uuid.uuid4()),
                    "mode": "real",
                    "step": "tools",
                    "teachingStyle": "guided",
                    "coachAction": "locate",
                    "testSummary": "本步测试未通过（通过 0/2）；失败用例「识别未知工具」",
                    "question": "再给一点提示",
                },
            )
            assert r3.status_code == 200, r3.text
            assert outcome(client, r3.json()["runId"])[0]["status"] == "completed"
            sys3 = captured_systems[-1]
            assert "只给当前一级的线索" in sys3
            assert "优先级边界" in sys3
            assert "不得提前泄露完整答案" in sys3
            assert 'return f"unknown_tool:{name}"' not in sys3

            # 4) Skill disabled + plain -> still injects unified expression rules & plain preset on node Q&A
            assert client.post(
                CONFIG,
                json={
                    "provider": "custom",
                    "baseUrl": stub_base,
                    "modelId": "stub-expr",
                    "contextWindow": 32768,
                    "skillEnabled": False,
                    "expressionStyle": "plain",
                },
            ).status_code == 200
            r4 = client.post(
                "/api/runs",
                json={
                    "key": str(uuid.uuid4()),
                    "mode": "real",
                    "node": {"packId": "agent-development", "nodeId": "loop"},
                    "question": "Agent Loop 解决什么问题？",
                },
            )
            assert r4.status_code == 200, r4.text
            assert outcome(client, r4.json()["runId"])[0]["status"] == "completed"
            assert starts[-1]["expressionStyle"] == "plain"
            assert "skillVersion" not in starts[-1]
            sys4 = captured_systems[-1]
            assert sys4.index("</knowledge_node_context>") < sys4.index("当前表达偏好：通俗易懂（plain）")

            # 4b) Graph free Q&A also receives expressionStyle
            r4b = client.post(
                "/api/runs",
                json={
                    "key": str(uuid.uuid4()),
                    "mode": "real",
                    "graph": {"packId": "agent-development", "nodeId": "loop"},
                    "question": "Agent Loop 和工具调用是什么关系？",
                },
            )
            assert r4b.status_code == 200, r4b.text
            assert outcome(client, r4b.json()["runId"])[0]["status"] == "completed"
            assert starts[-1]["expressionStyle"] == "plain"
            sys4b = captured_systems[-1]
            assert sys4b.index("</knowledge_graph_context>") < sys4b.index("当前表达偏好：通俗易懂（plain）")

            # 5) Self-check & Author review MUST NOT receive or inject expressionStyle (even when deep is saved)
            assert client.post(
                CONFIG,
                json={
                    "provider": "custom",
                    "baseUrl": stub_base,
                    "modelId": "stub-expr",
                    "contextWindow": 32768,
                    "skillEnabled": True,
                    "expressionStyle": "deep",
                },
            ).status_code == 200
            r_sc = client.post(
                "/api/runs",
                json={
                    "key": str(uuid.uuid4()),
                    "mode": "real",
                    "coachAction": "node_check_ask",
                    "node": {"packId": "agent-development", "nodeId": "loop"},
                },
            )
            assert r_sc.status_code == 200, r_sc.text
            assert outcome(client, r_sc.json()["runId"])[0]["status"] == "completed"
            assert "expressionStyle" not in starts[-1]
            assert "## 表达与排版规范" not in captured_systems[-1]
            assert "当前表达偏好" not in captured_systems[-1]

            draft = client.post("/api/author/drafts", json={}).json()
            draft_id = draft["id"]
            doc = draft["document"]
            ch = doc["chapters"][0]
            ch.update(title="循环回填", objective="说明工具回填机制", markdown="每轮循环都要把工具结果回填给模型。")
            assert client.post(f"/api/author/drafts/{draft_id}", json={"revision": 1, "document": doc}).status_code == 200
            r_author = client.post(
                f"/api/author/drafts/{draft_id}/tasks",
                json={"kind": "chapter_assist", "mode": "real", "chapterId": ch["id"], "revision": 2},
            )
            assert r_author.status_code == 200, r_author.text
            assert outcome(client, r_author.json()["runId"])[0]["status"] == "completed"
            assert "expressionStyle" not in starts[-1]
            assert "## 表达与排版规范" not in captured_systems[-1]
            assert "当前表达偏好" not in captured_systems[-1]

        # Persistence across restart: "deep" stays persisted
        with TestClient(app, base_url=BASE) as client2:
            pair(client2)
            assert client2.get(CONFIG).json()["preferences"]["expressionStyle"] == "deep"
    finally:
        server.shutdown()
        server.server_close()


def test_p42_c_cost_requires_both_prices_including_explicit_zero():
    from backend.app.contracts import estimate_run_cost

    usage = {"input": 1000, "output": 500}
    for prices in ((None, None), (None, 6), (2, None), (0, None), (None, 0)):
        assert estimate_run_cost(usage, *prices) is None
    assert estimate_run_cost(None, 2, 6) is None
    assert estimate_run_cost(usage, 0, 0) == 0
    assert estimate_run_cost(usage, 2, 0) == 0.002
    assert estimate_run_cost(usage, 0, 6) == 0.003


def test_p42_c_pricing_preferences_and_ollama_probe(tmp_path, monkeypatch):
    import socket
    import threading
    import time
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from backend.app import tutor_settings

    data_dir = tmp_path / "profile"
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(data_dir))
    probe_state = {"models": [{"name": "qwen2.5:7b"}, {"name": "qwen2.5:7b"}, {"name": "llama3.1:8b"}, {"name": "bad\x00m"}]}

    class OllamaHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_GET(self):
            if self.path != "/api/tags":
                self.send_response(404)
                self.end_headers()
                return
            payload = json.dumps({"models": probe_state["models"]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if probe_state.get("slow"):
                # Each write is well inside a socket timeout. The overall deadline must still hold.
                for byte in payload:
                    try:
                        self.wfile.write(bytes([byte]))
                    except OSError:
                        break
                    time.sleep(0.15)
                return
            self.wfile.write(payload)

    server = ThreadingHTTPServer(("127.0.0.1", 0), OllamaHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    # Reserve and immediately close a local port to verify fast offline refusal.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        closed_port = sock.getsockname()[1]

    try:
        with TestClient(app, base_url=BASE) as client:
            # Unpaired probe must fail closed with 403.
            assert client.post(CONFIG + "/ollama-probe", headers={"Origin": BASE}).status_code == 403
            pair(client)

            # Invalid pricing rejected with 422.
            for bad in (
                {"inputPricePer1M": -0.5},
                {"outputPricePer1M": 10001},
                {"priceCurrency": "EUR"},
            ):
                assert client.post(CONFIG, json=bad).status_code == 422

            # Save pricing & verify persistence across restart.
            saved = client.post(
                CONFIG,
                json={"inputPricePer1M": 2.5, "outputPricePer1M": 8.0, "priceCurrency": "USD"},
            )
            assert saved.status_code == 200, saved.text
            prefs = saved.json()["preferences"]
            assert prefs["inputPricePer1M"] == 2.5
            assert prefs["outputPricePer1M"] == 8.0
            assert prefs["priceCurrency"] == "USD"

            assert tutor_settings.OLLAMA_PROBE_URL == "http://127.0.0.1:11434/api/tags"
            assert tutor_settings.OLLAMA_PROBE_TIMEOUT_SECONDS == 0.8
            for bad_url in ("https://example.com/api/tags", "http://10.0.0.1:11434/api/tags",
                            "http://127.0.0.1:11434/other"):
                monkeypatch.setattr(tutor_settings, "OLLAMA_PROBE_URL", bad_url)
                assert client.post(CONFIG + "/ollama-probe").status_code == 422

            # Only test code may substitute a local stub. Production ignores the old environment knob.
            monkeypatch.setenv("DEVLEARN_OLLAMA_PROBE_URL", f"http://127.0.0.1:{closed_port}/api/tags")
            monkeypatch.setattr(tutor_settings, "OLLAMA_PROBE_URL", f"http://127.0.0.1:{port}/api/tags")
            probe_state["slow"] = True
            started = time.monotonic()
            slow = client.post(CONFIG + "/ollama-probe")
            assert time.monotonic() - started < 1.3  # include TestClient scheduling overhead
            assert slow.status_code == 200 and not slow.json()["ok"]
            probe_state["slow"] = False
            ok_res = client.post(CONFIG + "/ollama-probe")
            assert ok_res.status_code == 200, ok_res.text
            body = ok_res.json()
            assert body["ok"] is True
            assert body["models"] == ["qwen2.5:7b", "llama3.1:8b"]
            assert body["baseUrl"] == "http://127.0.0.1:11434/v1"

            # Reachable service with 0 pulled models returns helpful pull hint.
            probe_state["models"] = []
            empty_res = client.post(CONFIG + "/ollama-probe")
            assert empty_res.status_code == 200
            assert empty_res.json()["ok"] is True
            assert empty_res.json()["models"] == []
            assert "ollama pull" in empty_res.json()["message"]

            # Unreachable local port fails cleanly without hanging.
            monkeypatch.setattr(tutor_settings, "OLLAMA_PROBE_URL", f"http://127.0.0.1:{closed_port}/api/tags")
            down_res = client.post(CONFIG + "/ollama-probe")
            assert down_res.status_code == 200
            assert down_res.json()["ok"] is False
            assert down_res.json()["models"] == []
            assert "未检测到本机 Ollama" in down_res.json()["message"]

        with TestClient(app, base_url=BASE) as client2:
            pair(client2)
            p2 = client2.get(CONFIG).json()["preferences"]
            assert p2["inputPricePer1M"] == 2.5
            assert p2["outputPricePer1M"] == 8.0
            assert p2["priceCurrency"] == "USD"
    finally:
        server.shutdown()
        server.server_close()

