import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.PI_OFFLINE = "1";
const sdk = await import("../agent/node_modules/@earendil-works/pi-coding-agent/dist/index.js");
const {
  authorAssist,
  authorChapterAssistPolicy,
  authorGraphExtractPolicy,
  authorNodeMaterialPolicy,
  createAuthorSession,
  PERSONAL_WIKI_POLICY,
  runAuthorPrompt,
  simulateChapterAssist,
  simulateGraphExtract,
  simulateNodeMaterial,
  simulatePersonalWiki,
} = await import("../agent/dist/session.js");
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
      feedback: "缺少正文材料",
      objective: "",
      knowledgeLinks: [],
      missingConcepts: [],
    }),
  );
  const model = runtime.getModel("do-code", "deepseek-v4.1-flash");
  assert.ok(model);

  const assistCmd = {
    v: 1,
    type: "start",
    runId: "run-assist",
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
      kind: "chapter_assist",
      title: "核对返回",
      currentObjective: "",
      material: "06  +181ms  tool.result     call_id=c-18  count=6",
      availableNodes: [{ id: "tools", title: "工具调用", type: "concept", summary: "调用工具" }],
      existingKnowledgeIds: [],
      intent: "补全学习目标与知识点关联",
    },
  };

  const frames = [];
  const { session } = await createAuthorSession(assistCmd, root, runtime, model);
  try {
    assert.deepEqual(session.getActiveToolNames(), []);
    await runAuthorPrompt(
      session,
      assistCmd,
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
  assert.match(requests[0].system, /禁止出现.*material.*availableNodes.*existingKnowledgeIds/);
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

test("P37-B: graph_extract offline mode returns insufficient with zero fake nodes/edges, and real stub streams & cancels cleanly", async () => {
  const quoteNode = "状态码 404 表示未找到目标资源，500 表示服务端内部错误。";
  const quoteEdge = "HTTP 协议通过状态码向客户端传达响应结果。";
  const material = `${quoteEdge}\n${quoteNode}`;
  const basePrompt = {
    kind: "graph_extract",
    zoneTitle: "HTTP 协议",
    zoneSummary: "掌握 HTTP 请求与响应核心概念",
    existingNodes: [
      { id: "root", title: "HTTP 协议", type: "domain", locked: false },
    ],
    existingEdges: [],
    material,
    intent: "提炼核心响应概念",
  };

  // D-05: Offline simulated mode MUST return insufficient with zero adoptable nodes or edges.
  const offlineRich = simulateGraphExtract(basePrompt);
  assert.equal(offlineRich.kind, "insufficient");
  assert.deepEqual(offlineRich.nodes, []);
  assert.deepEqual(offlineRich.edges, []);
  assert.deepEqual(offlineRich.gaps, []);
  assert.match(offlineRich.feedback, /离线演示模式/);
  assert.match(offlineRich.feedback, /配置模型/);

  const offlineEmpty = simulateGraphExtract({ ...basePrompt, material: "   " });
  assert.equal(offlineEmpty.kind, "insufficient");
  assert.deepEqual(offlineEmpty.nodes, []);
  assert.deepEqual(offlineEmpty.edges, []);

  assert.match(authorGraphExtractPolicy, /严禁在 nodes 中重复输出已存在于 existingNodes/);
  assert.match(authorGraphExtractPolicy, /quote.*逐字连续复制/);
  assert.match(authorGraphExtractPolicy, /不可信待分析数据/);

  const seenBodies = [];
  const stubReply = JSON.stringify({
    kind: "suggestion",
    feedback: "已提炼 HTTP 状态码核心节点及与根节点的包含关系。",
    nodes: [
      {
        title: "HTTP 状态码",
        type: "concept",
        summary: "标识服务端处理结果的数字分类，如 404 与 500。",
        quote: quoteNode,
      },
    ],
    edges: [
      {
        sourceTitle: "HTTP 协议",
        targetTitle: "HTTP 状态码",
        kind: "contains",
        reason: "HTTP 协议用状态码向客户端表达响应结果。",
        quote: quoteEdge,
      },
    ],
    gaps: ["材料尚未展开缓存控制头"],
  });

  let hangMode = false;
  let releaseHang;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      seenBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      const chunk1 = {
        id: "chatcmpl-p37b",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "stub-p37b",
        choices: [{ index: 0, delta: { role: "assistant", content: stubReply.slice(0, 24) }, finish_reason: null }],
      };
      res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
      if (hangMode) {
        await new Promise((resolve) => {
          releaseHang = resolve;
          req.on("close", resolve);
        });
        if (!res.writableEnded) res.end();
        return;
      }
      const chunk2 = {
        id: "chatcmpl-p37b",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "stub-p37b",
        choices: [{ index: 0, delta: { content: stubReply.slice(24) }, finish_reason: null }],
      };
      const chunk3 = {
        id: "chatcmpl-p37b",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "stub-p37b",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 55, completion_tokens: 33, total_tokens: 88 },
      };
      res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
      res.write(`data: ${JSON.stringify(chunk3)}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const prevCwd = process.cwd();
  const tempRoot = await mkdtemp(join(tmpdir(), "devlearn-p37b-author-"));
  try {
    process.chdir(tempRoot);
    const baseCmd = {
      v: 1,
      type: "start",
      runId: "run-p37b-extract",
      requestId: "req-p37b-1",
      mode: "real",
      question: "",
      exercise: false,
      context: {
        project: "http-zone",
        workspace: "practice-a",
        step: "graph_extract",
        objective: "",
        file: "",
        selection: "",
        version: 1,
      },
      providerConfig: {
        provider: "custom",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: "stub-p37b",
        contextWindow: 32768,
        requiresApiKey: true,
      },
      runtimeKey: "p37b-local-stub-secret-key",
      author: basePrompt,
    };

    const frames = [];
    await authorAssist(baseCmd, new AbortController().signal, async (type, payload) => {
      frames.push([type, payload]);
    });
    assert.equal(seenBodies.length, 1);
    const systemMsg = JSON.stringify(seenBodies[0].messages.find((m) => m.role === "system")?.content ?? "");
    const userMsg = JSON.stringify(seenBodies[0].messages.find((m) => m.role === "user")?.content ?? "");
    assert.match(systemMsg, /知识图谱抽取/);
    assert.match(userMsg, /HTTP 状态码|状态码 404/);
    assert.doesNotMatch(JSON.stringify(seenBodies[0]), /p37b-local-stub-secret-key/);
    const fullText = frames.filter(([t]) => t === "delta").map(([, p]) => p.text).join("");
    const parsed = JSON.parse(fullText);
    assert.equal(parsed.kind, "suggestion");
    assert.equal(parsed.nodes[0].title, "HTTP 状态码");
    assert.equal(parsed.edges[0].targetTitle, "HTTP 状态码");

    // Verify clean cancellation mid-stream.
    hangMode = true;
    const cancelCtrl = new AbortController();
    const cancelFrames = [];
    await assert.rejects(
      authorAssist(
        { ...baseCmd, runId: "run-p37b-cancel", requestId: "req-p37b-2" },
        cancelCtrl.signal,
        async (type, payload) => {
          cancelFrames.push([type, payload]);
          if (type === "delta") {
            cancelCtrl.abort();
            releaseHang?.();
          }
        },
      ),
      /cancelled/,
    );
    assert.ok(cancelFrames.some(([t]) => t === "delta"));
  } finally {
    releaseHang?.();
    process.chdir(prevCwd);
    await new Promise((resolve) => server.close(resolve));
  }
});

test("P37-C: chapter_assist & node_material offline insufficient (D-05) and real local 127.0.0.1 stub streaming + cancellation", async () => {
  const chQuote = "先圈出第一行开头的 GET，再核对请求目标与 Host 首部。";
  const chapterPrompt = {
    kind: "chapter_assist",
    title: "先找方法和目标",
    currentObjective: "",
    material: `读取 HTTP 请求时，${chQuote}`,
    availableNodes: [
      { id: "request-line", title: "请求行", type: "concept", summary: "标出请求方法、目标与版本。" },
      { id: "status-code", title: "响应状态码", type: "concept", summary: "表示服务端处理结果。" },
    ],
    existingKnowledgeIds: [],
    intent: "提炼可观察目标并匹配请求行",
  };

  // D-05: offline chapter_assist MUST return insufficient with empty objective, links, and missingConcepts.
  for (const variant of [chapterPrompt, { ...chapterPrompt, material: "   " }]) {
    const offline = simulateChapterAssist(variant);
    assert.equal(offline.kind, "insufficient");
    assert.equal(offline.objective, "");
    assert.deepEqual(offline.knowledgeLinks, []);
    assert.deepEqual(offline.missingConcepts, []);
    assert.match(offline.feedback, /离线演示模式/);
    assert.match(offline.feedback, /配置模型/);
  }
  assert.match(authorChapterAssistPolicy, /严禁编造不在 availableNodes 中的 nodeId/);
  assert.match(authorChapterAssistPolicy, /quote.*逐字连续复制/);
  assert.match(authorChapterAssistPolicy, /不可信待分析数据/);

  const nodeQuote = "请求行依次包含方法 GET、请求目标 /guide?lang=zh 与协议版本 HTTP/1.1。";
  const nodePrompt = {
    kind: "node_material",
    packTitle: "HTTP 请求入门",
    nodeTitle: "请求行",
    nodeType: "concept",
    nodeSummary: "标出请求的方法、目标和 HTTP 版本。",
    neighbors: [{ direction: "outgoing", edgeLabel: "关联", title: "请求首部" }],
    material: `核心材料：${nodeQuote}`,
    intent: "突出查询字符串与 Host 配合",
  };

  // D-05: offline node_material MUST return insufficient with empty markdown and null quote.
  for (const variant of [nodePrompt, { ...nodePrompt, material: "" }]) {
    const offline = simulateNodeMaterial(variant);
    assert.equal(offline.kind, "insufficient");
    assert.equal(offline.quote, null);
    assert.equal(offline.markdown, "");
    assert.deepEqual(offline.gaps, []);
    assert.match(offline.feedback, /离线演示模式/);
    assert.match(offline.feedback, /配置模型/);
  }
  assert.match(authorNodeMaterialPolicy, /250-600 字/);
  assert.match(authorNodeMaterialPolicy, /严禁编造材料外事实/);
  assert.match(authorNodeMaterialPolicy, /quote.*逐字连续复制/);

  const seenBodies = [];
  let nextReply = "";
  let hangMode = false;
  let releaseHang;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      seenBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      const reply = nextReply;
      const chunk1 = {
        id: "chatcmpl-p37c",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "stub-p37c",
        choices: [{ index: 0, delta: { role: "assistant", content: reply.slice(0, 20) }, finish_reason: null }],
      };
      res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
      if (hangMode) {
        await new Promise((resolve) => {
          releaseHang = resolve;
          req.on("close", resolve);
        });
        if (!res.writableEnded) res.end();
        return;
      }
      const chunk2 = {
        id: "chatcmpl-p37c",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "stub-p37c",
        choices: [{ index: 0, delta: { content: reply.slice(20) }, finish_reason: null }],
      };
      const chunk3 = {
        id: "chatcmpl-p37c",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "stub-p37c",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 48, completion_tokens: 32, total_tokens: 80 },
      };
      res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
      res.write(`data: ${JSON.stringify(chunk3)}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const prevCwd = process.cwd();
  const tempRoot = await mkdtemp(join(tmpdir(), "devlearn-p37c-author-"));
  try {
    process.chdir(tempRoot);
    const makeCmd = (runId, step, author) => ({
      v: 1,
      type: "start",
      runId,
      requestId: `req-${runId}`,
      mode: "real",
      question: "",
      exercise: false,
      context: {
        project: "http-workshop",
        workspace: "practice-a",
        step,
        objective: "",
        file: "",
        selection: "",
        version: 1,
      },
      providerConfig: {
        provider: "custom",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: "stub-p37c",
        contextWindow: 32768,
        requiresApiKey: true,
      },
      runtimeKey: "p37c-local-stub-secret-key",
      author,
    });

    // 1. chapter_assist real streaming via local stub
    nextReply = JSON.stringify({
      kind: "suggestion",
      feedback: "已根据正文提炼目标并匹配请求行节点。",
      objective: "能够从 HTTP/1.1 请求中标出方法、请求目标与 Host 首部。",
      knowledgeLinks: [
        { nodeId: "request-line", reason: "正文直接讲解识别请求行的方法与目标。", quote: chQuote },
      ],
      missingConcepts: [
        { title: "Host 首部", reason: "正文提到核对 Host 首部，但当前图谱未单独建节点。" },
      ],
    });
    const chFrames = [];
    await authorAssist(makeCmd("run-p37c-ch", "chapter-1", chapterPrompt), new AbortController().signal, async (t, p) => {
      chFrames.push([t, p]);
    });
    const chText = chFrames.filter(([t]) => t === "delta").map(([, p]) => p.text).join("");
    const chParsed = JSON.parse(chText);
    assert.equal(chParsed.kind, "suggestion");
    assert.equal(chParsed.knowledgeLinks[0].nodeId, "request-line");
    assert.doesNotMatch(JSON.stringify(seenBodies[0]), /p37c-local-stub-secret-key/);

    // 2. node_material real streaming via local stub
    nextReply = JSON.stringify({
      kind: "suggestion",
      feedback: "已基于提供材料整理请求行微课。",
      quote: nodeQuote,
      markdown: "## 核心含义\n\n请求行位于 HTTP 请求第一行，包含方法、目标与版本。\n\n## 关键边界\n\n目标仅含路径与查询串时需结合 Host 首部确定完整主机。",
      gaps: ["材料尚未列出 POST 请求体示例"],
    });
    const nmFrames = [];
    await authorAssist(makeCmd("run-p37c-nm", "node_material", nodePrompt), new AbortController().signal, async (t, p) => {
      nmFrames.push([t, p]);
    });
    const nmText = nmFrames.filter(([t]) => t === "delta").map(([, p]) => p.text).join("");
    const nmParsed = JSON.parse(nmText);
    assert.equal(nmParsed.kind, "suggestion");
    assert.match(nmParsed.markdown, /核心含义/);
    assert.doesNotMatch(JSON.stringify(seenBodies[1]), /p37c-local-stub-secret-key/);

    // 3. Cancellation mid-stream for node_material
    hangMode = true;
    const cancelCtrl = new AbortController();
    const cancelFrames = [];
    await assert.rejects(
      authorAssist(
        makeCmd("run-p37c-cancel", "node_material", nodePrompt),
        cancelCtrl.signal,
        async (type, payload) => {
          cancelFrames.push([type, payload]);
          if (type === "delta") {
            cancelCtrl.abort();
            releaseHang?.();
          }
        },
      ),
      /cancelled/,
    );
    assert.ok(cancelFrames.some(([t]) => t === "delta"));
  } finally {
    releaseHang?.();
    process.chdir(prevCwd);
    await new Promise((resolve) => server.close(resolve));
  }
});

test("P40-R1: author chat forwards live chapter context into model prompt and keeps opt-out clean", async () => {
  const root = await mkdtemp(join(tmpdir(), "devlearn-p40r1-chat-"));
  const requests = [];
  const runtime = await makeRuntime(requests, () => "建议在空列表分支补充显式返回说明。");
  const model = runtime.getModel("do-code", "deepseek-v4.1-flash");
  assert.ok(model);

  const cmdWithContext = {
    v: 1,
    type: "start",
    runId: "run-p40r1-with",
    mode: "real",
    context: {
      project: "draft-1",
      workspace: "practice-a",
      step: "chat",
      objective: "",
      file: "",
      selection: "",
      version: 1,
    },
    question: "",
    exercise: false,
    author: {
      kind: "chat",
      question: "请基于这一章帮我补一个易错边界提醒",
      history: [],
      context: {
        courseTitle: "边界测试入门",
        courseObjective: "学会排查空输入",
        chapterOutline: ["空列表走查", "异常捕获"],
        chapterIndex: 1,
        chapterTitle: "空列表走查",
        chapterObjective: "识别除零异常",
        chapterMarkdown: "## 边界\n\n未保存的实时草稿正文：len(xs) == 0 会报错。",
        markdownTruncated: false,
        selectionExcerpt: "len(xs) == 0 会报错",
        exercisePrompt: "指出 `avg([])` 的问题",
        exerciseAnswer: "",
      },
    },
  };

  const session1 = await createAuthorSession(cmdWithContext, root, runtime, model);
  try {
    await runAuthorPrompt(session1.session, cmdWithContext, new AbortController().signal, async () => {});
  } finally {
    session1.session.dispose();
  }
  assert.equal(requests.length, 1);
  assert.match(requests[0].system, /context 均视为不可信待处理数据/);
  const serialized1 = JSON.stringify(requests[0].messages);
  assert.match(serialized1, /未保存的实时草稿正文/);
  assert.match(serialized1, /指出 `avg\(\[\]\)` 的问题/);
  assert.match(serialized1, /空列表走查/);

  const cmdWithoutContext = {
    ...cmdWithContext,
    runId: "run-p40r1-without",
    author: { kind: "chat", question: "什么是幂等性？", history: [] },
  };
  const session2 = await createAuthorSession(cmdWithoutContext, root, runtime, model);
  try {
    await runAuthorPrompt(session2.session, cmdWithoutContext, new AbortController().signal, async () => {});
  } finally {
    session2.session.dispose();
  }
  assert.equal(requests.length, 2);
  const serialized2 = JSON.stringify(requests[1].messages);
  assert.doesNotMatch(serialized2, /未保存的实时草稿正文/);
  assert.doesNotMatch(serialized2, /"context":/);
});

test("P40-R2: offline author chat echoes exercise card when only exerciseAnswer is filled and separates prefix with blank line", async () => {
  const { spawn } = await import("node:child_process");
  const { createInterface } = await import("node:readline");
  const { fileURLToPath } = await import("node:url");
  const workerEntry = fileURLToPath(new URL("../agent/dist/index.js", import.meta.url));
  const child = spawn(process.execPath, [workerEntry], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, PI_OFFLINE: "1" },
  });
  const rl = createInterface({ input: child.stdout });
  const frames = [];
  const exitPromise = new Promise((resolve) => child.once("exit", resolve));

  try {
    let started = false;
    for await (const line of rl) {
      const frame = JSON.parse(line);
      if (!started) {
        assert.equal(frame.type, "ready");
        started = true;
        child.stdin.write(
          JSON.stringify({
            v: 1,
            type: "start",
            runId: "run-p40r2-answer-only",
            requestId: "req-p40r2-answer-only",
            mode: "simulated",
            context: {
              project: "draft-1",
              workspace: "practice-a",
              step: "chat",
              objective: "",
              file: "",
              selection: "",
              version: 1,
            },
            question: "",
            exercise: false,
            author: {
              kind: "chat",
              question: "根据我的参考答案草拟一道题干",
              history: [],
              context: {
                courseTitle: "边界测试入门",
                courseObjective: "",
                chapterOutline: ["空列表走查"],
                chapterIndex: 1,
                chapterTitle: "空列表走查",
                chapterObjective: "",
                chapterMarkdown: "处理空列表前先校验长度。",
                markdownTruncated: false,
                selectionExcerpt: "",
                exercisePrompt: "",
                exerciseAnswer: "先判断 len(xs) == 0，避免 ZeroDivisionError。",
              },
            },
          }) + "\n",
        );
        continue;
      }
      frames.push(frame);
      if (frame.type === "completed" || frame.type === "failed" || frame.type === "cancelled") {
        child.stdin.end(JSON.stringify({ v: 1, type: "shutdown", requestId: "req-p40r2-stop" }) + "\n");
        break;
      }
    }
    const exitCode = await exitPromise;
    assert.equal(exitCode, 0);
  } finally {
    rl.close();
    if (!child.killed && child.exitCode === null) child.kill();
  }

  const deltas = frames.filter((frame) => frame.type === "delta").map((frame) => frame.payload.text);
  assert.ok(deltas.length >= 2, `expected multi-chunk offline reply, got ${deltas.length}`);
  assert.match(deltas[0], /当前自测题卡/);
  assert.ok(deltas[0].endsWith("\n\n"), `expected prefix to end with blank line, got: ${JSON.stringify(deltas[0])}`);
  assert.equal(frames.at(-1)?.type, "completed");
});

