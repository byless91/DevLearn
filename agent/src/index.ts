import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AuthorPersonalWikiPrompt } from "./memory-prompts.js";

export type { AuthorPersonalWikiPrompt };

// Never forward a request (including authorization) to a provider-selected redirect.
const workerFetch = globalThis.fetch;
globalThis.fetch = (input, init) => workerFetch(input, { ...init, redirect: "error" });

export interface ProjectContext {
  sourceType: "github" | "local" | "doc";
  sourceRef: string;
  tree: string;
  indexOnly?: boolean;
  files: { path: string; reason: string; bytes?: number; content: string }[];
}

export interface ReferencedContextItem {
  kind: "chapter" | "node" | "project_file";
  id: string;
  label: string;
  content: string;
  truncated?: boolean;
}

export interface LessonContext {
  stepId: string;
  title: string;
  markdown: string;
  truncated?: boolean;
}

export interface ExerciseContext {
  kind: "short_answer";
  prompt: string;
  answer?: string;
}

export interface NodeContext {
  packId: string;
  packTitle: string;
  nodeId: string;
  title: string;
  type: string;
  summary: string;
  markdown: string;
}

export interface SelfCheckContext {
  action: "ask" | "answer" | "explain";
  questionText?: string;
  previousAnswer?: string;
  previousFeedback?: string;
  previousQuestion?: string;
  askIndex?: number;
}

export interface GraphContext {
  packId: string;
  packTitle: string;
  packSummary: string;
  node?: {
    id: string;
    title: string;
    type: string;
    summary: string;
  };
  neighbors: {
    id: string;
    source: string;
    label: string;
    target: string;
    reason: string;
  }[];
  nodesOverview?: {
    id: string;
    title: string;
    type: string;
  }[];
}

export interface Snapshot {
  project: string;
  packVersion?: string;
  workspace: string;
  step: string;
  title?: string;
  objective: string;
  file: string;
  selection: string;
  version: number;
  knowledgeIds?: string[];
  node?: {
    packId: string;
    packTitle: string;
    nodeId: string;
    title: string;
    type: string;
  };
  graph?: {
    packId: string;
    packTitle: string;
    nodeId?: string;
    nodeTitle?: string;
  };
  disk?: {
    revision: string;
    tutorMode: "guided" | "assist";
    dirty: boolean;
    lastCheck?: { checkId: string; checkerVersion: string; passed: boolean };
  };
  relation?: {
    id: string;
    graphVersion: string;
    source: { id: string; title: string };
    target: { id: string; title: string };
    kind: string;
    label: string;
    reason: string;
    citations: { title: string; url: string; version: string }[];
  };
}
export interface ProviderConfig {
  provider: string;
  baseUrl: string;
  modelId: string;
  contextWindow: number;
  requiresApiKey: boolean;
}

export type ExpressionStyle = "plain" | "concise" | "deep";

export interface Start {
  v: 1;
  type: "start";
  runId: string;
  requestId: string;
  mode: "simulated" | "real";
  context: Snapshot;
  question: string;
  exercise: boolean;
  exerciseFeedback?: string;
  canSuggest?: boolean;
  guidance?: string;
  stepIndex?: number;
  sessionScope?: string;
  sessionEpoch?: number;
  teachingStyle?: "guided" | "direct";
  expressionStyle?: ExpressionStyle;
  coachAction?:
    | "diagnose"
    | "locate"
    | "example"
    | "suggest"
    | "transfer"
    | "transfer_answer"
    | "explain"
    | "self_test_review"
    | "node_check_ask"
    | "node_check_answer"
    | "node_check_explain";
  selfCheckContext?: SelfCheckContext;
  codeContext?: string;
  codeContextPath?: string;
  testSummary?: string;
  exerciseContext?: ExerciseContext;
  modelId?: string;
  providerConfig?: ProviderConfig;
  runtimeKey?: string;
  skillVersion?: string;
  author?: AuthorPrompt;
  referencedContext?: ReferencedContextItem[];
  learnerContext?: string;
  personalKnowledgeContext?: string;
  personalKnowledgeHitCount?: number;
  compactOnly?: boolean;
  projectContext?: ProjectContext;
  lessonContext?: LessonContext;
  nodeContext?: NodeContext;
  graphContext?: GraphContext;
  readOnlyCourse?: boolean;
}

export type AuthorGraphExtractPrompt = {
  kind: "graph_extract";
  zoneTitle: string;
  zoneSummary: string;
  existingNodes: { id?: string; title: string; type: string; locked?: boolean }[];
  existingEdges: { sourceTitle: string; kind: string; targetTitle: string }[];
  material: string;
  intent: string;
};

export type AuthorChapterAssistPrompt = {
  kind: "chapter_assist";
  title: string;
  currentObjective: string;
  material: string;
  availableNodes: { id: string; title: string; type: string; summary: string }[];
  existingKnowledgeIds: string[];
  intent: string;
};

