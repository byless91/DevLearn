import sqlite3

from fastapi.testclient import TestClient

from backend.app.main import app
from test_security import BASE
from test_workspaces import pair


DRAFTS = "/api/author/drafts"


def test_author_draft_revision_order_and_restart(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with sqlite3.connect(tmp_path / "learning.db") as db:
        db.executescript("""
        PRAGMA user_version=6;
        CREATE TABLE progress (workspace TEXT, step TEXT, status TEXT NOT NULL, PRIMARY KEY(workspace,step));
        INSERT INTO progress VALUES('practice-a','tools','completed');
        """)
    with TestClient(app, base_url=BASE) as client:
        assert client.post(DRAFTS, json={}, headers={"Origin": BASE}).status_code == 403
        pair(client)
        assert client.post(DRAFTS, json={}, headers={"X-CSRF-Token": "bad"}).status_code == 403
        created = client.post(DRAFTS, json={}).json()
        path = DRAFTS + "/" + created["id"]
        first = created["document"]["chapters"][0]
        first.update(title="找到请求", knowledgeIds=["tools", "tool-result"])
        second = {"id": "second", "title": "核对返回", "knowledgeIds": ["tools"],
                  "exercise": {"prompt": "哪条返回属于第二次请求？"}}
        third = {"id": "third", "title": "解释失败"}
        document = {**created["document"], "title": "工具调用阅读课", "chapters": [second, first, third]}
        assert client.post(path, json={"revision": 1, "document": {
            **document, "chapters": [second, {**first, "knowledgeIds": ["unknown"]}, third],
        }}).status_code == 422
        assert client.get(path).json()["revision"] == 1
        payload = {"revision": 1, "document": document}
        client.portal.call(lambda: app.state.manager.history.db.execute("PRAGMA query_only=ON").close())
        assert client.post(path, json=payload).status_code == 503
        assert client.get(path).json()["revision"] == 1
        client.portal.call(lambda: app.state.manager.history.db.execute("PRAGMA query_only=OFF").close())
        saved = client.post(path, json=payload)
        assert saved.status_code == 200, saved.text
        assert saved.json()["document"]["chapters"][0]["exercise"]["prompt"] == second["exercise"]["prompt"]
        assert client.post(path, json=payload).status_code == 409
        updated = client.get(path).json()
        assert updated["revision"] == 2
        updated["document"]["chapters"][1]["knowledgeIds"] = ["tool-result"]
        confirmed = client.post(path, json={"document": updated["document"], "revision": 2}).json()
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.get(path).json() == confirmed
        assert client.get("/api/projects/mini-agent?workspace=practice-a").json()["progress"]["tools"] == "completed"
        assert client.get(DRAFTS).json() == [confirmed]
