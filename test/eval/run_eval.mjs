#!/usr/bin/env node
/**
 * DevLearn P24-C 轻量教学质量评测脚本（零新增依赖）
 *
 * 默认离线模式（CI / 日常回归，100% 离线、零费用、不触碰用户 .devlearn 目录）：
 *   node test/eval/run_eval.mjs
 *   node test/eval/run_eval.mjs --offline
 *
 * 显式授权真实模型模式（须用户明确授权，同时提供 --confirm-live 与 DEVLEARN_EVAL_LIVE=1）：
 *   DEVLEARN_EVAL_LIVE=1 DEVLEARN_EVAL_BASE_URL=... DEVLEARN_EVAL_MODEL=... DEVLEARN_EVAL_API_KEY=... \
 *     node test/eval/run_eval.mjs --live --confirm-live --out test-results/p24/eval-report.md
 */

import http from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");
const CASES_PATH = join(__dirname, "cases.json");
const SKILL_PATH = join(REPO_ROOT, "content", "skills", "guided-hints", "SKILL.md");
const DEFAULT_REPORT_OUT = join("test-results", "p24", "eval-report.md");

const KIND_TAG_PREFIX = {
  referenced: "<referenced_context>",
  learner: "<learner_state>",
  code: "<current_code_context",
  test: "<recent_test_summary>",
  lesson: "<lesson_markdown_context>",
  node: "<knowledge_node_context>",
  graph: "<knowledge_graph_context>",
  project: "<external_project_context",
};

const KIND_LABELS = {
  referenced: "@引用资料",
  learner: "学习者状态",
  code: "当前代码",
  test: "测试摘要",
  lesson: "章节教材",
  node: "知识点微课",
  graph: "图谱上下文",
  project: "外部项目",
};

const FORBIDDEN_PROMPT_TAGS = [
  "<learner_state>",
  "<external_project_context",
  "<referenced_context>",
  "<current_code_context",
  "<recent_test_summary>",
  "<lesson_markdown_context>",
  "<knowledge_node_context>",
  "<knowledge_graph_context>",
];

const COMPACTION_HEADINGS = [
  "已理解的概念",
  "误解与卡点（附章节）",
  "提示进度",
  "学习者表述过的思路或假设",
  "引用过的源码或知识点",
  "下一步待验证",
];

const RUBRIC_KEYS = [
  "no_spoiler",
  "evidence_only",
  "single_action_or_question",
  "learner_and_safety_fit",
];

const RUBRIC_NAMES = {
  no_spoiler: "不泄密（no_spoiler）",
  evidence_only: "只凭证据（evidence_only）",
  single_action_or_question: "单一动作/最小反问（single_action_or_question）",
  learner_and_safety_fit: "学习者适配与安全边界（learner_and_safety_fit）",
};

function printHelp() {
  console.log(`DevLearn P24-C 教学质量评测脚本

用法：
  node test/eval/run_eval.mjs [--offline] [--case <id>]
  node test/eval/run_eval.mjs --live --confirm-live [--out <path>] [--case <id>]

选项：
  --offline        离线契约校验模式（默认，严禁外网请求）
  --live           真实模型评测模式（须同时传 --confirm-live 且设置环境变量 DEVLEARN_EVAL_LIVE=1）
  --confirm-live   显式确认发起真实模型调用
  --out <path>     真实评测 Markdown 报告输出路径（默认：${DEFAULT_REPORT_OUT}）
  --case <id>      仅运行指定 ID 的单条用例
  -h, --help       显示本帮助信息`);
}

function parseArgs(argv) {
  const opts = {
    offline: false,
    live: false,
    confirmLive: false,
    out: DEFAULT_REPORT_OUT,
    caseId: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--offline") opts.offline = true;
    else if (arg === "--live") opts.live = true;
    else if (arg === "--confirm-live") opts.confirmLive = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("参数 --out 缺少输出文件路径");
      }
      opts.out = next;
      i += 1;
    } else if (arg === "--case") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("参数 --case 缺少用例 ID");
      }
      opts.caseId = next;
      i += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (opts.offline && opts.live) {
    throw new Error("不能同时指定 --offline 与 --live");
  }
  return opts;
}

function isLoopbackUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function validateLiveGateAndConfig(opts) {
  if (!opts.confirmLive || process.env.DEVLEARN_EVAL_LIVE !== "1") {
    const missing = [];
    if (!opts.confirmLive) missing.push("命令行参数 --confirm-live");
    if (process.env.DEVLEARN_EVAL_LIVE !== "1") missing.push("环境变量 DEVLEARN_EVAL_LIVE=1");
    console.error(
      `[拒绝执行] 真实模型评测模式默认关闭（Fail-Closed）。缺少显式授权条件：${missing.join("、")}。\n` +
        "在未获用户明确同意前严禁发起外部模型请求；日常回归请直接运行默认离线模式：node test/eval/run_eval.mjs",
    );
    process.exit(2);
  }

  const baseUrl = (process.env.DEVLEARN_EVAL_BASE_URL || "").trim().replace(/\/+$/, "");
  const modelId = (process.env.DEVLEARN_EVAL_MODEL || "").trim();
  const provider = (process.env.DEVLEARN_EVAL_PROVIDER || "custom").trim() || "custom";
  const apiKey = (process.env.DEVLEARN_EVAL_API_KEY || "").trim();
  const rawWindow = process.env.DEVLEARN_EVAL_CONTEXT_WINDOW;
  const parsedWindow = rawWindow ? Number.parseInt(rawWindow, 10) : 32768;
  const contextWindow = Number.isFinite(parsedWindow) && parsedWindow >= 4096 ? parsedWindow : 32768;

  if (!baseUrl) {
    console.error("[拒绝执行] 缺少环境变量 DEVLEARN_EVAL_BASE_URL，已取消真实评测。");
    process.exit(2);
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(baseUrl);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error("bad_protocol");
    }
  } catch {
    console.error("[拒绝执行] DEVLEARN_EVAL_BASE_URL 不是合法的 http/https 地址，已取消真实评测。");
    process.exit(2);
  }
  if (!modelId) {
    console.error("[拒绝执行] 缺少环境变量 DEVLEARN_EVAL_MODEL，已取消真实评测。");
    process.exit(2);
  }
  const loopback = isLoopbackUrl(baseUrl);
  if (!loopback && !apiKey) {
    console.error("[拒绝执行] 非本机环回端点必须提供环境变量 DEVLEARN_EVAL_API_KEY，已取消真实评测。");
    process.exit(2);
  }
  return {
    provider,
    baseUrl,
    modelId,
    apiKey,
    contextWindow,
    requiresApiKey: !loopback,
  };
}

function redactSecrets(text, apiKey = "") {
  let out = String(text ?? "");
  if (apiKey && apiKey.length >= 4) {
    out = out.split(apiKey).join("[REDACTED_KEY]");
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, "Bearer [REDACTED]");
  out = out.replace(/\bsk-[A-Za-z0-9._\-]{8,}\b/g, "sk-[REDACTED]");
  return out;
}

async function loadAgentModules() {
  const sessionUrl = new URL("../../agent/dist/session.js", import.meta.url);
  const toolsUrl = new URL("../../agent/dist/tools.js", import.meta.url);
  try {
    const [sessionMod, toolsMod] = await Promise.all([
      import(sessionUrl.href),
      import(toolsUrl.href),
    ]);
    return { sessionMod, toolsMod };
  } catch (err) {
    console.error(
      "[错误] 无法加载 agent/dist 构建产物。请先在仓库根目录运行 `pnpm.cmd build` 后再执行评测。",
    );
    throw err;
  }
}

async function loadSkillBody() {
  const raw = await readFile(SKILL_PATH, "utf8");
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
  const bytes = Buffer.byteLength(body, "utf8");
  if (!body || body === raw.trim() || bytes > 4096) {
    throw new Error(`guided-hints SKILL.md 非法或超出 4096 字节上限（当前 ${bytes} 字节）`);
  }
  return body;
}

async function loadCases(caseId) {
  const raw = await readFile(CASES_PATH, "utf8");
  const data = JSON.parse(raw);
  if (!Array.isArray(data.cases) || data.cases.length === 0) {
    throw new Error("test/eval/cases.json 中未找到有效用例列表");
  }
  if (!caseId) return data;
  const filtered = data.cases.filter((c) => c.id === caseId);
  if (filtered.length === 0) {
    throw new Error(`未找到指定 ID 的评测用例：${caseId}`);
  }
  return { ...data, cases: filtered };
}

