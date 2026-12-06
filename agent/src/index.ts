import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface ProjectContext {
  sourceType: "github" | "local";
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

export interface NodeContext {
  packId: string;
  packTitle: string;
  nodeId: string;
  title: string;
  type: string;
  summary: string;
  markdown: string;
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
  projectDigest?: {
    sourceType: "github" | "local";
    sourceRef: string;
    fileCount: number;
    totalBytes: number;
  };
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
  codeContext?: string;
  codeContextPath?: string;
  testSummary?: string;
  modelId?: string;
  skillVersion?: string;
  author?: AuthorPrompt;
  referencedContext?: ReferencedContextItem[];
  projectContext?: ProjectContext;
  lessonContext?: LessonContext;
  nodeContext?: NodeContext;
  graphContext?: GraphContext;
  readOnlyCourse?: boolean;
}

export type AuthorPrompt =
  | { kind: "chat"; question: string; history: { question: string; answer: string }[] }
  | { kind: "draft" | "review"; title: string; objective: string; material: string; knowledge: string[];
      original?: { prompt: string; answer: string; rationale: string } | null; intent: string };

function simulateReview(prompt: Extract<AuthorPrompt, { kind: "draft" | "review" }>) {
  const lines = prompt.material.split(/\r?\n/).filter((line) => line.trim());
  const trace = lines.some((line) => line.includes("call_id=c-18"));
  const request = lines.find((line) => line.includes("tool.request") && line.includes("call_id=c-18") && line.includes("Pi SDK"));
  const returned = lines.find((line) => line.includes("tool.result") && line.includes("call_id=c-18") && line.includes("count=6"));
  if (!prompt.objective.trim() || !lines.length || (trace && (!request || !returned))) {
    return { kind: "insufficient", feedback: trace && !request
      ? "材料缺少把 c-18 与输入对应起来的请求行，单凭结果无法判断 6 属于哪个输入。请补上请求记录。"
      : trace && !returned ? "缺少 c-18 的返回行，无法核对字符数。请补上对应返回记录。"
      : "请先补充一个可观察的学习目标，以及学习者用来判断答案的原文。" };
  }
  if (request && returned) {
    if (prompt.kind === "review" && prompt.original && /c-18|共享调用 ID/.test(prompt.original.prompt) &&
        prompt.original.answer.includes("Pi SDK") && prompt.original.rationale.includes("c-18")) {
      return { kind: "keep", feedback: "原题要求实际核对调用 ID。请求和结果的 c-18 一致，原题可保留。", quote: request };
    }
    return { kind: "suggestion", quote: request, feedback: prompt.kind === "review"
      ? "原题可以只靠背定义作答。改为要求在请求和返回间配对并指出原文。"
      : "让读者用调用 ID 配对，并按记录给出依据。", exercise: {
      prompt: "第一条返回的 6 对应哪个输入？请找出共享调用 ID 的请求和返回。",
      answer: "6 对应 Pi SDK。请求是第 05 行，返回是第 06 行。",
      rationale: "两行都含 c-18。另一组 c-17 对应 agent，返回先后不决定归属。",
    } };
  }
  const quote = lines[0].slice(0, 240);
  return { kind: "suggestion", quote, feedback: "这是离线示例，请按本章目标检查题目与材料的关联。", exercise: {
    prompt: `请用自己的话解释这句材料，并说明它怎样帮助你完成本章目标。\n${quote}`,
    answer: `作答应准确解释原文：${quote}`,
    rationale: "对照原文保留关键事实，再说明它和本章目标的关联。",
  } };
}

async function simulateAuthor(prompt: AuthorPrompt, signal: AbortSignal, emit: Publish) {
  if (prompt.kind === "chat") {
    const first = /python/i.test(prompt.question) || /python/i.test(prompt.history.at(-1)?.question ?? "");
    const lines = first && prompt.history.length ? ["Python 是一种让人用接近自然语言的方式写指令的编程语言。\n", "例如，执行下面的指令会显示一句问候：\n    print(\"你好\")"]
      : first ? ["Python 是一种通用编程语言。\n", "它可以用来处理表格、自动整理文件，也可以编写网页服务。"]
      : ["可以先从一个读者熟悉的问题开始，再写一段能观察到的结果。\n", "如果要讨论具体措辞，可以把那一句贴到下一问。"];
    for (const text of lines) {
      await delay(70, undefined, { signal });
      await emit("delta", { text });
    }
  } else {
    await delay(150, undefined, { signal });
    await emit("delta", { text: JSON.stringify(simulateReview(prompt)) });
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
  { id: string; controller: AbortController; done: Promise<void> } | undefined;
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
      await emit("completed");
      return;
    }
    const skillHint = cmd.skillVersion === "1.0.0" ? ["先验证一个可观察结果，再继续下一步。"] : [];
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
    await emit("completed");
  } catch (error) {
    const known = [
      "provider_error",
      "provider_auth",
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
    await emit(cancelled ? "cancelled" : "failed", {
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
