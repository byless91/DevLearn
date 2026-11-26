"""Validated course content and its public learning context."""

from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from .contracts import Context

Workspace = Annotated[str, Field(pattern=r"^(practice-[ab]|[0-9a-f]{32})$")]
ContentId = Annotated[str, Field(pattern=r"^[a-z][a-z0-9-]{0,39}$")]
StepId = ContentId
Progress = Literal["new", "learning", "completed"]
BUILTIN_PROJECT = "mini-agent"
BUILTIN_GRAPH = "agent-development"
PACK_DIR = Path(__file__).resolve().parents[2] / "content/project-packs/mini-agent"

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
}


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


class SelfTest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    prompt: str = Field(min_length=1, max_length=1200)
    answer: str = Field(min_length=1, max_length=2000)
    rationale: str = Field(min_length=1, max_length=2000)


class LessonSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StepId
    title: str = Field(min_length=1, max_length=80)
    objective: str = Field(min_length=1, max_length=200)
    document: str
    knowledgeIds: list[str] = Field(min_length=1)
    feedback: str = Field(min_length=1, max_length=400)
    checkId: StepId | None = None
    exercise: SelfTest | None = None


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


class Lesson(BaseModel):
    id: StepId
    title: str
    objective: str
    knowledgeIds: list[str]
    markdown: str
    exercise: SelfTest | None = None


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


class Course:
    def __init__(self, directory: Path = PACK_DIR, *, snapshot: dict[str, str] | None = None):
        self.built_in = snapshot is None
        if snapshot is None:
            root = directory.resolve()
            manifest = Manifest.model_validate_json((root / "manifest.json").read_bytes())
            if manifest.id != BUILTIN_PROJECT or [step.id for step in manifest.lessons] != ["messages", "loop", "tools"]:
                raise ValueError("Mini Agent 课程必须依次包含三个内置步骤")
            if any(step.checkId != step.id for step in manifest.lessons):
                raise ValueError("Mini Agent 内置检查必须与章节一一对应")
            starter = read_asset(root, manifest.starter, "starter", ".py")
            lessons = {step.document: read_asset(root, step.document, "lessons", ".md") for step in manifest.lessons}
        else:
            manifest = Manifest.model_validate_json(snapshot["manifest.json"])
            if manifest.id == BUILTIN_PROJECT or any(step.checkId is not None for step in manifest.lessons):
                raise ValueError("导入项目不能继承内置练习权限")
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
        )

    def storage_scope(self, workspace: str):
        return workspace if self.built_in else f"{self.manifest.id}/{self.manifest.version}/{workspace}"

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
