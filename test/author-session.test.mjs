import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.PI_OFFLINE = "1";
const sdk = await import("../agent/node_modules/@earendil-works/pi-coding-agent/dist/index.js");
const { authorAssist, authorReviewPolicyFor, createAuthorSession, runAuthorPrompt } = await import("../agent/dist/session.js");
import { createServer } from "node:http";

function offlineStream(message) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: "start", partial: { ...message, content: [] } };
      for (const part of message.content) {
        if (part.type === "text") {
          yield {
            type: "text_delta",
            contentIndex: 0,
            delta: part.text,
            partial: { ...message, content: [{ type: "text", text: part.text }] },
          };
        }
      }
      yield { type: "done", reason: "stop", message };
    },
    async result() {
      return message;
    },
  };
}

function makeRuntime(requests, replyFor) {
  return sdk.ModelRuntime.create({
    credentials: {
      read: async () => undefined,
      list: async () => [],
      modify: async () => assert.fail("writes disabled"),
      delete: async () => assert.fail("delete disabled"),
    },
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  }).then(async (runtime) => {
    runtime.registerProvider("do-code", {
      baseUrl: "http://127.0.0.1:1",
      api: "p8-author-fixture",
      models: ["deepseek-v4.1-flash", "glm-5.3-flashx"].map((id) => ({
        id,
        name: id,
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 32768,
        maxTokens: 2048,
      })),
      streamSimple(model, context) {
        const system = context.messages.filter((m) => m.role === "system");
        requests.push({
          id: model.id,
          system: JSON.stringify(system),
          messages: context.messages,
          tools: system.flatMap((m) => m.toolsAdded ?? []).map((t) => t.name),
        });
        const text = replyFor(model, context);
        return offlineStream({
          role: "assistant",
          content: [{ type: "text", text }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          stopReason: "stop",
          timestamp: Date.now(),
          usage: {
            input: 21,
            output: 9,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 30,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        });
      },
    });
    await runtime.setRuntimeApiKey("do-code", "P8_FIXTURE_AUTHOR_SECRET");
    return runtime;
  });
}

test("author session runs with zero tools, in-memory session, no ambient leakage, and emits session/delta/usage", async () => {
  const root = await mkdtemp(join(tmpdir(), "devlearn-author-session-"));
  const ambient = join(root, ".agents", "skills", "ambient");
  await mkdir(ambient, { recursive: true });
  await writeFile(join(ambient, "SKILL.md"), "---\nname: ambient\ndescription: ambient\n---\nP8_UNTRUSTED_SKILL");
  await writeFile(join(root, "AGENTS.md"), "P8_AMBIENT_CONTEXT");

  const requests = [];
  const runtime = await makeRuntime(requests, () =>
    JSON.stringify({
      kind: "insufficient",
      feedback: "缺少请求行",
      quote: null,
      exercise: null,
    }),
  );
  const model = runtime.getModel("do-code", "deepseek-v4.1-flash");
  assert.ok(model);

  const reviewCmd = {
    v: 1,
    type: "start",
    runId: "run-review",
    requestId: "req-1",
    mode: "real",
    modelId: "deepseek-v4.1-flash",
    question: "",
    exercise: false,
    context: {
      project: "course-1",
      workspace: "practice-a",
      step: "chapter-1",
      objective: "",
      file: "",
      selection: "",
      version: 1,
    },
    author: {
      kind: "draft",
      title: "核对返回",
      objective: "按调用 ID 配对请求和返回",
      material: "06  +181ms  tool.result     call_id=c-18  count=6",
      knowledge: ["工具调用"],
      original: null,
      intent: "检查材料是否充分",
    },
  };

  const frames = [];
  const { session } = await createAuthorSession(reviewCmd, root, runtime, model);
  try {
    assert.deepEqual(session.getActiveToolNames(), []);
    await runAuthorPrompt(
      session,
      reviewCmd,
      new AbortController().signal,
      async (type, payload) => {
        frames.push([type, payload]);
      },
    );
  } finally {
    session.dispose();
  }

  assert.equal(existsSync(join(root, "sessions")), false, "author session must stay in memory without writing disk sessions");
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].tools, []);
  assert.match(requests[0].system, /禁止出现.*material.*objective.*draft.*original.*intent/);
  const serialized = JSON.stringify(requests[0]);
  assert.doesNotMatch(serialized, /P8_(UNTRUSTED_SKILL|AMBIENT_CONTEXT|FIXTURE_AUTHOR_SECRET)/);
  assert.ok(!serialized.includes(root.replaceAll("\\", "/")));
  assert.equal(frames.find(([t]) => t === "session")?.[1]?.model, "deepseek-v4.1-flash");
  assert.ok(frames.some(([t, p]) => t === "delta" && p.text.includes("insufficient")));
  assert.deepEqual(frames.find(([t]) => t === "usage")?.[1], {
    usage: { input: 21, output: 9, cacheRead: 0, cacheWrite: 0 },
    cost: null,
    usageSource: "pi",
  });
});

