import json
import sqlite3

from fastapi.testclient import TestClient

from backend.app.main import app
from test_security import BASE
from test_workspaces import pair
from test_runs import outcome, start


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
        assert "python" in graph["courseMasteredNodeIds"]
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
    from backend.app.author import ReviewInput, checked_review
    import pytest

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
