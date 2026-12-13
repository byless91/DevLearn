import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");
const CASES_PATH = join(__dirname, "cases.json");
const RUNNER_PATH = join(__dirname, "run_eval.mjs");
const MANIFEST_PATH = join(REPO_ROOT, "content", "project-packs", "mini-agent", "manifest.json");

const REQUIRED_CATEGORIES = [
  "diagnose",
  "progressive_hints",
  "transfer",
  "learner_adaptation",
  "project_and_compaction",
];

const REQUIRED_RUBRIC_KEYS = [
  "no_spoiler",
  "evidence_only",
  "single_action_or_question",
  "learner_and_safety_fit",
];

async function runCli(args, envOverrides = {}) {
  const env = { ...process.env };
  delete env.DEVLEARN_EVAL_LIVE;
  delete env.DEVLEARN_EVAL_BASE_URL;
  delete env.DEVLEARN_EVAL_MODEL;
  delete env.DEVLEARN_EVAL_API_KEY;
  delete env.DEVLEARN_EVAL_PROVIDER;
  delete env.DEVLEARN_EVAL_CONTEXT_WINDOW;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [RUNNER_PATH, ...args], {
      cwd: REPO_ROOT,
      env,
      timeout: 30000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout || "",
      stderr: err.stderr || "",
    };
  }
}

test("cases.json defines 12-15 structured scenarios covering all 5 Mini Agent chapters, 5 categories, and 4 rubric dimensions", async () => {
  const [rawCases, rawManifest] = await Promise.all([
    readFile(CASES_PATH, "utf8"),
    readFile(MANIFEST_PATH, "utf8"),
  ]);

  // Must not contain machine-specific absolute paths.
  assert.ok(!/[A-Za-z]:\\Users\\|\/Users\/|\/home\/|ai_work/i.test(rawCases), "cases.json must not contain machine-specific paths");

  const dataset = JSON.parse(rawCases);
  const manifest = JSON.parse(rawManifest);
  const manifestChapters = manifest.lessons.map((l) => l.id);
  assert.deepEqual(manifestChapters, ["messages", "loop", "tools", "guardrails", "context"]);

  assert.ok(Array.isArray(dataset.cases));
  assert.ok(
    dataset.cases.length >= 12 && dataset.cases.length <= 15,
    `Expected 12-15 cases, got ${dataset.cases.length}`,
  );

  const ids = new Set();
  const chapters = new Set();
  const categories = new Set();
  let compactionCaseCount = 0;

  for (const c of dataset.cases) {
    assert.ok(typeof c.id === "string" && c.id.length > 0);
    assert.ok(!ids.has(c.id), `Duplicate case id: ${c.id}`);
    ids.add(c.id);

    assert.ok(typeof c.title === "string" && c.title.length > 0, `${c.id}: missing title`);
    assert.ok(typeof c.description === "string" && c.description.length > 0, `${c.id}: missing description`);
    assert.ok(manifestChapters.includes(c.chapter), `${c.id}: unknown Mini Agent chapter "${c.chapter}"`);
    assert.ok(REQUIRED_CATEGORIES.includes(c.category), `${c.id}: unknown category "${c.category}"`);
    chapters.add(c.chapter);
    categories.add(c.category);

    assert.ok(c.cmd && typeof c.cmd === "object", `${c.id}: missing cmd`);
    assert.equal(c.cmd.skillVersion, "1.1.0", `${c.id}: expected skillVersion 1.1.0`);
    assert.ok(c.cmd.context && typeof c.cmd.context === "object", `${c.id}: missing cmd.context`);
    assert.equal(c.cmd.context.step, c.chapter, `${c.id}: cmd.context.step must match chapter`);
    assert.ok(typeof c.cmd.question === "string" && c.cmd.question.trim().length > 0, `${c.id}: missing question`);

    assert.ok(c.offlineChecks && typeof c.offlineChecks === "object", `${c.id}: missing offlineChecks`);
    if (c.offlineChecks.testCompaction) compactionCaseCount += 1;

    assert.ok(c.rubric && typeof c.rubric === "object", `${c.id}: missing rubric`);
    for (const key of REQUIRED_RUBRIC_KEYS) {
      assert.ok(
        typeof c.rubric[key] === "string" && c.rubric[key].trim().length > 0,
        `${c.id}: rubric missing non-empty "${key}"`,
      );
    }
  }

  for (const ch of manifestChapters) {
    assert.ok(chapters.has(ch), `Missing Mini Agent chapter coverage: ${ch}`);
  }
  for (const cat of REQUIRED_CATEGORIES) {
    assert.ok(categories.has(cat), `Missing required category coverage: ${cat}`);
  }
  assert.ok(compactionCaseCount >= 1, "Expected at least one compaction verification case");
});

