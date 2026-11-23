// Exercise the real prompt boundary with an injected offline Session implementation.
import { readFileSync } from "node:fs";
import { runPrompt } from "../agent/dist/session.js";
import { lessonTools } from "../agent/dist/tools.js";

const input = JSON.parse(readFileSync(0, "utf8"));
const signal = new AbortController().signal;
const emit = async () => {};
const tools = lessonTools(input, signal, emit);
const names = tools.map((tool) => tool.name);
let listener;
await runPrompt({
  sessionId: "offline-fixture",
  getActiveToolNames: () => names,
  subscribe(fn) { listener = fn; return () => {}; },
  async prompt(text) {
    process.stdout.write(JSON.stringify({ text, names }) + "\n");
    await listener({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
    await listener({ type: "agent_settled", aborted: false });
  },
  async waitForIdle() {},
}, input, names, signal, emit);
