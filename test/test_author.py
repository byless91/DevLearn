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
        assert view["lessons"][0]["exercise"]["prompt"] == chapter["exercise"]["prompt"]
        assert "结果 B" in view["lessons"][0]["exercise"]["answer"]
        assert "两条记录共享 ID" in view["lessons"][0]["exercise"]["answer"]
        assert view["file"] == "reading.txt" and "本机阅读课" in view["starter"]
        assert view["progress"][chapter["id"]] == "new"
        graph = client.get("/api/knowledge/graph").json()
        assert any(item["project"] == project and item["id"] == chapter["id"] for item in graph["lessons"]["tools"])
        assert client.post("/api/progress", json={"workspace": "practice-a", "step": chapter["id"],
                     "project": project, "packVersion": "1.0.0"}).status_code == 200

        # P11-A: in-place edit and re-publication bumps patch version while preserving chapter progress.
        document["title"] = "本机阅读课（修订版）"
        chapter["markdown"] = "请求 B 对应结果 B（已补充说明）。"
        chapter["knowledgeIds"] = ["tools", "python"]
        updated_draft = client.post(path, json={"document": document, "revision": 3})
        assert updated_draft.status_code == 200, updated_draft.text
        assert updated_draft.json()["revision"] == 4
        assert updated_draft.json()["publishedId"] == project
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

        # P40: removed legacy exercise review/adopt/test-python endpoints are unavailable (404/405).
        assert client.post(path + "/prepare-review", json={}).status_code in {404, 405}
        assert client.post(path + "/adopt", json={}).status_code in {404, 405}
        assert client.post(path + "/test-python", json={}).status_code in {404, 405}
        assert client.post(tasks, json={"kind": "draft", "chapterId": chapter["id"], "revision": 2}).status_code == 422

        assert client.portal.call(lambda: manager.history.db.execute("SELECT count(*) FROM runs").fetchone()[0]) == 0
        assert client.portal.call(lambda: manager.history.db.execute("SELECT count(*) FROM progress").fetchone()[0]) == 0


def test_author_real_channel_validation_fence_policy_and_redacted_log(tmp_path, monkeypatch):
    import pytest

    from backend.app.author import (
        ChapterAssistInput,
        checked_chapter_assist,
    )

    material = '05  +134ms  tool.request    call_id=c-18  tool=count_chars  text="Pi SDK"'
    assist_input = ChapterAssistInput.model_validate({
        "kind": "chapter_assist",
        "title": "核对返回",
        "currentObjective": "",
        "material": material,
        "availableNodes": [{"id": "tools", "title": "工具调用", "type": "concept", "summary": "调用工具"}],
        "existingKnowledgeIds": [],
        "intent": "核对 ID",
    })
    suggestion = {
        "kind": "suggestion",
        "feedback": "请核对原行。",
        "objective": "能够按 call_id 核对工具请求",
        "knowledgeLinks": [{"nodeId": "tools", "reason": "第 05 行记录了工具请求", "quote": material}],
        "missingConcepts": [],
    }

    expected = {
        **suggestion,
        "knowledgeLinks": [{"nodeId": "tools", "title": "工具调用", "reason": "第 05 行记录了工具请求", "quote": material}],
        "filteredCount": 0,
    }
    fenced_json = f"  ```json\n{json.dumps(suggestion, ensure_ascii=False)}\n```  "
    fenced_plain = f"```\n{json.dumps(suggestion, ensure_ascii=False)}\n```"
    assert checked_chapter_assist(fenced_json, assist_input).model_dump() == expected
    assert checked_chapter_assist(fenced_plain, assist_input).model_dump() == expected

    with pytest.raises(ValueError):
        checked_chapter_assist("这里没有任何 JSON 对象", assist_input)
    with pytest.raises(ValueError):
        checked_chapter_assist(json.dumps({**suggestion, "unexpectedKey": 1}, ensure_ascii=False), assist_input)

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
            json={"kind": "chapter_assist", "mode": "real", "chapterId": chapter["id"], "revision": 2, "intent": "SECRET_INTENT_77"},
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
        assert done["chapterAssistResult"] == expected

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

        # 3. P40 lightweight exercise card: only prompt is required; answer is optional Markdown.
        doc["chapters"][0]["exercise"] = {"prompt": "", "answer": "只有答案缺少题干"}
        rev = client.post(path, json={"revision": rev, "document": doc}).json()["revision"]
        missing_prompt = client.post(f"{path}/publication", json={"revision": rev}).json()
        assert [(item["field"], item["chapterId"]) for item in missing_prompt["issues"]] == [("prompt", ch_id)]

        doc["chapters"][0]["exercise"] = {"prompt": "本章讲了什么？", "answer": ""}
        rev = client.post(path, json={"revision": rev, "document": doc}).json()["revision"]
        open_card = client.post(f"{path}/publication", json={"revision": rev}).json()
        assert open_card["issues"] == [], open_card["issues"]
        assert client.post(f"{path}/publish", json={"revision": rev, "token": open_card["token"]}).status_code == 200
        open_view = client.get(f"/api/projects/{draft_id}?workspace=practice-a").json()
        assert open_view["lessons"][0]["exercise"]["prompt"] == "本章讲了什么？"
        assert not open_view["lessons"][0]["exercise"].get("answer")

        doc["chapters"][0]["exercise"] = {"prompt": "本章讲了什么？", "answer": "最小必填发布"}
        rev = client.post(path, json={"revision": rev, "document": doc}).json()["revision"]
        ok_card = client.post(f"{path}/publication", json={"revision": rev}).json()
        assert ok_card["issues"] == [], ok_card["issues"]
        assert client.post(f"{path}/publish", json={"revision": rev, "token": ok_card["token"]}).status_code == 200
        sa_view = client.get(f"/api/projects/{draft_id}?workspace=practice-a").json()
        assert sa_view["lessons"][0]["exercise"] == {"prompt": "本章讲了什么？", "answer": "最小必填发布"}

        bad_doc = json.loads(json.dumps(doc))
        bad_doc["chapters"][0]["exercise"] = {"prompt": "题干", "bogusField": 123}
        assert client.post(path, json={"revision": rev, "document": bad_doc}).status_code == 422


