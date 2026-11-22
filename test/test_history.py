import sqlite3
import uuid
import pytest
from fastapi.testclient import TestClient
from backend.app.main import app
from test_runs import client, outcome, start
from test_security import BASE


def test_scopes_and_restart(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))

    def pair(c):
        c.headers.update({"Origin": BASE})
        c.headers.update(
            {
                "X-CSRF-Token": c.post(
                    "/api/pair", json={"code": app.state.auth.code}
                ).json()["csrf"]
            }
        )

    with TestClient(app, base_url=BASE) as c:
        pair(c)
        key = str(uuid.uuid4())
        rid = c.post("/api/runs", json={"key": key}).json()["runId"]
        assert outcome(c, rid)[0]["status"] == "completed"
    with TestClient(app, base_url=BASE) as c:
        pair(c)
        assert c.get("/api/runs/" + rid).json()["context"]["step"] == "tools"
        assert c.post("/api/runs", json={"key": key}).json()["runId"] == rid
        assert (
            c.get("/api/history?workspace=practice-a&step=tools").json()["progress"]
            == "learning"
        )
        for scope in [
            "workspace=practice-b&step=tools",
            "workspace=practice-a&step=loop",
        ]:
            assert c.get("/api/history?" + scope).json() == {
                "last": None,
                "progress": "new",
            }


def test_interrupted_row(client, tmp_path):
    from backend.app.storage import History

    rid = start(client)
    outcome(client, rid)
    with sqlite3.connect(tmp_path / "learning.db") as db:
        db.execute(
            """UPDATE runs SET view=json_set(view,'$.status','running') WHERE id=?""",
            (rid,),
        )
    store = History(tmp_path)
    assert store.get(rid)["reason"] == "service_interrupted"
    store.db.close()


def test_storage_refuses_start(client):
    client.portal.call(
        lambda: app.state.manager.history.db.execute("PRAGMA query_only=on").close()
    )
    assert client.post("/api/runs", json={"key": str(uuid.uuid4())}).status_code == 503
    assert app.state.manager.active is None
