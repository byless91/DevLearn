from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter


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
    checkId: Literal["messages", "loop", "tools", "guardrails", "context", "custom-python"]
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


PythonSource = Literal["starter", "reference", "tests"]


class PythonLocation(BaseModel):
    source: PythonSource
    line: int = Field(ge=1)


class PythonFinding(PythonLocation):
    category: Literal["file", "command", "network", "dynamic", "native"]


class PythonInspection(BaseModel):
    findings: list[PythonFinding] = Field(max_length=12)
    syntaxErrors: list[PythonLocation] = Field(max_length=3)
    omitted: int = Field(ge=0)
    testDigest: str | None = None
    confirmations: list[str] = Field(default_factory=list, max_length=2)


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
    cost: None
    usageSource: Literal["pi"] | None
    contextUsage: ContextUsage | None = None


class Compaction(Payload):
    stage: Literal["start", "end"]
    compacted: bool
    reason: str | None = None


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
    | SessionFrame
    | StatusFrame,
    Field(discriminator="type"),
]
wire = TypeAdapter(WireEvent)
