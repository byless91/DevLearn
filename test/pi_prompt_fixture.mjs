// Exercise the real prompt boundary with an injected offline Session implementation.
import { readFileSync } from "node:fs";

process.env.PI_OFFLINE = "1";
const { runPrompt } = await import("../agent/dist/session.js");
const { lessonTools } = await import("../agent/dist/tools.js");
const input = JSON.parse(readFileSync(process.argv[2] ?? 0, "utf8"));
const signal = new AbortController().signal;
const emit = async () => {};
const tools = lessonTools(input, signal, emit);
const names = tools.map((tool) => tool.name);
let listener;
let captured;
await runPrompt({
  sessionId: "offline-fixture",
  getActiveToolNames: () => names,
  subscribe(fn) { listener = fn; return () => {}; },
  async prompt(text) {
    captured = { text, names };
    await listener({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
    await listener({ type: "agent_settled", aborted: false });
  },
  async waitForIdle() {},
}, input, names, signal, emit);
await new Promise((resolve, reject) => {
  process.stdout.write(JSON.stringify(captured) + "\n", (error) => error ? reject(error) : resolve());
});
process.exit(0);
