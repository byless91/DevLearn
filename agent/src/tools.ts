import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { Publish, Start } from "./index.js";

interface Ticket {
  runId: string;
  callId: string;
  resolve: (answer: boolean) => void;
}
let ticket: Ticket | undefined;
export function decide(runId: string, callId: string, allow: boolean) {
  if (ticket?.runId === runId && ticket.callId === callId)
    ticket.resolve(allow);
}
export async function feedback(
  runId: string,
  signal: AbortSignal,
  emit: Publish,
  lessonFeedback?: string,
) {
  if (!lessonFeedback) throw new Error("lesson_feedback_missing");
  signal.throwIfAborted();
  if (ticket) throw new Error("approval_busy");
  const callId = randomUUID();
  let resolve!: (answer: boolean) => void;
  const answer = new Promise<boolean>((done) => {
    resolve = done;
  });
  ticket = { runId, callId, resolve };
  const refuse = () => resolve(false);
  const timer = setTimeout(refuse, 60000);
  signal.addEventListener("abort", refuse, { once: true });
  try {
    await emit("approval", { callId, action: "exercise_feedback" });
    const allow = await answer;
    await emit(allow ? "approved" : "rejected", { callId });
    signal.throwIfAborted();
    return allow
      ? lessonFeedback
      : "未获得执行授权。";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", refuse);
    ticket = undefined;
  }
}
export function lessonTools(cmd: Start, signal: AbortSignal, emit: Publish) {
  if (cmd.context.relation || cmd.graphContext) return [];
  const lesson = defineTool({
    name: "current_lesson",
    label: "当前学习目标",
    description: "读取当前内置练习目标",
    parameters: Type.Object({}),
    async execute() {
      return {
        content: [{ type: "text", text: cmd.context.objective }],
        details: {},
      };
    },
  });
  const exercise = defineTool({
    name: "exercise_feedback",
    label: "内置反馈",
    description: "经本机学习者确认，获取本次内置练习反馈",
    parameters: Type.Object({}),
    async execute() {
      return {
        content: [
          { type: "text", text: await feedback(cmd.runId, signal, emit, cmd.exerciseFeedback) },
        ],
        details: {},
      };
    },
  });
  return cmd.exercise && !cmd.context.disk ? [lesson, exercise] : [lesson];
}