def test_p40_legacy_python_code_draft_downgrades_smoothly_on_read_and_publish(tmp_path, monkeypatch):
    import sqlite3

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        ch_id = created["document"]["chapters"][0]["id"]

        legacy_doc = {
            **created["document"],
            "title": "旧草稿兼容课",
            "chapters": [
                {
                    "id": ch_id,
                    "title": "旧 Python 题章节",
                    "objective": "兼容读取旧草稿",
                    "markdown": "旧草稿正文内容。",
                    "knowledgeIds": ["python"],
                    "exercise": {
                        "kind": "python_code",
                        "prompt": "实现 safe_sum(nums)。",
                        "starterCode": "def safe_sum(nums):\n    raise NotImplementedError\n",
                        "testCode": "def test_empty():\n    assert safe_sum([]) == 0\n",
                        "answer": "def safe_sum(nums):\n    return sum(nums) if nums else 0\n",
                        "rationale": "空列表返回 0。",
                        "transferPrompt": "如果含 None 会怎样？",
                        "transferPoints": "抛出 TypeError。",
                    },
                    "resources": [],
                }
            ],
        }
        with sqlite3.connect(tmp_path / "learning.db") as conn:
            conn.execute(
                "UPDATE course_drafts SET document = ? WHERE id = ?",
                (json.dumps(legacy_doc, ensure_ascii=False), draft_id),
            )
            conn.commit()

        loaded = client.get(f"{DRAFTS}/{draft_id}")
        assert loaded.status_code == 200, loaded.text
        ex = loaded.json()["document"]["chapters"][0]["exercise"]
        assert "实现 safe_sum(nums)。" in ex["prompt"]
        assert "```python\ndef safe_sum(nums):" in ex["prompt"]
        assert ex["answer"].startswith("```python\ndef safe_sum(nums):\n    return sum(nums) if nums else 0\n```")
        assert "\n\n**判断依据 / 解析**\n空列表返回 0。" in ex["answer"]
        assert set(ex.keys()) == {"prompt", "answer"}

        saved = client.post(f"{DRAFTS}/{draft_id}", json={"revision": 1, "document": loaded.json()["document"]})
        assert saved.status_code == 200, saved.text
        preview = client.post(f"{DRAFTS}/{draft_id}/publication", json={"revision": 2}).json()
        assert preview["issues"] == []
        assert client.post(f"{DRAFTS}/{draft_id}/publish", json={"revision": 2, "token": preview["token"]}).status_code == 200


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
            assert "result" not in real_view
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