export type AuthorNodeMaterialPrompt = {
  kind: "node_material";
  packTitle: string;
  nodeTitle: string;
  nodeType: string;
  nodeSummary: string;
  neighbors: { direction: string; edgeLabel: string; title: string }[];
  material: string;
  intent: string;
};

export type AuthorChatContext = {
  courseTitle: string;
  courseObjective: string;
  chapterOutline: string[];
  chapterIndex: number;
  chapterTitle: string;
  chapterObjective: string;
  chapterMarkdown: string;
  markdownTruncated?: boolean;
  selectionExcerpt?: string;
  exercisePrompt?: string;
  exerciseAnswer?: string;
};

export type AuthorPrompt =
  | { kind: "chat"; question: string; history: { question: string; answer: string }[]; context?: AuthorChatContext }
  | AuthorGraphExtractPrompt
  | AuthorChapterAssistPrompt
  | AuthorNodeMaterialPrompt
  | AuthorPersonalWikiPrompt;

async function simulateAuthor(prompt: AuthorPrompt, signal: AbortSignal, emit: Publish) {
  if (prompt.kind === "chat") {
    const ctx = prompt.context;
    const contextPrefix = ctx
      ? (() => {
          const title = ctx.chapterTitle.trim();
          const mdLen = ctx.chapterMarkdown.trim().length;
          const parts = [
            `已附带当前编辑的第 ${ctx.chapterIndex} 章${title ? `「${title}」` : ""}`,
            mdLen > 0 ? `正文 ${mdLen} 字${ctx.markdownTruncated ? "（已按预算裁剪）" : ""}` : "正文尚为空",
          ];
          if (ctx.selectionExcerpt?.trim()) parts.push(`选中片段 ${Array.from(ctx.selectionExcerpt.trim()).length} 字`);
          if (ctx.exercisePrompt?.trim() || ctx.exerciseAnswer?.trim()) parts.push("当前自测题卡");
          return `[离线演示模板] ${parts.join("，")}（未连接真实模型）。\n\n`;
        })()
      : null;
    const lines = prompt.history.length
      ? [
          contextPrefix ?? "[离线演示模板] 已收到你的追问（本轮仍为本地模板示例，未连接真实模型）。\n",
          "建议把上一轮要点拆成“概念说明 + 对照示例”两段，方便学习者核对：\n    # 对照示例\n    print(\"你好\")\n",
          "点击「配置模型」接入 OpenAI / DeepSeek / Ollama 后即可按你的上下文改写措辞。",
        ]
      : [
          contextPrefix ?? "[离线演示模板] 当前未连接真实模型，以下为通用的编课结构参考：\n",
          "可以先从一个读者熟悉的场景切入，再给出一小段可观察到的结果或代码片段。\n",
          "如需结合当前章节内容定制讲解或起草轻量 Markdown 题卡，请点击「配置模型」切换至真实模型。",
        ];
    for (const text of lines) {
      await delay(70, undefined, { signal });
      await emit("delta", { text });
    }
  } else if (prompt.kind === "graph_extract") {
    const { simulateGraphExtract } = await import("./session.js");
    await delay(120, undefined, { signal });
    await emit("delta", { text: JSON.stringify(simulateGraphExtract(prompt)) });
  } else if (prompt.kind === "chapter_assist") {
    const { simulateChapterAssist } = await import("./session.js");
    await delay(120, undefined, { signal });
    await emit("delta", { text: JSON.stringify(simulateChapterAssist(prompt)) });
  } else if (prompt.kind === "node_material") {
    const { simulateNodeMaterial } = await import("./session.js");
    await delay(120, undefined, { signal });
    await emit("delta", { text: JSON.stringify(simulateNodeMaterial(prompt)) });
  } else if (prompt.kind === "personal_wiki") {
    const { simulatePersonalWiki } = await import("./memory-prompts.js");
    await delay(120, undefined, { signal });
    await emit("delta", { text: JSON.stringify(simulatePersonalWiki()) });
  }
}
export type Publish = (
  type: string,
  payload?: Record<string, unknown>,
) => Promise<void>;

let output = Promise.resolve();
function send(record: Record<string, unknown>) {
  output = output.then(async () => {
    if (!process.stdout.write(JSON.stringify({ v: 1, ...record }) + "\n"))
      await once(process.stdout, "drain");
  });
  return output;
}

let active:
  { id: string; controller: AbortController; done: Promise<void>; settling?: boolean } | undefined;
