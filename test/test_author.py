import json
import sqlite3

from fastapi.testclient import TestClient
from test_runs import outcome, start
from test_security import BASE
from test_workspaces import pair

from backend.app.main import app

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


def test_author_publication_conflict_failure_retry_and_learning(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        old = outcome(client, start(client, step="tools"))[0]
        created = client.post(DRAFTS, json={}).json()
        project = created["id"]
        path = DRAFTS + "/" + project
        issue_preview = client.post(path + "/publication", json={"revision": 1}).json()
        assert [(issue["field"], issue["chapterId"]) for issue in issue_preview["issues"]] == [
            ("title", None),
            ("title", created["document"]["chapters"][0]["id"]),
            ("markdown", created["document"]["chapters"][0]["id"]),
        ]
        assert issue_preview["token"] is None
        document = created["document"]
        document.update(title="本机阅读课", objective="核对调用 ID", source="自编合成内容", rights="本机学习")
        chapter = document["chapters"][0]
        chapter.update(title="核对结果", objective="匹配 ID", markdown="请求 B 对应结果 B。", knowledgeIds=["tools"],
                       exercise={"prompt": "哪条返回属于 B？", "answer": "结果 B", "rationale": "两条记录共享 ID"})
        change = {"document": document, "revision": 1}
        assert client.post(path, json=change).status_code == 200
        preview = client.post(path + "/publication", json={"revision": 2}).json()
        assert preview["issues"] == [] and preview["pack"]["id"] == project
        change["revision"] = 2
        document["rights"] = "个人试学"
        assert client.post(path, json=change).status_code == 200
        assert client.post(path + "/publish", json={"revision": 2, "token": preview["token"]}).status_code == 409
        assert client.get(f"/api/projects/{project}?workspace=practice-a").status_code == 404
        ready = client.post(path + "/publication", json={"revision": 3}).json()
        confirm = {"revision": 3, "token": ready["token"]}
        assert client.post(path + "/publish", json={**confirm, "token": "0" * 64}).status_code == 409
        client.portal.call(lambda: app.state.manager.history.db.execute("""CREATE TRIGGER fail_publish
            BEFORE INSERT ON installed_packs BEGIN SELECT RAISE(ABORT, 'fixture'); END""").close())
        assert client.post(path + "/publish", json=confirm).status_code == 503
        assert client.get(path).json()["publishedId"] is None
        client.portal.call(lambda: app.state.manager.history.db.execute("DROP TRIGGER fail_publish").close())
        published = client.post(path + "/publish", json=confirm)
        assert published.status_code == 200, published.text
        assert client.post(path + "/publish", json=confirm).json() == published.json()
        assert client.post(path + "/copy", json={}).json()["id"] != project
        assert [pack["id"] for pack in client.get("/api/packs").json()].count(project) == 1
        view = client.get(f"/api/projects/{project}?workspace=practice-a").json()
        assert view["version"] == "1.0.0"
        assert view["lessons"][0]["exercise"] == chapter["exercise"]
        assert view["file"] == "reading.txt" and "本机阅读课" in view["starter"]
        assert view["progress"][chapter["id"]] == "new"
        graph = client.get("/api/knowledge/graph").json()
        assert any(item["project"] == project and item["id"] == chapter["id"] for item in graph["lessons"]["tools"])
        assert client.post("/api/progress", json={"workspace": "practice-a", "step": chapter["id"],
                     "project": project, "packVersion": "1.0.0"}).status_code == 200

        # P11-A: in-place edit, assistant review prep, and re-publication bumps patch version while preserving chapter progress.
        document["title"] = "本机阅读课（修订版）"
        chapter["markdown"] = "请求 B 对应结果 B（已补充说明）。"
        chapter["knowledgeIds"] = ["tools", "python"]
        updated_draft = client.post(path, json={"document": document, "revision": 3})
        assert updated_draft.status_code == 200, updated_draft.text
        assert updated_draft.json()["revision"] == 4
        assert updated_draft.json()["publishedId"] == project
        assert client.post(
            path + "/prepare-review",
            json={"kind": "review", "chapterId": chapter["id"], "revision": 4},
        ).status_code == 200
        repreview = client.post(path + "/publication", json={"revision": 4})
        assert repreview.status_code == 200, repreview.text
        assert repreview.json()["issues"] == []
        assert repreview.json()["pack"]["version"] == "1.0.1"
        reconfirm = {"revision": 4, "token": repreview.json()["token"]}
        republished = client.post(path + "/publish", json=reconfirm)
        assert republished.status_code == 200, republished.text
        assert client.post(path + "/publish", json=reconfirm).json() == republished.json()
        assert [pack["id"] for pack in client.get("/api/packs").json()].count(project) == 1
        updated_view = client.get(f"/api/projects/{project}?workspace=practice-a").json()
        assert updated_view["version"] == "1.0.1"
        assert updated_view["title"] == "本机阅读课（修订版）"
        assert "已补充说明" in updated_view["lessons"][0]["markdown"]
        assert updated_view["progress"][chapter["id"]] == "completed"
        graph = client.get("/api/knowledge/graph").json()
        assert any(link["completed"] for link in graph["lessons"]["python"])
        assert "python" not in graph["masteredNodeIds"]
        assert graph["lessons"]["python"][0]["packVersion"] == "1.0.1"
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.get("/api/runs/" + old["runId"]).json() == old
        persisted = client.get(f"/api/projects/{project}?workspace=practice-a").json()
        assert persisted["version"] == "1.0.1"
        assert persisted["progress"][chapter["id"]] == "completed"


def test_author_task_worker_scope_busy_cancel_and_validated_adoption(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        manager = app.state.manager
        calls = []

        async def simulated_send(kind, **extra):
            calls.append((kind, extra))
            if kind == "cancel":
                manager.receive({"runId": extra["runId"], "type": "cancelled", "payload": {"reason": "cancelled"}})

        monkeypatch.setattr(manager.worker, "send", simulated_send)
        first = client.post(DRAFTS, json={}).json()
        second = client.post(DRAFTS, json={}).json()
        path = DRAFTS + "/" + first["id"]
        tasks = path + "/tasks"
        question = {"kind": "chat", "question": "什么是 Python？", "history": []}
        assert client.post(tasks, json={**question, "mode": "other"}).status_code == 422
        chat = client.post(tasks, json=question).json()
        assert chat["context"]["project"] == first["id"]
        assert calls[0][1]["author"] == question
        assert calls[0][1]["mode"] == "simulated" and calls[0][1]["exercise"] is False
        assert client.post(tasks, json=question).status_code == 409
        assert client.get(f"{DRAFTS}/{second['id']}/tasks/{chat['runId']}").status_code == 404
        assert client.post(f"/api/runs/{chat['runId']}/cancel", json={}).status_code == 200
        assert client.get(f"{tasks}/{chat['runId']}").json()["status"] == "cancelled"

        document = first["document"]
        chapter = document["chapters"][0]
        chapter.update(title="工具", objective="匹配两条记录", markdown="请求 B 对应结果 B。", knowledgeIds=["tools"])
        document["chapters"].append({"id": "other"})
        assert client.post(path, json={"document": document, "revision": 1}).status_code == 200
        review = {"kind": "draft", "chapterId": chapter["id"], "revision": 2, "intent": "核对 ID"}
        assert client.post(path + "/prepare-review", json={**review, "excerpt": "不在原文"}).status_code == 422
        preview = client.post(path + "/prepare-review", json=review).json()
        assert preview["material"] == chapter["markdown"] and preview["knowledge"] == ["工具调用"]
        assert preview["intent"] == "核对 ID"

        def respond(run, text):
            def events():
                manager.receive({"runId": run, "type": "delta", "payload": {"text": text}})
                manager.receive({"runId": run, "type": "completed", "payload": {}})
            client.portal.call(events)
            return client.get(f"{tasks}/{run}").json()

        exercise = {"prompt": "哪条结果和请求 B 相配？", "answer": "结果 B", "rationale": "依据原文"}
        candidate = {"kind": "suggestion", "feedback": "请核对依据。", "quote": chapter["markdown"], "exercise": exercise}
        for invalid in ("错误格式", json.dumps({**candidate, "quote": "假引文"})):
            run = client.post(tasks, json=review).json()["runId"]
            assert calls[-1][1]["author"] == preview
            result = respond(run, invalid)
            assert (result["status"], result["reason"], result["result"]) == ("failed", "invalid_author_result", None)
        run = client.post(tasks, json=review).json()["runId"]
        assert respond(run, json.dumps(candidate))["result"] == candidate
        assert client.get(path).json()["document"]["chapters"][0]["exercise"] is None
        adoption = {"runId": run, "chapterId": chapter["id"], "revision": 2}
        assert client.post(path + "/adopt", json={**adoption, "chapterId": "other"}).status_code == 409
        assert client.post(path, json={"document": document, "revision": 2}).status_code == 200
        assert client.post(path + "/adopt", json=adoption).status_code == 409
        run = client.post(tasks, json={**review, "revision": 3}).json()["runId"]
        respond(run, json.dumps(candidate))
        result = client.post(path + "/adopt", json={**adoption, "runId": run, "revision": 3}).json()
        assert result["document"]["chapters"][0]["exercise"] == exercise
        assert result["document"]["chapters"][1]["exercise"] is None
        assert client.portal.call(lambda: manager.history.db.execute("SELECT count(*) FROM runs").fetchone()[0]) == 0
        assert client.portal.call(lambda: manager.history.db.execute("SELECT count(*) FROM progress").fetchone()[0]) == 0


def test_author_real_channel_validation_fence_policy_and_redacted_log(tmp_path, monkeypatch):
    import pytest

    from backend.app.author import ReviewInput, checked_review

    material = '05  +134ms  tool.request    call_id=c-18  tool=count_chars  text="Pi SDK"'
    draft_data = ReviewInput(
        kind="draft",
        title="核对返回",
        objective="配对调用 ID",
        material=material,
        knowledge=["工具调用"],
        original=None,
        intent="核对 ID",
    )
    exercise = {"prompt": "c-18 对应哪个输入？", "answer": "Pi SDK", "rationale": "第 05 行记录了 c-18"}
    suggestion = {"kind": "suggestion", "feedback": "请核对原行。", "quote": material, "exercise": exercise}

    fenced_json = f"  ```json\n{json.dumps(suggestion, ensure_ascii=False)}\n```  "
    fenced_plain = f"```\n{json.dumps(suggestion, ensure_ascii=False)}\n```"
    assert checked_review(fenced_json, draft_data).model_dump() == suggestion
    assert checked_review(fenced_plain, draft_data).model_dump() == suggestion

    with pytest.raises(ValueError):
        checked_review(json.dumps({**suggestion, "quote": "编造的引文"}), draft_data)
    with pytest.raises(ValueError):
        checked_review(json.dumps({"kind": "keep", "feedback": "保留", "quote": material, "exercise": None}), draft_data)
    with pytest.raises(ValueError):
        checked_review(f"```json\n```json\n{json.dumps(suggestion, ensure_ascii=False)}\n```\n```", draft_data)

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.post(
            "/api/settings/tutor", json={"modelId": "glm-5.3-flashx", "skillEnabled": False}
        ).status_code == 200
        manager = app.state.manager
        calls = []

        async def fake_send(kind, **extra):
            calls.append((kind, extra))

        monkeypatch.setattr(manager.worker, "send", fake_send)
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        path = DRAFTS + "/" + draft_id
        tasks = path + "/tasks"
        document = created["document"]
        chapter = document["chapters"][0]
        secret_body = "SECRET_AUTHOR_MATERIAL_9911: " + material
        chapter.update(title="工具", objective="匹配 ID", markdown=secret_body, knowledgeIds=["tools"])
        assert client.post(path, json={"document": document, "revision": 1}).status_code == 200

        started = client.post(
            tasks,
            json={"kind": "draft", "mode": "real", "chapterId": chapter["id"], "revision": 2, "intent": "SECRET_INTENT_77"},
        )
        assert started.status_code == 200, started.text
        run_view = started.json()
        assert run_view["mode"] == "real"
        assert run_view["execution"] == {
            "provider": "do-code",
            "requestedModel": "glm-5.3-flashx",
            "model": None,
            "skillVersion": None,
        }
        assert calls[-1][0] == "start"
        assert calls[-1][1]["mode"] == "real"
        assert calls[-1][1]["modelId"] == "glm-5.3-flashx"

        rid = run_view["runId"]
        usage_payload = {
            "usage": {"input": 42, "output": 18, "cacheRead": 0, "cacheWrite": 0},
            "cost": None,
            "usageSource": "pi",
        }

        def finish_real():
            manager.receive({"runId": rid, "type": "started", "payload": {}})
            manager.receive({"runId": rid, "type": "session", "payload": {"piSession": "mem-1", "model": "glm-5.3-flashx"}})
            manager.receive({"runId": rid, "type": "delta", "payload": {"text": fenced_json}})
            manager.receive({"runId": rid, "type": "usage", "payload": usage_payload})
            manager.receive({"runId": rid, "type": "completed", "payload": {}})

        client.portal.call(finish_real)
        done = client.get(f"{tasks}/{rid}").json()
        assert done["status"] == "completed"
        assert done["mode"] == "real"
        assert done["execution"]["model"] == "glm-5.3-flashx"
        assert done["metrics"]["usage"] == usage_payload["usage"]
        assert done["result"] == suggestion

        # Intercept forbidden tool / approval events as tool_policy
        for forbidden in (
            {"type": "tool", "payload": {"name": "write", "stage": "tool_execution_start"}},
            {"type": "approval", "payload": {"callId": "00000000-0000-0000-0000-000000000001", "action": "exercise_feedback"}},
        ):
            chat_run = client.post(
                tasks,
                json={"kind": "chat", "mode": "real", "question": "SECRET_QUESTION_88", "history": []},
            ).json()["runId"]
            client.portal.call(lambda f=forbidden, r=chat_run: manager.receive({"runId": r, **f}))
            blocked = client.get(f"{tasks}/{chat_run}").json()
            assert (blocked["status"], blocked["reason"]) == ("failed", "tool_policy")

        assert client.portal.call(lambda: manager.history.db.execute("SELECT count(*) FROM runs").fetchone()[0]) == 0
        assert client.portal.call(lambda: manager.history.db.execute("SELECT count(*) FROM progress").fetchone()[0]) == 0

    raw_log = (tmp_path / "runs.jsonl").read_text(encoding="utf-8")
    assert "SECRET_AUTHOR_MATERIAL_9911" not in raw_log
    assert "SECRET_INTENT_77" not in raw_log
    assert "SECRET_QUESTION_88" not in raw_log
    entries = [json.loads(line) for line in raw_log.splitlines() if line.strip()]
    assert len(entries) == 3
    assert entries[0]["kind"] == "author"
    assert entries[0]["mode"] == "real"
    assert entries[0]["status"] == "completed"
    assert entries[0]["model"] == "glm-5.3-flashx"
    assert entries[0]["usage"] == usage_payload["usage"]
    assert entries[0]["contextBytes"] > 0
    assert [e["reason"] for e in entries[1:]] == ["tool_policy", "tool_policy"]


def test_author_draft_delete_security_conflict_active_task_and_published_retention(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        assert client.post(f"{DRAFTS}/course-1/delete", json={"revision": 1}, headers={"Origin": BASE}).status_code == 403
        pair(client)
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        path = f"{DRAFTS}/{draft_id}"

        assert client.post(f"{path}/delete", json={"revision": 1}, headers={"X-CSRF-Token": "bad"}).status_code == 403
        assert client.post(f"{path}/delete", json={"revision": 1}, headers={"Origin": "http://evil.example"}).status_code == 403
        assert client.post(f"{DRAFTS}/missing-draft/delete", json={"revision": 1}).status_code == 404
        assert client.post(f"{path}/delete", json={"revision": 2}).status_code == 409

        manager = app.state.manager

        async def fake_send(kind, **extra):
            if kind == "cancel":
                manager.receive({"runId": extra["runId"], "type": "cancelled", "payload": {"reason": "cancelled"}})

        monkeypatch.setattr(manager.worker, "send", fake_send)
        run = client.post(f"{path}/tasks", json={"kind": "chat", "question": "先检查运行中任务", "history": []}).json()
        busy_delete = client.post(f"{path}/delete", json={"revision": 1})
        assert busy_delete.status_code == 409 and "编课任务" in busy_delete.json()["detail"]
        assert client.post(f"/api/runs/{run['runId']}/cancel", json={}).status_code == 200

        deleted = client.post(f"{path}/delete", json={"revision": 1})
        assert deleted.status_code == 200, deleted.text
        assert deleted.json() == {"deleted": True, "id": draft_id}
        assert client.get(path).status_code == 404
        assert client.post(f"{path}/delete", json={"revision": 1}).status_code == 404

        # Published draft deletion removes only the draft record and preserves the installed course.
        second = client.post(DRAFTS, json={}).json()
        second_id = second["id"]
        second_path = f"{DRAFTS}/{second_id}"
        doc = second["document"]
        doc.update(title="发布后删草稿测试课", objective="保留已安装课程", source="自编测试", rights="本机学习")
        doc["chapters"][0].update(
            title="第一章",
            objective="核对课程保留",
            markdown="发布后删除草稿不影响已安装课程。",
            knowledgeIds=["tools"],
            exercise={"prompt": "删除草稿会影响已发布课程吗？", "answer": "不会", "rationale": "两者分开存储"},
        )
        assert client.post(second_path, json={"revision": 1, "document": doc}).status_code == 200
        preview = client.post(f"{second_path}/publication", json={"revision": 2}).json()
        assert preview["issues"] == []
        assert client.post(f"{second_path}/publish", json={"revision": 2, "token": preview["token"]}).status_code == 200
        assert client.post(f"{second_path}/delete", json={"revision": 2}).status_code == 200
        assert client.get(second_path).status_code == 404
        assert client.get(f"/api/projects/{second_id}?workspace=practice-a").status_code == 200

    with TestClient(app, base_url=BASE) as client:
        pair(client)
        assert client.get(path).status_code == 404
        assert client.get(second_path).status_code == 404
        assert client.get(DRAFTS).json() == []
        assert client.get(f"/api/projects/{second_id}?workspace=practice-a").status_code == 200


def test_author_minimal_required_publish_and_conditional_exercise(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        path = f"{DRAFTS}/{draft_id}"
        doc = created["document"]
        ch_id = doc["chapters"][0]["id"]

        # 1. Missing any of the 3 core required fields blocks publication with exact PublicationIssue.
        cases = [
            ("", "第一章", "正文内容", [("title", None)]),
            ("极简课程", "", "正文内容", [("title", ch_id)]),
            ("极简课程", "第一章", "", [("markdown", ch_id)]),
        ]
        rev = 1
        for course_title, ch_title, ch_md, expected in cases:
            doc["title"] = course_title
            doc["chapters"][0].update(title=ch_title, objective="", markdown=ch_md, knowledgeIds=[], exercise=None)
            saved = client.post(path, json={"revision": rev, "document": doc})
            assert saved.status_code == 200, saved.text
            rev = saved.json()["revision"]
            preview = client.post(f"{path}/publication", json={"revision": rev}).json()
            assert [(i["field"], i["chapterId"]) for i in preview["issues"]] == expected
            assert preview["token"] is None
            assert client.post(f"{path}/publish", json={"revision": rev, "token": "0" * 64}).status_code == 422

        # 2. Minimal pure-reading course (only 3 required fields, 0 objective/source/rights/knowledgeIds/exercises) publishes cleanly.
        doc["title"] = "极简纯阅读课"
        doc["objective"] = ""
        doc["source"] = ""
        doc["rights"] = ""
        doc["chapters"][0].update(
            title="核心概念速览",
            objective="",
            markdown="只填课程名、章节名和正文即可直接发布并学习。",
            knowledgeIds=[],
            exercise=None,
        )
        saved = client.post(path, json={"revision": rev, "document": doc})
        assert saved.status_code == 200, saved.text
        rev = saved.json()["revision"]
        preview = client.post(f"{path}/publication", json={"revision": rev}).json()
        assert preview["issues"] == [], preview["issues"]
        assert preview["pack"]["source"] == "本机自编课程"
        assert preview["pack"]["rights"] == "作者原创学习笔记"
        published = client.post(f"{path}/publish", json={"revision": rev, "token": preview["token"]})
        assert published.status_code == 200, published.text

        view = client.get(f"/api/projects/{draft_id}?workspace=practice-a").json()
        assert view["title"] == "极简纯阅读课"
        assert view["lessons"][0]["objective"] == ""
        assert view["lessons"][0]["knowledgeIds"] == []
        assert view["lessons"][0]["exercise"] is None

        # Offline tutor & progress work smoothly with empty objective and empty knowledgeIds.
        run_id = start(client, project=draft_id, step=ch_id, packVersion="1.0.0", question="帮我提炼本章要点")
        state, _ = outcome(client, run_id)
        assert state["status"] == "completed"
        assert "核心概念速览" in state["text"]
        assert "的核心目标是：。" not in state["text"]
        assert client.post(
            "/api/progress",
            json={"workspace": "practice-a", "step": ch_id, "project": draft_id, "packVersion": "1.0.0"},
        ).status_code == 200

        # 3. Conditional exercise checks: short_answer requires prompt+answer (rationale optional); python_code requires prompt+starterCode+testCode.
        doc["chapters"][0]["exercise"] = {"kind": "short_answer", "prompt": "本章讲了什么？", "answer": "", "rationale": ""}
        rev = client.post(path, json={"revision": rev, "document": doc}).json()["revision"]
        partial_sa = client.post(f"{path}/publication", json={"revision": rev}).json()
        assert [(i["field"], i["chapterId"]) for i in partial_sa["issues"]] == [("answer", ch_id)]

        doc["chapters"][0]["exercise"] = {"kind": "short_answer", "prompt": "本章讲了什么？", "answer": "最小必填发布", "rationale": ""}
        rev = client.post(path, json={"revision": rev, "document": doc}).json()["revision"]
        ok_sa = client.post(f"{path}/publication", json={"revision": rev}).json()
        assert ok_sa["issues"] == [], ok_sa["issues"]
        assert client.post(f"{path}/publish", json={"revision": rev, "token": ok_sa["token"]}).status_code == 200
        sa_view = client.get(f"/api/projects/{draft_id}?workspace=practice-a").json()
        assert sa_view["lessons"][0]["exercise"] == {"prompt": "本章讲了什么？", "answer": "最小必填发布", "rationale": ""}

        doc["chapters"][0]["exercise"] = {"kind": "python_code", "prompt": "实现 f(x)", "starterCode": "", "testCode": ""}
        rev = client.post(path, json={"revision": rev, "document": doc}).json()["revision"]
        partial_py = client.post(f"{path}/publication", json={"revision": rev}).json()
        assert {i["field"] for i in partial_py["issues"]} == {"starterCode", "testCode"}


def test_p27b_python_ai_review_add_tests_fix_code_tests_only_adopt_and_transfer_scaffold(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        manager = app.state.manager
        calls = []

        async def fake_send(kind, **extra):
            calls.append((kind, extra))

        monkeypatch.setattr(manager.worker, "send", fake_send)

        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        path = f"{DRAFTS}/{draft_id}"
        tasks = f"{path}/tasks"
        doc = created["document"]
        ch = doc["chapters"][0]
        ch_id = ch["id"]
        quote = "当输入列表为空时返回 0，否则返回元素求和。"
        doc["title"] = "Python 编题升级测试"
        ch.update(
            title="列表求和",
            objective="实现安全求和并处理空列表",
            markdown=f"规则说明：{quote}",
            knowledgeIds=["python"],
            exercise=None,
        )
        rev = client.post(path, json={"revision": 1, "document": doc}).json()["revision"]

        # 1. Reject add_tests / fix_code when no exercise exists or wrong kind or missing testError.
        assert client.post(
            f"{path}/prepare-review",
            json={"kind": "add_tests", "exerciseKind": "python_code", "chapterId": ch_id, "revision": rev},
        ).status_code == 422
        assert client.post(
            f"{path}/prepare-review",
            json={"kind": "fix_code", "exerciseKind": "python_code", "chapterId": ch_id, "revision": rev, "testError": "err"},
        ).status_code == 422

        def finish_run(run_id, payload):
            def push():
                manager.receive({"runId": run_id, "type": "delta", "payload": {"text": json.dumps(payload, ensure_ascii=False)}})
                manager.receive({"runId": run_id, "type": "completed", "payload": {}})
            client.portal.call(push)
            return client.get(f"{tasks}/{run_id}").json()

        # 2. python_code draft rejects mismatched short_answer return as invalid_author_result.
        bad_run = client.post(
            tasks,
            json={"kind": "draft", "exerciseKind": "python_code", "mode": "real", "chapterId": ch_id, "revision": rev},
        ).json()["runId"]
        bad_done = finish_run(bad_run, {
            "kind": "suggestion",
            "feedback": "错误题型",
            "quote": quote,
            "exercise": {"kind": "short_answer", "prompt": "空列表返回什么？", "answer": "0", "rationale": "规则"},
        })
        assert (bad_done["status"], bad_done["reason"], bad_done["result"]) == ("failed", "invalid_author_result", None)

        # 3. Valid python_code draft with 5-piece set + transferPrompt/transferPoints succeeds and adopts cleanly.
        py_exercise = {
            "kind": "python_code",
            "prompt": "实现 safe_sum(nums)，空列表返回 0，否则返回总和。",
            "starterCode": "def safe_sum(nums):\n    # TODO\n    raise NotImplementedError\n",
            "testCode": "def test_basic():\n    assert safe_sum([1, 2]) == 3\n",
            "answer": "def safe_sum(nums):\n    return sum(nums) if nums else 0\n",
            "rationale": "注意空列表分支。",
            "transferPrompt": "如果 nums 里混入了 None，直接 sum(nums) 会发生什么？",
            "transferPoints": "会抛出 TypeError；需在求和前过滤或校验类型。",
        }
        draft_run = client.post(
            tasks,
            json={"kind": "draft", "exerciseKind": "python_code", "mode": "real", "chapterId": ch_id, "revision": rev},
        ).json()["runId"]
        assert calls[-1][1]["author"]["exerciseKind"] == "python_code"
        draft_done = finish_run(draft_run, {
            "kind": "suggestion",
            "feedback": "已按规则生成 Python 5 件套与迁移题。",
            "quote": quote,
            "exercise": py_exercise,
        })
        assert draft_done["status"] == "completed"
        assert draft_done["result"]["exercise"]["transferPrompt"] == py_exercise["transferPrompt"]

        adopted = client.post(f"{path}/adopt", json={"runId": draft_run, "chapterId": ch_id, "revision": rev})
        assert adopted.status_code == 200, adopted.text
        rev = adopted.json()["revision"]
        saved_ex = adopted.json()["document"]["chapters"][0]["exercise"]
        assert saved_ex["kind"] == "python_code"
        assert saved_ex["transferPrompt"] == py_exercise["transferPrompt"]
        assert saved_ex["transferPoints"] == py_exercise["transferPoints"]

        # 4. One inspection binds both runs to the same test script.
        body = {"chapterId": ch_id, "action": "dual", "role": "reference",
                "code": saved_ex["answer"], "testCode": saved_ex["testCode"]}
        inspect = client.post("/api/exercises/inspect", json={
            **body, "scope": "author", "draftId": path.rsplit("/", 1)[-1], "starterCode": saved_ex["starterCode"],
        })
        assert inspect.status_code == 200, inspect.text
        reference_confirmation, starter_confirmation = inspect.json()["confirmations"]
        ans_check = client.post(
            f"{path}/test-python",
            json={**body, "confirmation": reference_confirmation},
        )
        assert ans_check.status_code == 200 and ans_check.json()["passed"] is True
        starter_check = client.post(
            f"{path}/test-python",
            json={**body, "code": saved_ex["starterCode"], "role": "starter", "confirmation": starter_confirmation},
        )
        assert starter_check.status_code == 200 and starter_check.json()["passed"] is False

        # 5. add_tests + testsOnly=True adoption updates ONLY testCode while preserving prompt/starterCode/answer/transfer.
        add_tests_preview = client.post(
            f"{path}/prepare-review",
            json={"kind": "add_tests", "exerciseKind": "python_code", "chapterId": ch_id, "revision": rev},
        )
        assert add_tests_preview.status_code == 200
        assert add_tests_preview.json()["original"]["starterCode"] == py_exercise["starterCode"]
        add_run = client.post(
            tasks,
            json={"kind": "add_tests", "exerciseKind": "python_code", "mode": "real", "chapterId": ch_id, "revision": rev},
        ).json()["runId"]
        expanded_tests = (
            "def test_basic():\n    assert safe_sum([1, 2]) == 3\n\n"
            "def test_empty():\n    assert safe_sum([]) == 0\n\n"
            "def test_negative():\n    assert safe_sum([-2, 5]) == 3\n"
        )
        add_done = finish_run(add_run, {
            "kind": "suggestion",
            "feedback": "补充了空列表与负数用例。",
            "quote": quote,
            "exercise": {
                **py_exercise,
                "prompt": "即便模型改了题干，testsOnly 也不应覆盖作者原题干",
                "testCode": expanded_tests,
            },
        })
        assert add_done["status"] == "completed"
        partial_adopted = client.post(
            f"{path}/adopt",
            json={"runId": add_run, "chapterId": ch_id, "revision": rev, "testsOnly": True},
        )
        assert partial_adopted.status_code == 200, partial_adopted.text
        rev = partial_adopted.json()["revision"]
        after_partial = partial_adopted.json()["document"]["chapters"][0]["exercise"]
        assert after_partial["testCode"] == expanded_tests
        assert after_partial["prompt"] == py_exercise["prompt"]
        assert after_partial["starterCode"] == py_exercise["starterCode"]
        assert after_partial["transferPrompt"] == py_exercise["transferPrompt"]

        # 6. fix_code requires non-empty testError (422 if blank) and forwards trimmed testError to worker.
        assert client.post(
            f"{path}/prepare-review",
            json={"kind": "fix_code", "exerciseKind": "python_code", "chapterId": ch_id, "revision": rev, "testError": "   "},
        ).status_code == 422
        fix_preview = client.post(
            f"{path}/prepare-review",
            json={
                "kind": "fix_code",
                "exerciseKind": "python_code",
                "chapterId": ch_id,
                "revision": rev,
                "testError": "  AssertionError: test_empty failed  ",
            },
        )
        assert fix_preview.status_code == 200
        assert fix_preview.json()["testError"] == "AssertionError: test_empty failed"

        # 7. Publish preserves transferPrompt & transferPoints in installed course snapshot.
        pub_preview = client.post(f"{path}/publication", json={"revision": rev}).json()
        assert pub_preview["issues"] == []
        pub = client.post(f"{path}/publish", json={"revision": rev, "token": pub_preview["token"]})
        assert pub.status_code == 200, pub.text
        view = client.get(f"/api/projects/{draft_id}?workspace=practice-a").json()
        pub_ex = view["lessons"][0]["exercise"]
        assert pub_ex["kind"] == "python_code"
        assert pub_ex["transferPrompt"] == py_exercise["transferPrompt"]
        assert pub_ex["transferPoints"] == py_exercise["transferPoints"]
        assert pub_ex["testCode"] == expanded_tests

        # 8. Blank saved exercise is omitted as original=None on kind="draft" prepare-review.
        blank_draft = client.post(DRAFTS, json={}).json()
        blank_path = f"{DRAFTS}/{blank_draft['id']}"
        blank_doc = blank_draft["document"]
        blank_ch = blank_doc["chapters"][0]
        blank_ch.update(
            title="空题草稿",
            objective="测试空白题过滤",
            markdown="规则：空输入返回空列表。",
            exercise={"kind": "python_code", "prompt": "", "starterCode": "", "testCode": "", "answer": "", "rationale": ""},
        )
        blank_rev = client.post(blank_path, json={"revision": 1, "document": blank_doc}).json()["revision"]
        blank_preview = client.post(
            f"{blank_path}/prepare-review",
            json={"kind": "draft", "exerciseKind": "python_code", "chapterId": blank_ch["id"], "revision": blank_rev},
        )
        assert blank_preview.status_code == 200
        assert blank_preview.json()["original"] is None

    # 9. checked_review tolerates prose-wrapped ```json``` fences & CRLF quote normalization while still rejecting fabricated quotes.
    import pytest

    from backend.app.author import ReviewInput, checked_review

    crlf_material = "第一行说明\r\n第二行关键约束"
    review_data = ReviewInput(
        kind="draft",
        exerciseKind="short_answer",
        title="换行核对",
        objective="检查引号与换行",
        material=crlf_material,
        knowledge=[],
        original=None,
        intent="",
    )
    valid_payload = {
        "kind": "suggestion",
        "feedback": "基于原文两行拟题。",
        "quote": "第一行说明\n第二行关键约束",
        "exercise": {"kind": "short_answer", "prompt": "第二行约束是什么？", "answer": "关键约束", "rationale": "见原文"},
    }
    wrapped_fence = f"以下是评审结果：\n```json\n{json.dumps(valid_payload, ensure_ascii=False)}\n```\n请查收。"
    assert checked_review(wrapped_fence, review_data).quote == "第一行说明\n第二行关键约束"

    wrapped_plain = f"评审结果如下：{json.dumps(valid_payload, ensure_ascii=False)}（完毕）"
    assert checked_review(wrapped_plain, review_data).exercise.answer == "关键约束"

    with pytest.raises(ValueError):
        checked_review(json.dumps({**valid_payload, "quote": "不存在的编造引文"}, ensure_ascii=False), review_data)





def test_python_inspection_is_read_only_and_binds_unsaved_trial(tmp_path, monkeypatch):
    from unittest.mock import patch

    from backend.app import author
    from backend.app.exercise_runner import CheckFailure

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        endpoint = "/api/exercises/inspect"
        assert client.post(endpoint, json={}, headers={"Origin": BASE}).status_code == 403
        pair(client)
        draft = client.post(DRAFTS, json={}).json()
        other = client.post(DRAFTS, json={}).json()
        path = f"{DRAFTS}/{draft['id']}/test-python"
        marker = tmp_path / "inspection-side-effect"
        body = {
            "chapterId": "unsaved-chapter", "action": "suggestion", "candidateId": "a" * 32,
            "role": "reference",
            "code": "# open('comment')\nexample = 'eval(42)'\nfrom pathlib import Path\n"
                    f"Path({str(marker)!r}).write_text('test')\nraise RuntimeError('not executed')\n",
            "testCode": "import shutil, os, urllib.request, ctypes\nshutil.rmtree('sample')\n"
                        "os.system('sample')\nurllib.request.urlopen('sample')\nctypes.CDLL('sample')\n"
                        "eval('sample')\n",
        }
        req = {**body, "scope": "author", "draftId": draft["id"]}
        for headers in ({"Origin": "http://example.invalid"}, {"X-CSRF-Token": "invalid"}, {"Host": "example.invalid"}):
            assert client.post(endpoint, json=req, headers=headers).status_code == 403
        report = client.post(endpoint, json=req)
        assert report.status_code == 200, report.text
        assert [(hit["source"], hit["category"], hit["line"]) for hit in report.json()["findings"]] == [
            ("reference", "file", 4), ("tests", "file", 2), ("tests", "command", 3),
            ("tests", "network", 4), ("tests", "native", 5), ("tests", "dynamic", 6),
        ]
        assert "not executed" not in report.text
        assert not marker.exists()
        assert client.get(f"{DRAFTS}/{draft['id']}").json() == draft
        assert not app.state.manager.page_passes

        def changed(**changes):
            return {**body, "confirmation": report.json()["confirmations"][0], **changes}

        calls = []
        execute = author.execute_custom_check

        async def spy(*args):
            calls.append(args)
            return await execute(*args)

        monkeypatch.setattr(author, "execute_custom_check", spy)
        for invalid in [body, changed(code="pass"), changed(testCode="pass"), changed(role="starter"),
                        changed(chapterId="other"), changed(candidateId="b" * 32),
                        changed(action="single", candidateId=None)]:
            assert client.post(path, json=invalid).status_code == 409
        assert client.post(f"{DRAFTS}/{other['id']}/test-python", json=changed()).status_code == 409
        assert calls == []

        broken = client.post(endpoint, json={**req, "code": "pass\ndef broken(:\n"})
        assert broken.json()["syntaxErrors"] == [{"source": "reference", "line": 2}]
        assert broken.json()["confirmations"] == []
        many = client.post(endpoint, json={**req, "code": "open('sample')\n" * 14, "testCode": "pass"})
        assert len(many.json()["findings"]) == 12 and many.json()["omitted"] == 2
        valid = {**req, "code": "def f(): return 7", "testCode": "assert f() == 7"}
        with patch("backend.app.author.inspect_sources", side_effect=CheckFailure("check_timeout")):
            timeout = client.post(endpoint, json=valid)
            assert timeout.status_code == 422 and "预检超时" in timeout.json()["detail"]
        confirmation = client.post(endpoint, json=valid).json()["confirmations"][0]
        accepted = client.post(path, json=changed(code=valid["code"], testCode=valid["testCode"], confirmation=confirmation))
        assert accepted.status_code == 200 and accepted.json()["passed"]
        assert len(calls) == 1


def test_author_draft_create_with_initial_chapters_and_rejections(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)

        # 1. Create custom zone to verify target zone binding and version sync.
        zone_resp = client.post("/api/zones", json={"title": "HTTP 请求入门", "summary": "学习请求行与状态码"})
        assert zone_resp.status_code == 200, zone_resp.text
        zone_id = zone_resp.json()["packId"]

        # 2. Original blank creation remains 100% compatible.
        blank_default = client.post(DRAFTS, json={})
        assert blank_default.status_code == 200, blank_default.text
        bd_doc = blank_default.json()["document"]
        assert bd_doc["knowledgePack"] == "agent-development"
        assert bd_doc["title"] == ""
        assert len(bd_doc["chapters"]) == 1
        assert bd_doc["chapters"][0]["title"] == ""
        assert bd_doc["chapters"][0]["markdown"] == ""

        blank_zone = client.post(DRAFTS, json={"knowledgePack": zone_id})
        assert blank_zone.status_code == 200, blank_zone.text
        assert blank_zone.json()["document"]["knowledgePack"] == zone_id
        assert len(blank_zone.json()["document"]["chapters"]) == 1

        # 3. Atomic multi-chapter creation succeeds in one transaction with unique stable chapter IDs.
        initial_payload = {
            "knowledgePack": zone_id,
            "title": "  如何读懂一次 HTTP 请求  ",
            "objective": "辨认方法、目标与状态码",
            "chapters": [
                {
                    "title": "先找方法和目标",
                    "objective": "识别请求行",
                    "markdown": "```http\r\nGET /guide?lang=zh HTTP/1.1\r\n# 注释不拆章\r\n```\r\n\r\n圈出 GET。",
                },
                {
                    "title": "用状态码决定下一步",
                    "markdown": "状态行 `HTTP/1.1 404 Not Found` 表示未找到资源。",
                },
            ],
        }
        created_resp = client.post(DRAFTS, json=initial_payload)
        assert created_resp.status_code == 200, created_resp.text
        created = created_resp.json()
        assert created["revision"] == 1
        assert created["publishedId"] is None
        doc = created["document"]
        assert doc["knowledgePack"] == zone_id
        assert doc["knowledgeVersion"] == "1.0.0"
        assert doc["title"] == "如何读懂一次 HTTP 请求"
        assert doc["objective"] == "辨认方法、目标与状态码"
        assert len(doc["chapters"]) == 2
        ch_ids = [ch["id"] for ch in doc["chapters"]]
        assert len(set(ch_ids)) == 2
        assert all(cid.startswith("chapter-") for cid in ch_ids)
        assert "\r\n" not in doc["chapters"][0]["markdown"]
        assert "# 注释不拆章" in doc["chapters"][0]["markdown"]
        assert client.get(f"{DRAFTS}/{created['id']}").json() == created

        # Empty course title is allowed for draft creation (author may fill before publishing).
        untitled_resp = client.post(
            DRAFTS,
            json={
                "knowledgePack": zone_id,
                "title": "",
                "chapters": [{"title": "单章草稿", "markdown": "正文内容"}],
            },
        )
        assert untitled_resp.status_code == 200, untitled_resp.text
        assert untitled_resp.json()["document"]["title"] == ""

        # 4. All invalid payloads are rejected BEFORE insert_draft, leaving zero residual drafts.
        before_ids = [item["id"] for item in client.get(DRAFTS).json()]
        valid_ch = {"title": "第一章", "markdown": "正文内容"}
        invalid_cases = [
            (422, {"knowledgePack": zone_id, "chapters": []}),
            (422, {"knowledgePack": zone_id, "chapters": [{**valid_ch, "title": f"章{i}"} for i in range(13)]}),
            (422, {"knowledgePack": zone_id, "title": "课" * 81, "chapters": [valid_ch]}),
            (422, {"knowledgePack": zone_id, "objective": "目" * 501, "chapters": [valid_ch]}),
            (422, {"knowledgePack": zone_id, "chapters": [{"title": "章" * 81, "markdown": "正文"}]}),
            (422, {"knowledgePack": zone_id, "chapters": [{"title": "   ", "markdown": "正文"}]}),
            (422, {"knowledgePack": zone_id, "chapters": [{"title": "空正文", "markdown": "   "}]}),
            (422, {"knowledgePack": zone_id, "chapters": [{"title": "超长正文", "markdown": "a" * 16001}]}),
            (
                422,
                {
                    "knowledgePack": zone_id,
                    "chapters": [{"title": f"大章 {i}", "markdown": "中" * 12000} for i in range(8)],
                },
            ),
            (422, {"knowledgePack": zone_id, "title": "bad\0title", "chapters": [valid_ch]}),
            (422, {"knowledgePack": zone_id, "objective": "bad\0obj", "chapters": [valid_ch]}),
            (422, {"knowledgePack": zone_id, "chapters": [{"title": "bad\0ch", "markdown": "正文"}]}),
            (422, {"knowledgePack": zone_id, "chapters": [{"title": "含空字节", "markdown": "abc\0def"}]}),
            (422, {"knowledgePack": zone_id, "unknownField": True, "chapters": [valid_ch]}),
            (404, {"knowledgePack": "nonexistent-zone-id", "chapters": [valid_ch]}),
        ]
        for expected_status, payload in invalid_cases:
            resp = client.post(DRAFTS, json=payload)
            assert resp.status_code == expected_status, f"Expected {expected_status} for {payload!r}, got {resp.status_code}: {resp.text}"

        after_ids = [item["id"] for item in client.get(DRAFTS).json()]
        assert after_ids == before_ids, "Rejected draft creations must leave zero residual drafts"


def test_p37_c_checked_chapter_assist_validation_and_filtering():
    import pytest

    from backend.app import author

    q1 = "先圈出第一行开头的 GET，再核对请求目标 /guide?lang=zh。"
    q2 = "响应状态码 404 表示服务端未找到目标资源。"
    data = author.ChapterAssistInput(
        title="先找方法和目标",
        currentObjective="",
        material=f"{q1}\r\n{q2}",
        availableNodes=[
            author.ChapterAssistAvailableNode(id="request-line", title="请求行", type="concept", summary="请求第一行"),
            author.ChapterAssistAvailableNode(id="status-code", title="响应状态码", type="concept", summary="响应状态"),
        ],
        existingKnowledgeIds=["status-code"],
        intent="补齐目标与关联",
    )

    mixed = {
        "kind": "suggestion",
        "feedback": "已结合正文提炼目标并推荐关联。",
        "objective": "从 HTTP 请求中辨认方法与请求目标，并识别 404 状态码。",
        "knowledgeLinks": [
            {"nodeId": "request-line", "reason": "正文直接拆解请求行组成。", "quote": q1},
            {"nodeId": "request-line", "reason": "重复 nodeId 应过滤。", "quote": q1},
            {"nodeId": "nonexistent-node", "reason": "编造节点应过滤。", "quote": q1},
            {"nodeId": "status-code", "reason": "伪造引文应过滤。", "quote": "不存在于正文中的伪造引文"},
        ],
        "missingConcepts": [
            {"title": "Host 首部", "reason": "正文涉及主机头但图谱暂缺。"},
            {"title": "host 首部", "reason": "大小写重复应去重。"},
            {"title": "请求行", "reason": "已存在于图谱中的概念应过滤。"},
            *[
                {"title": f"新概念{i}", "reason": f"理由{i}"}
                for i in range(1, 9)
            ],
        ],
    }
    res = author.checked_chapter_assist(f"```json\n{json.dumps(mixed, ensure_ascii=False)}\n```", data)
    assert res.kind == "suggestion"
    assert res.objective.startswith("从 HTTP 请求中辨认")
    assert [(item.nodeId, item.title) for item in res.knowledgeLinks] == [("request-line", "请求行")]
    assert len(res.missingConcepts) == 6
    assert res.missingConcepts[0].title == "Host 首部"
    assert res.filteredCount >= 5

    # Reject empty suggestion when objective, valid links, and missingConcepts are all empty
    empty_suggestion = {
        "kind": "suggestion",
        "feedback": "无有效内容",
        "objective": "",
        "knowledgeLinks": [
            {"nodeId": "ghost-id", "reason": "非法", "quote": q1},
            {"nodeId": "request-line", "reason": "伪造引文", "quote": "完全不在原文里"},
        ],
        "missingConcepts": [],
    }
    with pytest.raises(ValueError):
        author.checked_chapter_assist(json.dumps(empty_suggestion, ensure_ascii=False), data)

    # Reject unexpected top-level keys and overlong objective
    with pytest.raises(ValueError):
        author.checked_chapter_assist(json.dumps({"kind": "insufficient", "feedback": "缺材料", "extra": 1}), data)
    with pytest.raises(ValueError):
        author.checked_chapter_assist(
            json.dumps({"kind": "suggestion", "feedback": "超长目标", "objective": "目" * 201}),
            data,
        )


def test_p37_c_chapter_assist_api_offline_stub_and_revision_guard(tmp_path, monkeypatch):
    import threading
    import time
    from http.server import BaseHTTPRequestHandler, HTTPServer

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))

    seen_requests: list[dict] = []
    stub_state = {"reply": ""}

    class StubHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            seen_requests.append(body)
            content = stub_state["reply"]
            chunk1 = {
                "id": "chatcmpl-p37c-ch",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37c",
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}],
            }
            chunk2 = {
                "id": "chatcmpl-p37c-ch",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": body.get("model") or "stub-p37c",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 40, "completion_tokens": 25, "total_tokens": 65},
            }
            payload = (
                f"data: {json.dumps(chunk1, ensure_ascii=False)}\n\n"
                f"data: {json.dumps(chunk2, ensure_ascii=False)}\n\n"
                "data: [DONE]\n\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = HTTPServer(("127.0.0.1", 0), StubHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def wait_author_task(client, draft_id, run_id):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            res = client.get(f"{DRAFTS}/{draft_id}/tasks/{run_id}")
            assert res.status_code == 200, res.text
            view = res.json()
            if view["status"] in ("completed", "failed", "cancelled"):
                return view
            time.sleep(0.05)
        raise AssertionError("chapter_assist task timed out")

    try:
        with TestClient(app, base_url=BASE) as client:
            pair(client)
            quote = "先圈出第一行开头的 GET，再核对请求目标 /guide?lang=zh 与 Host 首部。"
            created = client.post(
                DRAFTS,
                json={
                    "knowledgePack": "agent-development",
                    "title": "AI 补目标与关联测试课",
                    "chapters": [
                        {
                            "title": "工具调用观察",
                            "markdown": f"本节演示如何核对工具调用请求与结果。\n{quote}",
                        }
                    ],
                },
            )
            assert created.status_code == 200, created.text
            draft = created.json()
            draft_id = draft["id"]
            ch_id = draft["document"]["chapters"][0]["id"]

            # 1. Stale revision -> 409; mismatched excerpt -> 422
            assert client.post(
                f"{DRAFTS}/{draft_id}/tasks",
                json={"kind": "chapter_assist", "revision": 99, "mode": "simulated", "chapterId": ch_id},
            ).status_code == 409
            assert client.post(
                f"{DRAFTS}/{draft_id}/tasks",
                json={
                    "kind": "chapter_assist",
                    "revision": 1,
                    "mode": "simulated",
                    "chapterId": ch_id,
                    "excerpt": "不在已保存正文里的选区",
                },
            ).status_code == 422

            # 2. Offline simulated mode returns insufficient with empty suggestions (D-05)
            sim_start = client.post(
                f"{DRAFTS}/{draft_id}/tasks",
                json={"kind": "chapter_assist", "revision": 1, "mode": "simulated", "chapterId": ch_id},
            )
            assert sim_start.status_code == 200, sim_start.text
            sim_view = wait_author_task(client, draft_id, sim_start.json()["runId"])
            assert sim_view["status"] == "completed"
            assert sim_view["result"] is None
            ca = sim_view["chapterAssistResult"]
            assert ca["kind"] == "insufficient"
            assert ca["objective"] == ""
            assert ca["knowledgeLinks"] == []
            assert ca["missingConcepts"] == []

            # 3. Configure local 127.0.0.1 OpenAI stub
            cfg = client.post(
                "/api/settings/tutor",
                json={
                    "provider": "custom",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "modelId": "stub-p37c",
                    "apiKey": "local-stub-p37c-secret",
                },
            )
            assert cfg.status_code == 200, cfg.text

            # 4. Real mode via local stub: returns valid objective + valid link + missing concept, filters fake nodeId & fake quote
            stub_state["reply"] = json.dumps(
                {
                    "kind": "suggestion",
                    "feedback": "已提炼章节目标并匹配内置工具调用节点。",
                    "objective": "能够核对工具调用请求与返回结果并定位关键字段。",
                    "knowledgeLinks": [
                        {"nodeId": "tools", "reason": "本章核心涉及工具调用请求与结果。", "quote": quote},
                        {"nodeId": "fake-node-id", "reason": "非法节点应过滤。", "quote": quote},
                        {"nodeId": "loop", "reason": "伪造引文应过滤。", "quote": "伪造不存在的句子"},
                    ],
                    "missingConcepts": [
                        {"title": "Host 首部", "reason": "正文涉及 Host 首部但图谱中未建此节点。"},
                    ],
                },
                ensure_ascii=False,
            )
            real_start = client.post(
                f"{DRAFTS}/{draft_id}/tasks",
                json={
                    "kind": "chapter_assist",
                    "revision": 1,
                    "mode": "real",
                    "chapterId": ch_id,
                    "intent": "聚焦核心概念",
                },
            )
            assert real_start.status_code == 200, real_start.text
            real_view = wait_author_task(client, draft_id, real_start.json()["runId"])
            assert real_view["status"] == "completed", real_view
            assert real_view["result"] is None
            res = real_view["chapterAssistResult"]
            assert res["kind"] == "suggestion"
            assert res["objective"] == "能够核对工具调用请求与返回结果并定位关键字段。"
            assert len(res["knowledgeLinks"]) == 1
            assert res["knowledgeLinks"][0]["nodeId"] == "tools"
            assert res["knowledgeLinks"][0]["title"] == "工具调用"
            assert res["filteredCount"] == 2
            assert res["missingConcepts"] == [{"title": "Host 首部", "reason": "正文涉及 Host 首部但图谱中未建此节点。"}]
            assert len(seen_requests) == 1
            assert "local-stub-p37c-secret" not in json.dumps(seen_requests[0], ensure_ascii=False)
    finally:
        server.shutdown()
        server.server_close()
