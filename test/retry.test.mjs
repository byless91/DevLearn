import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { teach } from "../agent/dist/session.js";
import { classifyProviderError, DEFAULT_RETRY_SETTINGS } from "../agent/dist/session-runtime.js";

async function withRetryStub(handler, fn) {
  let requests = 0;
  const server = createServer((req, res) => {
    requests += 1;
    const attemptNo = requests;
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => handler(req, res, attemptNo, Buffer.concat(chunks).toString("utf8")));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const prevCwd = process.cwd();
  const prevOffline = process.env.PI_OFFLINE;
  const root = await mkdtemp(join(tmpdir(), "devlearn-p42-retry-"));
  try {
    process.env.PI_OFFLINE = "1";
    process.chdir(root);
    const makeCmd = (runId, question = "解释一下循环退出条件") => ({
      v: 1,
      type: "start",
      runId,
      requestId: `req-${runId}`,
      mode: "real",
      exercise: false,
      sessionScope: `course:mini-agent:1.0.0:${runId}`,
      sessionEpoch: 0,
      modelId: "stub-retry-model",
      providerConfig: {
        provider: "custom",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: "stub-retry-model",
        contextWindow: 32768,
        requiresApiKey: false,
      },
      context: {
        project: "mini-agent",
        packVersion: "1.0.0",
        workspace: "practice-a",
        step: "loop",
        objective: "理解循环退出",
        file: "loop.py",
        selection: "",
        version: 1,
      },
      question,
    });
    await fn({ makeCmd, getRequests: () => requests });
  } finally {
    if (prevOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = prevOffline;
    process.chdir(prevCwd);
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

function sendSseReply(res, text) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.write(
    `data: ${JSON.stringify({
      id: "cmpl-retry-ok",
      object: "chat.completion.chunk",
      created: 1,
      model: "stub-retry-model",
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({
      id: "cmpl-retry-ok",
      object: "chat.completion.chunk",
      created: 1,
      model: "stub-retry-model",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
    })}\n\n`,
  );
  res.end("data: [DONE]\n\n");
}

test("P42-B: DEFAULT_RETRY_SETTINGS locks single-layer retry budget and classifies error codes", () => {
  assert.equal(DEFAULT_RETRY_SETTINGS.enabled, true);
  assert.equal(DEFAULT_RETRY_SETTINGS.maxRetries, 2);
  assert.equal(DEFAULT_RETRY_SETTINGS.baseDelayMs, 800);
  assert.equal(DEFAULT_RETRY_SETTINGS.maxAgentDelayMs, 4000);
  assert.equal(DEFAULT_RETRY_SETTINGS.provider.maxRetries, 0);

  assert.equal(classifyProviderError("401 Unauthorized: invalid api key dummy-token"), "provider_auth");
  assert.equal(classifyProviderError("403 Forbidden"), "provider_auth");
  assert.equal(classifyProviderError("404 The model `ghost-x` does not exist"), "provider_model");
  assert.equal(classifyProviderError("model_not_found: unknown model"), "provider_model");
  assert.equal(classifyProviderError("429 Too Many Requests / rate limit exceeded"), "rate_limit");
  assert.equal(classifyProviderError("terminated: other side closed"), "provider_network");
  assert.equal(classifyProviderError("socket hang up ECONNRESET"), "provider_network");
  assert.equal(classifyProviderError("503 Service Unavailable"), undefined);
});

test("P42-B Scenario 1: 429 then 200 succeeds in exactly 2 HTTP requests with sanitized retry frames", async () => {
  await withRetryStub((_req, res, attempt) => {
    if (attempt === 1) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "429 rate limit exceeded secret-token-raw" } }));
      return;
    }
    sendSseReply(res, "重试后成功返回完整讲解。");
  }, async ({ makeCmd, getRequests }) => {
    const frames = [];
    await teach(makeCmd("s1-429-200"), new AbortController().signal, async (type, payload) => {
      frames.push({ type, payload });
    });
    assert.equal(getRequests(), 2);
    const retries = frames.filter((f) => f.type === "retry").map((f) => f.payload);
    assert.equal(retries.length, 2);
    assert.equal(retries[0].stage, "start");
    assert.equal(retries[0].attempt, 1);
    assert.equal(retries[0].maxAttempts, 2);
    assert.equal(retries[0].reason, "rate_limit");
    assert.ok(!JSON.stringify(retries).includes("secret-token-raw"));
    assert.equal(retries[1].stage, "end");
    assert.equal(retries[1].attempt, 1);
    assert.equal(retries[1].success, true);
    const text = frames.filter((f) => f.type === "delta").map((f) => f.payload.text).join("");
    assert.equal(text, "重试后成功返回完整讲解。");
  });
});

