import re
import uuid
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator


class RelationEndpoint(BaseModel):
    id: str
    title: str


class RelationCitation(BaseModel):
    title: str
    url: str
    version: str


class RelationSnapshot(BaseModel):
    id: str
    graphVersion: str
    graphId: str | None = None
    source: RelationEndpoint
    target: RelationEndpoint
    kind: str
    label: str
    reason: str
    citations: list[RelationCitation]


class CheckContext(BaseModel):
    checkId: Literal["messages", "loop", "tools", "guardrails", "context"]
    checkerVersion: str
    revision: str


class CheckCase(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    passed: bool
    detail: str | None = Field(max_length=100)
    expected: str | None = Field(default=None, max_length=200)
    actual: str | None = Field(default=None, max_length=200)


class CheckResult(CheckContext):
    passed: bool
    cases: list[CheckCase] = Field(min_length=1, max_length=8)


class CheckBrief(BaseModel):
    checkId: str
    checkerVersion: str
    passed: bool


class DiskContext(BaseModel):
    revision: str
    tutorMode: Literal["guided", "assist"]
    dirty: bool
    lastCheck: CheckBrief | None = None


class ProjectDigestBrief(BaseModel):
    sourceType: Literal["github", "local", "doc"]
    sourceRef: str
    fileCount: int
    totalBytes: int


class NodeRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    packId: str = Field(pattern=r"^[a-z][a-z0-9-]{0,39}$")
    nodeId: str = Field(pattern=r"^[a-z][a-z0-9-]{0,39}$")


class NodeContextBrief(BaseModel):
    packId: str
    packTitle: str
    nodeId: str
    title: str
    type: str


class GraphContextBrief(BaseModel):
    packId: str
    packTitle: str
    nodeId: str | None = None
    nodeTitle: str | None = None


class ContextUsage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tokens: int | None
    contextWindow: int
    percent: float | None


class Context(BaseModel):
    project: str
    workspace: str
    step: str
    objective: str
    file: str
    selection: str
    version: int
    packVersion: str | None = None
    title: str | None = None
    knowledgeIds: list[str] = Field(default_factory=list)
    relation: RelationSnapshot | None = None
    disk: DiskContext | None = None
    check: CheckContext | None = None
    projectDigest: ProjectDigestBrief | None = None
    node: NodeContextBrief | None = None
    graph: GraphContextBrief | None = None


class Metrics(BaseModel):
    firstTokenMs: int | None
    totalMs: int | None
    usage: dict[str, int] | None
    cost: float | None
    usageSource: Literal["pi"] | None = None
    contextMs: int | None = None
    retrievalMs: int | None = None
    retryCount: int | None = None
    ragRetrievedCount: int | None = None
    ragInjectedCount: int | None = None
    contextTrimmed: bool | None = None
    priceCurrency: Literal["CNY", "USD"] | None = None


def estimate_run_cost(
    usage: dict[str, int] | None,
    input_price: float | None,
    output_price: float | None,
) -> float | None:
    if not usage or (input_price is None and output_price is None):
        return None
    in_tok = max(0, int(usage.get("input") or 0))
    out_tok = max(0, int(usage.get("output") or 0))
    return round((in_tok * (input_price or 0.0) + out_tok * (output_price or 0.0)) / 1_000_000, 6)


class Execution(BaseModel):
    provider: Literal["openai", "deepseek", "ollama", "do-code", "custom"] | None
    requestedModel: str | None
    model: str | None
    skillVersion: str | None


class SelfCheckMeta(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["ask", "answer", "explain"]
    questionRunId: str
    materialDigest: str
    status: Literal["ready", "insufficient"] = "ready"
    providerKey: str | None = None


class KnowledgeHit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["card", "wiki"]
    id: str
    packId: str | None = None
    nodeId: str | None = None
    title: str
    cardKind: Literal["misconception", "insight", "qa", "preference"] | None = None
    status: Literal["active", "resolved", "archived"] | None = None
    matchReason: str
    excerpt: str


class State(BaseModel):
    runId: str
    sessionId: str
    mode: Literal["simulated", "real"]
    context: Context
    status: Literal[
        "starting", "running", "cancelling", "completed", "failed", "cancelled"
    ]
    seq: int
    text: str
    metrics: Metrics
    pending: str | None
    tool: dict | None
    piSession: str | None
    reason: str | None
    proposal: str | None = None
    checkResult: CheckResult | None = None
    execution: Execution | None = None
    question: str | None = None
    sessionEpoch: int | None = None
    scope: str | None = None
    stepTitle: str | None = None
    contextUsage: ContextUsage | None = None
    compacted: bool | None = None
    selfCheck: SelfCheckMeta | None = None
    knowledgeHits: list[KnowledgeHit] | None = None
    compactionSummary: str | None = None


class HistoryView(BaseModel):
    last: State | None = None
    progress: Literal["new", "learning", "completed"] = "new"
    turns: list[State] = Field(default_factory=list)
    scope: str
    sessionEpoch: int = 0


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Delta(Payload):
    text: str


class Tool(Payload):
    # Retain "current_lesson" until v15 migrates historical run rows; review removal in 2027-03 if still present.
    name: Literal["exercise_feedback", "current_lesson"]
    stage: Literal["tool_execution_start", "tool_execution_end"]
    callId: str | None = None


class Decision(Payload):
    callId: str
    action: Literal["exercise_feedback"] | None = None


class Proposal(Payload):
    id: str

class Usage(Payload):
    usage: dict[str, int] | None
    cost: float | None = None
    usageSource: Literal["pi"] | None
    contextUsage: ContextUsage | None = None
    priceCurrency: Literal["CNY", "USD"] | None = None


class Compaction(Payload):
    stage: Literal["start", "end"]
    compacted: bool
    reason: str | None = None
    summary: str | None = None
    tokensBefore: int | None = None


class RetryPayload(Payload):
    stage: Literal["start", "end"]
    attempt: int
    maxAttempts: int | None = None
    delayMs: int | None = None
    reason: str | None = None
    success: bool | None = None


class Session(Payload):
    piSession: str
    model: str


class Result(Payload):
    reason: str | None = None


class Frame(BaseModel):
    runId: str
    sessionId: str
    seq: int


class TextFrame(Frame):
    type: Literal["delta"]
    payload: Delta


class ToolFrame(Frame):
    type: Literal["tool"]
    payload: Tool


class DecisionFrame(Frame):
    type: Literal["approval", "approved", "rejected"]
    payload: Decision


class ProposalFrame(Frame):
    type: Literal["proposal"]
    payload: Proposal


class CheckFrame(Frame):
    type: Literal["checked"]
    payload: CheckResult


class UsageFrame(Frame):
    type: Literal["usage"]
    payload: Usage


class CompactionFrame(Frame):
    type: Literal["compaction"]
    payload: Compaction


class RetryFrame(Frame):
    type: Literal["retry"]
    payload: RetryPayload


class SessionFrame(Frame):
    type: Literal["session"]
    payload: Session


class StatusFrame(Frame):
    type: Literal["started", "completed", "failed", "cancelled"]
    payload: Result


WireEvent = Annotated[
    TextFrame
    | ToolFrame
    | DecisionFrame
    | ProposalFrame
    | CheckFrame
    | UsageFrame
    | CompactionFrame
    | RetryFrame
    | SessionFrame
    | StatusFrame,
    Field(discriminator="type"),
]
wire = TypeAdapter(WireEvent)

TERMINAL = {"completed", "failed", "cancelled"}
EVENTS = {
    "started",
    "delta",
    "session",
    "usage",
    "compaction",
    "retry",
    "tool",
    "approval",
    "approved",
    "rejected",
    "proposal",
    "checked",
} | TERMINAL

MAX_SELF_CHECK_QUESTION_CHARS = 1500
MAX_SELF_CHECK_PRIOR_CHARS = 800
MAX_SELF_CHECK_PREV_QUESTION_CHARS = 600
MAX_COMPACTION_SUMMARY_CHARS = 4000
NODE_CHECK_ACTIONS = ("node_check_ask", "node_check_answer", "node_check_explain")
SELF_CHECK_ACTION_MAP: dict[str, Literal["ask", "answer", "explain"]] = {
    "node_check_ask": "ask",
    "node_check_answer": "answer",
    "node_check_explain": "explain",
}
_SELF_CHECK_INSUFFICIENT_TAG_RE = re.compile(r"^[\[【]\s*教材依据不足\s*[\]】]")
_SELF_CHECK_INSUFFICIENT_LEAD_RE = re.compile(
    r"^(?:当前|现有|已保存|该知识点(?:的)?)?教材(?:内容|正文)?(?:确实)?(?:缺少|不足以|不够|没有|无法)[^。！？\n]{0,48}(?:依据|出题|机制|支撑|判断|题目)"
)
_SELF_CHECK_INSUFFICIENT_REFUSAL_RE = re.compile(
    r"(?:请先补充教材|补充教材后再|无法(?:设计|生成|提出|出)[^。！？\n]{0,16}(?:自检题|题目|机制题)|缺少[^。！？\n]{0,24}(?:出题依据|机制依据|判断依据))"
)


class GraphRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    packId: str = Field(default="agent-development", pattern=r"^[a-z][a-z0-9-]{0,39}$")
    nodeId: str | None = Field(default=None, pattern=r"^[a-z][a-z0-9-]{0,39}$")


class TutorReference(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: Literal["chapter", "node", "project_file"]
    id: str = Field(min_length=1, max_length=240)
    packId: str | None = Field(default=None, pattern=r"^[a-z][a-z0-9-]{0,39}$")

    @field_validator("id")
    @classmethod
    def no_control_chars(cls, value: str) -> str:
        if "\0" in value or any(ord(ch) < 32 for ch in value):
            raise ValueError("引用标识不能包含控制字符")
        return value


class PracticeState(BaseModel):
    model_config = ConfigDict(extra="forbid")

    attempts: int = Field(default=0, ge=0, le=999)
    helpCount: int = Field(default=0, ge=0, le=999)
    streak: int = Field(default=0, ge=0, le=999)
    hintLevel: int = Field(default=0, ge=0, le=4)
    failedLabel: str | None = Field(default=None, max_length=120)

    @field_validator("failedLabel")
    @classmethod
    def clean_failed_label(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if "\0" in value or any(ord(ch) < 32 for ch in value):
            raise ValueError("失败用例名称不能包含控制字符")
        cleaned = value.strip()
        return cleaned or None


class ApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    callId: uuid.UUID
    allow: bool


def canonical_course_scope(project: str, pack_version: str, workspace: str) -> str:
    return f"course:{project}:{pack_version}:{workspace}"


def canonical_node_scope(pack_id: str, node_id: str) -> str:
    return f"node:{pack_id}:{node_id}"


def canonical_graph_scope(pack_id: str) -> str:
    return f"graph:{pack_id}"


def is_insufficient_self_check_question(text: str) -> bool:
    """Detect when a self-check ask turn returned no valid question due to insufficient material."""
    trimmed = text.strip() if isinstance(text, str) else ""
    if not trimmed:
        return True
    cleaned = trimmed.lstrip("*_#>` \t\r\n")
    if not cleaned:
        return True
    if _SELF_CHECK_INSUFFICIENT_TAG_RE.match(cleaned):
        return True
    if _SELF_CHECK_INSUFFICIENT_LEAD_RE.search(cleaned):
        return True
    if "？" not in cleaned and "?" not in cleaned and _SELF_CHECK_INSUFFICIENT_REFUSAL_RE.search(cleaned):
        return True
    return False


def run_self_check_provider_key(archived: dict) -> str:
    sc = archived.get("selfCheck")
    if isinstance(sc, dict):
        pk = sc.get("providerKey")
        if isinstance(pk, str) and pk:
            return pk
    if archived.get("mode") == "simulated":
        return "simulated"
    execution = archived.get("execution")
    provider = execution.get("provider") if isinstance(execution, dict) else None
    return f"real:{provider or ''}"