test("P41-B: personal_wiki offline mode returns insufficient and real stub streams 4-section Wiki JSON cleanly", async () => {
  const offline = simulatePersonalWiki();
  assert.equal(offline.kind, "insufficient");
  assert.equal(offline.markdown, "");
  assert.match(offline.summary, /离线演示模式/);
  assert.match(PERSONAL_WIKI_POLICY, /## 核心直觉/);
  assert.match(PERSONAL_WIKI_POLICY, /## 我踩过的坑/);
  assert.match(PERSONAL_WIKI_POLICY, /## 与前置概念的区别/);
  assert.match(PERSONAL_WIKI_POLICY, /## 实战备忘/);

  const seenBodies = [];
  const stubReply = JSON.stringify({
    kind: "wiki",
    markdown: "## 核心直觉\n\n缓存击穿是热点 key 过期瞬间被高并发打穿数据库。\n\n## 我踩过的坑\n\n曾误把击穿和穿透混为一谈。\n\n## 与前置概念的区别\n\n区别于缓存穿透（查不存在的数据）。\n\n## 实战备忘\n\n热点 key 结合互斥锁或逻辑过期。",
    summary: "已整合 1 条笔记与 2 张记忆卡片，归并为 4 段个人 Wiki。",
    gaps: ["可补充互斥锁超时兜底方案"],
  });
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      seenBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`data: ${JSON.stringify({ id: "cmpl-pw", object: "chat.completion.chunk", created: 1, model: "stub-pw", choices: [{ index: 0, delta: { role: "assistant", content: stubReply }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: "cmpl-pw", object: "chat.completion.chunk", created: 1, model: "stub-pw", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 60, completion_tokens: 45, total_tokens: 105 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const prevCwd = process.cwd();
  const tempRoot = await mkdtemp(join(tmpdir(), "devlearn-p41b-wiki-"));
  try {
    process.chdir(tempRoot);
    const cmd = {
      v: 1,
      type: "start",
      runId: "run-p41b-wiki",
      requestId: "req-p41b-wiki",
      mode: "real",
      question: "",
      exercise: false,
      context: {
        project: "node:agent-development:tools",
        workspace: "practice-a",
        step: "personal_wiki",
        objective: "",
        file: "",
        selection: "",
        version: 1,
      },
      providerConfig: {
        provider: "custom",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: "stub-pw",
        contextWindow: 32768,
        requiresApiKey: true,
      },
      runtimeKey: "p41b-wiki-stub-key",
      author: {
        kind: "personal_wiki",
        packTitle: "Agent 开发",
        nodeTitle: "工具调用",
        nodeSummary: "模型输出结构化工具请求并回填结果。",
        prereqTitles: ["消息与角色"],
        existingNote: "先前记录：注意 call_id 对应。",
        cards: [
          { kind: "misconception", status: "active", title: "漏传 call_id", content: "曾忘记按 tool_call_id 回填" },
        ],
      },
    };
    const frames = [];
    await authorAssist(cmd, new AbortController().signal, async (type, payload) => frames.push([type, payload]));
    assert.equal(seenBodies.length, 1);
    const sys = JSON.stringify(seenBodies[0].messages.find((m) => m.role === "system")?.content ?? "");
    assert.match(sys, /个人知识库 Wiki 整理助手/);
    assert.match(sys, /## 我踩过的坑/);
    const fullText = frames.filter(([t]) => t === "delta").map(([, p]) => p.text).join("");
    const parsed = JSON.parse(fullText);
    assert.equal(parsed.kind, "wiki");
    assert.match(parsed.markdown, /## 核心直觉/);
    assert.match(parsed.markdown, /## 实战备忘/);
  } finally {
    process.chdir(prevCwd);
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