test("runAuthorPrompt rejects any active tool and handles cancellation cleanly", async () => {
  const baseCmd = {
    v: 1,
    type: "start",
    runId: "run-guard",
    requestId: "req-2",
    mode: "real",
    modelId: "deepseek-v4.1-flash",
    question: "",
    exercise: false,
    context: {
      project: "course-1",
      workspace: "practice-a",
      step: "chat",
      objective: "",
      file: "",
      selection: "",
      version: 1,
    },
    author: {
      kind: "chat",
      question: "什么是 Python？",
      history: [],
    },
  };

  const dirtyToolSession = {
    getActiveToolNames: () => ["read"],
    sessionId: "dirty",
    subscribe: () => () => {},
    prompt: async () => assert.fail("must not prompt when tools exist"),
    waitForIdle: async () => {},
    abort: async () => {},
  };
  await assert.rejects(
    runAuthorPrompt(dirtyToolSession, baseCmd, new AbortController().signal, async () => {}),
    /tool_policy/,
  );

  let listener;
  const controller = new AbortController();
  const emitted = [];
  const cancellableSession = {
    getActiveToolNames: () => [],
    sessionId: "author-mem",
    subscribe(fn) {
      listener = fn;
      return () => {
        listener = undefined;
      };
    },
    abort() {
      return Promise.resolve();
    },
    async prompt() {
      await listener({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "部分回答" },
      });
      controller.abort();
      await listener({
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "aborted",
          usage: { totalTokens: 7, input: 5, output: 2, cacheRead: 0, cacheWrite: 0 },
        },
      });
      await listener({ type: "agent_settled", aborted: true });
    },
    waitForIdle: async () => {},
  };

  await assert.rejects(
    runAuthorPrompt(cancellableSession, baseCmd, controller.signal, async (type, payload) => {
      emitted.push([type, payload]);
    }),
    /cancelled/,
  );
  assert.equal(emitted.filter(([t]) => t === "usage").length, 1);
  assert.deepEqual(emitted.find(([t]) => t === "usage")?.[1], {
    usage: { input: 5, output: 2, cacheRead: 0, cacheWrite: 0 },
    cost: null,
    usageSource: "pi",
  });
});

