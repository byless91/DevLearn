import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.PI_OFFLINE = "1";
const sdk = await import("../agent/node_modules/@earendil-works/pi-coding-agent/dist/index.js");
const { createTeachingSession, EXPRESSION_STYLE_POLICIES, runPrompt } = await import("../agent/dist/session.js");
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
  async function prompt(modelId, skillVersion, fields = {}) {
    const cmd = { ...common, modelId, skillVersion, ...fields };
    const frames = [];
    const emit = async (type, data) => frames.push([type, data]);
    const tools = lessonTools(cmd, signal, emit);
    const model = runtime.getModel("do-code", modelId);
    assert.ok(model);
    const { session } = await createTeachingSession(cmd, root, runtime, model, tools);
    try {
      assert.deepEqual(session.getActiveToolNames(), []);
      await runPrompt(session, cmd, [], signal, emit);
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
  const enabled = await prompt(ids[0], "1.1.0");
  const disabled = await prompt(ids[0]);
  await prompt(ids[1]);
  assert.notEqual(enabled, disabled);
  assert.deepEqual(requests.map((entry) => entry.id), [ids[0], ids[0], ids[1]]);
  assert.match(requests[0].system, /每次只给一条可动手验证的线索/);
  assert.match(requests[0].system, /排错/);
  assert.match(requests[0].system, /读代码/);
  assert.match(requests[0].system, /概念关系/);
  assert.match(requests[0].system, /迁移题追问/);
  assert.doesNotMatch(requests[1].system, /每次只给一条可动手验证的线索|迁移题追问/);
  await assert.rejects(prompt(ids[0], "1.0.0"), /skill_unavailable/);
  const failure = "本步测试未通过（通过 0/2）；失败用例「使用实际传入的内容」；期望：另一个回复；实际：另一个问题";
  await prompt(ids[0], undefined, { testSummary: failure, context: {...common.context, step:"messages"},
    question:"请帮我排查用例「使用实际传入的内容」" });
  assert.ok(requests.at(-1).system.includes(failure));
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /保持角色与顺序|你好/);
  await prompt(ids[0], undefined, { question:"本轮没有附带测试结果。请告诉我排查还需要哪些信息。" });
  const removed = requests.at(-1);
  // Pi retains earlier user questions. New attachments and the new question must be clean.
  assert.doesNotMatch(JSON.stringify(removed), /另一个问题|<recent_test_summary>|<current_code_context/);
  assert.doesNotMatch(JSON.stringify(removed.messages.at(-1)), /使用实际传入/);
  for (const action of ["diagnose","locate","example","suggest"]) {
    await prompt(ids[0], undefined, {coachAction: action, teachingStyle:"guided", testSummary:"失败用例「等待已登记的异步工具」"});
    assert.doesNotMatch(requests.at(-1).system, /每次只给一条可动手验证的线索|return await tool/);
    assert.match(requests.at(-1).system, /只给当前一级/);
  }
  assert.equal(requests.length, 9);
  assert.match(requests.at(-3).system, /execute_tool/);
  assert.match(requests.at(-2).system, /read_meter/);
  await prompt(ids[0], undefined, {coachAction:"transfer", teachingStyle:"direct"});
  assert.match(requests.at(-1).system, /只提出.*预测题/);
  assert.doesNotMatch(requests.at(-1).system, /unknown_tool:convert/);
  await prompt(ids[0], "1.1.0", {
    coachAction: "transfer_answer",
    teachingStyle: "guided",
    question: "我觉得 convert 和 to_int 都会进工具然后报错",
  });
  assert.match(requests.at(-1).system, /分别调用未登记的 convert 和已登记的 to_int/);
  assert.match(requests.at(-1).system, /内部核对要点（禁止直接全文照搬给答错的学习者）/);
  assert.match(requests.at(-1).system, /绝不直接报出正确答案/);
  assert.match(requests.at(-1).system, /迁移题追问/);
  await prompt(ids[0], undefined, {coachAction:"explain", teachingStyle:"direct"});
  assert.match(requests.at(-1).system, /unknown_tool:convert/);
  assert.equal(requests.length, 12);
  for (const { system, messages, tools } of requests) {
    assert.deepEqual(tools, []);
    const prompt = JSON.stringify({ system, messages });
    assert.ok(!prompt.includes(root.replaceAll("\\", "/")) && !prompt.includes(JSON.stringify(root).slice(1, -1)));
    assert.doesNotMatch(JSON.stringify({ system, messages }), /P4_(UNTRUSTED_SKILL|AMBIENT_CONTEXT|FIXTURE_SERVER_CREDENTIAL)|SKILL\.md/);
  }
  const output = process.env.DEVLEARN_BROWSER_RESULT_DIR;
  if (output) {
    await mkdir(output, {recursive:true});
    const inputs = requests.slice(3).map(({ id, system, messages }) => ({
      model: id, system: JSON.parse(system), user: messages.findLast(m => m.role === "user").content,
    }));
    await writeFile(join(output, "pi-inputs.json"), JSON.stringify(inputs, null, 2));
  }
});