def test_p40_author_chat_live_chapter_context_crop_opt_out_and_redaction(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        tasks = f"{DRAFTS}/{draft_id}/tasks"

        # 1. Reject null byte & unexpected extra field in context.
        assert client.post(
            tasks,
            json={
                "kind": "chat",
                "mode": "simulated",
                "question": "检查空字符",
                "history": [],
                "context": {"chapterMarkdown": "bad\0text"},
            },
        ).status_code == 422
        assert client.post(
            tasks,
            json={
                "kind": "chat",
                "mode": "simulated",
                "question": "检查多余字段",
                "history": [],
                "context": {"unexpectedField": "nope"},
            },
        ).status_code == 422

        # 2. Capture Worker dispatch: unsaved live markdown (> 6000 chars) is cropped cleanly & acknowledged in offline mode.
        manager = app.state.manager
        original_send = manager.worker.send
        dispatched: list[dict] = []

        async def spy_send(kind, **extra):
            if kind == "start":
                dispatched.append(extra)
            return await original_send(kind, **extra)

        monkeypatch.setattr(manager.worker, "send", spy_send)
        secret_body = "UNSAVED_LIVE_MARKER_4040\n" + ("段落说明内容。" * 1200)
        resp_with = client.post(
            tasks,
            json={
                "kind": "chat",
                "mode": "simulated",
                "question": "帮我把这一章改得更通俗，并拟一道轻量题卡",
                "history": [],
                "context": {
                    "courseTitle": "实时上下文测试课",
                    "courseObjective": "验证实时草稿上下文",
                    "chapterOutline": ["边界走查", "第二章"],
                    "chapterIndex": 1,
                    "chapterTitle": "边界走查",
                    "chapterObjective": "识别空列表边界",
                    "chapterMarkdown": secret_body,
                    "selectionExcerpt": "UNSAVED_LIVE_MARKER_4040",
                    "exercisePrompt": "指出 `avg([])` 的报错原因",
                    "exerciseAnswer": "",
                },
            },
        )
        assert resp_with.status_code == 200, resp_with.text
        done_with, _ = outcome(client, resp_with.json()["runId"])
        assert done_with["status"] == "completed"
        assert "边界走查" in done_with["text"]
        assert "当前自测题卡" in done_with["text"]
        sent_ctx = dispatched[-1]["author"]["context"]
        assert sent_ctx["chapterTitle"] == "边界走查"
        assert sent_ctx["markdownTruncated"] is True
        assert len(sent_ctx["chapterMarkdown"]) <= 6000
        assert "UNSAVED_LIVE_MARKER_4040" in sent_ctx["chapterMarkdown"]
        assert sent_ctx["exercisePrompt"] == "指出 `avg([])` 的报错原因"

        # 3. Opt-out (omitting context) sends zero draft content.
        resp_without = client.post(
            tasks,
            json={
                "kind": "chat",
                "mode": "simulated",
                "question": "只问一个通用概念",
                "history": [],
            },
        )
        assert resp_without.status_code == 200, resp_without.text
        done_without, _ = outcome(client, resp_without.json()["runId"])
        assert done_without["status"] == "completed"
        assert "context" not in dispatched[-1]["author"]
        assert "已附带当前编辑" not in done_without["text"]

        # 4. runs.jsonl never leaks draft context text.
        raw_log = (tmp_path / "runs.jsonl").read_text(encoding="utf-8")
        assert "UNSAVED_LIVE_MARKER_4040" not in raw_log


def test_p40_r2_author_chat_validation_crop_markers_and_no_circular_import(tmp_path, monkeypatch):
    import os
    import subprocess
    import sys
    from pathlib import Path

    # 1. Fresh subprocess imports of author/context succeed without circular import errors.
    repo_root = Path(__file__).resolve().parents[1]
    for module_name, extra_path in (
        ("backend.app.author", str(repo_root)),
        ("backend.app.context", str(repo_root)),
        ("app.author", str(repo_root / "backend")),
        ("app.context", str(repo_root / "backend")),
    ):
        env = {**os.environ, "PYTHONPATH": extra_path}
        proc = subprocess.run(
            [sys.executable, "-c", f"import {module_name}"],
            cwd=str(repo_root),
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"Importing {module_name} failed: {proc.stderr}"

    monkeypatch.setenv("DEVLEARN_DATA_DIR", str(tmp_path))
    with TestClient(app, base_url=BASE) as client:
        pair(client)
        created = client.post(DRAFTS, json={}).json()
        draft_id = created["id"]
        tasks = f"{DRAFTS}/{draft_id}/tasks"

        # 2. Validation rejections: markdown > 16000, chapterIndex 0 / 13, chapterOutline > 12 items.
        invalid_contexts = [
            {"chapterMarkdown": "字" * 16001},
            {"chapterIndex": 0},
            {"chapterIndex": 13},
            {"chapterOutline": [f"第 {i} 章" for i in range(1, 14)]},
        ]
        for bad_ctx in invalid_contexts:
            resp = client.post(
                tasks,
                json={"kind": "chat", "mode": "simulated", "question": "校验边界", "history": [], "context": bad_ctx},
            )
            assert resp.status_code == 422, f"Expected 422 for {bad_ctx!r}, got {resp.status_code}: {resp.text}"

        manager = app.state.manager
        original_send = manager.worker.send
        dispatched: list[dict] = []

        async def spy_send(kind, **extra):
            if kind == "start":
                dispatched.append(extra)
            return await original_send(kind, **extra)

        monkeypatch.setattr(manager.worker, "send", spy_send)

        # 3. Explicit context: null is accepted and omits context when dispatching to worker.
        resp_null = client.post(
            tasks,
            json={"kind": "chat", "mode": "simulated", "question": "显式传空上下文", "history": [], "context": None},
        )
        assert resp_null.status_code == 200, resp_null.text
        done_null, _ = outcome(client, resp_null.json()["runId"])
        assert done_null["status"] == "completed"
        assert "context" not in dispatched[-1]["author"]
        assert "已附带当前编辑" not in done_null["text"]

        # 4. Exercise prompt/answer > 2000 chars are cropped with generic "内容较长" marker, while markdown keeps "正文较长".
        long_prompt = "题目细节。" * 600
        long_answer = "判分要点。" * 600
        long_markdown = "章节正文。" * 1500
        resp_crop = client.post(
            tasks,
            json={
                "kind": "chat",
                "mode": "simulated",
                "question": "裁剪长题卡与正文",
                "history": [],
                "context": {
                    "chapterIndex": 1,
                    "chapterTitle": "长内容章",
                    "chapterMarkdown": long_markdown,
                    "exercisePrompt": long_prompt,
                    "exerciseAnswer": long_answer,
                },
            },
        )
        assert resp_crop.status_code == 200, resp_crop.text
        done_crop, _ = outcome(client, resp_crop.json()["runId"])
        assert done_crop["status"] == "completed"
        sent_ctx = dispatched[-1]["author"]["context"]
        assert sent_ctx["markdownTruncated"] is True
        assert len(sent_ctx["chapterMarkdown"]) <= 6000
        assert sent_ctx["chapterMarkdown"].endswith("...（正文较长，已按上限裁剪）")
        assert len(sent_ctx["exercisePrompt"]) <= 2000
        assert sent_ctx["exercisePrompt"].endswith("...（内容较长，已按上限裁剪）")
        assert len(sent_ctx["exerciseAnswer"]) <= 2000
        assert sent_ctx["exerciseAnswer"].endswith("...（内容较长，已按上限裁剪）")

        # 5. Answer-only exercise card (blank prompt) still discloses 当前自测题卡 and separates prefix with blank line.
        resp_answer_only = client.post(
            tasks,
            json={
                "kind": "chat",
                "mode": "simulated",
                "question": "只有参考答案时也应披露题卡",
                "history": [],
                "context": {
                    "chapterIndex": 1,
                    "chapterTitle": "仅答案章",
                    "chapterMarkdown": "简短正文。",
                    "exercisePrompt": "",
                    "exerciseAnswer": "先判空再计算。",
                },
            },
        )
        assert resp_answer_only.status_code == 200, resp_answer_only.text
        done_answer_only, _ = outcome(client, resp_answer_only.json()["runId"])
        assert done_answer_only["status"] == "completed"
        assert "当前自测题卡" in done_answer_only["text"]
        assert "（未连接真实模型）。\n\n" in done_answer_only["text"]
