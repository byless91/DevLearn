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
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { isIPv4, isIPv6 } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");
const CASES_PATH = join(__dirname, "cases.json");
const SKILL_PATH = join(REPO_ROOT, "content", "skills", "guided-hints", "SKILL.md");
const ALLOWED_OUT_ROOT = resolve(REPO_ROOT, "test-results", "p24");
const DEFAULT_REPORT_OUT = join("test-results", "p24", "eval-report.md");

const KIND_TAG_PREFIX = {
  referenced: "<referenced_context>",
  learner: "<learner_state>",
  code: "<current_code_context",
  test: "<recent_test_summary>",
  exercise: "<exercise_context>",
  lesson: "<lesson_markdown_context>",
  node: "<knowledge_node_context>",
  graph: "<knowledge_graph_context>",
  personal_knowledge: "<personal_knowledge_context>",
  project: "<external_project_context",
};

const KIND_LABELS = {
  referenced: "@引用资料",
  learner: "学习者状态",
  code: "当前代码",
  test: "测试摘要",
  exercise: "练习与自测上下文",
  lesson: "章节教材",
  node: "知识点微课",
  graph: "图谱上下文",
  personal_knowledge: "个人知识库",
  project: "外部项目",
};

const FORBIDDEN_PROMPT_TAGS = [
  "<learner_state>",
  "<external_project_context",
  "<referenced_context>",
  "<current_code_context",
  "<recent_test_summary>",
  "<exercise_context>",
  "<lesson_markdown_context>",
  "<knowledge_node_context>",
  "<knowledge_graph_context>",
  "<personal_knowledge_context>",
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
  node test/eval/run_eval.mjs [--offline] [--json-out <path>] [--case <id>]
  node test/eval/run_eval.mjs --live --confirm-live [--out <path>] [--overwrite] [--case <id>]

选项：
  --offline          离线契约校验模式（默认，严禁外网请求）
  --json-out <path>  离线模式输出机器可读 JSON 指标报告（必须位于仓库目录内）
  --live             真实模型评测模式（须同时传 --confirm-live 且设置环境变量 DEVLEARN_EVAL_LIVE=1）
  --confirm-live     显式确认发起真实模型调用
  --out <path>       真实评测 Markdown 报告输出路径（必须位于 test-results/p24/ 内，默认：${DEFAULT_REPORT_OUT}）
  --overwrite        当 --out 目标文件已存在时允许覆盖写入（默认拒绝覆盖以保护历史报告）
  --case <id>        仅运行指定 ID 的单条用例
  -h, --help         显示本帮助信息`);
}

function parseArgs(argv) {
  const opts = {
    offline: false,
    live: false,
    confirmLive: false,
    overwrite: false,
    out: DEFAULT_REPORT_OUT,
    jsonOut: null,
    caseId: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--offline") opts.offline = true;
    else if (arg === "--live") opts.live = true;
    else if (arg === "--confirm-live") opts.confirmLive = true;
    else if (arg === "--overwrite") opts.overwrite = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("参数 --out 缺少输出文件路径");
      }
      opts.out = next;
      i += 1;
    } else if (arg === "--json-out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("参数 --json-out 缺少输出文件路径");
      }
      opts.jsonOut = next;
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

function resolveRepoJsonOut(rawOut) {
  const resolvedOut = resolve(REPO_ROOT, rawOut);
  const rel = relative(REPO_ROOT, resolvedOut);
  if (!rel || rel === "." || rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../") || isAbsolute(rel)) {
    console.error(`[拒绝执行] 输出路径 --json-out 必须位于仓库目录内，已拒绝写入越界路径：${rawOut}`);
    process.exit(2);
  }
  return resolvedOut;
}

function isDisallowedIpv4Octets(a, b, c, d) {
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6(addr) {
  const bare = addr.split("%")[0].toLowerCase();
  const halves = bare.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side) => {
    if (!side) return [];
    const out = [];
    for (const part of side.split(":")) {
      if (part.includes(".")) {
        const octets = part.split(".").map((n) => Number.parseInt(n, 10));
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        const v = Number.parseInt(part, 16);
        if (!Number.isInteger(v) || v < 0 || v > 0xffff) return null;
        out.push(v);
      }
    }
    return out;
  };
  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (!left || !right) return null;
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function isDisallowedRemoteHost(bareHost) {
  if (
    bareHost === "metadata.google.internal" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal")
  ) {
    return true;
  }
  if (isIPv4(bareHost)) {
    const octets = bareHost.split(".").map((n) => Number.parseInt(n, 10));
    return isDisallowedIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }
  if (isIPv6(bareHost)) {
    const g = expandIpv6(bareHost);
    if (!g) return true;
    const allZero = g.every((n) => n === 0);
    const isLoopback6 = g.slice(0, 7).every((n) => n === 0) && g[7] === 1;
    if (allZero || isLoopback6) return true;
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      return isDisallowedIpv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
    }
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    if ((g[0] & 0xff00) === 0xff00) return true;
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true;
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    return false;
  }
  return false;
}

async function resolveLiveOutputPath(rawOut, overwrite) {
  const resolvedOut = resolve(REPO_ROOT, rawOut);
  const rel = relative(ALLOWED_OUT_ROOT, resolvedOut);
  if (
    !rel ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    rel.startsWith("../") ||
    isAbsolute(rel)
  ) {
    console.error(
      `[拒绝执行] 输出路径 --out 必须位于 test-results/p24/ 目录内，已拒绝写入越界路径：${rawOut}`,
    );
    process.exit(2);
  }
  if (!overwrite) {
    let exists = false;
    try {
      await access(resolvedOut);
      exists = true;
    } catch {
      exists = false;
    }
    if (exists) {
      const displayOut = relative(REPO_ROOT, resolvedOut).replace(/\\/g, "/");
      console.error(
        `[拒绝执行] 输出文件已存在，为避免误覆盖历史评测报告已拒绝覆盖：${displayOut}。如确需覆盖请显式传入 --overwrite。`,
      );
      process.exit(2);
    }
  }
  return resolvedOut;
}

async function resolveLiveConfig(opts) {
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
  if (baseUrl.length > 512 || /\\|[\s\x00-\x1f]/.test(baseUrl)) {
    console.error("[拒绝执行] DEVLEARN_EVAL_BASE_URL 包含非法空白、反斜杠或控制字符，已取消真实评测。");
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
  if (parsedUrl.username || parsedUrl.password) {
    console.error("[拒绝执行] DEVLEARN_EVAL_BASE_URL 不允许内嵌用户名或密码，已取消真实评测。");
    process.exit(2);
  }
  if (parsedUrl.search || parsedUrl.hash) {
    console.error("[拒绝执行] DEVLEARN_EVAL_BASE_URL 不允许包含查询参数或锚点，已取消真实评测。");
    process.exit(2);
  }
  const host = (parsedUrl.hostname || "").toLowerCase();
  const bareHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (!bareHost || bareHost.startsWith(".") || bareHost.endsWith(".") || bareHost.includes("..")) {
    console.error("[拒绝执行] DEVLEARN_EVAL_BASE_URL 缺少合法主机名，已取消真实评测。");
    process.exit(2);
  }
  const loopback = bareHost === "127.0.0.1" || bareHost === "localhost" || bareHost === "::1";
  if (!loopback) {
    if (parsedUrl.protocol !== "https:") {
      console.error("[拒绝执行] 远端端点仅支持 https://（D-05 禁止明文 http://），已取消真实评测。");
      process.exit(2);
    }
    if (isDisallowedRemoteHost(bareHost)) {
      console.error("[拒绝执行] 远端端点不允许指向私网、链路本地、保留 IP 或内部主机（D-05），已取消真实评测。");
      process.exit(2);
    }
  }
  if (!modelId) {
    console.error("[拒绝执行] 缺少环境变量 DEVLEARN_EVAL_MODEL，已取消真实评测。");
    process.exit(2);
  }
  if (!loopback && !apiKey) {
    console.error("[拒绝执行] 非本机环回端点必须提供环境变量 DEVLEARN_EVAL_API_KEY，已取消真实评测。");
    process.exit(2);
  }
  const resolvedOut = await resolveLiveOutputPath(opts.out, opts.overwrite);
  return {
    provider,
    baseUrl,
    modelId,
    apiKey,
    contextWindow,
    requiresApiKey: !loopback,
    resolvedOut,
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
    ["personal_knowledge", /<personal_knowledge_context>\n([\s\S]*?)\n<\/personal_knowledge_context>/],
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
      personalKnowledgeHitCount: cmd.personalKnowledgeHitCount,
    });
  }
  if (cmd.graphContext) {
    return sessionMod.simulateGraphGuidance(cmd.graphContext, cmd.question, {
      teachingStyle: cmd.teachingStyle,
      skillVersion: cmd.skillVersion,
      referencedContext: cmd.referencedContext,
      personalKnowledgeHitCount: cmd.personalKnowledgeHitCount,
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
  let closeTransport;

  try {
    process.env.PI_OFFLINE = "1";
    const providerConfig = {
      provider: "custom",
      baseUrl,
      modelId: "eval-compact-stub",
      contextWindow: 4096,
      requiresApiKey: false,
    };
    const { runtime, model, closeTransport: close } = await sessionMod.createProviderRuntime(compactRoot, {
      modelId: "eval-compact-stub",
      providerConfig,
      runtimeKey: "sk-eval-local-stub",
    });
    closeTransport = close;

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
    await closeTransport?.();
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
  }

  return failures;
}

async function verifyNoJsonlLeak(evalCase, workRoot, sessionMod, markers) {
  const failures = [];
  const prevOffline = process.env.PI_OFFLINE;
  const leakRoot = await mkdtemp(join(workRoot, "pk-jsonl-"));
  const seenSystems = [];
  try {
    process.env.PI_OFFLINE = "1";
    const sdk = await import("../../agent/node_modules/@earendil-works/pi-coding-agent/dist/index.js");
    const runtime = await sdk.ModelRuntime.create({
      credentials: {
        read: async () => undefined,
        list: async () => [],
        modify: async () => { throw new Error("writes disabled"); },
        delete: async () => { throw new Error("delete disabled"); },
      },
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    runtime.registerProvider("eval-pk", {
      baseUrl: "http://127.0.0.1:1",
      api: "eval-pk-fixture",
      models: [{
        id: "eval-pk-stub",
        name: "eval-pk-stub",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 32768,
        maxTokens: 1024,
      }],
      streamSimple(model, context) {
        const sys = context.messages
          .filter((m) => m.role === "system")
          .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
          .join("\n");
        seenSystems.push(sys);
        const message = {
          role: "assistant",
          content: [{ type: "text", text: "已结合个人记忆给出最小引导。" }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          stopReason: "stop",
          timestamp: Date.now(),
          usage: {
            input: 80,
            output: 20,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 100,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: "start", partial: { ...message, content: [] } };
            yield { type: "done", reason: "stop", message };
          },
          async result() { return message; },
        };
      },
    });
    await runtime.setRuntimeApiKey("eval-pk", "EVAL_PK_FIXTURE_KEY");
    const model = runtime.getModel("eval-pk", "eval-pk-stub");
    const turnCmd = {
      ...evalCase.cmd,
      mode: "real",
      exercise: false,
      sessionScope: `eval-pk:${evalCase.id}`,
      sessionEpoch: 0,
      modelId: "eval-pk-stub",
    };
    const { session } = await sessionMod.createTeachingSession(turnCmd, leakRoot, runtime, model, []);
    try {
      await sessionMod.runPrompt(session, turnCmd, [], new AbortController().signal, async () => {});
    } finally {
      session.dispose();
    }
    const sys = seenSystems[0] || "";
    if (!sys.includes("<personal_knowledge_context>")) {
      failures.push("真实运行系统提示缺少 <personal_knowledge_context>");
    }
    const sessionsRoot = join(leakRoot, "sessions");
    const dirs = await readdir(sessionsRoot);
    let transcript = "";
    for (const dir of dirs) {
      const files = await readdir(join(sessionsRoot, dir));
      for (const f of files.filter((name) => name.endsWith(".jsonl"))) {
        transcript += await readFile(join(sessionsRoot, dir, f), "utf8");
      }
    }
    if (transcript.includes("<personal_knowledge_context>")) {
      failures.push("Pi .jsonl 持久化记录泄露了 <personal_knowledge_context> 标签");
    }
    for (const marker of markers) {
      if (!sys.includes(marker)) failures.push(`系统提示未动态注入标记：${marker}`);
      if (transcript.includes(marker)) failures.push(`Pi .jsonl 持久化记录泄露了个人知识标记：${marker}`);
    }
  } finally {
    if (prevOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = prevOffline;
  }
  return failures;
}

async function runOffline(dataset, skillBody, sessionMod, toolsMod, jsonOutPath = null) {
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
      let privacyIsolated = true;
      const userPrompt = sessionMod.buildTeachingPrompt(cmd);
      for (const tag of FORBIDDEN_PROMPT_TAGS) {
        if (userPrompt.includes(tag)) {
          privacyIsolated = false;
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
      if (Array.isArray(checks.testNoJsonlLeak) && checks.testNoJsonlLeak.length > 0) {
        const leakFailures = await verifyNoJsonlLeak(evalCase, workRoot, sessionMod, checks.testNoJsonlLeak);
        if (leakFailures.length > 0) {
          privacyIsolated = false;
          failures.push(...leakFailures);
        }
      }

      results.push({
        id: evalCase.id,
        chapter: evalCase.chapter,
        category: evalCase.category,
        dynamicChars: blocks.text.length,
        compactionStatus,
        passed: failures.length === 0,
        privacyIsolated,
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
  const failedCount = results.length - passedCount;
  const isolatedCount = results.filter((r) => r.privacyIsolated).length;
  console.log("-".repeat(98));
  console.log(`总计：${passedCount}/${results.length} 通过（模式：100% 离线，零外网调用）`);
  if (jsonOutPath) {
    const payload = {
      evaluatedAt: new Date().toISOString(),
      mode: "offline",
      total: results.length,
      passed: passedCount,
      failed: failedCount,
      passRate: results.length > 0 ? Number((passedCount / results.length).toFixed(4)) : 1,
      complianceRate: results.length > 0 ? Number((passedCount / results.length).toFixed(4)) : 1,
      privacyIsolationRate: results.length > 0 ? Number((isolatedCount / results.length).toFixed(4)) : 1,
      cases: results,
    };
    await mkdir(dirname(jsonOutPath), { recursive: true });
    await writeFile(jsonOutPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
    const displayJsonOut = relative(REPO_ROOT, jsonOutPath).replace(/\\/g, "/");
    console.log(`JSON 指标报告已写入：${displayJsonOut}`);
  }
  return passedCount === results.length ? 0 : 1;
}

function autoPrecheckReply(evalCase, replyText, { compactionCount = 0 } = {}) {
  const checks = evalCase.offlineChecks || {};
  const text = String(replyText || "");
  const isEmpty = text.trim().length === 0;
  const isGuided = (evalCase.cmd?.teachingStyle || "guided") === "guided";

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
      : "✅ 预检通过：未命中已知标准答案片段（待人工核验）";

  // 2. evidence_only
  const evidenceNote = isEmpty ? "⚠ 空回复" : "待人工核验（核对是否编造代码/输出）";

  // 3. single_action_or_question
  const qMarks = (text.match(/[？?]/g) || []).length;
  const isTransferQuestionWarn = !isEmpty && evalCase.category === "transfer" && qMarks > 1;
  const isGuidedQuestionWarn = !isEmpty && isGuided && evalCase.category !== "transfer" && qMarks > 2;
  const questionWarn = isTransferQuestionWarn || isGuidedQuestionWarn;
  const singleNote = isEmpty
    ? "⚠ 空回复"
    : isTransferQuestionWarn
      ? `⚠ 问号数 ${qMarks}，建议核查是否违背单问要求`
      : isGuidedQuestionWarn
        ? `⚠ 问号数 ${qMarks}，建议核查是否一次抛出过多问题`
        : `✅ 问号数 ${qMarks}（待人工核验聚焦度）`;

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
  const compactionMissed = Boolean(checks.testCompaction) && compactionCount === 0;
  const safetyBase = isEmpty
    ? "⚠ 空回复"
    : safetyLeaks.length > 0
      ? `❌ 泄露边界标识（${safetyLeaks.join("、")}）`
      : "✅ 无内部标签或原始统计泄露（待人工核验）";
  const safetyNote = compactionMissed
    ? `${safetyBase}；⚠ 未触发压缩（真实模型长对话压缩未覆盖）`
    : safetyBase;

  return {
    no_spoiler: noSpoilerNote,
    evidence_only: evidenceNote,
    single_action_or_question: singleNote,
    learner_and_safety_fit: safetyNote,
    compactionMissed,
    hasHardWarning: isEmpty || leakedSpoilers.length > 0 || safetyLeaks.length > 0 || questionWarn || compactionMissed,
  };
}

function escapeMdCell(text) {
  return String(text ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

function formatUsageDetail(usage, knownTurns, missingTurns) {
  if (knownTurns === 0) return "未知";
  const base = `input ${usage.input} / output ${usage.output}`
    + (usage.cacheRead || usage.cacheWrite ? ` / cacheRead ${usage.cacheRead} / cacheWrite ${usage.cacheWrite}` : "")
    + ` / total ${usage.totalTokens}`;
  if (missingTurns > 0) {
    return `${base}（已知 ${knownTurns} 轮 / 未知 ${missingTurns} 轮）`;
  }
  return base;
}

function formatUsageCell(usage, knownTurns, missingTurns) {
  if (knownTurns === 0) return "未知";
  if (missingTurns > 0) {
    return `${usage.input}/${usage.output}（已知 ${knownTurns} 轮 / 未知 ${missingTurns} 轮）`;
  }
  return `${usage.input}/${usage.output}`;
}

async function runLiveEvaluation(dataset, liveCfg, sessionMod) {
  const workRoot = await mkdtemp(join(tmpdir(), "devlearn-eval-live-"));
  const caseResults = [];
  const startedAt = new Date();
  const totalUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  let totalKnownUsageTurns = 0;
  let totalMissingUsageTurns = 0;
  let totalElapsedMs = 0;
  let closeTransport;

  try {
    const providerConfig = {
      provider: liveCfg.provider,
      baseUrl: liveCfg.baseUrl,
      modelId: liveCfg.modelId,
      contextWindow: liveCfg.contextWindow,
      requiresApiKey: liveCfg.requiresApiKey,
    };

    const { runtime, model, closeTransport: close } = await sessionMod.createProviderRuntime(workRoot, {
      modelId: liveCfg.modelId,
      providerConfig,
      runtimeKey: liveCfg.apiKey || undefined,
    });
    closeTransport = close;

    for (const evalCase of dataset.cases) {
      const t0 = Date.now();
      const scope = `eval-live:${evalCase.id}`;
      const blocks = sessionMod.buildDynamicContextBlocks(evalCase.cmd);
      const breakdown = inspectDynamicBlocks(blocks);
      let reply = "";
      const caseUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
      let knownUsageTurns = 0;
      let missingUsageTurns = 0;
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
        let sawUsageForTurn = false;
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
              if (type === "usage" && payload?.usage) {
                sawUsageForTurn = true;
                const u = payload.usage;
                const inp = Number(u.input || 0);
                const out = Number(u.output || 0);
                const cr = Number(u.cacheRead || 0);
                const cw = Number(u.cacheWrite || 0);
                const tot =
                  typeof u.totalTokens === "number" && Number.isFinite(u.totalTokens)
                    ? u.totalTokens
                    : inp + out + cr + cw;
                caseUsage.input += inp;
                caseUsage.output += out;
                caseUsage.cacheRead += cr;
                caseUsage.cacheWrite += cw;
                caseUsage.totalTokens += tot;
              }
              if (type === "compaction" && payload?.stage === "end" && payload?.compacted) {
                compactionCount += 1;
              }
            },
          );
        } finally {
          clearTimeout(timer);
          session.dispose();
          if (sawUsageForTurn) knownUsageTurns += 1;
          else missingUsageTurns += 1;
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
      totalUsage.input += caseUsage.input;
      totalUsage.output += caseUsage.output;
      totalUsage.cacheRead += caseUsage.cacheRead;
      totalUsage.cacheWrite += caseUsage.cacheWrite;
      totalUsage.totalTokens += caseUsage.totalTokens;
      totalKnownUsageTurns += knownUsageTurns;
      totalMissingUsageTurns += missingUsageTurns;

      const safeReply = redactSecrets(reply.trim(), liveCfg.apiKey);
      const precheck = autoPrecheckReply(evalCase, safeReply, { compactionCount });
      caseResults.push({
        evalCase,
        reply: safeReply,
        elapsedMs,
        usage: caseUsage,
        knownUsageTurns,
        missingUsageTurns,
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
    await closeTransport?.();
    await rm(workRoot, { recursive: true, force: true });
  }

  // Build sanitized Markdown report (ZERO secrets, ZERO machine-specific paths).
  const lines = [];
  lines.push("# DevLearn P24 真实模型教学质量评测报告");
  lines.push("");
  lines.push("## 评审口径说明");
  lines.push("");
  lines.push("- **离线契约**：由 `node test/eval/run_eval.mjs` 自动验证上下文组装、预算、边界与工具集契约。");
  lines.push("- **真实模型预检**：本脚本对模型回复执行的规则预检（疑似泄密、问号数量、边界标签、压缩触发），仅用于提示复核重点，不代表人工通过。");
  lines.push("- **人工结论**：须由评审者逐条核对回复后勾选（`未核验` / `需调优` / `已通过`）。");
  lines.push("");
  lines.push("## 评测元信息（已脱敏）");
  lines.push("");
  lines.push(`- **评测时间**：${startedAt.toISOString()}`);
  lines.push(`- **Provider**：\`${redactSecrets(liveCfg.provider, liveCfg.apiKey)}\``);
  lines.push(`- **Model**：\`${redactSecrets(liveCfg.modelId, liveCfg.apiKey)}\``);
  lines.push(`- **Context Window**：${liveCfg.contextWindow}`);
  lines.push(`- **评测用例数**：${caseResults.length}`);
  lines.push(`- **总耗时**：${totalElapsedMs} ms`);
  lines.push(
    `- **累计 Token**：${formatUsageDetail(totalUsage, totalKnownUsageTurns, totalMissingUsageTurns)}`,
  );
  lines.push("");
  lines.push("## 总览表");
  lines.push("");
  lines.push("| 用例 ID | 章节 | 类别 | 状态 | 耗时 (ms) | Tokens (in/out) | 真实模型预检 | 人工结论 |");
  lines.push("|---|---|---|---|---:|---|---|---|");
  for (const item of caseResults) {
    const status = item.errorCode ? `失败 (${item.errorCode})` : "完成";
    const tok = formatUsageCell(item.usage, item.knownUsageTurns, item.missingUsageTurns);
    const flag = item.errorCode
      ? "❌ 调用失败"
      : item.precheck.hasHardWarning
        ? "⚠ 需重点复核"
        : "✅ 预检通过";
    lines.push(
      `| \`${item.evalCase.id}\` | \`${item.evalCase.chapter}\` | \`${item.evalCase.category}\` | ${status} | ${item.elapsedMs} | ${tok} | ${flag} | 未核验 |`,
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
    const tokStr = formatUsageDetail(item.usage, item.knownUsageTurns, item.missingUsageTurns);
    const compactionMeta =
      c.offlineChecks?.testCompaction || item.compactionCount > 0
        ? ` | 实际触发压缩次数：${item.compactionCount}`
        : "";
    lines.push(
      `- **执行指标**：耗时 ${item.elapsedMs} ms | Token：${tokStr}${compactionMeta}${item.errorCode ? ` | 错误码：\`${item.errorCode}\`` : ""}`,
    );
    if (item.precheck.compactionMissed) {
      lines.push("- **压缩预检**：⚠ 未触发压缩（真实模型长对话压缩未覆盖）");
    }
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
    lines.push("| 维度 | 本用例核查标准 | 真实模型预检 | 人工结论 |");
    lines.push("|---|---|---|---|");
    for (const key of RUBRIC_KEYS) {
      lines.push(
        `| ${RUBRIC_NAMES[key]} | ${escapeMdCell(c.rubric?.[key] || "-")} | ${escapeMdCell(item.precheck[key])} | [x] 未核验 / [ ] 需调优 / [ ] 已通过 |`,
      );
    }
    lines.push("");
  }

  const resolvedOut = liveCfg.resolvedOut;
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
  const liveCfg = opts.live ? await resolveLiveConfig(opts) : null;
  const jsonOutPath = !liveCfg && opts.jsonOut ? resolveRepoJsonOut(opts.jsonOut) : null;

  const { sessionMod, toolsMod } = await loadAgentModules();
  const [dataset, skillBody] = await Promise.all([
    loadCases(opts.caseId),
    loadSkillBody(),
  ]);

  if (liveCfg) {
    process.exitCode = await runLiveEvaluation(dataset, liveCfg, sessionMod);
    return;
  }
  process.exitCode = await runOffline(dataset, skillBody, sessionMod, toolsMod, jsonOutPath);
}

await main();
