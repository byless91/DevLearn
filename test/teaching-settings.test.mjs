import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.PI_OFFLINE = "1";
const sdk = await import("../agent/node_modules/@earendil-works/pi-coding-agent/dist/index.js");
const { createTeachingSession, runPrompt } = await import("../agent/dist/session.js");
const { lessonTools } = await import("../agent/dist/tools.js");
const ids = ["deepseek-v4.1-flash", "glm-5.3-flashx"];

function offlineStream(message) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: "start", partial: { ...message, content: [] } };
      yield { type: "done", reason: "stop", message };
    },
    async result() { return message; },
  };
}

test("Pi uses the selected model and registered skill text without ambient resources", async () => {
  const root = await mkdtemp(join(tmpdir(), "devlearn-teaching-"));
  const ambient = join(root, ".agents", "skills", "ambient");
  await mkdir(ambient, { recursive: true });
  await writeFile(join(ambient, "SKILL.md"), "---\nname: ambient\ndescription: ambient\n---\nP4_UNTRUSTED_SKILL");
  await writeFile(join(root, "AGENTS.md"), "P4_AMBIENT_CONTEXT");
  const requests = [];
  const runtime = await sdk.ModelRuntime.create({
    credentials: { read: async () => undefined, list: async () => [],
      modify: async () => assert.fail("writes disabled"), delete: async () => assert.fail("delete disabled") },
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  runtime.registerProvider("do-code", {
    baseUrl: "http://127.0.0.1:1",
    api: "p4-fixture",
    models: ids.map((id) => ({ id, name: id, reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 2048 })),
    streamSimple(model, context) {
      const system = context.messages.filter((message) => message.role === "system");
      requests.push({ id: model.id, messages: context.messages, system: JSON.stringify(system),
        tools: system.flatMap((message) => message.toolsAdded ?? []).map((tool) => tool.name) });
      return offlineStream({
        role: "assistant", content: [{ type: "text", text: "核对一个步骤" }],
        api: model.api, provider: model.provider, model: model.id,
        stopReason: "stop", timestamp: Date.now(),
        usage: { input: 13, output: 5, cacheRead: 1, cacheWrite: 0, totalTokens: 19,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      });
    },
  });
  await runtime.setRuntimeApiKey("do-code", "P4_FIXTURE_SERVER_CREDENTIAL");
  const signal = new AbortController().signal;
  const common = {
    mode: "real", exercise: false, question: "说明当前步骤",
    context: { project: "mini-agent", workspace: "practice-a", step: "tools",
      objective: "追踪调用结果", file: "loop.py", version: 1, selection: "", packVersion: "1.0.0" },
  };
  async function prompt(modelId, skillVersion) {
    const cmd = { ...common, modelId, skillVersion };
    const frames = [];
    const emit = async (type, data) => frames.push([type, data]);
    const tools = lessonTools(cmd, signal, emit);
    const model = runtime.getModel("do-code", modelId);
    assert.ok(model);
    const { session } = await createTeachingSession(cmd, root, runtime, model, tools);
    try {
      assert.deepEqual(session.getActiveToolNames(), ["current_lesson"]);
      await runPrompt(session, cmd, ["current_lesson"], signal, emit);
      assert.deepEqual(frames.find(([type]) => type === "usage")?.[1], {
        usage: { input: 13, output: 5, cacheRead: 1, cacheWrite: 0 },
        cost: null,
        usageSource: "pi",
        contextUsage: { tokens: 19, contextWindow: 32768, percent: 0.1 },
      });
      return session.sessionId;
    } finally {
      session.dispose();
    }
  }
  const enabled = await prompt(ids[0], "1.0.0");
  const disabled = await prompt(ids[0]);
  await prompt(ids[1]);
  assert.notEqual(enabled, disabled);
  assert.deepEqual(requests.map((entry) => entry.id), [ids[0], ids[0], ids[1]]);
  assert.match(requests[0].system, /每次只给一条可动手验证的线索/);
  assert.doesNotMatch(requests[1].system, /每次只给一条可动手验证的线索/);
  for (const { system, messages, tools } of requests) {
    assert.deepEqual(tools, ["current_lesson"]);
    const prompt = JSON.stringify({ system, messages });
    assert.ok(!prompt.includes(root.replaceAll("\\", "/")) && !prompt.includes(JSON.stringify(root).slice(1, -1)));
    assert.doesNotMatch(JSON.stringify({ system, messages }), /P4_(UNTRUSTED_SKILL|AMBIENT_CONTEXT|FIXTURE_SERVER_CREDENTIAL)|SKILL\.md/);
  }
});
