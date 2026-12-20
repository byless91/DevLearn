import codecs
import hashlib
import os
import subprocess
import uuid

from fastapi.testclient import TestClient

from backend.app.main import app
from test_security import BASE


def pair(client):
    client.headers["Origin"] = BASE
    response = client.post("/api/pair", json={"code": app.state.auth.code})
    client.headers["X-CSRF-Token"] = response.json()["csrf"]


def preview(client, root, action="initialize"):
    return client.post("/api/workspaces/preview", json={"root": str(root), "action": action})


def confirm(client, response):
    return client.post("/api/workspaces/confirm", json={"token": response.json()["token"]})


def test_workspace_lifecycle(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    root = tmp_path / "空白练习"
    root.mkdir()
    path = root / "loop.py"
    with TestClient(app, base_url=BASE) as client:
        assert preview(client, root).status_code == 403
        pair(client)
        proposed = preview(client, root)
        assert proposed.status_code == 200, proposed.text
        assert list(root.iterdir()) == []
        confirmed = confirm(client, proposed)
        assert confirmed.status_code == 200, confirmed.text
        binding = confirmed.json()
        endpoint = "/api/workspaces/" + binding["id"]
        assert binding["writable"] and path.is_file()
        assert client.get(endpoint + "/file").json()["revision"] == hashlib.sha256(path.read_bytes()).hexdigest()
        assert confirm(client, proposed).status_code == 409
        assert preview(client, root, "read").status_code == 409
        assert client.get(endpoint + "/file/private.py").status_code == 404
        assert client.get("/api/workspaces/" + uuid.uuid4().hex + "/file").status_code == 404
        assert client.get("/api/workspaces/practice-a/file").status_code == 404
        assert client.post("/api/runs", json={"key": str(uuid.uuid4()), "workspace": binding["id"], "mode": "real"}).status_code == 422

    with TestClient(app, base_url=BASE) as client:
        assert client.get(endpoint + "/file").status_code == 403
        pair(client)
        assert client.get("/api/workspaces").json() == [binding]
        assert client.get(endpoint + "/file").status_code == 200
        assert client.post("/api/progress", json={
            "workspace": binding["id"], "step": "tools", "packVersion": "1.0.0",
        }).status_code == 200
        graph = "/api/knowledge/graph"
        assert any(link["completed"] for link in client.get(graph).json()["lessons"]["await"])
        moved = tmp_path / "moved"
        root.rename(moved)
        root.mkdir()
        path.write_text("unrelated", encoding="utf-8")
        assert client.get(endpoint + "/file").status_code == 409
        assert client.post(endpoint + "/unbind", json={}).status_code == 200
        assert client.get(endpoint + "/file").status_code == 404
        assert not any(link["completed"] for link in client.get(graph).json()["lessons"]["await"])
        rebound = confirm(client, preview(client, root, "read")).json()
        assert rebound["id"] != binding["id"] and not rebound["writable"]
    assert (moved / "loop.py").is_file() and path.read_text() == "unrelated"


def test_existing_files_and_unsafe_names(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    root = tmp_path / "existing"
    root.mkdir()
    path = root / "loop.py"
    raw = codecs.BOM_UTF8 + "print('你好')\r\n".encode()
    path.write_bytes(raw)
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert preview(client, root).status_code == 409
        for invalid in ("relative", r"\\server\share", r"\\?\C:\thing",
                        str(root) + ":stream", str(root) + r"\..\existing"):
            assert preview(client, invalid, "read").status_code == 422
        link = tmp_path / "alias"
        os.link(path, link)
        assert preview(client, root, "read").status_code == 422
        link.unlink()
        junction = tmp_path / "junction"
        subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(junction), str(root)],
                       capture_output=True, check=True)
        try:
            assert preview(client, junction, "read").status_code == 422
        finally:
            junction.rmdir()
        bound = confirm(client, preview(client, root, "read")).json()
        assert not bound["writable"]
        view = client.get("/api/workspaces/" + bound["id"] + "/file").json()
        assert view == {"text": "print('你好')\n", "revision": hashlib.sha256(raw).hexdigest(),
                        "canUndo": False, "recoveryRequired": False}
    assert path.read_bytes() == raw


def test_confirm_checks_directory_again(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    root = tmp_path / "exercise"
    root.mkdir()
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        proposed = preview(client, root)
        assert proposed.status_code == 200
        (root / "loop.py").write_bytes(b"existing")
        assert confirm(client, proposed).status_code == 409
        assert client.get("/api/workspaces").json() == []
        assert (root / "loop.py").read_bytes() == b"existing"


def test_p13b_bound_workspace_guided_allows_real_while_assist_stays_offline(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    root = tmp_path / "bound-guided-real"
    root.mkdir()
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        binding = confirm(client, preview(client, root)).json()
        wid = binding["id"]
        revision = client.get(f"/api/workspaces/{wid}/file").json()["revision"]

        # Assist + real must remain strictly rejected (422).
        assist_real = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": wid,
                "step": "tools",
                "packVersion": "1.0.0",
                "mode": "real",
                "question": "帮我改代码",
                "disk": {"revision": revision, "tutorMode": "assist", "dirty": False},
            },
        )
        assert assist_real.status_code == 422

        # Guided + real is allowed (read-only Q&A, zero write tools, no proposal, selection redacted from view).
        manager = app.state.manager
        sent = []
        orig_send = manager.worker.send

        async def intercept(kind, **fields):
            if kind == "shutdown":
                return await orig_send(kind, **fields)
            if kind == "start":
                sent.append(fields)
                manager.receive({
                    "runId": fields["runId"],
                    "type": "delta",
                    "payload": {"text": "只读 Guided 真实模型提示：请先检查 await 工具返回。"},
                })
                manager.receive({"runId": fields["runId"], "type": "completed", "payload": {}})

        monkeypatch.setattr(manager.worker, "send", intercept)
        selected = "TOOLS.get(name)"
        guided_real = client.post(
            "/api/runs",
            json={
                "key": str(uuid.uuid4()),
                "workspace": wid,
                "step": "tools",
                "packVersion": "1.0.0",
                "mode": "real",
                "selection": selected,
                "question": "这里怎么安全检查未知工具？",
                "disk": {"revision": revision, "tutorMode": "guided", "dirty": False},
            },
        )
        assert guided_real.status_code == 200, guided_real.text
        run_view = client.get("/api/runs/" + guided_real.json()["runId"]).json()
        assert run_view["status"] == "completed"
        assert run_view["mode"] == "real"
        assert "proposal" not in run_view
        assert run_view["context"]["selection"] == ""
        assert len(sent) == 1
        assert sent[0]["mode"] == "real"
        assert sent[0]["canSuggest"] is False
        assert sent[0]["context"]["disk"]["tutorMode"] == "guided"
        assert sent[0]["context"]["selection"] == selected