test("P42-B Scenario 2: consecutive 503 exhausts budget in exactly 3 HTTP requests (no double provider retry)", async () => {
  await withRetryStub((_req, res) => {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "503 Service temporarily unavailable" } }));
  }, async ({ makeCmd, getRequests }) => {
    const frames = [];
    await assert.rejects(
      teach(makeCmd("s2-503-exhaust"), new AbortController().signal, async (type, payload) => {
        frames.push({ type, payload });
      }),
      /provider_error/,
    );
    assert.equal(getRequests(), 3);
    const starts = frames.filter((f) => f.type === "retry" && f.payload.stage === "start");
    const ends = frames.filter((f) => f.type === "retry" && f.payload.stage === "end");
    assert.equal(starts.length, 2);
    assert.equal(starts[0].payload.attempt, 1);
    assert.equal(starts[1].payload.attempt, 2);
    assert.equal(ends.length, 1);
    assert.equal(ends[0].payload.success, false);
  });
});

test("P42-B Scenario 3: 401 provider_auth fails fast in 1 HTTP request with 0 retries", async () => {
  await withRetryStub((_req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "401 Unauthorized: invalid API key" } }));
  }, async ({ makeCmd, getRequests }) => {
    const frames = [];
    await assert.rejects(
      teach(makeCmd("s3-401"), new AbortController().signal, async (type, payload) => {
        frames.push({ type, payload });
      }),
      /provider_auth/,
    );
    assert.equal(getRequests(), 1);
    assert.equal(frames.filter((f) => f.type === "retry").length, 0);
  });
});

test("P42-B Scenario 4: 404 provider_model fails fast in 1 HTTP request with 0 retries", async () => {
  await withRetryStub((_req, res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "404 model_not_found: stub-retry-model does not exist" } }));
  }, async ({ makeCmd, getRequests }) => {
    const frames = [];
    await assert.rejects(
      teach(makeCmd("s4-404"), new AbortController().signal, async (type, payload) => {
        frames.push({ type, payload });
      }),
      /provider_model/,
    );
    assert.equal(getRequests(), 1);
    assert.equal(frames.filter((f) => f.type === "retry").length, 0);
  });
});

test("P42-B Scenario 5: mid-stream drop after text_delta triggers 0 auto-retries and preserves partial output cleanly", async () => {
  await withRetryStub((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(
      `data: ${JSON.stringify({
        id: "cmpl-drop",
        object: "chat.completion.chunk",
        created: 1,
        model: "stub-retry-model",
        choices: [{ index: 0, delta: { role: "assistant", content: "已输出残片" }, finish_reason: null }],
      })}\n\n`,
    );
    setTimeout(() => {
      res.destroy(new Error("simulated stream drop"));
    }, 30);
  }, async ({ makeCmd, getRequests }) => {
    const frames = [];
    await assert.rejects(
      teach(makeCmd("s5-drop"), new AbortController().signal, async (type, payload) => {
        frames.push({ type, payload });
      }),
      /provider_network|provider_error/,
    );
    assert.equal(getRequests(), 1);
    assert.equal(frames.filter((f) => f.type === "retry").length, 0);
    const text = frames.filter((f) => f.type === "delta").map((f) => f.payload.text).join("");
    assert.equal(text, "已输出残片");
  });
});

test("P42-B Scenario 6: abort during 429 retry backoff cancels immediately without sending a 2nd request", async () => {
  await withRetryStub((_req, res) => {
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "429 Too Many Requests" } }));
  }, async ({ makeCmd, getRequests }) => {
    const controller = new AbortController();
    const frames = [];
    let abortedAt = 0;
    await assert.rejects(
      teach(makeCmd("s6-abort-backoff"), controller.signal, async (type, payload) => {
        frames.push({ type, payload });
        if (type === "retry" && payload.stage === "start" && !controller.signal.aborted) {
          abortedAt = performance.now();
          controller.abort();
        }
      }),
      /cancelled/,
    );
    const settleMs = abortedAt > 0 ? performance.now() - abortedAt : 0;
    assert.equal(getRequests(), 1);
    assert.ok(abortedAt > 0, "expected retry(start) before abort");
    assert.ok(settleMs < 600, `expected immediate cancellation during backoff, took ${settleMs}ms`);
  });
});
