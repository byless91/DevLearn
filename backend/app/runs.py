import asyncio
import hashlib
import json
import sqlite3
import time
import uuid
from collections import deque
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .bridge import Worker
from .context import (
    apply_dynamic_context_budget,
    build_exercise_context,
    build_graph_context,
    build_learner_context,
    build_lesson_context,
    build_node_context,
    resolve_references,
    trim_text_to_budget,
)
from .contracts import (
    EVENTS,
    MAX_COMPACTION_SUMMARY_CHARS,
    MAX_SELF_CHECK_PREV_QUESTION_CHARS,
    MAX_SELF_CHECK_PRIOR_CHARS,
    MAX_SELF_CHECK_QUESTION_CHARS,
    NODE_CHECK_ACTIONS,
    SELF_CHECK_ACTION_MAP,
    TERMINAL,
    ApprovalRequest,
    DiskContext,
    GraphRef,
    NodeRef,
    PracticeState,
    State,
    TutorReference,
    canonical_course_scope,
    canonical_graph_scope,
    canonical_node_scope,
    estimate_run_cost,
    is_insufficient_self_check_question,
    run_self_check_provider_key,
    wire,
)
from .course import BUILTIN_GRAPH, ContentId, Course, StepId, Workspace, suggested_edit
from .exercise_runner import CheckFailure, ExerciseChecks, execute_check
from .knowledge import BUILTIN_GRAPHS, RelationRef, relation_for
from .knowledge_notes import (
    is_self_check_material_sufficient,
    resolve_node_study,
    saved_node_material,
)
from .packs import Packs
from .project_sources import build_project_context, load_project_digest
from .retrieval import collect_personal_knowledge_candidates
from .storage import COMPACTION_LOG_REASONS, History
from .tutor_settings import (
    SKILL,
    preferences,
    provider_config_for,
    provider_identity_key,
    resolve_credential,
)
from .workspaces import (
    DEMO_IDS,
    FileVersion,
    Workspaces,
    encode_edit,
    file_errors,
    read_checked,
    same_version,
)

router = APIRouter(prefix="/api/runs")
MAX_QUESTION_CHARS = 1500
MAX_SELF_TEST_ANSWER_CHARS = 3000


class DiskInput(FileVersion):
    tutorMode: Literal["guided", "assist"] = "guided"
    dirty: bool = False