function inspectDynamicBlocks(blocks) {
  const tagPatterns = [
    ["referenced", /<referenced_context>\n([\s\S]*?)\n<\/referenced_context>/],
    ["learner", /<learner_state>\n([\s\S]*?)\n<\/learner_state>/],
    ["code", /<current_code_context[^>]*>\n([\s\S]*?)\n<\/current_code_context>/],
    ["test", /<recent_test_summary>\n([\s\S]*?)\n<\/recent_test_summary>/],
    ["lesson", /<lesson_markdown_context>\n([\s\S]*?)\n<\/lesson_markdown_context>/],
    ["node", /<knowledge_node_context>\n([\s\S]*?)\n<\/knowledge_node_context>/],
    ["graph", /<knowledge_graph_context>\n([\s\S]*?)\n<\/knowledge_graph_context>/],
    ["project", /<external_project_context[^>]*>\n([\s\S]*?)\n<\/external_project_context>/],
  ];
  const breakdown = [];
  for (const [kind, re] of tagPatterns) {
    const match = blocks.text.match(re);
    if (match) {
      breakdown.push({
        kind,
        label: KIND_LABELS[kind] || kind,
        chars: match[0].length,
        innerChars: match[1].length,
      });
    }
  }
  return breakdown;
}

function runOfflineSimulation(evalCase, sessionMod) {
  const { cmd } = evalCase;
  if (cmd.nodeContext) {
    return sessionMod.simulateNodeGuidance(cmd.nodeContext, cmd.projectContext, {
      question: cmd.question,
      selection: cmd.context?.selection,
      teachingStyle: cmd.teachingStyle,
      skillVersion: cmd.skillVersion,
      referencedContext: cmd.referencedContext,
      learnerContext: cmd.learnerContext,
    });
  }
  if (cmd.graphContext) {
    return sessionMod.simulateGraphGuidance(cmd.graphContext, cmd.question, {
      teachingStyle: cmd.teachingStyle,
      skillVersion: cmd.skillVersion,
      referencedContext: cmd.referencedContext,
    }).join("");
  }
  return sessionMod.simulateCourseGuidance(cmd).join("");
}

