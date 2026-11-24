import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
  modelId?: string;
  skillVersion?: string;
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
    const skillHint = cmd.skillVersion === "1.0.0" ? ["先验证一个可观察结果，再继续下一步。"] : [];
    if (cmd.context.disk) {
      if (cmd.mode !== "simulated" || cmd.exercise) throw new Error("tool_policy");
      const { tutorMode } = cmd.context.disk;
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
      for (const text of [cmd.context.objective + "。\n", help ?? "请对照本步骤目标检查选区。", ...skillHint]) {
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
      if (cmd.mode !== "simulated" || cmd.exercise || cmd.context.selection)
        throw new Error("tool_policy");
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
    if (cmd.mode === "real") {
      const { teach } = await import("./session.js");
      const { lessonTools } = await import("./tools.js");
      await teach(cmd, signal, emit, lessonTools(cmd, signal, emit));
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
      for (const text of [
        "当前学习目标是",
        cmd.context.objective,
        cmd.guidance ? "。" + cmd.guidance : "。请先说明你的思路。",
        ...skillHint,
      ]) {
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
