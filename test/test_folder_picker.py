import asyncio

from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest

from backend.app.folder_picker import FolderPicker, UNAVAILABLE
from backend.app.main import app
from test_security import BASE
from test_workspaces import pair


def test_picker_returns_validated_path_without_binding(tmp_path, monkeypatch):
    root = tmp_path / "中文 练习"
    root.mkdir()
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path / "profile"))
    paths = iter((str(root), None, r"\\server\share", HTTPException(503, UNAVAILABLE)))
    calls = []

    async def select(_picker):
        value = next(paths)
        calls.append(value)
        if isinstance(value, Exception):
            raise value
        return value

    monkeypatch.setattr(FolderPicker, "dialog", select)
    url = "/api/workspaces/folder-picker"
    with TestClient(app, base_url=BASE) as client:
        assert client.post(url, headers={"Origin": BASE}).status_code == 403
        pair(client)
        assert client.post(url, headers={"X-CSRF-Token": ""}).status_code == 403
        assert client.post(url, headers={"Origin": "https://example.invalid"}).status_code == 403
        assert client.post(url, headers={"Host": "example.invalid"}).status_code == 403
        assert calls == []
        assert client.post(url).json() == {"path": str(root)}
        assert client.post(url).json() == {"path": None}
        assert client.post(url).status_code == 422
        failure = client.post(url)
        assert failure.status_code == 503 and "手动输入" in failure.json()["detail"]
        assert client.get("/api/workspaces").json() == []
        assert list(root.iterdir()) == []
        preview = client.post("/api/workspaces/preview", json={"root": str(root), "action": "initialize"})
        assert preview.status_code == 200
        assert list(root.iterdir()) == []
        confirmation = client.post("/api/workspaces/confirm", json={"token": preview.json()["token"]})
        assert confirmation.status_code == 200
        assert (root / "loop.py").is_file()


def test_picker_blocks_a_second_request_and_recovers_after_shutdown(monkeypatch):
    async def exercise():
        started = asyncio.Event()
        picker = FolderPicker()

        async def wait():
            started.set()
            await asyncio.Event().wait()

        monkeypatch.setattr(picker, "dialog", wait)
        request = asyncio.create_task(picker.choose())
        await started.wait()
        with pytest.raises(HTTPException) as error:
            await picker.choose()
        assert error.value.status_code == 409
        await picker.close()
        with pytest.raises(asyncio.CancelledError):
            await request

        async def cancel():
            return None

        monkeypatch.setattr(picker, "dialog", cancel)
        assert await picker.choose() is None

    asyncio.run(exercise())