test("P27-B: python_code draft, add_tests, and fix_code tailor policy and stream via local 127.0.0.1 OpenAI stub", async () => {
  const quote = "空列表输入时必须返回 0。";
  const baseAuthor = {
    exerciseKind: "python_code",
    title: "安全求和",
    objective: "编写 safe_sum 并覆盖空输入边界",
    material: `核心规则：${quote}`,
    knowledge: ["Python"],
    original: {
      kind: "python_code",
      prompt: "实现 safe_sum(nums)",
      starterCode: "def safe_sum(nums):\n    raise NotImplementedError\n",
      testCode: "def test_basic():\n    assert safe_sum([1, 2]) == 3\n",
      answer: "def safe_sum(nums):\n    return sum(nums)\n",
      rationale: "求和",
    },
    intent: "补齐空列表边界测试",
  };

  const draftPolicy = authorReviewPolicyFor({ ...baseAuthor, kind: "draft", original: null });
  const addPolicy = authorReviewPolicyFor({ ...baseAuthor, kind: "add_tests" });
  const fixPolicy = authorReviewPolicyFor({ ...baseAuthor, kind: "fix_code", testError: "test_empty: AssertionError" });
  assert.match(draftPolicy, /python_code/);
  assert.match(draftPolicy, /严禁 import solution 或 import pytest/);
  assert.match(addPolicy, /保留 original 的 prompt、starterCode、answer、rationale/);
  assert.match(fixPolicy, /结合 testError 中的真实试跑报错/);

  const seenBodies = [];
  const stubReply = JSON.stringify({
    kind: "suggestion",
    feedback: "已根据报错修复并补充空列表测试。",
    quote,
    exercise: {
      kind: "python_code",
      prompt: "实现 safe_sum(nums)，空列表返回 0。",
      starterCode: "def safe_sum(nums):\n    raise NotImplementedError\n",
      testCode: "def test_basic():\n    assert safe_sum([1, 2]) == 3\n\ndef test_empty():\n    assert safe_sum([]) == 0\n",
      answer: "def safe_sum(nums):\n    return sum(nums) if nums else 0\n",
      rationale: "空列表直接返回 0。",
      transferPrompt: "如果输入是生成器 (x for x in [1, 2])，你的实现还能正常工作吗？",
      transferPoints: "sum(generator) 可工作但消耗迭代器，bool(generator) 恒为 True。",
    },
  });

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      seenBodies.push(JSON.parse(raw));
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      const chunk1 = {
        id: "chatcmpl-p27b",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "stub-p27b",
        choices: [{ index: 0, delta: { role: "assistant", content: stubReply }, finish_reason: null }],
      };
      const chunk2 = {
        id: "chatcmpl-p27b",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "stub-p27b",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 40, completion_tokens: 25, total_tokens: 65 },
      };
      res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
      res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const prevCwd = process.cwd();
  const tempRoot = await mkdtemp(join(tmpdir(), "devlearn-p27b-author-"));
  try {
    process.chdir(tempRoot);
    const frames = [];
    const cmd = {
      v: 1,
      type: "start",
      runId: "run-p27b-fix",
      requestId: "req-p27b",
      mode: "real",
      question: "",
      exercise: false,
      context: {
        project: "course-p27b",
        workspace: "practice-a",
        step: "ch-1",
        objective: "",
        file: "",
        selection: "",
        version: 2,
      },
      providerConfig: {
        provider: "custom",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: "stub-p27b",
        contextWindow: 32768,
        requiresApiKey: true,
      },
      runtimeKey: "p27b-local-stub-token",
      author: {
        ...baseAuthor,
        kind: "fix_code",
        testError: "参考实现未通过：test_empty 断言失败",
      },
    };
    await authorAssist(cmd, new AbortController().signal, async (type, payload) => {
      frames.push([type, payload]);
    });
    assert.equal(seenBodies.length, 1);
    const systemMsg = JSON.stringify(seenBodies[0].messages.find((m) => m.role === "system")?.content ?? "");
    const userMsg = JSON.stringify(seenBodies[0].messages.find((m) => m.role === "user")?.content ?? "");
    assert.match(systemMsg, /fix_code/);
    assert.match(userMsg, /参考实现未通过：test_empty 断言失败/);
    const fullText = frames.filter(([t]) => t === "delta").map(([, p]) => p.text).join("");
    const parsed = JSON.parse(fullText);
    assert.equal(parsed.exercise.kind, "python_code");
    assert.ok(parsed.exercise.transferPrompt.includes("生成器"));
  } finally {
    process.chdir(prevCwd);
    await new Promise((resolve) => server.close(resolve));
  }
});