function emitTerminal(runId: string, type: "completed" | "failed" | "cancelled", payload: Record<string, unknown> = {}) {
  if (active?.id === runId) active.settling = true;
  return send({ runId, type, payload });
}
async function execute(cmd: Start, signal: AbortSignal) {
  const emit: Publish = (type, payload = {}) =>
    send({ runId: cmd.runId, type, payload });
  try {
    await emit("started");
    if (cmd.author) {
      if (cmd.exercise || cmd.context.disk || cmd.context.relation)
        throw new Error("tool_policy");
      if (cmd.mode === "real") {
        const { authorAssist } = await import("./session.js");
        await authorAssist(cmd, signal, emit);
      } else {
        await simulateAuthor(cmd.author, signal, emit);
      }
      await emitTerminal(cmd.runId, "completed");
      return;
    }
    if (cmd.compactOnly) {
      if (cmd.mode !== "real") throw new Error("tool_policy");
      const { compactTeachingSession } = await import("./session.js");
      await compactTeachingSession(cmd, signal, emit);
      await emitTerminal(cmd.runId, "completed");
      return;
    }
    if (cmd.selfCheckContext) {
      if (
        cmd.exercise || cmd.context.disk || cmd.context.relation || cmd.graphContext || !cmd.nodeContext
        || cmd.projectContext || cmd.referencedContext?.length || cmd.learnerContext || cmd.personalKnowledgeContext
        || cmd.lessonContext || cmd.codeContext || cmd.testSummary || cmd.exerciseContext || cmd.context.selection?.trim()
      ) {
        throw new Error("tool_policy");
      }
      if (cmd.mode === "real") {
        const { runSelfCheck } = await import("./session.js");
        await runSelfCheck(cmd, signal, emit);
      } else {
        const { simulateNodeSelfCheck } = await import("./session.js");
        for (const text of simulateNodeSelfCheck(cmd.nodeContext, cmd.selfCheckContext, cmd.question)) {
          await delay(35, undefined, { signal });
          await emit("delta", { text });
        }
      }
      await emit("completed");
      return;
    }
    const skillHint = cmd.skillVersion === "1.1.0" ? ["先验证一个可观察结果，再继续下一步。"] : [];
    if (cmd.context.disk) {
      if (cmd.exercise) throw new Error("tool_policy");
      const { tutorMode } = cmd.context.disk;
      if (cmd.mode === "real") {
        if (tutorMode !== "guided") throw new Error("tool_policy");
        const { teach } = await import("./session.js");
        await teach(cmd, signal, emit, []);
        await emit("completed");
        return;
      }
      const hints: Record<string, string> = {
        messages: "先找到用户消息，再检查助手回复应放在何处以及需要哪些字段。",
        loop: "先判断响应是工具请求还是最终回复，再追踪轮次退出条件。",
        tools: "先排除未知工具，再追踪参数传入、等待异步结果和结果回填。",
      };
      const help = tutorMode === "guided"
        ? hints[cmd.context.step]
        : cmd.canSuggest
          ? "已定位本步骤的练习缺口。请在 Diff 中核对候选修改。"
          : "未能从当前选区定位本步骤的原稿 TODO。可清除选区后重试。";
      const refHint = cmd.referencedContext?.length
        ? [`\n已结合你通过 @ 引用的资料：${cmd.referencedContext.map((item) => `「${item.label}」`).join("、")}。`]
        : [];
      for (const text of [cmd.context.objective + "。\n", help ?? "请对照本步骤目标检查选区。", ...refHint, ...skillHint]) {
        await delay(35, undefined, { signal });
        await emit("delta", { text });
      }
      signal.throwIfAborted();
      if (tutorMode === "assist" && cmd.canSuggest) await emit("proposal");
      await emit("completed");
      return;
    }
    const relation = cmd.context.relation;
    if (relation) {
      if (cmd.exercise || cmd.context.selection)
        throw new Error("tool_policy");
      if (cmd.mode === "real") {
        const { teach } = await import("./session.js");
        await teach(cmd, signal, emit, []);
        await emit("completed");
        return;
      }
      for (const text of [
        relation.source.title + " · " + relation.label,
        " → " + relation.target.title + "。\n",
        relation.reason + "。",
      ]) {
        await delay(35, undefined, { signal });
        await emit("delta", { text });
      }
      await emit("completed");
      return;
    }
    if (cmd.graphContext) {
      if (cmd.exercise || cmd.context.selection)
        throw new Error("tool_policy");
      if (cmd.mode === "real") {
        const { teach } = await import("./session.js");
        await teach(cmd, signal, emit, []);
      } else {
        const { simulateGraphGuidance } = await import("./session.js");
        for (const text of simulateGraphGuidance(cmd.graphContext, cmd.question, {
          teachingStyle: cmd.teachingStyle,
          skillVersion: cmd.skillVersion,
          referencedContext: cmd.referencedContext,
          personalKnowledgeHitCount: cmd.personalKnowledgeHitCount,
        })) {
          await delay(35, undefined, { signal });
          await emit("delta", { text });
        }
      }
      await emit("completed");
      return;
    }
    if (cmd.mode === "real") {
      const { teach } = await import("./session.js");
      if (cmd.readOnlyCourse || cmd.projectContext || cmd.nodeContext) {
        await teach(cmd, signal, emit, []);
      } else {
        const { lessonTools } = await import("./tools.js");
        await teach(cmd, signal, emit, lessonTools(cmd, signal, emit));
      }
    } else if (cmd.nodeContext) {
      const { simulateNodeGuidance } = await import("./session.js");
      const chunks = [
        simulateNodeGuidance(cmd.nodeContext, cmd.projectContext, {
          question: cmd.question,
          selection: cmd.context.selection,
          teachingStyle: cmd.teachingStyle,
          skillVersion: cmd.skillVersion,
          referencedContext: cmd.referencedContext,
          learnerContext: cmd.learnerContext,
          personalKnowledgeHitCount: cmd.personalKnowledgeHitCount,
        }),
        ...skillHint,
      ];
      for (const text of chunks) {
        await delay(35, undefined, { signal });
        await emit("delta", { text });
      }
    } else {
      if (cmd.exercise) {
        const { feedback } = await import("./tools.js");
        await emit("tool", {
          name: "exercise_feedback",
          stage: "tool_execution_start",
        });
        const text = await feedback(cmd.runId, signal, emit, cmd.exerciseFeedback);
        await emit("tool", {
          name: "exercise_feedback",
          stage: "tool_execution_end",
        });
        await emit("delta", { text });
      }
      const { simulateCourseGuidance } = await import("./session.js");
      for (const text of simulateCourseGuidance(cmd)) {
        await delay(35, undefined, { signal });
        await emit("delta", { text });
      }
    }
    await emitTerminal(cmd.runId, "completed");
  } catch (error) {
    const known = [
      "provider_error",
      "provider_auth",
      "provider_model",
      "rate_limit",
      "provider_network",
      "tool_policy",
      "missing_credential",
      "skill_unavailable",
    ];
    const reason =
      error instanceof Error && known.includes(error.message)
        ? error.message
        : "model_unavailable";
    const cancelled =
      signal.aborted ||
      (error instanceof Error && error.message === "cancelled");
    await emitTerminal(cmd.runId, cancelled ? "cancelled" : "failed", {
      reason: cancelled ? "cancelled" : reason,
    });
  }
}

