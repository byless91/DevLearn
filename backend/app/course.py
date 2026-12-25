"""Validated course content and its public learning context."""

import re
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_serializer,
    model_validator,
)

from .contracts import Context

Workspace = Annotated[str, Field(pattern=r"^(practice-[ab]|[0-9a-f]{32})$")]
ContentId = Annotated[str, Field(pattern=r"^[a-z][a-z0-9-]{0,39}$")]
StepId = ContentId
Progress = Literal["new", "learning", "completed"]
BUILTIN_PROJECT = "mini-agent"
BUILTIN_GRAPH = "agent-development"
CONTENT_DIR = Path(__file__).resolve().parents[2] / "content"
PACK_DIR = CONTENT_DIR / "project-packs/mini-agent"
BUILTIN_READONLY_PROJECTS = {
    "vibe-coding-starter": CONTENT_DIR / "project-packs/vibe-coding-starter",
}
BUILTIN_PROJECTS = {BUILTIN_PROJECT: PACK_DIR, **BUILTIN_READONLY_PROJECTS}
HOSTNAME_RE = re.compile(r"^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$")


def validate_https_url(value: str, message: str = "链接必须是合法的 HTTPS 地址") -> str:
    if not isinstance(value, str):
        raise ValueError(message)
    if (
        not value
        or len(value) > 512
        or "\\" in value
        or any(character.isspace() or ord(character) < 32 for character in value)
    ):
        raise ValueError(message)
    parsed = urlsplit(value)
    host = parsed.hostname or ""
    if (
        parsed.scheme != "https"
        or parsed.username is not None
        or parsed.password is not None
        or not host
        or not HOSTNAME_RE.fullmatch(host)
    ):
        raise ValueError(message)
    return value

EXERCISE_EDITS = {
    "messages": (
        "# TODO 01：把助手回复追加到消息列表。",
        'messages.append({"role": "assistant", "content": reply})',
    ),
    "loop": (
        'raise NotImplementedError("练习 02：处理最终回答")',
        'messages.append({"role": "assistant", "content": response["text"]})\n'
        '            return messages, "final"',
    ),
    "tools": (
        'raise NotImplementedError("练习 03：等待工具")',
        "return await tool(argument)",
    ),
    "guardrails": (
        "raise  # 练习 04：把异常改写成错误文本",
        'return f"tool_error:{name}:{type(error).__name__}"',
    ),
    "context": (
        'raise NotImplementedError("练习 05：裁剪上下文")',
        "keep = max(max_items - 1, 0)\n"
        "    return [messages[0], *messages[len(messages) - keep:]]",
    ),
}
BUILTIN_STEPS = list(EXERCISE_EDITS)


def suggested_edit(step: StepId, text: str, selection: str):
    anchor, replacement = EXERCISE_EDITS[step]
    if text.count(anchor) != 1:
        return None
    if selection.strip() and (
        selection not in text or
        (anchor not in selection and selection.strip() not in anchor)
    ):
        return None
    return text.replace(anchor, replacement, 1)