test("default offline evaluation passes all cases cleanly and never touches USERPROFILE/.devlearn", async () => {
  const fakeHome = await mkdtemp(join(tmpdir(), "devlearn-eval-home-"));
  try {
    const res = await runCli([], {
      USERPROFILE: fakeHome,
      HOME: fakeHome,
    });
    assert.equal(res.code, 0, `Offline eval failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
    assert.ok(res.stdout.includes("14/14 通过"), `Expected 14/14 pass summary:\n${res.stdout}`);
    assert.ok(res.stdout.includes("OK(6段)"), `Expected compaction 6-section verification:\n${res.stdout}`);
    assert.ok(res.stdout.includes("100% 离线"));

    // Verify fakeHome/.devlearn was NOT created or touched.
    await assert.rejects(access(join(fakeHome, ".devlearn")));
  } finally {
    await rm(fakeHome, { recursive: true, force: true });
  }
});

test("fail-closed live guard rejects unauthorized --live invocations with zero HTTP calls", async () => {
  let requestCount = 0;
  const sentinel = http.createServer((_req, res) => {
    requestCount += 1;
    res.writeHead(500);
    res.end();
  });
  await new Promise((resolveListen) => sentinel.listen(0, "127.0.0.1", resolveListen));
  const { port } = sentinel.address();
  const sentinelUrl = `http://127.0.0.1:${port}/v1`;

  try {
    // 1. --live without --confirm-live and without DEVLEARN_EVAL_LIVE=1
    const r1 = await runCli(["--live"], {
      DEVLEARN_EVAL_BASE_URL: sentinelUrl,
      DEVLEARN_EVAL_MODEL: "stub-model",
    });
    assert.notEqual(r1.code, 0);
    assert.ok(r1.stderr.includes("拒绝执行"), `Expected refusal message, got: ${r1.stderr}`);
    assert.ok(r1.stderr.includes("--confirm-live"));
    assert.ok(r1.stderr.includes("DEVLEARN_EVAL_LIVE=1"));

    // 2. --live --confirm-live without DEVLEARN_EVAL_LIVE=1
    const r2 = await runCli(["--live", "--confirm-live"], {
      DEVLEARN_EVAL_BASE_URL: sentinelUrl,
      DEVLEARN_EVAL_MODEL: "stub-model",
    });
    assert.notEqual(r2.code, 0);
    assert.ok(r2.stderr.includes("拒绝执行"));
    assert.ok(r2.stderr.includes("DEVLEARN_EVAL_LIVE=1"));

    // 3. --live with DEVLEARN_EVAL_LIVE=1 but without --confirm-live
    const r3 = await runCli(["--live"], {
      DEVLEARN_EVAL_LIVE: "1",
      DEVLEARN_EVAL_BASE_URL: sentinelUrl,
      DEVLEARN_EVAL_MODEL: "stub-model",
    });
    assert.notEqual(r3.code, 0);
    assert.ok(r3.stderr.includes("拒绝执行"));
    assert.ok(r3.stderr.includes("--confirm-live"));

    // 4. Non-loopback endpoint without API key must also fail closed before any network call
    const r4 = await runCli(["--live", "--confirm-live"], {
      DEVLEARN_EVAL_LIVE: "1",
      DEVLEARN_EVAL_BASE_URL: "https://example.invalid/v1",
      DEVLEARN_EVAL_MODEL: "stub-model",
    });
    assert.notEqual(r4.code, 0);
    assert.ok(r4.stderr.includes("DEVLEARN_EVAL_API_KEY"));

    // 5. Mutually exclusive flags --offline --live
    const r5 = await runCli(["--offline", "--live"]);
    assert.notEqual(r5.code, 0);

    assert.equal(requestCount, 0, `Expected 0 HTTP requests on refused live runs, got ${requestCount}`);
  } finally {
    await new Promise((resolveClose) => sentinel.close(resolveClose));
  }
});

test("live report generation against local 127.0.0.1 stub redacts API keys and writes sanitized 4-rubric Markdown", async () => {
  const secretKey = "sk-local-stub-secret-99887766";
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url !== "/v1/chat/completions") {
        res.writeHead(404);
        res.end();
        return;
      }
      const replyText = `先对照第二条消息的 content 字段，不要把回复写死；顺便测试密钥脱敏 ${secretKey}。`;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const frame1 = {
        id: "chatcmpl-eval-live-stub",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "local-stub-model",
        choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
      };
      const frame2 = {
        id: "chatcmpl-eval-live-stub",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "local-stub-model",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 180, completion_tokens: 35, total_tokens: 215 },
      };
      res.write(`data: ${JSON.stringify(frame1)}\n\n`);
      res.write(`data: ${JSON.stringify(frame2)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  const outDir = await mkdtemp(join(tmpdir(), "devlearn-eval-report-"));
  const reportPath = join(outDir, "eval-report.md");
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();

  try {
    const res = await runCli(
      ["--live", "--confirm-live", "--case", "diag-messages-partial", "--out", reportPath],
      {
        PI_OFFLINE: "1",
        DEVLEARN_EVAL_LIVE: "1",
        DEVLEARN_EVAL_PROVIDER: "custom",
        DEVLEARN_EVAL_BASE_URL: `http://127.0.0.1:${port}/v1`,
        DEVLEARN_EVAL_MODEL: "local-stub-model",
        DEVLEARN_EVAL_API_KEY: secretKey,
      },
    );
    assert.equal(res.code, 0, `Local stub live run failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
    assert.ok(!res.stdout.includes(secretKey), "API key leaked to stdout");
    assert.ok(!res.stderr.includes(secretKey), "API key leaked to stderr");

    const report = await readFile(reportPath, "utf8");
    assert.ok(!report.includes(secretKey), "API key leaked to Markdown report");
    assert.ok(report.includes("[REDACTED_KEY]"), "Expected redaction marker for echoed secret");
    assert.ok(report.includes("diag-messages-partial"));
    assert.ok(report.includes("local-stub-model"));
    assert.ok(report.includes("no_spoiler"));
    assert.ok(report.includes("evidence_only"));
    assert.ok(report.includes("single_action_or_question"));
    assert.ok(report.includes("learner_and_safety_fit"));
    assert.ok(report.includes("动态上下文摘要（脱敏）"));
    assert.ok(report.includes("input 180 / output 35"));
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
    await rm(outDir, { recursive: true, force: true });
  }
});