class Start(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: uuid.UUID
    mode: Literal["simulated", "real"] = "simulated"
    workspace: Workspace = "practice-a"
    step: StepId = "tools"
    packVersion: str | None = Field(default=None, max_length=32)
    selection: str = Field(default="", max_length=2048)
    version: int = Field(default=1, ge=1)
    question: str | None = Field(default=None, max_length=MAX_SELF_TEST_ANSWER_CHARS)
    exercise: bool = False
    relation: RelationRef | None = None
    disk: DiskInput | None = None
    testToken: uuid.UUID | None = None
    project: ContentId | None = None
    node: NodeRef | None = None
    graph: GraphRef | None = None
    teachingStyle: Literal["guided", "direct"] | None = None
    coachAction: Literal[
        "diagnose", "locate", "example", "suggest", "transfer", "transfer_answer", "explain", "self_test_review",
        "node_check_ask", "node_check_answer", "node_check_explain",
    ] | None = None
    selfCheckQuestionRunId: str | None = Field(default=None, min_length=1, max_length=64)
    includeLessonContext: bool = True
    usePersonalKnowledge: bool = True
    references: list[TutorReference] = Field(default_factory=list, max_length=3)
    includeFullProjectDigest: bool = False
    projectDigestVersion: str | None = None
    codeContext: str | None = Field(default=None, max_length=2048)
    codeContextPath: str | None = Field(default=None, max_length=120)
    testSummary: str | None = Field(default=None, max_length=1200)
    practiceState: PracticeState | None = None

    @model_validator(mode="after")
    def check_question_length(self):
        limit = MAX_SELF_TEST_ANSWER_CHARS if self.coachAction == "self_test_review" else MAX_QUESTION_CHARS
        if self.question is not None and len(self.question) > limit:
            raise ValueError(f"问题或作答内容不能超过 {limit} 字")
        return self

    @field_validator("selfCheckQuestionRunId")
    @classmethod
    def clean_self_check_question_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if "\0" in value or any(ord(ch) < 32 for ch in value):
            raise ValueError("自检题目标识格式无效")
        if not (cleaned := value.strip()):
            raise ValueError("自检题目标识不能为空白")
        return cleaned

    @field_validator("codeContext", "testSummary")
    @classmethod
    def no_null_chars(cls, value: str | None) -> str | None:
        if value is not None and "\0" in value:
            raise ValueError("上下文文本不能包含空字符")
        return value

    @field_validator("codeContextPath")
    @classmethod
    def safe_relative_path(cls, value: str | None) -> str | None:
        if value is None or not (cleaned := value.strip().replace("\\", "/")):
            return None
        if cleaned.startswith("/") or ":" in cleaned or ".." in cleaned.split("/") or any(ord(ch) < 32 for ch in cleaned):
            raise ValueError("代码上下文路径必须是安全的相对路径")
        return cleaned


class Run:
    def __init__(
        self, body, owner, course: Course, relation=None, node_brief=None, graph_brief=None, *,
        canonical_scope: str | None = None, session_epoch: int | None = None,
        question_text: str | None = None, step_title: str | None = None, self_check: dict | None = None,
    ):
        self.id, self.owner, self.body = uuid.uuid4().hex, owner, body
        self.context = course.snapshot(
            body.workspace, body.step, body.selection, body.version
        ).model_dump(exclude={"relation", "disk", "check", "projectDigest", "node", "graph"})
        self.proposal = self.execution = self.check_result = self.file_identity = None
        self.context_usage = self.compacted = self.knowledge_hits = self.compaction_summary = None
        self.compaction_reason: str | None = None
        self.compact_only = False
        self.pricing: tuple[float | None, float | None, str | None] = (None, None, None)
        if body.disk:
            self.context["disk"] = DiskContext.model_validate(body.disk.model_dump()).model_dump(exclude_none=True)
        self.scope = course.manifest.id + "/" + body.workspace
        self.storage_scope = course.storage_scope(body.workspace)
        self.canonical_scope = canonical_scope or canonical_course_scope(
            course.manifest.id, course.manifest.version, body.workspace
        )
        self.session_epoch, self.question_text, self.self_check = session_epoch, question_text, self_check
        self.step_title = step_title if step_title is not None else self.context.get("title")
        if relation is not None:
            self.context["relation"] = relation.model_dump(exclude_none=True)
            self.scope += "/graph"
            self.canonical_scope = canonical_scope or canonical_graph_scope(relation.graphId or BUILTIN_GRAPH)
            self.step_title = None
        if graph_brief is not None:
            self.context["graph"] = graph_brief
            self.context["title"] = self.context["objective"] = graph_brief.get("nodeTitle") or graph_brief["packTitle"]
            self.context["file"] = ""
            self.scope = self.storage_scope = f"graph/{graph_brief['packId']}"
            self.canonical_scope = canonical_scope or canonical_graph_scope(graph_brief["packId"])
            self.step_title = graph_brief.get("nodeTitle")
        if node_brief is not None:
            self.context["node"] = node_brief
            self.context["title"] = self.context["objective"] = node_brief["title"]
            self.context["file"] = ""
            self.scope = self.storage_scope = f"node/{node_brief['packId']}/{node_brief['nodeId']}"
            self.canonical_scope = canonical_scope or canonical_node_scope(node_brief["packId"], node_brief["nodeId"])
            self.step_title = node_brief["title"]
        self.seq = self.event_bytes = self.text_bytes = self.retry_count = 0
        self.events, self.sizes = deque(), deque()
        self.changed = asyncio.Event()
        self.status, self.text = "starting", ""
        self.metrics = {"firstTokenMs": None, "totalMs": None, "usage": None, "cost": None}
        self.started = time.monotonic()
        self.pending = self.pi_session = self.reason = self.tool = self.tool_result = None
        self.timed_out = False
        self.author_kind = self.author_validate = self.author_result = self.author_context_bytes = None

    def record(self, kind, data):
        if self.status in TERMINAL:
            return
        ms = round((time.monotonic() - self.started) * 1000)
        if kind == "delta":
            size = len(data["text"].encode())
            if self.text_bytes + size > 512 * 1024:
                raise ValueError("回答超出 P0 容量")
            self.text_bytes += size
            self.text += data["text"]
            if self.metrics["firstTokenMs"] is None:
                self.metrics["firstTokenMs"] = ms
        elif kind == "session":
            self.pi_session = data["piSession"]
            if self.execution and data["model"] == self.execution["requestedModel"]:
                self.execution["model"] = data["model"]
        elif kind == "usage":
            if data.get("contextUsage") is not None:
                self.context_usage = data["contextUsage"]
            if data.get("cost") is None and (self.pricing[0] is not None or self.pricing[1] is not None):
                est = estimate_run_cost(data.get("usage"), self.pricing[0], self.pricing[1])
                if est is not None:
                    data = {**data, "cost": est, "priceCurrency": self.pricing[2] or "CNY"}
            self.metrics.update({k: v for k, v in data.items() if k != "contextUsage"})
        elif kind == "compaction":
            if data.get("stage") == "end":
                if data.get("compacted"):
                    self.compacted = True
                elif self.compacted is None:
                    self.compacted = False
                raw_reason = data.get("reason")
                if isinstance(raw_reason, str) and raw_reason in COMPACTION_LOG_REASONS:
                    self.compaction_reason = raw_reason
                raw_summary = data.get("summary")
                if isinstance(raw_summary, str) and raw_summary.strip():
                    self.compaction_summary = raw_summary.strip()[:MAX_COMPACTION_SUMMARY_CHARS]
        elif kind == "retry":
            if data.get("stage") == "start":
                self.retry_count += 1
                self.metrics["retryCount"] = self.retry_count
        elif kind == "approval":
            self.pending = data["callId"]
        elif kind in {"approved", "rejected"}:
            self.pending = None
            self.tool_result = kind
        elif kind == "tool":
            self.tool = data
        elif kind == "proposal":
            self.proposal = data["id"]
        elif kind == "checked":
            self.check_result = data
        if kind in TERMINAL:
            self.status, self.pending, self.reason = kind, None, data.get("reason")
            self.metrics["totalMs"], self.metrics["retryCount"] = ms, self.retry_count
        elif self.status == "starting":
            self.status = "running"
        self.seq += 1
        event = wire.validate_python(
            {"runId": self.id, "sessionId": self.scope, "seq": self.seq, "type": kind, "payload": data}
        )
        size = len(event.model_dump_json().encode())
        self.events.append(event)
        self.sizes.append(size)
        self.event_bytes += size
        while len(self.events) > 256 or self.event_bytes > 1024 * 1024:
            self.events.popleft()
            self.event_bytes -= self.sizes.popleft()
        self.changed.set()

    def view(self):
        return dict(
            runId=self.id,
            sessionId=self.scope,
            mode=self.body.mode,
            context={**self.context, "selection": ""} if self.body.disk else self.context,
            status=self.status,
            seq=self.seq,
            text=self.text,
            metrics=self.metrics,
            pending=self.pending,
            tool=self.tool,
            piSession=self.pi_session,
            reason=self.reason,
            **({"proposal": self.proposal} if self.proposal else {}),
            **({"checkResult": self.check_result} if self.check_result else {}),
            **({"execution": self.execution} if self.execution else {}),
            **({"question": self.question_text} if self.question_text is not None else {}),
            **({"sessionEpoch": self.session_epoch} if self.session_epoch is not None else {}),
            **({"scope": self.canonical_scope} if self.canonical_scope is not None and not self.author_kind and not self.context.get("check") else {}),
            **({"stepTitle": self.step_title} if self.step_title is not None and not self.author_kind and not self.context.get("check") else {}),
            **({"contextUsage": self.context_usage} if self.context_usage is not None else {}),
            **({"compacted": self.compacted} if self.compacted is not None else {}),
            **({"selfCheck": self.self_check} if self.self_check is not None else {}),
            **({"knowledgeHits": self.knowledge_hits} if self.knowledge_hits else {}),
            **({"compactionSummary": self.compaction_summary} if self.compaction_summary else {}),
        )


class Manager:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.temporary_keys: dict[str, str] = {}
        self.course = Course()
        self.knowledge = None
        self.runs = {}
        self.keys = {}
        self.active = None
        self.lock = asyncio.Lock()
        self.worker = Worker(
            self.receive,
            self.exited,
            self.directory / "worker",
        )
        self.history = History(directory)
        self.digest_reads = {}
        self.packs = Packs(self)
        self.workspaces = Workspaces(self.history.db, self.course)
        self.checks = ExerciseChecks(self.workspaces)
        self.page_check_semaphore = asyncio.Semaphore(2)
        self.page_passes: dict[tuple[str, str, str, str], str] = {}
        self.transfer_issued: set[tuple[str, str, str, str, int]] = set()
        self.check_task = None
        self.run_timeout = 150.0
        self.cancel_grace = 5.0
        self.deadline = None
        self.grace_deadline = None
        self.cleanup_sessions()

    def cleanup_sessions(self) -> int:
        try:
            valid_courses = {entry.manifest.id for entry in self.packs.courses()}
            valid_zones = set(BUILTIN_GRAPHS)
            valid_zones.update(
                row[0] for row in self.history.db.execute("SELECT id FROM custom_zones").fetchall()
            )
            valid_zones.update(
                row[0]
                for row in self.history.db.execute(
                    "SELECT id FROM installed_packs WHERE kind='knowledge'"
                ).fetchall()
            )
            return self.history.cleanup_pi_sessions(
                self.worker.directory / "sessions", valid_courses, valid_zones
            )
        except (OSError, sqlite3.Error):
            return 0

    def record_page_check(
        self,
        owner: str,
        project_id: str,
        pack_version: str,
        step: str,
        passed: bool,
        code_sha256: str,
    ) -> None:
        key = (owner, project_id, pack_version, step)
        if passed:
            self.page_passes[key] = code_sha256
        else:
            self.page_passes.pop(key, None)
            self.transfer_issued = {
                entry for entry in self.transfer_issued if entry[:4] != key
            }

    def has_page_pass(self, owner: str, project_id: str, pack_version: str, step: str) -> bool:
        return (owner, project_id, pack_version, step) in self.page_passes

    def clear_transfer_for_course(self, owner: str, project_id: str, pack_version: str) -> None:
        self.transfer_issued = {
            entry
            for entry in self.transfer_issued
            if not (entry[0] == owner and entry[1] == project_id and entry[2] == pack_version)
        }

    async def clear_sessions(self, owner: str | None = None) -> dict:
        async with self.lock:
            if self.active:
                raise HTTPException(409, "当前有正在执行的对话，请等待完成或取消后再清空")
            for rid, run in list(self.runs.items()):
                if not run.context.get("check"):
                    del self.runs[rid]
                    self.keys.pop((run.owner, run.body.key), None)
            if owner is None:
                self.page_passes.clear()
                self.transfer_issued.clear()
            else:
                self.page_passes = {
                    k: v for k, v in self.page_passes.items() if k[0] != owner
                }
                self.transfer_issued = {
                    entry for entry in self.transfer_issued if entry[0] != owner
                }
            try:
                removed = self.history.clear_all_tutor_sessions(self.worker.directory / "sessions")
            except sqlite3.Error as exc:
                raise HTTPException(503, "无法清空对话缓存，请重试") from exc
            return {"cleared": True, "removedDirs": removed}

    def receive(self, event):
        run = self.runs.get(event.get("runId"))
        if run and run.id == self.active and event["type"] in EVENTS:
            if run.author_kind:
                if event["type"] not in {"started", "delta", "session", "usage", "retry", *TERMINAL}:
                    event = {"type": "failed", "payload": {"reason": "tool_policy"}}
                if event["type"] in TERMINAL and run.status == "cancelling":
                    event = {"type": "cancelled", "payload": {"reason": "cancelled"}}
                if event["type"] == "completed" and run.author_validate and not run.timed_out:
                    try:
                        run.author_result = run.author_validate(run.text)
                    except ValueError:
                        event = {"type": "failed", "payload": {"reason": "invalid_author_result"}}
                if event["type"] in TERMINAL:
                    run.author_validate = None
            if event["type"] == "proposal":
                if (
                    not run.body.disk or run.body.disk.tutorMode != "assist"
                    or run.proposal or run.status == "cancelling" or run.timed_out
                ):
                    return
                try:
                    with self.workspaces.target(run.body.workspace, write=True) as path:
                        current = read_checked(path)
                    same_version(current, run.body.disk.revision)
                    if run.file_identity != current.file_identity:
                        raise HTTPException(409, "文件身份已改变")
                    candidate = suggested_edit(run.body.step, current.text, run.body.selection)
                    if candidate is None:
                        raise HTTPException(409, "未定位到本步骤的原稿 TODO")
                    view = self.workspaces.offer(run.body.workspace, current,
                                                 encode_edit(current, candidate), "assist",
                                                 run.owner, run_id=run.id)
                    run.record("proposal", {"id": view.id})
                except (HTTPException, OSError, sqlite3.Error):
                    run.record("delta", {"text": "\n无法预览提案，请检查文件并重新提问。"})
            elif run.timed_out and event["type"] in TERMINAL:
                run.record("failed", {"reason": "model_timeout"})
            else:
                if (
                    event["type"] == "completed"
                    and not run.author_kind
                    and isinstance(run.self_check, dict)
                    and run.self_check.get("action") == "ask"
                ):
                    run.self_check["status"] = (
                        "insufficient"
                        if is_insufficient_self_check_question(run.text)
                        else "ready"
                    )
                run.record(event["type"], event["payload"])
            if run.status in TERMINAL:
                self.active = None
                if self.deadline:
                    self.deadline.cancel()
                    self.deadline = None
                if self.grace_deadline:
                    self.grace_deadline.cancel()
                    self.grace_deadline = None
                if run.author_kind:
                    self.history.log_terminal(run.view(), context_size=run.author_context_bytes)
                    return
                try:
                    self.history.finish(run)
                except sqlite3.Error:
                    run.status, run.reason = "failed", "storage_failed"
                    run.events[-1] = wire.validate_python(
                        dict(
                            runId=run.id,
                            sessionId=run.scope,
                            seq=run.seq,
                            type="failed",
                            payload={"reason": run.reason},
                        )
                    )
                if (
                    run.status == "completed"
                    and run.text.strip()
                    and run.session_epoch is not None
                    and run.body.coachAction in ("transfer", "explain")
                ):
                    pack_ver = run.context.get("packVersion") or self.course.manifest.version
                    tkey = (
                        run.owner,
                        run.context["project"],
                        pack_ver,
                        run.body.step,
                        run.session_epoch,
                    )
                    if run.body.coachAction == "transfer":
                        if self.has_page_pass(run.owner, run.context["project"], pack_ver, run.body.step):
                            self.transfer_issued.add(tkey)
                    elif run.body.coachAction == "explain":
                        self.transfer_issued.discard(tkey)

    def exited(self):
        if self.active and self.runs[self.active].body.testToken is None:
            self.receive(
                {
                    "runId": self.active,
                    "type": "failed",
                    "payload": {"reason": "worker_exited"},
                }
            )

    async def run_check(self, run, check, raw):
        def report(kind, payload):
            self.receive({"runId": run.id, "type": kind, "payload": payload})

        try:
            report("started", {})
            result = await execute_check(check, raw)
            report("checked", result.model_dump())
            report("completed", {})
        except CheckFailure as exc:
            report("failed", {"reason": str(exc)})
        except asyncio.CancelledError:
            report("cancelled", {"reason": "cancelled"})
            raise
        except (OSError, RuntimeError, ValueError):
            report("failed", {"reason": "check_unavailable"})

    async def stop_check(self, run):
        task = self.check_task
        if task and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if self.active == run.id:
            self.receive({"runId": run.id, "type": "cancelled", "payload": {"reason": "cancelled"}})

    async def timeout_run(self, run_id: str):
        async with self.lock:
            if self.active != run_id:
                return
            run = self.runs[run_id]
            if run.status in TERMINAL:
                return
            run.timed_out = True
            run.status = "cancelling"
            run.pending = None
            try:
                await self.worker.send("cancel", runId=run_id)
            except (OSError, RuntimeError, TimeoutError, ValueError):
                await self.worker.close()
                return
            if self.active == run_id:
                if self.grace_deadline:
                    self.grace_deadline.cancel()
                self.grace_deadline = asyncio.get_running_loop().call_later(
                    self.cancel_grace,
                    lambda: asyncio.create_task(self.stop_slow(run_id, timed_out=True)),
                )

    async def stop_slow(self, run_id, *, timed_out=False):
        async with self.lock:
            if self.active == run_id:
                self.runs[run_id].timed_out = timed_out
                await self.worker.close()

    def prune_finished(self):
        for rid, run in list(self.runs.items()):
            if run.status in TERMINAL and (time.monotonic() - run.started > 300 or len(self.runs) >= 32):
                del self.runs[rid]
                self.keys.pop((run.owner, run.body.key), None)

    async def ensure_worker(self):
        if not self.worker.process or self.worker.process.returncode is not None:
            await self.worker.close()
            await self.worker.open()

    async def dispatch_worker(self, run, **fields):
        try:
            # Resolve at dispatch, outside the persisted Run, context and execution metadata.
            if config := fields.get("providerConfig"):
                key, _ = resolve_credential(self, config["provider"], config["baseUrl"])
                if key:
                    fields["runtimeKey"] = key
            await self.worker.send("start", runId=run.id, **fields)
            if self.active == run.id:
                if self.deadline:
                    self.deadline.cancel()
                self.deadline = asyncio.get_running_loop().call_later(
                    self.run_timeout,
                    lambda: asyncio.create_task(self.timeout_run(run.id)),
                )
        except (OSError, RuntimeError, TimeoutError, ValueError):
            self.exited()

    async def start_author(self, owner, draft_id, chapter_id, revision, prepare, mode="simulated"):
        async with self.lock:
            if self.active:
                raise HTTPException(409, "当前已有执行中的任务，请等它完成或取消")
            payload, validate = prepare()
            try:
                await self.ensure_worker()
            except (OSError, RuntimeError, TimeoutError, ValueError) as exc:
                raise HTTPException(503, "编课助手暂不可用，请重试") from exc
            self.prune_finished()
            run = Run(Start(key=uuid.uuid4(), mode=mode), owner, self.course)
            run.author_kind, run.author_validate = payload["kind"], validate
            run.author_context_bytes = len(json.dumps(payload, ensure_ascii=False).encode())
            run.scope = f"author/{draft_id}/{run.author_kind}"
            run.context = dict(project=draft_id, workspace="practice-a", step=chapter_id,
                               objective="", file="", selection="", version=revision)
            selected = preferences(self.history.db)
            provider_config = provider_config_for(selected) if mode == "real" else None
            run.execution = {
                "provider": selected.provider if mode == "real" else None,
                "requestedModel": selected.modelId,
                "model": None,
                "skillVersion": None,
            }
            self.runs[run.id] = run
            self.active = run.id
            await self.dispatch_worker(
                run,
                mode=mode,
                context=run.context,
                question="",
                exercise=False,
                author=payload,
                **({"modelId": selected.modelId, "providerConfig": provider_config} if mode == "real" else {}),
            )
            return run

    def _resolve_self_check_context(
        self,
        body: Start,
        node_brief: dict,
        canonical_scope: str,
        session_epoch: int,
        current_material_digest: str,
        current_provider_key: str,
    ) -> dict:
        action = SELF_CHECK_ACTION_MAP[body.coachAction]
        if action == "ask":
            recent_turns = self.history.turns_for_scope(
                canonical_scope, session_epoch, limit=30
            )
            matching_asks = [
                turn
                for turn in recent_turns
                if (
                    isinstance(turn, dict)
                    and turn.get("status") == "completed"
                    and turn.get("mode") == body.mode
                    and run_self_check_provider_key(turn) == current_provider_key
                    and isinstance(turn.get("text"), str)
                    and turn["text"].strip()
                    and isinstance(turn.get("selfCheck"), dict)
                    and turn["selfCheck"].get("action") == "ask"
                    and turn["selfCheck"].get("status", "ready") != "insufficient"
                    and turn["selfCheck"].get("materialDigest") == current_material_digest
                )
            ]
            ask_payload: dict = {
                "action": "ask",
                "askIndex": len(matching_asks),
            }
            if matching_asks:
                ask_payload["previousQuestion"] = trim_text_to_budget(
                    matching_asks[-1]["text"].strip(), MAX_SELF_CHECK_PREV_QUESTION_CHARS
                )
            return ask_payload
        question_run_id = body.selfCheckQuestionRunId
        archived = self.history.get(question_run_id) if question_run_id else None
        q_meta = archived.get("selfCheck") if isinstance(archived, dict) else None
        q_node = (archived.get("context") or {}).get("node") if isinstance(archived, dict) else None
        q_epoch = (
            archived.get("sessionEpoch")
            if isinstance(archived, dict) and archived.get("sessionEpoch") is not None
            else 0
        )
        if (
            not isinstance(archived, dict)
            or archived.get("status") != "completed"
            or not isinstance(archived.get("text"), str)
            or not archived["text"].strip()
            or not isinstance(q_meta, dict)
            or q_meta.get("action") != "ask"
            or q_meta.get("questionRunId") != question_run_id
            or archived.get("scope") != canonical_scope
            or q_epoch != session_epoch
            or not isinstance(q_node, dict)
            or q_node.get("packId") != node_brief["packId"]
            or q_node.get("nodeId") != node_brief["nodeId"]
        ):
            raise HTTPException(422, "找不到对应的有效自检题，请重新出题")
        if q_meta.get("status") == "insufficient":
            raise HTTPException(422, "该次出题因教材依据不足未生成有效题目，请补充教材后重新出题")
        if (
            archived.get("mode") != body.mode
            or run_self_check_provider_key(archived) != current_provider_key
        ):
            raise HTTPException(409, "当前调用方式或模型服务商已变更，原自检题不跨模式沿用，请重新出题")
        if q_meta.get("materialDigest") != current_material_digest:
            raise HTTPException(409, "知识点教材已更新，原自检题已过期，请重新出题")
        payload: dict = {
            "action": action,
            "questionText": trim_text_to_budget(
                archived["text"].strip(), MAX_SELF_CHECK_QUESTION_CHARS
            ),
        }
        if action == "answer":
            recent_turns = self.history.turns_for_scope(
                canonical_scope, session_epoch, limit=30
            )
            for turn in reversed(recent_turns):
                t_meta = turn.get("selfCheck") if isinstance(turn, dict) else None
                if (
                    isinstance(turn, dict)
                    and turn.get("status") == "completed"
                    and turn.get("mode") == body.mode
                    and run_self_check_provider_key(turn) == current_provider_key
                    and isinstance(t_meta, dict)
                    and t_meta.get("action") == "answer"
                    and t_meta.get("questionRunId") == question_run_id
                    and t_meta.get("materialDigest") == current_material_digest
                    and isinstance(turn.get("question"), str)
                    and turn["question"].strip()
                    and isinstance(turn.get("text"), str)
                    and turn["text"].strip()
                ):
                    payload["previousAnswer"] = trim_text_to_budget(
                        turn["question"].strip(), MAX_SELF_CHECK_PRIOR_CHARS
                    )
                    payload["previousFeedback"] = trim_text_to_budget(
                        turn["text"].strip(), MAX_SELF_CHECK_PRIOR_CHARS
                    )
                    break
        return payload

    def _validate_start_request(self, body: Start, course: Course, *, bound: bool, checking: bool, is_node_check: bool):
        if not is_node_check and body.question is not None and not body.question.strip():
            raise HTTPException(422, "问题内容不能为空")
        if body.selfCheckQuestionRunId is not None and body.coachAction not in ("node_check_answer", "node_check_explain"):
            raise HTTPException(422, "仅知识点自检作答或看讲解时支持指定题目标识")
        step_spec = course.steps.get(body.step) if (body.node is None and body.graph is None and body.relation is None) else None
        has_exercise = bool(step_spec and step_spec.exercise)
        if is_node_check:
            if body.node is None:
                raise HTTPException(422, "知识点自检仅适用于知识点学习页")
            if (
                bound or checking or body.relation is not None or body.graph is not None or body.disk is not None
                or body.exercise or bool(body.selection) or bool(body.references) or body.includeFullProjectDigest
                or "projectDigestVersion" in body.model_fields_set or body.codeContext is not None
                or body.codeContextPath is not None or body.testSummary is not None or body.practiceState is not None
                or body.project is not None or body.packVersion is not None
            ):
                raise HTTPException(422, "知识点自检仅基于当前已保存教材，不支持附加项目源码、引用、选区或练习参数")
            if body.coachAction == "node_check_answer":
                if not (body.question or "").strip():
                    raise HTTPException(422, "请先输入你的自检作答后再提交")
                if not body.selfCheckQuestionRunId:
                    raise HTTPException(422, "缺少对应的自检题目标识，请重新出题")
            elif body.coachAction == "node_check_explain" and not body.selfCheckQuestionRunId:
                raise HTTPException(422, "缺少对应的自检题目标识，请重新出题")
        elif body.coachAction:
            if bound or checking or body.disk or body.node or body.graph or body.relation or body.exercise or not (body.question or "").strip():
                raise HTTPException(422, "教学动作仅适用于页面练习或本章自测，且须提供有效输入")
            if body.coachAction == "self_test_review":
                if not has_exercise or body.testSummary is not None or body.practiceState is not None:
                    raise HTTPException(422, "导师点评仅适用于配置了本章自测题卡的章节，不支持附带代码测试参数")
            else:
                if not course.built_in:
                    raise HTTPException(422, "教学动作仅适用于内置代码页面练习")
                if body.coachAction not in ("transfer", "transfer_answer", "explain") and not (body.testSummary or "").strip():
                    raise HTTPException(422, "教学动作排查时须附带测试结果")
                if body.coachAction in ("transfer", "transfer_answer", "explain") and (
                    (body.testSummary and ("未通过" in body.testSummary or "失败" in body.testSummary))
                    or (body.practiceState is not None and body.practiceState.streak > 0)
                ):
                    raise HTTPException(422, "请先通过当前章节的页面测试，再进入迁移情境练习")
        if body.node is not None and (
            bound or checking or body.relation is not None or body.graph is not None or body.disk is not None
            or body.exercise or body.codeContext is not None or body.codeContextPath is not None
            or body.testSummary is not None or body.practiceState is not None
        ):
            raise HTTPException(422, "知识点学习提问不支持本机写盘、测试或关系解释参数")
        if body.graph is not None and (
            bound or checking or body.relation is not None or body.node is not None or body.disk is not None
            or body.exercise or body.selection or body.codeContext is not None or body.codeContextPath is not None
            or body.testSummary is not None or body.question is None or body.includeFullProjectDigest or body.practiceState is not None
        ):
            raise HTTPException(422, "图谱自由提问仅支持只读问答与问题正文")
        if body.node is None and body.graph is None and body.relation is None and not course.built_in and (
            bound or checking or body.exercise or body.disk
        ):
            raise HTTPException(422, "非内置代码课仅支持只读原稿与问答，不支持本机写盘或检查工具")
        if checking and (
            not bound or body.mode != "simulated" or body.relation or body.graph or body.disk or body.selection
            or body.exercise or body.question is not None or body.version != 1 or body.packVersion is None
            or body.teachingStyle is not None or body.codeContext is not None or body.codeContextPath is not None
            or body.testSummary is not None or body.references or body.includeFullProjectDigest or body.practiceState is not None
        ):
            raise HTTPException(422, "测试需要本机练习和有效的单次授权")
        if not checking and ((body.disk is not None) != (bound and body.relation is None) or (bound and body.exercise)):
            raise HTTPException(422, "本机练习提问需要当前文件版本")
        if bound and body.mode != "simulated" and not (body.disk is not None and body.disk.tutorMode == "guided"):
            raise HTTPException(422, "本机工作区仅在只读 Guided 模式下支持真实模型")
        return step_spec

    def _resolve_idempotency_and_step(self, body: Start, owner: str, course: Course) -> tuple[str | None, dict | None]:
        key = (owner, body.key)
        if key in self.keys:
            existing = self.runs[self.keys[key]]
            if existing.body != body:
                raise HTTPException(409, "提交键已用于其他参数")
            return None, existing.view()
        signature_fields = {
            field: True
            for field in (
                "relation", "disk", "testToken", "project", "node", "graph",
                "teachingStyle", "codeContext", "codeContextPath", "testSummary",
                "coachAction", "selfCheckQuestionRunId", "projectDigestVersion", "practiceState",
            )
            if getattr(body, field) is None
        }
        if "projectDigestVersion" in body.model_fields_set:
            signature_fields.pop("projectDigestVersion", None)
        if body.includeLessonContext:
            signature_fields["includeLessonContext"] = True
        if body.usePersonalKnowledge:
            signature_fields["usePersonalKnowledge"] = True
        if not body.references:
            signature_fields["references"] = True
        if not body.includeFullProjectDigest:
            signature_fields["includeFullProjectDigest"] = True
        if body.relation and body.relation.graphId is None:
            signature_fields["relation"] = {"graphId"}
        signature = hashlib.sha256(body.model_dump_json(exclude=signature_fields).encode()).hexdigest()
        archived = self.history.by_key(body.key)
        if archived:
            expected = signature
            if (
                "packVersion" not in archived[1]["context"] and body.packVersion is None
                and body.relation is None and body.node is None and body.graph is None
            ):
                # Preserve P0 idempotency with its original field order and default question.
                legacy = body.model_copy(update={"question": body.question or "请用两句话解释当前步骤中的 await。"})
                expected = hashlib.sha256(
                    legacy.model_dump_json(exclude={
                        "packVersion", "relation", "disk", "testToken", "project", "node", "graph",
                        "teachingStyle", "includeLessonContext", "usePersonalKnowledge", "references",
                        "includeFullProjectDigest", "codeContext", "codeContextPath", "testSummary",
                        "coachAction", "selfCheckQuestionRunId", "projectDigestVersion", "practiceState",
                    }).encode()
                ).hexdigest()
            if archived[0] != expected:
                raise HTTPException(409, "提交键已用于其他参数")
            return None, archived[1]
        is_course_target = body.node is None and body.graph is None and body.relation is None
        if is_course_target and body.packVersion is not None and body.packVersion != course.manifest.version:
            raise HTTPException(409, "课程版本已更新，请重新加载课程")
        if is_course_target and body.step not in course.steps:
            raise HTTPException(422, "课程步骤不存在")
        if body.coachAction in ("transfer", "transfer_answer", "explain"):
            if not self.has_page_pass(owner, course.manifest.id, course.manifest.version, body.step):
                raise HTTPException(422, "请先通过当前章节的页面测试，再进入迁移情境练习")
            if body.coachAction in ("transfer_answer", "explain"):
                scope_for_transfer = canonical_course_scope(course.manifest.id, course.manifest.version, body.workspace)
                epoch_for_transfer = self.history.session_epoch(scope_for_transfer)
                transfer_key = (owner, course.manifest.id, course.manifest.version, body.step, epoch_for_transfer)
                if transfer_key not in self.transfer_issued:
                    raise HTTPException(422, "请先点击「换个情境试试」获取迁移题，再提交作答或查看解释")
        return signature, None

    def _load_start_contexts(
        self,
        body: Start,
        course: Course,
        selected,
        *,
        checking: bool,
        is_node_check: bool,
    ) -> dict:
        relation = None
        node_brief = None
        node_context = None
        graph_brief = None
        graph_context = None
        question = body.question or course.manifest.question
        current = None
        can_suggest = False
        if body.disk is not None:
            if body.packVersion is None:
                raise HTTPException(422, "本机练习需要课程版本")
            assist = body.disk.tutorMode == "assist"
            if assist and body.disk.dirty:
                raise HTTPException(409, "请先保存或处理编辑草稿，再请求修改建议")
            with file_errors(), self.workspaces.target(body.workspace, write=assist) as path:
                current = read_checked(path)
            same_version(current, body.disk.revision)
            if body.selection and not body.disk.dirty and body.selection not in current.text:
                raise HTTPException(422, "选区与已保存文件不一致")
            can_suggest = assist and suggested_edit(body.step, current.text, body.selection) is not None
        if body.relation is not None:
            if (
                body.selection or body.exercise
                or body.question is not None or body.version != 1
                or body.teachingStyle is not None or body.codeContext is not None
                or body.codeContextPath is not None or body.testSummary is not None
                or body.references or body.includeFullProjectDigest or body.practiceState is not None
            ):
                raise HTTPException(422, "图谱关系解释仅接受指定关系参数")
            relation = relation_for(self, body.relation)
            question = "请解释这条有方向的知识关系。"
        if body.graph is not None:
            graph_brief, graph_context = build_graph_context(self, body.graph)
            question = body.question
        current_provider_key = provider_identity_key(
            body.mode,
            selected.provider if body.mode == "real" else None,
            selected.baseUrl if body.mode == "real" else None,
        )
        loaded_digest = None
        self_check_context = None
        self_check_material_digest = None
        question_text_for_run: str | None = None
        if body.node is not None:
            node_view, node_payload = resolve_node_study(self, body.node.packId, body.node.nodeId)
            if is_node_check:
                saved_material = saved_node_material(node_view)
                if not is_self_check_material_sufficient(saved_material):
                    raise HTTPException(422, "当前知识点缺少有效已保存教材，请先补充教材后再出题")
                self_check_material_digest = node_view.materialDigest
                node_brief, node_context = build_node_context(node_view, markdown=saved_material)
                node_scope = canonical_node_scope(node_brief["packId"], node_brief["nodeId"])
                node_epoch = self.history.session_epoch(node_scope)
                self_check_context = self._resolve_self_check_context(
                    body,
                    node_brief,
                    node_scope,
                    node_epoch,
                    self_check_material_digest,
                    current_provider_key,
                )
                if body.coachAction == "node_check_answer":
                    question = body.question.strip()
                    question_text_for_run = question
                elif body.coachAction == "node_check_explain":
                    question = "请基于当前知识点已保存教材讲解这道自检题。"
                else:
                    question = "请基于当前知识点已保存教材出一道自检题。"
            else:
                node_brief, node_context = build_node_context(node_view, markdown=node_view.markdown)
                question = body.question or f"请用通俗语言解释「{node_view.title}」的核心要点。"
                if node_view.digest is not None and node_payload is not None:
                    loaded_digest = (node_view.digest, node_payload)
        if body.node is None and body.graph is None and not checking and relation is None:
            loaded_digest = load_project_digest(self.history.db, course.manifest.id)
        # Omitted by older clients; explicit null means the user saw no project.
        if "projectDigestVersion" in body.model_fields_set and body.projectDigestVersion != (
            loaded_digest[0].fetchedAt if loaded_digest else None
        ):
            raise HTTPException(409, "项目缓存已变更，请刷新后重新核对附带内容")
        referenced_context = None if is_node_check else resolve_references(self, body, course, loaded_digest)
        return {
            "relation": relation, "node_brief": node_brief, "node_context": node_context,
            "graph_brief": graph_brief, "graph_context": graph_context, "question": question,
            "current": current, "can_suggest": can_suggest, "current_provider_key": current_provider_key,
            "loaded_digest": loaded_digest, "self_check_context": self_check_context,
            "self_check_material_digest": self_check_material_digest,
            "question_text_for_run": question_text_for_run, "referenced_context": referenced_context,
        }

    def _build_dispatch_payload(
        self, body: Start, course: Course, step_spec, selected, run: Run, ctx: dict, *,
        checking: bool, is_node_check: bool, canonical_scope: str, session_epoch: int | None,
        step_index: int | None, model_id: str | None, provider_config: dict | None,
        effective_style: str, skill_version: str | None,
    ) -> dict:
        ctx_started = time.monotonic()
        relation, loaded_digest = ctx["relation"], ctx["loaded_digest"]
        project_context = (
            build_project_context(*loaded_digest, include_full=body.includeFullProjectDigest)
            if (loaded_digest and not is_node_check) else None
        )
        auto_code = (
            body.codeContext.strip()
            if body.codeContext and not body.selection.strip() and not relation and body.node is None and body.graph is None
            else None
        )
        auto_code_path = body.codeContextPath if auto_code else None
        test_summary = (
            body.testSummary.strip()
            if body.testSummary and body.testSummary.strip() and not relation and body.node is None and body.graph is None
            else None
        )
        is_course_run = body.node is None and body.graph is None and relation is None and not checking
        lesson_context = build_lesson_context(course, body.step) if (is_course_run and body.includeLessonContext) else None
        exercise_context = build_exercise_context(step_spec, body.coachAction) if is_course_run else None
        learner_pack_id = (
            body.node.packId if body.node is not None else body.graph.packId if body.graph is not None
            else course.manifest.knowledgePack if is_course_run else None
        )
        learner_context = (
            None if (relation is not None or checking or is_node_check)
            else build_learner_context(self, body, course, is_course=is_course_run, pack_id=learner_pack_id)
        )
        pk_candidates: list[tuple] = []
        retrieval_ms: int | None = None
        if body.usePersonalKnowledge and not checking and not is_node_check and relation is None:
            r_started = time.monotonic()
            seed_nodes = (
                [body.node.nodeId] if body.node is not None
                else ([body.graph.nodeId] if (body.graph is not None and body.graph.nodeId) else [])
                if body.graph is not None else (list(step_spec.knowledgeIds) if step_spec else [])
            )
            pk_query = " ".join(p for p in (ctx["question"], run.step_title or "") if p)
            pk_candidates = collect_personal_knowledge_candidates(
                self, pack_id=learner_pack_id, seed_node_ids=seed_nodes, query=pk_query,
            )
            retrieval_ms = max(0, round((time.monotonic() - r_started) * 1000))
        budget_stats = {"trimmed": False}
        (
            referenced_context, learner_context, auto_code, test_summary, exercise_context,
            lesson_context, node_context, graph_context, pk_context, pk_hits, project_context,
        ) = apply_dynamic_context_budget(
            referenced_context=ctx["referenced_context"], learner_context=learner_context,
            code_context=auto_code, code_context_path=auto_code_path or run.context.get("file"),
            test_summary=test_summary, exercise_context=exercise_context, lesson_context=lesson_context,
            node_context=ctx["node_context"], graph_context=ctx["graph_context"],
            personal_knowledge_candidates=pk_candidates, project_context=project_context, stats=budget_stats,
        )
        run.knowledge_hits = [h.model_dump() for h in pk_hits] if (pk_context and pk_hits) else None
        run.metrics["contextMs"] = max(0, round((time.monotonic() - ctx_started) * 1000))
        run.metrics["contextTrimmed"] = bool(budget_stats["trimmed"] or (lesson_context and lesson_context.get("truncated")))
        if retrieval_ms is not None:
            run.metrics["retrievalMs"] = retrieval_ms
            run.metrics["ragRetrievedCount"] = len(pk_candidates)
            run.metrics["ragInjectedCount"] = len(pk_hits) if pk_context else 0
        auto_code_path = auto_code_path if auto_code else None
        return dict(
            mode=body.mode,
            context={key: value for key, value in run.context.items() if key != "projectDigest"},
            question=ctx["question"],
            exercise=body.exercise,
            **({"sessionScope": canonical_scope, "sessionEpoch": session_epoch} if session_epoch is not None and not is_node_check else {}),
            **({"teachingStyle": effective_style} if not relation and not checking and not is_node_check else {}),
            **({"expressionStyle": selected.expressionStyle} if not checking and not is_node_check else {}),
            **({"stepIndex": step_index} if step_index is not None else {}),
            **({"referencedContext": referenced_context} if referenced_context else {}),
            **({"learnerContext": learner_context} if learner_context else {}),
            **({"codeContext": auto_code} if auto_code else {}),
            **({"codeContextPath": auto_code_path} if auto_code_path else {}),
            **({"coachAction": body.coachAction} if body.coachAction else {}),
            **({"selfCheckContext": ctx["self_check_context"]} if ctx["self_check_context"] else {}),
            **({"testSummary": test_summary} if test_summary else {}),
            **({"exerciseContext": exercise_context} if exercise_context else {}),
            **({"modelId": model_id, "providerConfig": provider_config} if model_id else {}),
            **({"skillVersion": skill_version} if skill_version else {}),
            **({"guidance": course.steps[body.step].feedback} if (is_course_run and not course.built_in) else {}),
            **({"canSuggest": ctx["can_suggest"]} if ctx["current"] else {}),
            **({"exerciseFeedback": course.steps[body.step].feedback} if body.exercise else {}),
            **({"personalKnowledgeContext": pk_context, "personalKnowledgeHitCount": len(pk_hits)} if pk_context else {}),
            **({"projectContext": project_context} if project_context else {}),
            **({"lessonContext": lesson_context} if lesson_context else {}),
            **({"nodeContext": node_context} if node_context else {}),
            **({"graphContext": graph_context} if graph_context else {}),
            **({"readOnlyCourse": True} if (body.node is not None or body.graph is not None or relation is not None or not course.built_in) else {}),
        )

    async def start(self, body, owner):
        async with self.lock:
            course = (
                self.course if (body.node is not None or body.graph is not None or body.relation is not None)
                else self.packs.course(body.project)
            )
            self.workspaces.require(body.workspace)
            bound, checking = body.workspace not in DEMO_IDS, body.testToken is not None
            is_node_check = body.coachAction in NODE_CHECK_ACTIONS
            step_spec = self._validate_start_request(body, course, bound=bound, checking=checking, is_node_check=is_node_check)
            signature, existing_view = self._resolve_idempotency_and_step(body, owner, course)
            if existing_view is not None:
                return existing_view
            selected = preferences(self.history.db)
            ctx = self._load_start_contexts(body, course, selected, checking=checking, is_node_check=is_node_check)
            if self.active:
                raise HTTPException(409, "当前已有执行中的提问")
            check_ticket, current = None, ctx["current"]
            if checking:
                with file_errors():
                    check_ticket, current = self.checks.confirm(body.testToken, body.workspace, body.step, owner)
            else:
                await self.ensure_worker()
            self.prune_finished()
            relation, graph_brief, node_brief = ctx["relation"], ctx["graph_brief"], ctx["node_brief"]
            canonical_scope = (
                canonical_graph_scope(relation.graphId or BUILTIN_GRAPH) if relation is not None
                else canonical_graph_scope(graph_brief["packId"]) if graph_brief is not None
                else canonical_node_scope(node_brief["packId"], node_brief["nodeId"]) if node_brief is not None
                else canonical_course_scope(course.manifest.id, course.manifest.version, body.workspace)
            )
            session_epoch = None if checking else self.history.session_epoch(canonical_scope)
            step_index, step_title = None, None
            if body.node is None and body.graph is None and relation is None and not checking:
                lesson_ids = [lesson.id for lesson in course.lessons]
                step_index = lesson_ids.index(body.step) + 1 if body.step in lesson_ids else None
                step_title = course.steps[body.step].title
            run = Run(
                body, owner, course, relation, node_brief, graph_brief,
                canonical_scope=canonical_scope, session_epoch=session_epoch,
                question_text=(None if checking else ctx["question_text_for_run"] if is_node_check else ctx["question"]),
                step_title=step_title,
            )
            if is_node_check and ctx["self_check_material_digest"] is not None:
                run.self_check = {
                    "action": SELF_CHECK_ACTION_MAP[body.coachAction], "status": "ready",
                    "questionRunId": run.id if body.coachAction == "node_check_ask" else body.selfCheckQuestionRunId,
                    "materialDigest": ctx["self_check_material_digest"], "providerKey": ctx["current_provider_key"],
                }
            if ctx["loaded_digest"] and not is_node_check:
                dv = ctx["loaded_digest"][0]
                run.context["projectDigest"] = {"sourceType": dv.sourceType, "sourceRef": dv.sourceRef, "fileCount": len(dv.files), "totalBytes": dv.totalBytes}
            model_id = selected.modelId if body.mode == "real" else None
            provider_config = provider_config_for(selected) if body.mode == "real" else None
            if body.mode == "real":
                run.pricing = (selected.inputPricePer1M, selected.outputPricePer1M, selected.priceCurrency)
            guided = body.teachingStyle == "guided" if body.teachingStyle is not None else selected.skillEnabled
            effective_style = "guided" if guided else "direct"
            skill_version = SKILL["version"] if (selected.skillEnabled and guided and not relation and not checking and not is_node_check) else None
            if model_id or skill_version:
                run.execution = {"provider": selected.provider if model_id else None, "requestedModel": model_id, "model": None, "skillVersion": skill_version}
            if current:
                run.file_identity = current.file_identity
            if check_ticket:
                run.context["check"], run.scope = check_ticket.context.model_dump(), run.scope + "/checks"
            if body.disk:
                previous = self.history.latest_check(body.workspace, body.step)
                result = previous.get("checkResult") if previous and previous["status"] == "completed" else None
                if result and result["revision"] == body.disk.revision:
                    run.context["disk"]["lastCheck"] = {key: result[key] for key in ("checkId", "checkerVersion", "passed")}
            ctx["current"] = current
            dispatch_fields = self._build_dispatch_payload(
                body, course, step_spec, selected, run, ctx,
                checking=checking, is_node_check=is_node_check, canonical_scope=canonical_scope,
                session_epoch=session_epoch, step_index=step_index, model_id=model_id,
                provider_config=provider_config, effective_style=effective_style, skill_version=skill_version,
            )
            if not check_ticket:
                frame_bytes = len(json.dumps({"v": 1, "type": "start", "runId": run.id, "requestId": "0" * 32, **dispatch_fields}, ensure_ascii=False).encode("utf-8"))
                if frame_bytes >= 240 * 1024:
                    raise HTTPException(422, "项目上下文体积超出传输上限，请排除部分文件后重新读取")
            try:
                self.history.create(run, signature)
            except sqlite3.Error:
                raise HTTPException(503, "无法保存任务，请检查应用数据目录")
            self.keys[(owner, body.key)], self.runs[run.id], self.active = run.id, run, run.id
            if check_ticket:
                self.check_task = asyncio.create_task(self.run_check(run, check_ticket.context, current.raw))
                return run.view()
            await self.dispatch_worker(run, **dispatch_fields)
            return run.view()


def get_run(request: Request, run_id: str):
    run = request.app.state.manager.runs.get(run_id)
    if not run or run.owner != request.cookies.get("devlearn"):
        raise HTTPException(404, "任务不存在")
    return run


@router.post("", response_model=State, response_model_exclude_unset=True)
async def start(body: Start, request: Request):
    return await request.app.state.manager.start(body, request.cookies["devlearn"])


@router.get("/{run_id}", response_model=State, response_model_exclude_unset=True)
async def state(run_id: str, request: Request):
    manager = request.app.state.manager
    if run_id in manager.runs:
        return get_run(request, run_id).view()
    saved = manager.history.get(run_id)
    if not saved:
        raise HTTPException(404, "任务不存在")
    return saved


@router.post("/{run_id}/cancel")
async def cancel(run_id: str, request: Request):
    run = get_run(request, run_id)
    manager = request.app.state.manager
    if run.status not in TERMINAL:
        run.status = "cancelling"
        run.pending = None
        if run.body.testToken:
            await manager.stop_check(run)
            return {"status": run.status}
        await manager.worker.send("cancel", runId=run.id)
        if manager.grace_deadline:
            manager.grace_deadline.cancel()
        manager.grace_deadline = asyncio.get_running_loop().call_later(
            manager.cancel_grace, lambda: asyncio.create_task(manager.stop_slow(run.id))
        )
    return {"status": run.status}


@router.post("/{run_id}/approval")
async def approve(run_id: str, body: ApprovalRequest, request: Request):
    run = get_run(request, run_id)
    if run.status != "running" or run.pending != str(body.callId):
        raise HTTPException(409, "授权已失效或与当前任务不符")
    run.pending = None
    await request.app.state.manager.worker.send(
        "approval", runId=run.id, callId=str(body.callId), allow=body.allow
    )
    return {"accepted": True}


@router.get(
    "/{run_id}/events",
    response_class=EventSourceResponse,
    responses={200: {"description": "SSE data 为 Event，reset 携带当前完整任务"}},
)
async def events(request: Request, run: Run = Depends(get_run), after: int = 0):
    try:
        cursor = max(after, int(request.headers.get("last-event-id", "0")))
    except ValueError:
        cursor = 0
    while True:
        run.changed.clear()
        if cursor > run.seq or (run.events and cursor < run.events[0].seq - 1):
            cursor = run.seq
            yield ServerSentEvent(event="reset", id=str(cursor), data=run.view())
        for event in list(run.events):
            if event.seq > cursor:
                cursor = event.seq
                yield ServerSentEvent(
                    event="update", id=str(cursor), data=event.model_dump()
                )
        if run.status in TERMINAL and cursor >= run.seq:
            break
        if cursor == run.seq:
            await run.changed.wait()