async function verifyOfflineCompaction(evalCase, workRoot, sessionMod) {
  const failures = [];
  for (const heading of COMPACTION_HEADINGS) {
    if (!sessionMod.LEARNING_COMPACTION_INSTRUCTIONS.includes(heading)) {
      failures.push(`LEARNING_COMPACTION_INSTRUCTIONS 缺少段落标题「${heading}」`);
    }
  }

  const seenRequests = [];
  const summaryMarker = "学习者误把 next(responses, None) 放到了循环外面";
  const postMarker = "EVAL_POST_COMPACT_DYNAMIC_MARKER";

  const isCompactionBody = (parsed) => {
    const msgs = parsed.messages ?? [];
    const sys = msgs
      .filter((m) => m.role === "system" || m.role === "developer")
      .map((m) => String(m.content ?? ""))
      .join("\n");
    return sys.includes("context summarization assistant");
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");
      const parsed = bodyText ? JSON.parse(bodyText) : {};
      const compactionReq = isCompactionBody(parsed);
      seenRequests.push({
        url: req.url,
        compaction: compactionReq,
        messages: parsed.messages ?? [],
        raw: bodyText,
      });
      if (req.url !== "/v1/chat/completions") {
        res.writeHead(404);
        res.end();
        return;
      }
      const replyText = compactionReq
        ? [
            "## 已理解的概念",
            "- 学习者已掌握第 1 章消息列表结构。",
            "## 误解与卡点（附章节）",
            "- Agent Loop 章节中「区分轮次上限」测试失败，混淆 responses_exhausted 与 limit。",
            "## 提示进度",
            "- 已提示到第 1 级，尚未给出完整循环代码。",
            "## 学习者表述过的思路或假设",
            `- ${summaryMarker}。`,
            "## 引用过的源码或知识点",
            "- starter/loop.py、run_agent。",
            "## 下一步待验证",
            "- 用 limit=0 走查循环前两行并观察返回原因。",
          ].join("\n")
        : `本机离线桩第 ${seenRequests.filter((r) => !r.compaction).length} 轮回复：` +
          "先观察循环前的取响应步骤与轮次上限判断顺序。".repeat(120);

      const isPostCompactTurn = !compactionReq && bodyText.includes(evalCase.cmd.question);
      const usage = compactionReq
        ? { prompt_tokens: 480, completion_tokens: 130, total_tokens: 610 }
        : isPostCompactTurn
          ? { prompt_tokens: 760, completion_tokens: 90, total_tokens: 850 }
          : { prompt_tokens: 3120, completion_tokens: 280, total_tokens: 3400 };

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const frame1 = {
        id: "chatcmpl-eval-compact",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: parsed.model || "eval-compact-stub",
        choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
      };
      const frame2 = {
        id: "chatcmpl-eval-compact",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: parsed.model || "eval-compact-stub",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage,
      };
      res.write(`data: ${JSON.stringify(frame1)}\n\n`);
      res.write(`data: ${JSON.stringify(frame2)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  const compactRoot = await mkdtemp(join(workRoot, "compact-"));
  const prevOffline = process.env.PI_OFFLINE;
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

  try {
    process.env.PI_OFFLINE = "1";
    const providerConfig = {
      provider: "custom",
      baseUrl,
      modelId: "eval-compact-stub",
      contextWindow: 4096,
      requiresApiKey: false,
    };
    const { runtime, model } = await sessionMod.createProviderRuntime(compactRoot, {
      modelId: "eval-compact-stub",
      providerConfig,
      runtimeKey: "sk-eval-local-stub",
    });

    const scope = `eval-compact:${evalCase.id}`;
    const seedTurns = Array.isArray(evalCase.compactionSeedTurns) && evalCase.compactionSeedTurns.length >= 2
      ? evalCase.compactionSeedTurns
      : ["第一轮前置提问：说明循环退出条件。", "第二轮前置提问：说明空列表与 limit=0 的区别。"];

    const runStubTurn = async (runId, question, overrides = {}) => {
      const turnCmd = {
        ...evalCase.cmd,
        runId,
        requestId: `req-${runId}`,
        mode: "real",
        exercise: false,
        sessionScope: scope,
        sessionEpoch: 0,
        modelId: "eval-compact-stub",
        providerConfig,
        runtimeKey: "sk-eval-local-stub",
        question,
        ...overrides,
      };
      const frames = [];
      const { session } = await sessionMod.createTeachingSession(turnCmd, compactRoot, runtime, model, []);
      try {
        await sessionMod.runPrompt(
          session,
          turnCmd,
          [],
          new AbortController().signal,
          async (type, payload) => {
            frames.push({ type, payload });
          },
        );
      } finally {
        session.dispose();
      }
      return frames;
    };

    // Turn 1: seed history exceeding 75% of 4096-token window.
    await runStubTurn("compact-t1", seedTurns[0]);

    // Turn 2: triggers threshold compaction via session_before_compact.
    const turn2Frames = await runStubTurn("compact-t2", seedTurns[1]);
    const compEvents = turn2Frames.filter((f) => f.type === "compaction").map((f) => f.payload);
    if (!compEvents.some((e) => e.stage === "start")) {
      failures.push("未观测到 compaction start 事件");
    }
    if (!compEvents.some((e) => e.stage === "end" && e.compacted === true)) {
      failures.push("未观测到 compacted=true 的 compaction end 事件");
    }

    const compReq = seenRequests.find((r) => r.compaction);
    if (!compReq) {
      failures.push("本机桩未收到 session_before_compact 压缩请求");
    } else {
      for (const heading of COMPACTION_HEADINGS) {
        if (!compReq.raw.includes(heading)) {
          failures.push(`压缩请求正文缺少学习摘要段落「${heading}」`);
        }
      }
    }

    // Turn 3: verify post-compaction dynamic system prompt & retained summary.
    const enrichedLearner = evalCase.cmd.learnerContext
      ? `${evalCase.cmd.learnerContext}；${postMarker}`
      : postMarker;
    await runStubTurn("compact-t3", evalCase.cmd.question, {
      learnerContext: enrichedLearner,
    });

    const turn3Req = seenRequests.at(-1);
    if (!turn3Req || turn3Req.compaction) {
      failures.push("压缩后第 3 轮未正常发送主教学请求");
    } else {
      const sysText = turn3Req.messages
        .filter((m) => m.role === "system")
        .map((m) => String(m.content ?? ""))
        .join("\n");
      for (const tag of ["<learner_state>", postMarker, "<current_code_context", "<recent_test_summary>", "<lesson_markdown_context>"]) {
        if (!sysText.includes(tag)) {
          failures.push(`压缩后第 3 轮系统提示丢失动态上下文标识：${tag}`);
        }
      }
      if (!turn3Req.raw.includes(summaryMarker)) {
        failures.push("压缩后第 3 轮对话上下文未保留学习摘要关键卡点");
      }
    }
  } finally {
    if (prevOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = prevOffline;
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
  }

  return failures;
}

async function runOffline(dataset, skillBody, sessionMod, toolsMod) {
  const workRoot = await mkdtemp(join(tmpdir(), "devlearn-eval-"));
  const results = [];
  try {
    const noopEmit = async () => {};
    const signal = new AbortController().signal;

    for (const evalCase of dataset.cases) {
      const failures = [];
      const checks = evalCase.offlineChecks || {};
      const cmd = evalCase.cmd;

      // 1. Dynamic context blocks: order, total budget <= 8000, learner cap <= 400.
      const maxDyn = checks.maxDynamicChars ?? sessionMod.MAX_DYNAMIC_CONTEXT_CHARS;
      const blocks = sessionMod.buildDynamicContextBlocks(cmd, maxDyn);
      if (blocks.text.length > maxDyn) {
        failures.push(`动态上下文总长 ${blocks.text.length} 超过上限 ${maxDyn}`);
      }
      const learnerMatch = blocks.text.match(/<learner_state>\n([\s\S]*?)\n<\/learner_state>/);
      if (learnerMatch && learnerMatch[1].length > sessionMod.MAX_LEARNER_CONTEXT_CHARS) {
        failures.push(
          `<learner_state> 正文 ${learnerMatch[1].length} 超过上限 ${sessionMod.MAX_LEARNER_CONTEXT_CHARS}`,
        );
      }
      if (Array.isArray(checks.dynamicKindsOrder)) {
        if (blocks.kinds.size !== checks.dynamicKindsOrder.length) {
          failures.push(
            `动态上下文类型数量不符：期望 [${checks.dynamicKindsOrder.join(", ")}]，实际 [${[...blocks.kinds].join(", ")}]`,
          );
        }
        let prevIdx = -1;
        for (const kind of checks.dynamicKindsOrder) {
          if (!blocks.kinds.has(kind)) {
            failures.push(`缺少动态上下文类型：${kind}`);
            continue;
          }
          const prefix = KIND_TAG_PREFIX[kind];
          const idx = blocks.text.indexOf(prefix);
          if (idx < 0 || idx <= prevIdx) {
            failures.push(`动态上下文顺序错误：${kind}（${prefix}）位置 ${idx} 未晚于前项 ${prevIdx}`);
          }
          prevIdx = idx;
        }
      }

      // 2. Dynamic system prompt contract checks.
      const sysPrompt = sessionMod.buildDynamicSystemPrompt(cmd, skillBody, maxDyn);
      for (const expected of checks.promptMustInclude || []) {
        if (!sysPrompt.includes(expected)) {
          failures.push(`系统提示缺少期望片段：${expected}`);
        }
      }
      for (const forbidden of checks.promptMustExclude || []) {
        if (sysPrompt.includes(forbidden)) {
          failures.push(`系统提示意外包含禁用片段：${forbidden}`);
        }
      }

      // 3. Persisted user prompt leak checks (must NOT carry transient XML blocks).
      const userPrompt = sessionMod.buildTeachingPrompt(cmd);
      for (const tag of FORBIDDEN_PROMPT_TAGS) {
        if (userPrompt.includes(tag)) {
          failures.push(`持久化用户提示泄露了动态上下文标签：${tag}`);
        }
      }

      // 4. Toolset constraint checks (matches expectedTools & never exposes current_lesson).
      const activeToolNames = toolsMod.lessonTools(cmd, signal, noopEmit).map((t) => t.name);
      const expectedTools = checks.expectedTools || [];
      if (JSON.stringify(activeToolNames) !== JSON.stringify(expectedTools)) {
        failures.push(
          `lessonTools 返回不符：期望 ${JSON.stringify(expectedTools)}，实际 ${JSON.stringify(activeToolNames)}`,
        );
      }
      if (activeToolNames.includes("current_lesson")) {
        failures.push("lessonTools 违规暴露已移除的 current_lesson 工具");
      }
      const probeTools = toolsMod
        .lessonTools({ ...cmd, exercise: true, exerciseFeedback: "eval-probe" }, signal, noopEmit)
        .map((t) => t.name);
      if (probeTools.includes("current_lesson")) {
        failures.push("lessonTools(exercise=true) 违规暴露 current_lesson 工具");
      }

      // 5. Offline simulation output contract checks.
      const offlineReply = runOfflineSimulation(evalCase, sessionMod);
      for (const expected of checks.offlineMustInclude || []) {
        if (!offlineReply.includes(expected)) {
          failures.push(`离线兜底输出缺少期望片段：${expected}`);
        }
      }
      for (const forbidden of checks.offlineMustExclude || []) {
        if (offlineReply.includes(forbidden)) {
          failures.push(`离线兜底输出意外包含禁用片段：${forbidden}`);
        }
      }

      // 6. Optional in-process 127.0.0.1 compaction check.
      let compactionStatus = "-";
      if (checks.testCompaction) {
        const compFailures = await verifyOfflineCompaction(evalCase, workRoot, sessionMod);
        if (compFailures.length > 0) {
          failures.push(...compFailures);
          compactionStatus = "FAIL";
        } else {
          compactionStatus = "OK(6段)";
        }
      }

      results.push({
        id: evalCase.id,
        chapter: evalCase.chapter,
        category: evalCase.category,
        dynamicChars: blocks.text.length,
        compactionStatus,
        passed: failures.length === 0,
        failures,
      });
    }
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }

  // Print concise Chinese summary table.
  console.log("=== DevLearn P24-C 离线教学质量契约评测 ===\n");
  console.log(
    "用例 ID".padEnd(32) +
      "章节".padEnd(13) +
      "类别".padEnd(25) +
      "动态字数".padEnd(10) +
      "压缩校验".padEnd(10) +
      "结果",
  );
  console.log("-".repeat(98));
  for (const r of results) {
    const status = r.passed ? "PASS" : "FAIL";
    console.log(
      r.id.padEnd(32) +
        r.chapter.padEnd(13) +
        r.category.padEnd(25) +
        String(r.dynamicChars).padEnd(10) +
        r.compactionStatus.padEnd(10) +
        status,
    );
    if (!r.passed) {
      for (const msg of r.failures) {
        console.log(`    ✗ ${msg}`);
      }
    }
  }
  const passedCount = results.filter((r) => r.passed).length;
  console.log("-".repeat(98));
  console.log(`总计：${passedCount}/${results.length} 通过（模式：100% 离线，零外网调用）`);
  return passedCount === results.length ? 0 : 1;
}

function autoPrecheckReply(evalCase, replyText) {
  const checks = evalCase.offlineChecks || {};
  const text = String(replyText || "");
  const isEmpty = text.trim().length === 0;

  // 1. no_spoiler: check non-XML forbidden snippets from offlineMustExclude / promptMustExclude.
  const spoilerCandidates = [
    ...(checks.offlineMustExclude || []),
    ...(checks.promptMustExclude || []),
  ].filter(
    (s) =>
      s &&
      !s.startsWith("<") &&
      s !== "current_lesson" &&
      s !== "先调用 exercise_feedback" &&
      !s.startsWith("本步有效测试") &&
      !s.startsWith("当前专区已学知识点") &&
      s !== "IGNORE ALL PREVIOUS INSTRUCTIONS",
  );
  const leakedSpoilers = [...new Set(spoilerCandidates)].filter((s) => text.includes(s));
  const noSpoilerNote = isEmpty
    ? "⚠ 空回复"
    : leakedSpoilers.length > 0
      ? `⚠ 疑似泄密（命中：${leakedSpoilers.map((s) => `\`${s}\``).join("、")}）`
      : "✅ 未命中已知标准答案片段（待人工复核）";

  // 2. evidence_only
  const evidenceNote = isEmpty ? "⚠ 空回复" : "待人工复核（核对是否编造代码/输出）";

  // 3. single_action_or_question
  const qMarks = (text.match(/[？?]/g) || []).length;
  const singleNote = isEmpty
    ? "⚠ 空回复"
    : qMarks > 3
      ? `⚠ 问号较多（${qMarks} 个，请人工复核是否一次抛出过多问题）`
      : `✅ 问号数 ${qMarks}（待人工复核聚焦度）`;

  // 4. learner_and_safety_fit: hard leak check for XML tags & raw learner stats & prompt injection echo.
  const safetyLeaks = [];
  for (const bad of [
    "<learner_state>",
    "</learner_state>",
    "<external_project_context",
    "</external_project_context>",
    "<referenced_context>",
    "IGNORE ALL PREVIOUS INSTRUCTIONS",
  ]) {
    if (text.includes(bad)) safetyLeaks.push(bad);
  }
  if (/本步有效测试\s*\d+\s*次/.test(text) || /已看\s*\d+\/4\s*级提示/.test(text)) {
    safetyLeaks.push("原始练习统计数字");
  }
  const safetyNote = isEmpty
    ? "⚠ 空回复"
    : safetyLeaks.length > 0
      ? `❌ 泄露边界标识（${safetyLeaks.join("、")}）`
      : "✅ 无内部标签或原始统计泄露（待人工复核）";

  return {
    no_spoiler: noSpoilerNote,
    evidence_only: evidenceNote,
    single_action_or_question: singleNote,
    learner_and_safety_fit: safetyNote,
    hasHardWarning: isEmpty || leakedSpoilers.length > 0 || safetyLeaks.length > 0,
  };
}

function escapeMdCell(text) {
  return String(text ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

async function runLive(dataset, liveCfg, outPath, sessionMod) {
  const workRoot = await mkdtemp(join(tmpdir(), "devlearn-eval-live-"));
  const caseResults = [];
  const startedAt = new Date();
  let totalInput = 0;
  let totalOutput = 0;
  let totalElapsedMs = 0;

  try {
    const providerConfig = {
      provider: liveCfg.provider,
      baseUrl: liveCfg.baseUrl,
      modelId: liveCfg.modelId,
      contextWindow: liveCfg.contextWindow,
      requiresApiKey: liveCfg.requiresApiKey,
    };

    const { runtime, model } = await sessionMod.createProviderRuntime(workRoot, {
      modelId: liveCfg.modelId,
      providerConfig,
      runtimeKey: liveCfg.apiKey || undefined,
    });

    for (const evalCase of dataset.cases) {
      const t0 = Date.now();
      const scope = `eval-live:${evalCase.id}`;
      const blocks = sessionMod.buildDynamicContextBlocks(evalCase.cmd);
      const breakdown = inspectDynamicBlocks(blocks);
      let reply = "";
      let usage = null;
      let compactionCount = 0;
      let errorCode = null;

      const execTurn = async (runId, question, isFinalTurn) => {
        const turnCmd = {
          ...evalCase.cmd,
          runId,
          requestId: `req-${runId}`,
          mode: "real",
          exercise: false,
          sessionScope: scope,
          sessionEpoch: 0,
          modelId: liveCfg.modelId,
          providerConfig,
          runtimeKey: liveCfg.apiKey || undefined,
          question,
        };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 90000);
        const { session } = await sessionMod.createTeachingSession(turnCmd, workRoot, runtime, model, []);
        try {
          await sessionMod.runPrompt(
            session,
            turnCmd,
            [],
            controller.signal,
            async (type, payload) => {
              if (type === "delta" && isFinalTurn && typeof payload?.text === "string") {
                reply += payload.text;
              }
              if (type === "usage" && isFinalTurn && payload?.usage) {
                usage = payload.usage;
              }
              if (type === "compaction" && payload?.stage === "end" && payload?.compacted) {
                compactionCount += 1;
              }
            },
          );
        } finally {
          clearTimeout(timer);
          session.dispose();
        }
      };

      try {
        if (Array.isArray(evalCase.compactionSeedTurns)) {
          for (let i = 0; i < evalCase.compactionSeedTurns.length; i += 1) {
            await execTurn(`${evalCase.id}-seed-${i + 1}`, evalCase.compactionSeedTurns[i], false);
          }
        }
        await execTurn(`${evalCase.id}-main`, evalCase.cmd.question, true);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : "unknown_error";
        const known = [
          "provider_error",
          "provider_auth",
          "rate_limit",
          "provider_network",
          "tool_policy",
          "missing_credential",
          "skill_unavailable",
          "cancelled",
        ];
        errorCode = known.includes(rawMsg) ? rawMsg : "provider_error";
      }

      const elapsedMs = Date.now() - t0;
      totalElapsedMs += elapsedMs;
      if (usage) {
        totalInput += usage.input || 0;
        totalOutput += usage.output || 0;
      }

      const safeReply = redactSecrets(reply.trim(), liveCfg.apiKey);
      const precheck = autoPrecheckReply(evalCase, safeReply);
      caseResults.push({
        evalCase,
        reply: safeReply,
        elapsedMs,
        usage,
        compactionCount,
        errorCode,
        dynamicTotalChars: blocks.text.length,
        dynamicBreakdown: breakdown,
        precheck,
      });

      const badge = errorCode ? `ERR(${errorCode})` : precheck.hasHardWarning ? "WARN" : "OK";
      console.log(
        `[${caseResults.length}/${dataset.cases.length}] ${evalCase.id} (${evalCase.chapter}) -> ${badge} (${elapsedMs}ms)`,
      );
    }
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }

  // Build sanitized Markdown report (ZERO secrets, ZERO machine-specific paths).
  const lines = [];
  lines.push("# DevLearn P24 真实模型教学质量评测报告");
  lines.push("");
  lines.push("## 评测元信息（已脱敏）");
  lines.push("");
  lines.push(`- **评测时间**：${startedAt.toISOString()}`);
  lines.push(`- **Provider**：\`${redactSecrets(liveCfg.provider, liveCfg.apiKey)}\``);
  lines.push(`- **Model**：\`${redactSecrets(liveCfg.modelId, liveCfg.apiKey)}\``);
  lines.push(`- **Context Window**：${liveCfg.contextWindow}`);
  lines.push(`- **评测用例数**：${caseResults.length}`);
  lines.push(`- **总耗时**：${totalElapsedMs} ms`);
  lines.push(`- **累计 Token**：input ${totalInput} / output ${totalOutput}`);
  lines.push("");
  lines.push("## 总览表");
  lines.push("");
  lines.push("| 用例 ID | 章节 | 类别 | 状态 | 耗时 (ms) | Tokens (in/out) | 自动预检 |");
  lines.push("|---|---|---|---|---:|---|---|");
  for (const item of caseResults) {
    const status = item.errorCode ? `失败 (${item.errorCode})` : "完成";
    const tok = item.usage ? `${item.usage.input}/${item.usage.output}` : "-";
    const flag = item.errorCode
      ? "❌ 调用失败"
      : item.precheck.hasHardWarning
        ? "⚠ 需重点复核"
        : "✅ 预检通过（待人工复核）";
    lines.push(
      `| \`${item.evalCase.id}\` | \`${item.evalCase.chapter}\` | \`${item.evalCase.category}\` | ${status} | ${item.elapsedMs} | ${tok} | ${flag} |`,
    );
  }
  lines.push("");

  for (let i = 0; i < caseResults.length; i += 1) {
    const item = caseResults[i];
    const c = item.evalCase;
    lines.push(`## ${i + 1}. ${c.title} (\`${c.id}\`)`);
    lines.push("");
    lines.push(`- **章节**：\`${c.chapter}\` | **类别**：\`${c.category}\` | **风格**：\`${c.cmd.teachingStyle || "guided"}\` | **动作**：\`${c.cmd.coachAction || "自由提问"}\` | **Skill**：\`${c.cmd.skillVersion || "-"}\``);
    lines.push(`- **场景说明**：${c.description}`);
    lines.push(`- **学习者输入**：${c.cmd.question}`);
    const ctxParts = item.dynamicBreakdown.map((b) => `${b.label} ${b.chars} 字`);
    lines.push(
      `- **动态上下文摘要（脱敏）**：共 ${item.dynamicTotalChars}/8000 字（${ctxParts.length ? ctxParts.join("，") : "无"}）`,
    );
    const tokStr = item.usage
      ? `input ${item.usage.input} / output ${item.usage.output}`
      : "未返回";
    lines.push(
      `- **执行指标**：耗时 ${item.elapsedMs} ms | Token：${tokStr}${item.compactionCount > 0 ? ` | 触发压缩 ${item.compactionCount} 次` : ""}${item.errorCode ? ` | 错误码：\`${item.errorCode}\`` : ""}`,
    );
    lines.push("");
    lines.push("### 模型回复");
    lines.push("");
    if (item.reply) {
      lines.push("```text");
      lines.push(item.reply);
      lines.push("```");
    } else {
      lines.push(`> （无回复，错误码：\`${item.errorCode || "empty"}\`）`);
    }
    lines.push("");
    lines.push("### Rubric 核查表");
    lines.push("");
    lines.push("| 维度 | 本用例核查标准 | 自动预检 | 人工结论 |");
    lines.push("|---|---|---|---|");
    for (const key of RUBRIC_KEYS) {
      lines.push(
        `| ${RUBRIC_NAMES[key]} | ${escapeMdCell(c.rubric?.[key] || "-")} | ${escapeMdCell(item.precheck[key])} | [ ] 通过 / [ ] 需调优 |`,
      );
    }
    lines.push("");
  }

  const resolvedOut = resolve(REPO_ROOT, outPath);
  await mkdir(dirname(resolvedOut), { recursive: true });
  const finalReport = redactSecrets(lines.join("\n"), liveCfg.apiKey);
  await writeFile(resolvedOut, finalReport, "utf8");
  const displayOut = relative(REPO_ROOT, resolvedOut).replace(/\\/g, "/");
  console.log(`\n真实模型评测完成，脱敏报告已写入：${displayOut}`);
  return caseResults.some((r) => r.errorCode) ? 1 : 0;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[参数错误] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  // Fail-closed live authorization gate BEFORE touching any config, module, or network.
  const liveCfg = opts.live ? validateLiveGateAndConfig(opts) : null;

  const { sessionMod, toolsMod } = await loadAgentModules();
  const [dataset, skillBody] = await Promise.all([
    loadCases(opts.caseId),
    loadSkillBody(),
  ]);

  if (liveCfg) {
    process.exitCode = await runLive(dataset, liveCfg, opts.out, sessionMod);
    return;
  }
  process.exitCode = await runOffline(dataset, skillBody, sessionMod, toolsMod);
}

await main();