class CourseResource(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str = Field(min_length=1, max_length=80)
    url: str = Field(max_length=512)
    kind: Literal["github", "video", "doc"]
    note: str = Field(default="", max_length=240)

    @field_validator("url")
    @classmethod
    def safe_url(cls, value: str) -> str:
        return validate_https_url(value, "学习资源链接必须是合法的 HTTPS 地址")


class SelfTest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["short_answer", "python_code"] = "short_answer"
    prompt: str = Field(min_length=1, max_length=1200)
    answer: str = Field(default="", max_length=2000)
    rationale: str = Field(default="", max_length=2000)
    starterCode: str = Field(default="", max_length=16_000)
    testCode: str = Field(default="", max_length=16_000)
    transferPrompt: str = Field(default="", max_length=600)
    transferPoints: str = Field(default="", max_length=1200)

    @model_validator(mode="after")
    def validate_exercise(self):
        for value in (
            self.prompt,
            self.answer,
            self.rationale,
            self.starterCode,
            self.testCode,
            self.transferPrompt,
            self.transferPoints,
        ):
            if "\0" in value:
                raise ValueError("自测题内容不能包含空字符")
        self.prompt = self.prompt.strip()
        self.rationale = self.rationale.strip()
        self.transferPrompt = self.transferPrompt.strip()
        self.transferPoints = self.transferPoints.strip()
        if not self.prompt:
            raise ValueError("请填写题干")
        if self.kind == "short_answer":
            self.answer = self.answer.strip()
            if not self.answer:
                raise ValueError("简答自测必须填写参考答案")
        else:
            if not self.starterCode.strip() or not self.testCode.strip():
                raise ValueError("Python 代码题必须填写初始代码与测试脚本")
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        data = handler(self)
        if self.kind == "short_answer" and not self.starterCode and not self.testCode:
            data.pop("kind", None)
            data.pop("starterCode", None)
            data.pop("testCode", None)
        if not self.transferPrompt:
            data.pop("transferPrompt", None)
        if not self.transferPoints:
            data.pop("transferPoints", None)
        return data


class LessonSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StepId
    title: str = Field(min_length=1, max_length=80)
    objective: str = Field(default="", max_length=200)
    document: str
    knowledgeIds: list[str] = Field(default_factory=list)
    feedback: str = Field(min_length=1, max_length=400)
    checkId: StepId | None = None
    exercise: SelfTest | None = None
    resources: list[CourseResource] = Field(default_factory=list, max_length=8)


class Manifest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: ContentId
    title: str = Field(min_length=1, max_length=80)
    version: str = Field(pattern=r"^\d+\.\d+\.\d+$")
    source: str = Field(min_length=1, max_length=300)
    rights: str = Field(min_length=1, max_length=300)
    starter: str
    question: str = Field(min_length=1, max_length=500)
    lessons: list[LessonSpec] = Field(min_length=1, max_length=12)
    knowledgePack: ContentId = BUILTIN_GRAPH
    knowledgeVersion: str = Field(default="1.0.0", pattern=r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")
    resources: list[CourseResource] = Field(default_factory=list, max_length=8)


class Lesson(BaseModel):
    id: StepId
    title: str
    objective: str
    knowledgeIds: list[str]
    markdown: str
    exercise: SelfTest | None = None
    resources: list[CourseResource] = Field(default_factory=list, max_length=8)


class CourseView(BaseModel):
    id: str
    title: str
    version: str
    source: str
    rights: str
    file: str
    starter: str
    question: str
    lessons: list[Lesson]
    progress: dict[StepId, Progress]
    builtIn: bool
    knowledgePack: str
    knowledgeVersion: str
    resources: list[CourseResource] = Field(default_factory=list, max_length=8)


def read_asset(root: Path, reference: str, directory: str, suffix: str) -> str:
    path = Path(reference)
    if path.anchor or path.suffix != suffix or ".." in path.parts:
        raise ValueError("课程资源路径无效")
    path = (root / path).resolve(strict=True)
    if not path.is_relative_to(root / directory):
        raise ValueError("课程资源超出所属目录")
    if path.stat().st_size > 32_768:
        raise ValueError("课程资源超过大小限制")
    content = path.read_text(encoding="utf-8")
    if not content.strip():
        raise ValueError("课程资源为空")
    return content


def course_scope(manifest: Manifest, workspace: str) -> str:
    return workspace if manifest.id == BUILTIN_PROJECT else f"{manifest.id}/{manifest.version}/{workspace}"


class Course:
    def __init__(self, directory: Path = PACK_DIR, *, snapshot: dict[str, str] | None = None, readonly: bool = False):
        if snapshot is None:
            root = directory.resolve()
            manifest = Manifest.model_validate_json((root / "manifest.json").read_bytes())
            self.bundled_builtin = True
            if not readonly:
                if manifest.id != BUILTIN_PROJECT or [step.id for step in manifest.lessons] != BUILTIN_STEPS:
                    raise ValueError("Mini Agent 课程必须依次包含五个内置步骤")
                if any(step.checkId != step.id for step in manifest.lessons):
                    raise ValueError("Mini Agent 内置检查必须与章节一一对应")
                self.built_in = True
                starter = read_asset(root, manifest.starter, "starter", ".py")
            else:
                if manifest.id not in BUILTIN_READONLY_PROJECTS or any(step.checkId is not None for step in manifest.lessons):
                    raise ValueError("内置只读课程不能继承内置练习权限")
                self.built_in = False
                suffix = Path(manifest.starter).suffix
                if suffix not in {".py", ".txt", ".md"}:
                    raise ValueError("课程原稿类型无效")
                starter = read_asset(root, manifest.starter, "starter", suffix)
            lessons = {step.document: read_asset(root, step.document, "lessons", ".md") for step in manifest.lessons}
        else:
            manifest = Manifest.model_validate_json(snapshot["manifest.json"])
            if manifest.id in BUILTIN_PROJECTS or any(step.checkId is not None for step in manifest.lessons):
                raise ValueError("导入项目不能继承内置练习权限")
            self.built_in = False
            self.bundled_builtin = False
            starter = snapshot[manifest.starter]
            lessons = snapshot
        self.manifest = manifest
        self.steps = {step.id: step for step in manifest.lessons}
        if len(self.steps) != len(manifest.lessons):
            raise ValueError("课程步骤 ID 重复")
        self.file = Path(manifest.starter).name
        self.starter = starter
        self.lessons = [
            Lesson(
                id=step.id,
                title=step.title,
                objective=step.objective,
                knowledgeIds=step.knowledgeIds,
                markdown=lessons[step.document],
                exercise=step.exercise,
                resources=step.resources,
            )
            for step in manifest.lessons
        ]

    def view(self, progress: dict) -> CourseView:
        return CourseView(
            id=self.manifest.id,
            title=self.manifest.title,
            version=self.manifest.version,
            source=self.manifest.source,
            rights=self.manifest.rights,
            file=self.file,
            starter=self.starter,
            question=self.manifest.question,
            lessons=self.lessons,
            progress={step.id: progress.get(step.id, "new") for step in self.lessons},
            builtIn=self.built_in,
            knowledgePack=self.manifest.knowledgePack,
            knowledgeVersion=self.manifest.knowledgeVersion,
            resources=self.manifest.resources,
        )

    def storage_scope(self, workspace: str):
        return course_scope(self.manifest, workspace)

    def snapshot(
        self, workspace: Workspace, step_id: StepId, selection: str, version: int
    ) -> Context:
        step = self.steps[step_id]
        return Context(
            project=self.manifest.id,
            packVersion=self.manifest.version,
            workspace=workspace,
            step=step_id,
            title=step.title,
            objective=step.objective,
            file=self.file,
            selection=selection,
            version=version,
            knowledgeIds=step.knowledgeIds,
        )
