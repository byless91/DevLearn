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
    source: RelationEndpoint
    target: RelationEndpoint
    kind: str
    label: str
    reason: str
    citations: list[RelationCitation]


class DiskContext(BaseModel):
    revision: str
    tutorMode: Literal["guided", "assist"]
    dirty: bool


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


class Metrics(BaseModel):
    firstTokenMs: int | None
    totalMs: int | None
    usage: dict[str, int] | None
    cost: float | None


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


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Delta(Payload):
    text: str


class Tool(Payload):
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


class UsageFrame(Frame):
    type: Literal["usage"]
    payload: Usage


class SessionFrame(Frame):
    type: Literal["session"]
    payload: Session


class StatusFrame(Frame):
    type: Literal["started", "completed", "failed", "cancelled"]
    payload: Result


WireEvent = Annotated[
    TextFrame | ToolFrame | DecisionFrame | ProposalFrame | UsageFrame | SessionFrame | StatusFrame,
    Field(discriminator="type"),
]
wire = TypeAdapter(WireEvent)