async function dispatch(line: string) {
  const cmd = JSON.parse(line);
  if (cmd.v !== 1 || typeof cmd.requestId !== "string")
    throw new Error("invalid_protocol");
  if (cmd.type === "shutdown") {
    active?.controller.abort();
    await active?.done;
    return false;
  }
  if (cmd.type === "cancel" && cmd.runId === active?.id)
    active?.controller.abort();
  else if (
    cmd.type === "approval" &&
    cmd.runId === active?.id &&
    typeof cmd.allow === "boolean"
  ) {
    const { decide } = await import("./tools.js");
    decide(cmd.runId, cmd.callId, cmd.allow);
  } else if (cmd.type === "start") {
    if (active?.settling) await active.done;
    if (active) {
      await send({
        type: "rejected",
        requestId: cmd.requestId,
        runId: cmd.runId,
        payload: { reason: "busy" },
      });
    } else {
      if (
        typeof cmd.runId !== "string" ||
        !cmd.context ||
        !["real", "simulated"].includes(cmd.mode)
      )
        throw new Error("invalid_start");
      const controller = new AbortController();
      const done = execute(cmd, controller.signal).finally(() => {
        active = undefined;
      });
      active = { id: cmd.runId, controller, done };
    }
  }
  return true;
}
async function main() {
  const entry = fileURLToPath(
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  );
  const version = JSON.parse(
    readFileSync(join(dirname(entry), "../package.json"), "utf8"),
  ).version;
  await send({ type: "ready", sdk: version });
  let pending = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    pending = Buffer.concat([pending, chunk]);
    let end: number;
    while ((end = pending.indexOf(10)) !== -1) {
      if (end > 262144) throw new Error("oversize");
      const line = new TextDecoder("utf-8", { fatal: true }).decode(
        pending.subarray(0, end),
      );
      pending = pending.subarray(end + 1);
      if (!(await dispatch(line))) return;
    }
    if (pending.length > 262144) throw new Error("oversize");
  }
  if (pending.length) throw new Error("truncated");
}
try {
  await main();
} catch {
  process.stderr.write("DevLearn Worker protocol failure\n");
  process.exitCode = 1;
} finally {
  // EOF also occurs if FastAPI is force-closed. Bound shutdown even for a stuck provider.
  const watchdog = setTimeout(() => process.exit(1), 4500).unref();
  active?.controller.abort();
  await active?.done;
  clearTimeout(watchdog);
}