test("P24-A3 lessonTools removes current_lesson, keeps exercise_feedback for non-disk exercises, and fails closed on unauthorized tools", async () => {
  const signal = new AbortController().signal;
  const emit = async () => {};
  const base = {
    v: 1,
    type: "start",
    runId: "r-tools",
    requestId: "req-tools",
    mode: "real",
    exercise: false,
    question: "说明当前步骤",
    context: {
      project: "mini-agent",
      workspace: "practice-a",
      step: "tools",
      objective: "追踪调用结果",
      file: "loop.py",
      version: 1,
      selection: "",
    },
  };

  assert.deepEqual(lessonTools(base, signal, emit).map((t) => t.name), []);
  assert.deepEqual(
    lessonTools({ ...base, exercise: true, context: { ...base.context, disk: { revision: "r1", tutorMode: "guided", dirty: false } } }, signal, emit).map((t) => t.name),
    [],
  );
  assert.deepEqual(
    lessonTools({ ...base, exercise: true, context: { ...base.context, relation: { id: "e1", graphVersion: "1", source: { id: "a", title: "A" }, target: { id: "b", title: "B" }, kind: "uses", label: "使用", reason: "r", citations: [] } } }, signal, emit).map((t) => t.name),
    [],
  );
  assert.deepEqual(
    lessonTools({ ...base, exercise: true, graphContext: { packId: "agent-development", packTitle: "Agent 开发", packSummary: "", neighbors: [] } }, signal, emit).map((t) => t.name),
    [],
  );
  assert.deepEqual(
    lessonTools({ ...base, exercise: true }, signal, emit).map((t) => t.name),
    ["exercise_feedback"],
  );

  // Legacy current_lesson or any unauthorized tool must fail closed with tool_policy.
  const fakeSession = (activeTools) => ({
    sessionId: "s-policy",
    getActiveToolNames: () => activeTools,
    subscribe: () => () => {},
    prompt: async () => {},
    waitForIdle: async () => {},
  });
  await assert.rejects(
    runPrompt(fakeSession(["current_lesson"]), base, [], signal, emit),
    /tool_policy/,
  );
  await assert.rejects(
    runPrompt(
      fakeSession(["current_lesson"]),
      { ...base, context: { ...base.context, disk: { revision: "r1", tutorMode: "guided", dirty: false } } },
      ["current_lesson"],
      signal,
      emit,
    ),
    /tool_policy/,
  );
});

test("P34-B switching expressionStyle applies immediately on next turn in the same Pi session without changing sessionId", async () => {
  const root = await mkdtemp(join(tmpdir(), "devlearn-p34b-expr-"));
  const seenSystems = [];
  const runtime = await sdk.ModelRuntime.create({
    credentials: {
      read: async () => undefined,
      list: async () => [],
      modify: async () => assert.fail("writes disabled"),
      delete: async () => assert.fail("delete disabled"),
    },
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  runtime.registerProvider("do-code", {
    baseUrl: "http://127.0.0.1:1",
    api: "p34b-fixture",
    models: [{
      id: ids[0],
      name: ids[0],
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32768,
      maxTokens: 2048,
    }],
    streamSimple(model, context) {
      const sys = context.messages
        .filter((m) => m.role === "system")
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
      seenSystems.push(sys);
      return offlineStream({
        role: "assistant",
        content: [{ type: "text", text: "好的，先看核心区别。" }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        stopReason: "stop",
        timestamp: Date.now(),
        usage: {
          input: 40,
          output: 12,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 52,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      });
    },
  });
  await runtime.setRuntimeApiKey("do-code", "P34B_FIXTURE_KEY");
  const model = runtime.getModel("do-code", ids[0]);
  const signal = new AbortController().signal;

  async function runTurn(overrides) {
    const cmd = {
      v: 1,
      type: "start",
      runId: "r-" + Math.random().toString(16).slice(2, 8),
      requestId: "req-" + Math.random().toString(16).slice(2, 8),
      mode: "real",
      exercise: false,
      modelId: ids[0],
      sessionScope: "course:mini-agent:1.0.0:practice-a",
      sessionEpoch: 0,
      question: "模型为什么不记得上一句？",
      lessonContext: {
        stepId: "messages",
        title: "消息与单次调用",
        markdown: "## 消息列表\n\n每轮请求都必须携带历史消息，模型本身不保存状态。",
        truncated: false,
      },
      context: {
        project: "mini-agent",
        workspace: "practice-a",
        step: "messages",
        objective: "理解无状态消息传递",
        file: "loop.py",
        version: 1,
        selection: "",
        packVersion: "1.0.0",
      },
      ...overrides,
    };
    const { session } = await createTeachingSession(cmd, root, runtime, model, []);
    try {
      await runPrompt(session, cmd, [], signal, async () => {});
      return session.sessionId;
    } finally {
      session.dispose();
    }
  }

  const sid1 = await runTurn({ teachingStyle: "guided", skillVersion: "1.1.0", expressionStyle: "plain" });
  const sid2 = await runTurn({ teachingStyle: "guided", skillVersion: "1.1.0", expressionStyle: "concise" });
  const sid3 = await runTurn({ teachingStyle: "direct", skillVersion: undefined, expressionStyle: "deep" });

  assert.equal(sid1, sid2, "Changing expressionStyle must reuse the same Pi session");
  assert.notEqual(sid2, sid3, "Switching skillEnabled/direct still uses its own skill-keyed session");
  assert.equal(seenSystems.length, 3);
  assert.ok(seenSystems[0].indexOf("</lesson_markdown_context>") < seenSystems[0].indexOf(EXPRESSION_STYLE_POLICIES.plain));
  assert.ok(seenSystems[1].indexOf("</lesson_markdown_context>") < seenSystems[1].indexOf(EXPRESSION_STYLE_POLICIES.concise));
  assert.ok(seenSystems[2].indexOf("</lesson_markdown_context>") < seenSystems[2].indexOf(EXPRESSION_STYLE_POLICIES.deep));
  assert.ok(seenSystems[2].includes("本轮为直接讲解"));
});
