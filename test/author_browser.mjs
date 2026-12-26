import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

async function startOpenAIStubServer(expectedKey, responsePlan) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      const auth = req.headers.authorization;
      if (expectedKey && auth !== `Bearer ${expectedKey}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "stub-local-1" }, { id: "stub-local-2" }] }));
        return;
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const messagesText = JSON.stringify(body.messages ?? []);
        let replyText = "本地桩模型实时回答。";
        const reviewPrefix = "请按系统要求评审以下章节数据并仅输出单个 JSON 对象：\n";
        const userMsg = (body.messages ?? []).findLast((m) => m.role === "user");
        const userText = typeof userMsg?.content === "string"
          ? userMsg.content
          : Array.isArray(userMsg?.content)
            ? userMsg.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
            : "";
        if (userText.startsWith(reviewPrefix)) {
          const prompt = JSON.parse(userText.slice(reviewPrefix.length));
          const lines = String(prompt.material ?? "").split(/\r?\n/).filter((line) => line.trim());
          const requestLine = lines.find((line) => line.includes("tool.request") && line.includes("call_id=c-18") && line.includes("Pi SDK"));
          const returnedLine = lines.find((line) => line.includes("tool.result") && line.includes("call_id=c-18") && line.includes("count=6"));
          if (!requestLine) {
            replyText = JSON.stringify({
              kind: "insufficient",
              feedback: "材料缺少把 c-18 与输入对应起来的请求行，单凭结果无法判断 6 属于哪个输入。请补上请求记录。",
              quote: null,
              exercise: null,
            });
          } else if (!returnedLine) {
            replyText = JSON.stringify({
              kind: "insufficient",
              feedback: "缺少 c-18 的返回行，无法核对字符数。请补上对应返回记录。",
              quote: null,
              exercise: null,
            });
          } else if (
            prompt.kind === "review"
            && prompt.original
            && /c-18|共享调用 ID/.test(prompt.original.prompt ?? "")
            && String(prompt.original.answer ?? "").includes("Pi SDK")
            && String(prompt.original.rationale ?? "").includes("c-18")
          ) {
            replyText = JSON.stringify({
              kind: "keep",
              feedback: "原题要求实际核对调用 ID。请求和结果的 c-18 一致，原题可保留。",
              quote: requestLine,
              exercise: null,
            });
          } else {
            replyText = JSON.stringify({
              kind: "suggestion",
              quote: requestLine,
              feedback: prompt.kind === "review"
                ? "原题可以只靠背定义作答。改为要求在请求和返回间配对并指出原文。"
                : "让读者用调用 ID 配对，并按记录给出依据。",
              exercise: {
                prompt: "第一条返回的 6 对应哪个输入？请找出共享调用 ID 的请求和返回。",
                answer: "6 对应 Pi SDK。请求是第 05 行，返回是第 06 行。",
                rationale: "两行都含 c-18。另一组 c-17 对应 agent，返回先后不决定归属。",
              },
            });
          }
        } else if (messagesText.includes("编课写作助手")) {
          replyText = "真实桩模型回答：已结合编课上下文提供改写建议。";
        }
        const plan = responsePlan?.(userText, body);
        if (typeof plan?.replyText === "string") replyText = plan.replyText;
        if (plan?.beforeFirst) await plan.beforeFirst.promise;
        if (res.destroyed) return;
        if (plan?.fail) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "本机桩故意拒绝此次请求" } }));
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        const chunk1 = {
          id: "chatcmpl-e2e",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: body.model || "stub-local-1",
          choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
        };
        const chunk2 = {
          id: "chatcmpl-e2e",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: body.model || "stub-local-1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        if (plan?.beforeFinish) await plan.beforeFinish.promise;
        if (res.destroyed) return;
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

assert.ok(process.argv[2], "Pass the isolated production bundle.");
const formal = process.argv.includes("--formal");
const withAssistant = process.argv.includes("--assistant");
const visual = process.argv.includes("--visual");
const workbenchBaseline = process.argv.includes("--workbench-baseline");
const workbenchVisual = process.argv.includes("--workbench-visual");
const data = await mkdtemp(join(tmpdir(), "devlearn-author-"));
const screenshots = resolve(
  process.env.DEVLEARN_BROWSER_RESULT_DIR ?? (process.argv.includes("--p28") ? "test-results/p28-exec" : "test-results/p8/author"),
);
await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-background-networking"] });

async function launch(extraEnv = {}) {
  if (formal) return launchFormal();
  const child = spawn(resolve("backend/.venv/Scripts/python.exe"), ["test/browser_server.py"], {
    env: { ...process.env, DEVLEARN_DATA_DIR: data, DEVLEARN_BROWSER_STATIC_DIR: resolve(process.argv[2]),
      DEVLEARN_DEV_PROXY: "0", DOCODE_API_KEY: "P8_OFFLINE_FIXTURE", PYTHONUTF8: "1", ...extraEnv },
    windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
  });
  let log = "";
  child.stdout.setEncoding("utf8").on("data", (text) => { log += text; });
  const exited = once(child, "exit");
  const stop = async () => {
    if (child.exitCode === null) child.stdin.end("\n");
    const result = await Promise.race([exited, sleep(12000, "timeout", { ref: false })]);
    if (result === "timeout") { child.kill(); await exited; }
    assert.equal(result[0], 0);
    const pid = log.match(/WORKER_REAPED (\d+)/)?.[1];
    assert.ok(pid);
    assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
  };
  for (let wait = 0; wait < 150 && child.exitCode === null; wait++) {
    const code = log.match(/有效） (\S+)/)?.[1];
    const port = log.match(/READY \d+ (\d+)/)?.[1];
    if (code && port) return { base: "http://127.0.0.1:" + port, code, stop };
    await sleep(80);
  }
  await stop();
  throw new Error("Isolated service was not ready.");
}

async function launchFormal() {
  const files = await mkdtemp(join(data, "launcher-"));
  const log = join(files, "serve.log");
  const signal = join(files, "stop");
  const child = spawn(resolve("backend/.venv/Scripts/python.exe"), ["test/launcher_console.py", "browser", log, signal], {
    env: { ...process.env, DEVLEARN_DATA_DIR: join(data, "profile"), PYTHONUTF8: "1", PI_OFFLINE: "1" },
    windowsHide: true, stdio: ["ignore", "ignore", "inherit"],
  });
  const exited = once(child, "exit");
  const stop = async () => {
    if (child.exitCode === null) await writeFile(signal, "");
    const result = await Promise.race([exited, sleep(20000, "timeout", { ref: false })]);
    if (result === "timeout") { child.kill(); await exited; }
    assert.equal(result[0], 0, "Formal launcher did not exit after Ctrl+C");
  };
  const base = "http://127.0.0.1:8765";
  for (let wait = 0; wait < 180 && child.exitCode === null; wait++) {
    const output = await readFile(log, "utf8").catch(() => "");
    const code = output.match(/有效） (\S+)/)?.[1];
    if (code && output.includes("Application startup complete.") && await fetch(base).then((response) => response.ok).catch(() => false)) {
      return { base, code, stop };
    }
    await sleep(80);
  }
  await stop();
  throw new Error("Formal launcher was not ready.");
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const creatorMenu = scope => scope.locator(".action-menu-labeled summary");
async function creatorAction(scope, name, keyboard = false) {
  const trigger = creatorMenu(scope);
  if (await trigger.evaluate(el => !el.parentElement.open)) {
    if (keyboard) await trigger.press("Enter");
    else await trigger.click();
  }
  const action = button(scope.locator(".action-menu-labeled"), name);
  await action.and(scope.locator(":enabled")).waitFor();
  if (keyboard) await action.press("Enter");
  else await action.click();
}
const openContentTask = async (page, name) => {
  await page.getByRole("tab", { name, exact: true }).click();
  return page.getByRole("tabpanel", { name, exact: true });
};
const learningAction = row => row.getByRole("button", { name: /^(开始学习|继续学习|复习课程|进入课程)$/ });
const moreActions = row => row.locator(".action-menu summary");
const waitDraftSaved = async (page) => {
  await page.locator('.author-status[data-saved="recent"]').filter({ hasText: /草稿已保存 · \d{2}:\d{2}/ }).waitFor();
};
async function pair(service, content = true) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.goto(service.base);
  await page.getByLabel("一次性配对码").fill(service.code);
  await button(page, "连接").press("Enter");
  if (content) await button(page, "课程与内容").press("Enter");
  return page;
}

async function verifyAssistant(page, service) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: service.base });
  await creatorAction(page, "新建阅读课", true);
  await button(page, "问 Agent").press("Enter");
  const chat = page.getByRole("complementary", { name: "问 Agent" });
  await chat.locator(".author-offline-banner").getByText(/离线演示模式/).waitFor();
  const prompt = chat.getByLabel("编课问题");
  const answer = chat.locator(".author-answer");
  await prompt.fill("什么是 Python？");
  await button(chat, "发送编课问题").press("Enter");
  await chat.getByRole("button", { name: "复制回答" }).first().waitFor();
  await prompt.fill("用两句话讲给从没写过程序的人听，再举个例子");
  const outgoing = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/tasks"));
  await button(chat, "发送编课问题").press("Enter");
  const followup = (await outgoing).postDataJSON();
  assert.deepEqual(Object.keys(followup).sort(), ["history", "kind", "mode", "question"]);
  assert.equal(followup.mode, "simulated");
  assert.equal(followup.history[0].question, "什么是 Python？");
  await chat.getByRole("button", { name: "复制回答" }).nth(1).waitFor();

  const sentence = "可以先从一个读者熟悉的场景切入，再给出一小段可观察到的结果或代码片段。";
  await answer.first().locator("p").first().waitFor();
  const chatLayout = await chat.evaluate((panel) => {
    const log = panel.querySelector(".author-chat-log")?.getBoundingClientRect();
    const composer = panel.querySelector(".author-chat-composer")?.getBoundingClientRect();
    return Boolean(log && composer && log.bottom <= composer.top + 1);
  });
  assert.ok(chatLayout, "Author chat should stack scrollable log above fixed composer");
  await answer.first().evaluate((element, sentence) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const start = node.textContent.indexOf(sentence);
      if (start >= 0) {
        const range = new Range();
        range.setStart(node, start);
        range.setEnd(node, start + sentence.length);
        const selection = window.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
        return;
      }
    }
    throw new Error("Sentence text node not found in rendered markdown");
  }, sentence);
  await page.keyboard.press("Control+c");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), sentence);
  await button(chat, "返回正文").press("Enter");
  const body = page.getByLabel("本章正文");
  await body.press("Control+v");
  assert.equal(await body.inputValue(), sentence);
  await page.getByLabel("章节名称").fill("第一章");
  await button(page, "添加章节").press("Enter");
  await page.getByLabel("章节名称").fill("第二章");
  await button(page, "问 Agent").press("Enter");
  await prompt.fill("未发送的问题留在问答面板");
  await chat.getByRole("button", { name: "复制回答" }).nth(1).press("Enter");
  await chat.getByText("已复制", { exact: true }).waitFor();
  const paragraph = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(paragraph, /\n    print\(/);
  await button(chat, "返回正文").press("Enter");
  await body.press("Control+v");
  assert.equal(await body.inputValue(), paragraph.replaceAll("\r\n", "\n"));
  await body.press("Home");
  const caret = await body.evaluate((element) => element.selectionStart);
  await button(page, "问 Agent").press("Enter");
  assert.equal(await prompt.inputValue(), "未发送的问题留在问答面板");
  await page.screenshot({ path: join(screenshots, "author-chat-1280.png") });
  await page.setViewportSize({ width: 430, height: 820 });
  assert.ok(await chat.isVisible() && !(await body.isVisible()));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(screenshots, "author-chat-narrow.png") });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, "writeText", { configurable: true,
    value: async () => { throw new Error("fixture"); } }));
  await chat.getByRole("button", { name: "复制回答" }).first().press("Enter");
  await chat.getByText("剪贴板不可用，请选中回答后手动复制。").waitFor();
  await button(chat, "返回正文").press("Enter");
  assert.equal(await body.evaluate((element) => element.selectionStart), caret);
  await button(page, "试学本章").press("Enter");
  assert.equal(await page.getByText("未发送的问题留在问答面板", { exact: true }).count(), 0);
  await button(page, "返回编辑").press("Enter");
  await page.waitForFunction(() => document.activeElement?.textContent === "试学本章");
  await page.getByText("有未保存编辑", { exact: true }).waitFor();
  await button(page, "返回课程与内容").press("Enter");
  await button(page, "放弃修改").press("Enter");
  const settingsRoute = "**/api/settings/tutor";
  await page.route(settingsRoute, (route) => route.fulfill({
    status: 200,
    json: {
      preferences: {
        provider: "do-code",
        baseUrl: "https://docode.cc/v1",
        modelId: "deepseek-v4.1-flash",
        contextWindow: 32768,
        skillEnabled: false,
      },
      credentialConfigured: true,
      credentialMask: "sk-••••mock",
      credentialSource: "env",
      provider: "do-code",
      providerLabel: "DoCode",
      presets: [],
      models: [{ id: "deepseek-v4.1-flash", gateway: "untested" }, { id: "glm-5.3-flashx", gateway: "untested" }],
      skill: { id: "guided-hints", name: "分级提示", version: "1.1.0", purpose: "测试用" },
    },
  }), { times: 1 });
  await creatorAction(page, "新建阅读课", true);
  await button(page, "问 Agent").press("Enter");
  assert.equal(await prompt.inputValue(), "");
  assert.equal(await answer.count(), 0);
  const chatMode = chat.getByLabel("调用方式");
  const reviewMode = page.locator(".author-review").getByLabel("调用方式");
  assert.equal(await chatMode.inputValue(), "simulated");
  assert.equal(await reviewMode.inputValue(), "simulated");
  await chatMode.selectOption("real");
  assert.equal(await reviewMode.inputValue(), "real");
  await chat.getByText(/真实调用（DoCode · deepseek-v4\.1-flash）.*10–30 秒/).waitFor();
  await page.locator(".author-review").getByText(/真实调用（DoCode · deepseek-v4\.1-flash）.*10–30 秒/).waitFor();
  let realPayload = null;
  const mockRealRoute = "**/api/author/drafts/*/tasks";
  const mockRealHandler = async (route) => {
    realPayload = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      json: {
        runId: "00000000000000000000000000000001",
        sessionId: "author/fixture/chat",
        mode: "real",
        context: { project: "fixture", workspace: "practice-a", step: "chat", objective: "", file: "", selection: "", version: 1 },
        status: "failed",
        seq: 1,
        text: "",
        metrics: { firstTokenMs: null, totalMs: 12, usage: null, cost: null },
        pending: null,
        tool: null,
        piSession: null,
        reason: "missing_credential",
        result: null,
      },
    });
  };
  await page.route(mockRealRoute, mockRealHandler, { times: 1 });
  try {
    await prompt.fill("检验真实模式受控拦截");
    await button(chat, "发送编课问题").press("Enter");
    await chat.getByRole("alert").getByText(/服务端尚未配置当前服务商的 API Key/).waitFor();
    assert.equal(realPayload?.mode, "real");
  } finally {
    await page.unroute(mockRealRoute, mockRealHandler);
  }
  await chatMode.selectOption("simulated");
  assert.equal(await reviewMode.inputValue(), "simulated");
  let startTask;
  const gate = new Promise((resume) => { startTask = resume; });
  await page.route("**/api/author/drafts/*/tasks", async (route) => { await gate; await route.continue(); }, { times: 1 });
  await prompt.fill("稍后再问的问题");
  await button(chat, "发送编课问题").press("Enter");
  try { await button(chat, "取消编课问答").press("Enter"); }
  finally { startTask(); }
  await chat.getByRole("alert").getByText(/任务已取消/).waitFor();
  assert.equal(await prompt.inputValue(), "稍后再问的问题");
  await button(chat, "返回正文").press("Enter");

  const trace = await readFile(resolve("content/project-packs/agent-trace/starter/trace.txt"), "utf8");
  const active = page.getByRole("heading", { name: /第 1 章/ });
  await page.getByLabel("章节名称").fill("匹配返回");
  await page.getByLabel("本章目标", { exact: true }).fill("按调用 ID 匹配请求和结果");
  await body.fill(trace.replaceAll("\r\n", "\n"));
  const save = async () => {
    await button(page, "保存草稿").press("Enter");
    await waitDraftSaved(page);
  };
  const prepare = async (key = "按本章目标拟题") => {
    await button(page, key).press("Enter");
    await page.getByRole("region", { name: "本次发送的材料" }).waitFor();
    await button(page, "确认发送本章材料").press("Enter");
  };
  const suggestion = page.getByRole("region", { name: "本章建议" });
  await save();

  // P15-A: Offline hard boundary — simulated review never generates fake exercises and blocks adoption.
  await prepare();
  await suggestion.locator(".author-offline-tag").getByText("离线演示 · 不可采纳", { exact: true }).waitFor();
  await suggestion.getByText(/当前为离线演示模式，不自动生成或改写题目/).waitFor();
  assert.equal(await button(suggestion, "采纳到本章").count(), 0);
  assert.equal(await button(suggestion, "替换本章原题").count(), 0);

  // P15-A: Configure local 127.0.0.1 OpenAI-compatible stub directly from Author -> TutorSettingsDialog and test real mode!
  const stubKey = "sk-e2e-author-stub-9001";
  const stub = await startOpenAIStubServer(stubKey);
  try {
    await button(suggestion, "配置模型").click();
    const authorSettingsDialog = page.getByRole("dialog", { name: "导师设置" });
    await authorSettingsDialog.waitFor();
    await authorSettingsDialog.getByLabel("模型服务商").selectOption("custom");
    await authorSettingsDialog.getByLabel("Base URL").fill(stub.baseUrl);
    await authorSettingsDialog.getByLabel("模型名称").fill("stub-local-1");
    await authorSettingsDialog.getByLabel("API Key").fill(stubKey);
    await button(authorSettingsDialog, "测试连接").click();
    await authorSettingsDialog.locator(".settings-test-result.is-ok").getByText(/连接成功/).waitFor();
    await button(authorSettingsDialog, "保存导师设置").click();
    await authorSettingsDialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    await authorSettingsDialog.locator(".settings-credential-pill.is-ok").getByText(/sk-••••9001/).waitFor();
    assert.equal((await authorSettingsDialog.textContent())?.includes(stubKey), false);
    await page.keyboard.press("Escape");
    await authorSettingsDialog.waitFor({ state: "hidden" });

    await button(page, "放弃建议").press("Enter");
    await reviewMode.selectOption("real");
    await page.locator(".author-review").getByText(/真实调用（自定义 OpenAI 兼容端点 · stub-local-1）/).waitFor();

    await body.fill(trace.split(/\r?\n/).slice(5, 7).join("\n"));
    await save();
    await prepare();
    await suggestion.getByText(/缺少把 c-18 与输入对应起来的请求行/).waitFor();
    await button(page, "放弃建议").press("Enter");
    await body.fill(trace.replaceAll("\r\n", "\n"));
    await button(page, "添加章节").press("Enter");
    await page.getByLabel("章节名称").fill("继续阅读");
    await button(page, "01　匹配返回").press("Enter");
    await save();
    await prepare();
    await page.getByRole("navigation", { name: "编课章节" }).getByRole("button", { name: /继续阅读/ }).press("Enter");
    assert.equal(await suggestion.count(), 0);
    await button(page, "01　匹配返回").press("Enter");
    await suggestion.getByText(/6 对应 Pi SDK/).waitFor();
    await active.waitFor();
    await body.press("End");
    await body.press("Space");
    assert.equal(await button(suggestion, "采纳到本章").isEnabled(), false);
    await save();
    await button(page, "放弃建议").press("Enter");
    await button(page, "添加自测题").press("Enter");
    await page.getByLabel("题干").fill("什么是调用 ID？");
    await page.getByLabel("参考答案").fill("识别请求的编号");
    await page.getByLabel("判断依据").fill("凭定义背诵");
    await save();
    await prepare("请 AI 检查这道题");
    await suggestion.getByText(/原题可以只靠背定义作答/).waitFor();
    await page.screenshot({ path: join(screenshots, "author-review.png") });
    await button(suggestion, "替换本章原题").press("Enter");
    await page.getByText("已替换本章原题，并保存草稿。").waitFor();
    await prepare("请 AI 检查这道题");
    await suggestion.getByText(/原题可保留/).waitFor();
    await page.getByLabel("题干").fill("改写后的题干");
    await save();
  } finally {
    await stub.close();
  }
  console.log("P8/P15-A controlled author chat, offline boundary, real stub review and adoption passed", service.base);
}

async function verifyNativeZoom(page, service) {
  const profile = join(data, "edge-zoom");
  const prefs = join(profile, "Default");
  await mkdir(prefs, { recursive: true });
  await writeFile(join(prefs, "Preferences"), JSON.stringify({
    partition: { default_zoom_level: { x: Math.log(1.25) / Math.log(1.2) } },
  }));
  const context = await chromium.launchPersistentContext(profile, { channel: "msedge", headless: true, viewport: null,
    args: ["--window-size=1280,720", "--force-device-scale-factor=1", "--disable-background-networking"] });
  try {
    await context.addCookies(await page.context().cookies());
    const zoom = context.pages()[0];
    if (process.argv.includes("--p42-c")) {
      const shots = resolve("test-results", "p42-visual");
      const capture = await context.newCDPSession(zoom);
      const checkFocus = async (control, panel, name) => {
        await control.and(zoom.locator(":focus")).waitFor();
        await control.scrollIntoViewIfNeeded();
        assert.deepEqual(await control.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const center = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return [devicePixelRatio, getComputedStyle(document.body).zoom, el.matches(":focus-visible"),
            box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight + 1,
            el.contains(center), document.documentElement.scrollWidth <= innerWidth + 1];
        }), [1.25, "1", true, true, true, true], name);
        assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), name);
        const { data: png } = await capture.send("Page.captureScreenshot");
        await writeFile(join(shots, `p42c-${name}-native-125.png`), Buffer.from(png, "base64"));
      };
      await zoom.goto(page.url());
      const tutor = zoom.locator(".tutor");
      const details = tutor.locator('.tutor-turn[data-latest="true"] details.run-details');
      const summary = details.locator("summary");
      await summary.press("Enter");
      await details.getByText("本次总耗时").waitFor();
      await checkFocus(summary, tutor, "tutor");
      await tutor.locator("button.tutor-status-pill").press("Enter");
      const dialog = zoom.getByRole("dialog", { name: "导师设置" });
      await dialog.getByRole("heading", { name: "导师设置" }).and(zoom.locator(":focus")).waitFor();
      await dialog.locator(".settings-pricing-details summary").press("Enter");
      await zoom.keyboard.press("Tab");
      await zoom.keyboard.press("Tab");
      await checkFocus(dialog.getByLabel("输入单价（每百万 Token）"), dialog, "settings");
      await zoom.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      console.log("P42-C Edge native 125% tutor details, settings keyboard focus and layout passed");
      return;
    }
    if (process.argv.includes("--p38")) {
      await zoom.goto(service.base + "/#/zone/agent-development/content");
      await creatorMenu(zoom).press("Enter");
      const panel = zoom.locator(".action-menu-labeled[open] > div");
      assert.deepEqual(await panel.evaluate(el => {
        const box = el.getBoundingClientRect();
        return [devicePixelRatio, box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
          document.documentElement.scrollWidth <= innerWidth];
      }), [1.25, true, true]);
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, "creator-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      await zoom.keyboard.press("Escape");
      await creatorMenu(zoom).and(zoom.locator(":focus")).waitFor();
      return;
    }
    if (process.argv.includes("--p37-b")) {
      const p37bDir = resolve("test-results", "p37-b");
      await mkdir(p37bDir, { recursive: true });
      await zoom.goto(page.url());
      await button(zoom, "专区操作").waitFor();
      await button(zoom, "专区操作").click();
      await zoom.getByRole("menuitem", { name: "编辑图谱" }).click();
      await zoom.locator(".graph-editor").waitFor();
      await button(zoom.locator(".graph-editor"), "AI 提取节点与关系").click();
      await zoom.locator(".graph-ai-panel").waitFor();
      const [dpr, fitsDoc, fitsPanel] = await zoom.evaluate(() => {
        const panel = document.querySelector(".graph-ai-panel");
        const drawer = document.querySelector(".graph-detail-drawer");
        return [
          devicePixelRatio,
          document.documentElement.scrollWidth <= innerWidth,
          Boolean(
            panel
            && drawer
            && panel.scrollWidth <= panel.clientWidth + 1
            && panel.getBoundingClientRect().right <= drawer.getBoundingClientRect().right + 2,
          ),
        ];
      });
      assert.equal(dpr, 1.25);
      assert.equal(fitsDoc, true, "P37-B native 125% must have zero horizontal overflow");
      assert.equal(fitsPanel, true, "P37-B GraphAiAssist panel must fit cleanly inside drawer at native 125% zoom");
      const capture = await context.newCDPSession(zoom);
      await writeFile(
        join(p37bDir, "p37b-native-125.png"),
        Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"),
      );
      console.log("P37-B Edge native 125% zoom check passed");
      return;
    }
    if (process.argv.includes("--p37-a")) {
      const p37aDir = resolve("test-results", "p37-a");
      await mkdir(p37aDir, { recursive: true });
      await zoom.goto(page.url());
      await creatorMenu(zoom).waitFor();
      await creatorAction(zoom, "从 Markdown 创建");
      const dialog = zoom.getByRole("dialog", { name: "从 Markdown 创建阅读课" });
      await dialog.waitFor();
      await dialog.getByLabel("Markdown 原文").fill(
        "# 如何读懂一次 HTTP 请求\n\n导语：本课带你辨认请求与响应。\n\n## 先找方法和目标\n\n```http\nGET /guide?lang=zh HTTP/1.1\n# 注释不拆章\n```\n\n先圈出方法 GET。\n\n## 用状态码决定下一步\n\n状态码 404 表示未找到目标资源。",
      );
      await button(dialog, "预览拆章").click();
      await dialog.getByRole("list", { name: "拆章预览列表" }).waitFor();
      const [dpr, fitsDoc, fitsDialog] = await zoom.evaluate(() => {
        const dlg = document.querySelector(".app-dialog.is-markdown-import");
        return [
          devicePixelRatio,
          document.documentElement.scrollWidth <= innerWidth,
          dlg ? dlg.scrollWidth <= dlg.clientWidth + 1 && dlg.getBoundingClientRect().right <= innerWidth + 1 : false,
        ];
      });
      assert.equal(dpr, 1.25);
      assert.equal(fitsDoc, true, "P37-A native 125% must have zero horizontal overflow");
      assert.equal(fitsDialog, true, "P37-A Markdown dialog must fit cleanly at native 125% zoom");
      const capture = await context.newCDPSession(zoom);
      await writeFile(
        join(p37aDir, "p37a-preview-native-125.png"),
        Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"),
      );
      console.log("P37-A Edge native 125% zoom check passed");
      return;
    }
    if (process.argv.includes("--p34-b")) {
      const p34bDir = resolve("test-results", "p34-b");
      await mkdir(p34bDir, { recursive: true });
      await zoom.goto(page.url());
      await zoom.locator(".tutor-code-block pre").first().waitFor();
      const [dpr, fitsDoc, preScrollable, cardFits] = await zoom.evaluate(() => {
        const pre = document.querySelector(".tutor-code-block pre");
        const card = document.querySelector(".tutor-turn[data-latest='true'] .tutor-card");
        const tutorEl = document.querySelector("aside.tutor");
        return [
          devicePixelRatio,
          document.documentElement.scrollWidth <= innerWidth,
          pre ? pre.scrollWidth > pre.clientWidth : false,
          card && tutorEl ? card.getBoundingClientRect().right <= tutorEl.getBoundingClientRect().right + 1 : false,
        ];
      });
      assert.equal(dpr, 1.25);
      assert.equal(fitsDoc, true, "P34-B native 125% must have zero horizontal overflow");
      assert.equal(preScrollable, true, "P34-B fenced long code block must preserve horizontal scroll at 125% zoom");
      assert.equal(cardFits, true, "P34-B tutor reply card must fit inside sidebar at 125% zoom");
      const capture = await context.newCDPSession(zoom);
      await writeFile(
        join(p34bDir, "p34b-native-125.png"),
        Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"),
      );
      console.log("P34-B Edge native 125% zoom check passed");
      return;
    }
    if (process.argv.includes("--p34-a")) {
      const p34Dir = resolve("test-results", "p34-a");
      await mkdir(p34Dir, { recursive: true });
      await zoom.goto(page.url());
      await zoom.locator(".node-selfcheck-btn").waitFor();
      await zoom.locator(".node-selfcheck-btn").press("Enter");
      await zoom.locator(".tutor-selfcheck-card").waitFor();
      const [dpr, fitsDoc, fitsCard] = await zoom.evaluate(() => {
        const card = document.querySelector(".tutor-selfcheck-card");
        return [
          devicePixelRatio,
          document.documentElement.scrollWidth <= innerWidth,
          card ? card.scrollWidth <= card.clientWidth + 1 : false,
        ];
      });
      assert.equal(dpr, 1.25);
      assert.equal(fitsDoc, true, "P34-A native 125% must have zero horizontal overflow");
      assert.equal(fitsCard, true, "P34-A selfcheck card must fit cleanly at 125% zoom");
      const capture = await context.newCDPSession(zoom);
      await writeFile(
        join(p34Dir, "p34a-native-125.png"),
        Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"),
      );
      console.log("P34-A Edge native 125% zoom check passed");
      return;
    }
    if (process.argv.includes("--p33-supplement")) {
      await zoom.goto(service.base);
      const layout = await measureCourseGuide(zoom, "native-125");
      assert.equal(layout.zoom, 1.25);
      const summary = zoom.locator(".progressive-hints > summary");
      await summary.press("Enter");
      await button(zoom.locator(".progressive-hints"), "显示提示 1 / 3").waitFor();
      await summary.press("Space");
      assert.equal(await zoom.locator(".progressive-hints").getAttribute("open"), null);
      await summary.and(zoom.locator(":focus-visible")).waitFor();
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, "guide-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      return layout;
    }
    if (process.argv.includes("--p33") || process.argv.includes("--p33-before")) {
      const result = await measureP33Reading(zoom, service, "native125");
      assert.ok(result.every(entry => entry.zoom === 1.25));
      return result;
    }
    if (process.argv.includes("--p31") || process.argv.includes("--p32")) {
      const phase = process.argv.includes("--p32") ? "p32" : "p31";
      await zoom.goto(page.url());
      await button(zoom, "运行测试").press("Enter");
      const preflight = zoom.getByRole("region", { name: "确认运行自编 Python 测试" });
      await preflight.getByText("发现需要核对的操作").waitFor();
      await preflight.scrollIntoViewIfNeeded();
      assert.deepEqual(await zoom.evaluate(() => [
        devicePixelRatio, document.documentElement.scrollWidth <= innerWidth,
      ]), [1.25, true]);
      assert.ok(await preflight.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, `${phase}-native-125.png`),
        Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      const cancel = button(preflight, "取消");
      await cancel.scrollIntoViewIfNeeded();
      assert.ok(await cancel.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }));
      await writeFile(join(screenshots, `${phase}-native-125-actions.png`),
        Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      await cancel.press("Enter");
      await preflight.waitFor({ state: "hidden" });
      console.log(`${phase} Edge native 125% and keyboard cancel passed`);
      return;
    }
    if (process.argv.includes("--p30")) {
      await zoom.goto(service.base + "/#/zone/agent-development/course/mini-agent/messages");
      await zoom.getByLabel("调用方式").waitFor();
      await verifyTutorHeader(zoom);
      assert.equal(await zoom.evaluate(() => devicePixelRatio), 1.25);
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, "native-125.png"),
        Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      return;
    }
    if (process.argv.includes("--p28")) {
      await zoom.goto(service.base);
      await button(zoom, "打开 loop.py").waitFor();
      const railToggle = zoom.getByRole("button", { name: "收起目录栏", exact: true });
      const rightToggle = zoom.getByRole("button", { name: "收起导师栏", exact: true });
      await railToggle.waitFor();
      await rightToggle.waitFor();
      assert.deepEqual(
        await zoom.evaluate(() => [devicePixelRatio, document.documentElement.scrollWidth <= innerWidth]),
        [1.25, true],
      );
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, "p28-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      await button(zoom, "课程与内容").click();
      const backupSection = await openContentTask(zoom, "数据备份");
      await backupSection.waitFor();
      await button(backupSection, "导出学习库备份").click();
      await backupSection.getByRole("group", { name: "确认导出学习库备份" }).waitFor();
      await backupSection.scrollIntoViewIfNeeded();
      assert.deepEqual(
        await zoom.evaluate(() => [devicePixelRatio, document.documentElement.scrollWidth <= innerWidth]),
        [1.25, true],
      );
      await writeFile(join(screenshots, "p28-backup-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      console.log("P28 Edge native 125% passed");
      return;
    }
    if (process.argv.includes("--p27")) {
      await zoom.goto(`${service.base}/#/zone/vibe-coding/course/vibe-coding-starter/spec-first`);
      await zoom.getByRole("heading", { name: "用清晰规格启动 AI 协作", exact: true }).waitFor();
      await zoom.locator(".tutor-response .md-table-wrap table").waitFor();
      assert.deepEqual(
        await zoom.evaluate(() => [devicePixelRatio, document.documentElement.scrollWidth <= innerWidth]),
        [1.25, true],
      );
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, "p27-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      console.log("P27 Edge native 125% passed");
      return;
    }
    if (process.argv.includes("--p26")) {
      await zoom.goto(`${service.base}/#/zone/agent-development/node/agent-development/messages`);
      const zoomNode = zoom.getByRole("region", { name: "知识点学习：消息" });
      await zoomNode.getByRole("heading", { name: "消息", exact: true, level: 1 }).waitFor();
      await zoomNode.getByRole("tab", { name: "我的笔记" }).click();
      await zoomNode.locator(".node-study-personal").waitFor();
      assert.deepEqual(
        await zoom.evaluate(() => [devicePixelRatio, document.documentElement.scrollWidth <= innerWidth]),
        [1.25, true],
      );
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, "p26-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      console.log("P26 Edge native 125% and keyboard passed");
      return;
    }
    if (process.argv.includes("--p23")) {
      await zoom.goto(service.base);
      await button(zoom, "打开 loop.py").waitFor();
      await button(zoom, "项目读码").press("Enter");
      await button(zoom, "确认读取").waitFor();
      assert.deepEqual(await zoom.evaluate(() => [devicePixelRatio, document.documentElement.scrollWidth <= innerWidth]), [1.25, true]);
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, "read-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      await button(zoom, "本机目录").press("Enter");
      await zoom.getByLabel("本机只读目录路径").fill(join(data, "agent-playground"));
      await button(zoom, "确认读取").press("Enter");
      await zoom.getByRole("heading", {name:"项目预览"}).waitFor();
      await writeFile(join(screenshots, "preview-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      await verifyCandidate(zoom);
      await zoom.keyboard.press("Escape");
      await button(zoom, "课程与内容").press("Enter");
      await verifyZoneMenu(zoom, async () => {
        assert.deepEqual(await zoom.evaluate(() => [devicePixelRatio, document.documentElement.scrollWidth <= innerWidth]), [1.25, true]);
        await writeFile(join(screenshots, "catalog-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      });
      console.log("P23 Edge native 125% and keyboard passed");
      return;
    }
    if (process.argv.includes("--p22")) {
      await zoom.goto(service.base);
      await button(zoom, "打开 loop.py").press("Enter");
      await button(zoom, "运行测试").press("Enter");
      const recap = zoom.locator(".practice-recap");
      await recap.scrollIntoViewIfNeeded();
      assert.deepEqual(await zoom.evaluate(() => [devicePixelRatio, document.documentElement.scrollWidth <= innerWidth]), [1.25, true]);
      const capture = await context.newCDPSession(zoom);
      await writeFile(join(screenshots, "recap-native-125.png"), Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
      console.log("P22 Edge native 125% and keyboard passed");
      return;
    }
    if (process.argv.includes("--p21-d")) {
      await zoom.goto(service.base);
      await button(zoom, "知识关系图谱").press("Enter");
      await selectGraphSession(zoom);
      const point = await graphPoint(zoom, "edge-native-125");
      assert.ok(point.ratio === 1.25 && point.visible && point.focused && !point.overflow, JSON.stringify(point));
      return;
    }
    if (process.argv.includes("--p19-d")) {
      await zoom.goto(page.url());
      await button(zoom, "编辑教材").press("Enter");
      await zoom.getByLabel("知识点正文").fill("临时编辑");
      await button(zoom, "返回知识图谱").press("Enter");
      await zoom.getByRole("dialog", {name:"处理未保存编辑"}).waitFor();
      assert.deepEqual(await zoom.evaluate(() => [devicePixelRatio, getComputedStyle(document.body).zoom,
        document.documentElement.scrollWidth <= innerWidth, document.activeElement.textContent]), [1.25, "1", true, "继续编辑"]);
      const capture = await context.newCDPSession(zoom);
      const {data: png} = await capture.send("Page.captureScreenshot", {format:"png"});
      await writeFile(join(screenshots,"edit-edge-native-125.png"), Buffer.from(png,"base64"));
      await zoom.keyboard.press("Escape");
      assert.equal(await zoom.getByLabel("知识点正文").inputValue(), "临时编辑");
      console.log("P19-D Edge 125% keyboard and edit guard passed", service.base);
      return;
    }
    await zoom.goto(service.base);
    await button(zoom, "课程与内容").press("Enter");
    await creatorAction(zoom, "新建阅读课", true);
    await button(zoom, "课程设置").waitFor();
    await button(zoom, "问 Agent").press("Enter");
    assert.deepEqual(await zoom.evaluate(() => ({ ratio: devicePixelRatio, css: getComputedStyle(document.body).zoom,
      fits: document.documentElement.scrollWidth <= innerWidth })), { ratio: 1.25, css: "1", fits: true });
    await zoom.waitForFunction(() => document.activeElement?.closest(".author-chat") && document.activeElement.matches("textarea"));
    const capture = await context.newCDPSession(zoom);
    const { data: png } = await capture.send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(screenshots, "author-edge-native-125.png"), Buffer.from(png, "base64"));
    console.log("P8 Edge native 125% passed", service.base);
  } finally {
    await context.close();
  }
}

async function panelTiming(page) {
  return page.evaluate(async () => {
    const button = document.querySelector(".author-ask");
    const panel = document.querySelector(".author-chat-shell");
    const nextFrame = () => new Promise(requestAnimationFrame);
    const longTasks = [];
    const observer = new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((entry) => entry.duration)));
    observer.observe({ type: "longtask" });
    async function travel(open) {
      const start = performance.now();
      const times = [start];
      button.click();
      let motion;
      for (let i = 0; i < 120; i++) {
        times.push(await nextFrame());
        motion ??= panel.getAnimations()[0];
        if (motion && (open ? !panel.getAnimations().length : panel.hidden)) break;
      }
      if (!motion || (open ? panel.hidden : !panel.hidden)) throw new Error("Panel did not settle");
      const gaps = times.slice(1).map((time, index) => time - times[index]).sort((a, b) => a - b);
      return { wallMs: Math.round(times.at(-1) - start), frames: gaps.length,
        p95GapMs: Math.round(gaps[Math.ceil(gaps.length * .95) - 1] * 10) / 10,
        largestGapMs: Math.round(gaps.at(-1) * 10) / 10,
        durationMs: motion.effect.getTiming().duration, from: motion.effect.getKeyframes()[0].transform };
    }
    const opening = await travel(true);
    const closing = await travel(false);
    button.click();
    for (let i = 0; i < 5; i++) await nextFrame();
    const original = panel.getAnimations()[0];
    button.click();
    await nextFrame(); await nextFrame();
    const reverse = panel.getAnimations()[0];
    const continuouslyVisible = !panel.hidden;
    button.click();
    await nextFrame(); await nextFrame();
    const forwardAgain = panel.getAnimations()[0];
    for (let i = 0; i < 30 && panel.getAnimations().length; i++) await nextFrame();
    const result = { opening, closing, reversedSameAnimation: Boolean(original && original === reverse && reverse === forwardAgain),
      continuouslyVisible, longTasksMs: longTasks, settledOpen: !panel.hidden && !panel.inert };
    observer.disconnect();
    return result;
  });
}

async function verifyVisual(service) {
  const page = await pair(service);
  await button(page, "返回学习位置").press("Enter");
  const workbench = page.locator(".chapter-track");
  await page.locator(".editor .monaco-editor").first().waitFor();
  await workbench.evaluate((list) => Promise.all(list.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  const markerPosition = (track) => track.evaluate(async (list) => {
    const motion = list.getAnimations({ subtree: true }).find((animation) => animation.transitionProperty === "transform");
    const durationMs = motion?.effect.getTiming().duration ?? 0;
    await motion?.finished;
    const style = getComputedStyle(list, "::before");
    const selection = list.querySelector("[data-chapter-active=true]").getBoundingClientRect();
    return { durationMs, topErrorPx: Math.abs(list.getBoundingClientRect().top + new DOMMatrixReadOnly(style.transform).m42 - selection.top),
      heightErrorPx: Math.abs(parseFloat(style.height) - selection.height) };
  });
  const loop = button(page, "02　Agent Loop");
  function assertMarker(metric, durationMs) {
    assert.equal(metric.durationMs, durationMs);
    assert.ok(metric.topErrorPx <= 1 && metric.heightErrorPx <= 1, JSON.stringify(metric));
  }
  await loop.click();
  const workbenchMouse = await markerPosition(workbench);
  assertMarker(workbenchMouse, 190);
  assert.equal(await loop.getAttribute("aria-pressed"), "true");
  const tools = button(page, "03　实现工具调用");
  await tools.press("Enter");
  const workbenchKeyboard = await markerPosition(workbench);
  assertMarker(workbenchKeyboard, 190);
  assert.equal(await tools.getAttribute("aria-pressed"), "true");
  await page.screenshot({ path: join(screenshots, "learning-directory.png") });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loop.press("Enter");
  const workbenchReduced = await markerPosition(workbench);
  assertMarker(workbenchReduced, 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await button(page, "课程与内容").press("Enter");
  const root = resolve("content/project-packs/agent-trace");
  const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
  const material = await readFile(join(root, manifest.starter), "utf8");
  const health = await page.request.get(service.base + "/api/health");
  const headers = { Origin: service.base, "X-CSRF-Token": (await health.json()).csrf };
  const draftPath = service.base + "/api/author/drafts";
  const createdResponse = await page.request.post(draftPath, { headers, data: {} });
  assert.equal(createdResponse.status(), 200);
  const created = await createdResponse.json();
  const chapters = await Promise.all(manifest.lessons.map(async (lesson) => ({ id: lesson.id, title: lesson.title,
    objective: lesson.objective, knowledgeIds: lesson.knowledgeIds, markdown: await readFile(join(root, lesson.document), "utf8") })));
  const doc = { ...created.document, title: manifest.title, objective: "读懂一次 Agent 调用", material,
    source: manifest.source, rights: manifest.rights, chapters };
  const saved = await page.request.post(draftPath + "/" + created.id, { headers, data: { revision: 1, document: doc } });
  assert.equal(saved.status(), 200, await saved.text());
  await page.reload();
  await button(page, "课程与内容").click();
  await page.getByRole("heading", { name: "课程与内容", level: 1 }).waitFor();
  await openContentTask(page, "编课草稿");
  await button(page, "继续编课").click();
  await page.setViewportSize({ width: 1440, height: 960 });
  // P14-A: draft with populated document.material auto-expands 高级：共享阅读材料 in 课程设置.
  await button(page, "课程设置").click();
  const populatedDrawer = page.getByRole("complementary", { name: "课程设置" });
  await populatedDrawer.waitFor();
  assert.notEqual(await populatedDrawer.locator(".author-advanced-material").getAttribute("open"), null);
  await button(populatedDrawer, "关闭设置").click();
  const second = button(page, "02　定位工具结果");
  await second.press("Enter");
  await page.getByText("工具结果", { exact: true }).waitFor();
  const authorMode = page.locator(".author-modes button[aria-pressed=true]");
  await authorMode.hover();
  assert.equal(await authorMode.evaluate((node) => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
  assert.equal(await authorMode.evaluate((node) => getComputedStyle(node).borderBottomColor), "rgb(15, 118, 110)");
  assert.equal(await authorMode.evaluate((node) => getComputedStyle(node).borderTopColor), "rgba(0, 0, 0, 0)");
  await authorMode.press("Tab");
  const trace = page.locator(".author-trace");
  assert.deepEqual(await trace.locator("line").evaluateAll((lines) => lines.map((line) => [line.getAttribute("y1"), line.getAttribute("y2")])),
    [["17.5", "52.5"], ["52.5", "17.5"]]);
  assert.equal(await trace.locator('line[data-pair="1"]').evaluate((line) => getComputedStyle(line).stroke), "rgb(194, 65, 12)");
  assert.equal(await page.locator(".author-material").evaluate((node) => getComputedStyle(node).opacity), "1");
  assert.equal(await page.locator(".author-trial-action").count(), 0);
  assert.equal(await page.locator(".author-back").evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(255, 255, 255)");
  assert.deepEqual(await page.locator(".author-outline ol").evaluate((list) => {
    const style = getComputedStyle(list, "::before");
    return { background: style.backgroundColor, borderLeftWidth: style.borderLeftWidth };
  }), { background: "rgb(255, 255, 255)", borderLeftWidth: "1px" });
  assert.equal(await page.locator(".author-readiness li").count(), 4);
  assert.equal(await page.locator(".author-editor-snippets button").count(), 4);
  await page.evaluate(() => { document.activeElement.blur(); window.scrollTo(0, 0); });
  await page.screenshot({ path: join(screenshots, "desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await authorMode.evaluate((node) => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
  await page.screenshot({ path: join(screenshots, "mobile.png") });
  const mobile = await panelTiming(page);
  await button(page, "返回正文").press("Enter");
  await page.locator(".author-chat-shell").waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 1440, height: 960 });
  const desktop = await panelTiming(page);
  for (const [timing, offset] of [[mobile, "translateY(8px)"], [desktop, "translateX(16px)"]]) {
    assert.equal(timing.opening.from, offset);
    assert.equal(timing.opening.durationMs, 200);
    assert.ok(timing.opening.wallMs >= 175 && timing.opening.wallMs < 550);
    assert.ok(timing.closing.wallMs >= 115 && timing.closing.wallMs < 500);
    assert.ok(timing.reversedSameAnimation && timing.continuouslyVisible && timing.settledOpen, JSON.stringify(timing));
  }
  const chat = page.getByRole("complementary", { name: "问 Agent" });
  const startQuestion = "我应该从轨迹里的哪一条记录开始核对？";
  await chat.getByLabel("编课问题").fill(startQuestion);
  let begin;
  const gate = new Promise((resume) => { begin = resume; });
  await page.route("**/api/author/drafts/*/tasks", async (route) => { await gate; await route.continue(); }, { times: 1 });
  await button(chat, "发送编课问题").press("Enter");
  const waiting = chat.getByText("正在回答…", { exact: true });
  try {
    await waiting.waitFor();
    assert.equal(await waiting.evaluate((node) => getComputedStyle(node).animationName), "author-sheen");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(screenshots, "agent-waiting.png") });
    await button(chat, "取消编课问答").press("Enter");
  } finally { begin(); }
  await waiting.waitFor({ state: "hidden" });
  await chat.getByRole("alert").getByText(/已取消/).waitFor();

  await chat.getByLabel("编课问题").press("Escape");
  await page.locator(".author-chat-shell").waitFor({ state: "hidden" });
  assert.ok(await button(page, "问 Agent").evaluate((node) => node === document.activeElement));
  await button(page, "试学本章").press("Enter");
  await page.locator(".author-trial").waitFor();
  const first = button(page, "01　找到首次响应");
  const marker = await page.locator(".author-outline ol").evaluate(async (list) => {
    const first = list.querySelector("button");
    const before = getComputedStyle(list, "::before").transform;
    const start = performance.now();
    first.click();
    await new Promise(requestAnimationFrame);
    const motion = list.getAnimations({ subtree: true }).find((animation) => animation.transitionProperty === "transform");
    await motion?.finished;
    const style = getComputedStyle(list, "::before");
    const selected = list.querySelector("[aria-current=step]").getBoundingClientRect();
    const top = list.getBoundingClientRect().top + new DOMMatrixReadOnly(style.transform).m42;
    return { durationMs: motion?.effect.getTiming().duration, wallMs: Math.round(performance.now() - start),
      before, after: style.transform, topErrorPx: Math.abs(top - selected.top),
      heightErrorPx: Math.abs(parseFloat(style.height) - selected.height) };
  });
  assert.equal(marker.durationMs, 190);
  assert.notEqual(marker.before, marker.after);
  assert.ok(marker.topErrorPx <= 1 && marker.heightErrorPx <= 1, JSON.stringify(marker));
  assert.equal(await first.getAttribute("aria-current"), "step");
  await page.keyboard.press("ArrowDown");
  await first.focus();
  await page.keyboard.press("ArrowDown");
  assert.ok(await second.evaluate((node) => node === document.activeElement));
  await page.keyboard.press("Enter");
  await button(page, "trace.txt，查看完整原稿").press("Enter");
  await trace.getByLabel("完整原稿").getByText(/09.*run.end/).waitFor();
  await button(page, "trace.txt，查看完整原稿").press("Enter");
  await page.locator(".author-outline ol").evaluate((list) =>
    Promise.all(list.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
  await page.screenshot({ path: join(screenshots, "trial.png") });

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.locator(".author-outline ol").evaluate((node) => getComputedStyle(node, "::before").transitionProperty);
  assert.equal(reduced, "none");
  await button(page, "返回编辑").press("Enter");
  await button(page, "问 Agent").press("Enter");
  assert.equal(await page.locator(".author-chat-shell").evaluate((node) => node.getAnimations().length), 0);
  let resume;
  const paused = new Promise((resolve) => { resume = resolve; });
  await page.route("**/api/author/drafts/*/tasks", async (route) => { await paused; await route.continue(); }, { times: 1 });
  await button(chat, "发送编课问题").press("Enter");
  try {
    await waiting.waitFor();
    assert.equal(await waiting.evaluate((node) => getComputedStyle(node).animationName), "none");
  } finally { resume(); }
  await waiting.waitFor({ state: "hidden" });
  await button(chat, "复制回答").waitFor();
  await chat.getByLabel("编课问题").fill("私有问答离场前的未发送内容");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await button(page, "试学本章").press("Enter");
  assert.equal(await page.getByText("私有问答离场前的未发送内容", { exact: true }).count(), 0);
  assert.equal(await page.locator(".author-chat").count(), 0);
  await button(page, "返回编辑").press("Enter");
  await page.waitForFunction(() => document.activeElement?.textContent === "试学本章");
  await button(page, "问 Agent").press("Enter");
  assert.equal(await chat.getByLabel("编课问题").inputValue(), "私有问答离场前的未发送内容");
  await button(chat, "返回正文").press("Enter");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "本章正文");
  const body = page.getByLabel("本章正文");
  await body.fill("```md\n### 提示\n```\n\n### 自查与参考答案\n\n参考文本\n\n### 后续小节\n\n保留在折叠外。");
  await button(page, "试学本章").press("Enter");
  const reading = page.getByRole("region", { name: "试学章节" });
  await reading.locator("pre code").getByText("### 提示", { exact: true }).waitFor();
  await reading.getByText("保留在折叠外。", { exact: true }).waitFor();
  assert.equal(await reading.getByText("参考文本", { exact: true }).isVisible(), false);
  const timings = { desktop, mobile, marker, learningDirectory: { mouse: workbenchMouse, keyboard: workbenchKeyboard, reduced: workbenchReduced },
    reducedMotion: true, browser: browser.version(),
    method: "Edge headless. performance.now from click to settled DOM, requestAnimationFrame gaps during traversal, PerformanceObserver longtask. Mobile is 390×844 viewport emulation." };
  await writeFile(join(screenshots, "motion.json"), JSON.stringify(timings, null, 2) + "\n");
  console.log("Author visual and motion passed", JSON.stringify(timings));
}

async function verifyWorkbench(service) {
  const page = workbenchBaseline ? await pair(service, false) :
    await (await browser.newContext({ viewport: { width: 1440, height: 960 } })).newPage();
  const paints = {};
  async function capture(name, surface = "html", background = "rgb(250, 249, 247)") {
    const apply = (selector) => page.locator(selector).evaluate((node) => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color, scheme: style.colorScheme };
    });
    assert.deepEqual(await apply("html"), { background: "rgb(250, 249, 247)", color: "rgb(24, 24, 27)", scheme: "light" });
    const paint = await apply(surface);
    assert.equal(paint.scheme, "light", name);
    assert.equal(paint.background, background, name);
    paints[name] = paint;
    await page.screenshot({ path: join(screenshots, name + ".png"), animations: "disabled" });
  }
  if (!workbenchBaseline) {
    let finish;
    const check = new Promise((resolveCheck) => { finish = resolveCheck; });
    await page.route("**/api/health", async (route) => { await check; await route.abort("failed"); }, { times: 1 });
    try {
      await page.goto(service.base);
      await page.getByRole("status").filter({ hasText: "正在检查本机连接…" }).waitFor();
      await capture("connection-loading", ".pair", "rgb(255, 255, 255)");
    } finally { finish(); }
    await page.getByRole("heading", { name: "无法连接 DevLearn" }).waitFor();
    await capture("connection-error");
    await button(page, "重试连接").press("Enter");
    const code = page.getByLabel("一次性配对码");
    await code.waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "pair-code-input");
    assert.equal(await page.locator(".pair-count").textContent(), "0 / 16");
    await capture("pairing", ".pair", "rgb(255, 255, 255)");
    await code.fill("12345");
    await button(page, "连接").press("Enter");
    await page.getByRole("status").filter({ hasText: /配对码格式有误/ }).waitFor();
    assert.equal(await code.getAttribute("aria-invalid"), "true");
    await capture("pairing-invalid");
    await code.fill("AAAAAAAAAAAAAAAA");
    await button(page, "连接").press("Enter");
    await page.getByRole("status").filter({ hasText: /配对未成功/ }).waitFor();
    await capture("pairing-rejected");
    let finishCourse;
    const waitForCourse = new Promise((resolveCourse) => { finishCourse = resolveCourse; });
    await page.route("**/api/projects/mini-agent?*", async (route) => {
      await waitForCourse;
      await route.fulfill({ status: 503, json: { detail: "验收用课程读取失败" } });
    }, { times: 1 });
    try {
      await code.fill(` ${service.code.slice(0, 8)}  ${service.code.slice(8)} `);
      assert.equal(await code.inputValue(), service.code);
      assert.equal(await page.locator(".pair-count").textContent(), "16 / 16");
      await button(page, "连接").press("Enter");
      await page.getByRole("status").filter({ hasText: "正在加载课程…" }).waitFor();
      await capture("course-loading");
    } finally { finishCourse(); }
    await page.getByRole("alert").getByText("验收用课程读取失败").waitFor();
    await capture("course-error");
    await button(page, "重新加载课程").press("Enter");
  }
  const assets = [];
  const html = await (await page.request.get(service.base)).text();
  for (const [, asset] of html.matchAll(/(?:src|href)="\/(assets\/index-[^"/]+\.(?:js|css))"/g)) {
    const response = await page.request.get(`${service.base}/${asset}`);
    assert.equal(response.status(), 200);
    const served = await response.body();
    assert.deepEqual(served, await readFile(join(resolve(process.argv[2]), asset)));
    assets.push({ asset, sha256: createHash("sha256").update(served).digest("hex") });
  }
  assert.equal(assets.length, 2);
  const assetDir = join(resolve(process.argv[2]), "assets");
  const fontFiles = (await readdir(assetDir)).filter((name) => name.endsWith(".woff2"));
  assert.ok(fontFiles.length >= 1, `Expected bundled .woff2 fonts, found: ${fontFiles.join(", ")}`);
  let fontBytes = 0;
  for (const name of fontFiles) fontBytes += (await stat(join(assetDir, name))).size;
  assert.ok(fontBytes > 0 && fontBytes <= 120 * 1024, `Unexpected font bundle size: ${fontBytes} bytes`);
  const viewportFits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll(".shell .pane")].filter((panel) => panel.clientWidth)
      .every((panel) => panel.scrollWidth <= panel.clientWidth + 1));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  await page.locator(".tutor").getByText("已关联 · 消息与单次调用", { exact: true }).waitFor();
  const theme = await page.evaluate(() => Object.fromEntries([".shell", ".rail", ".lesson", ".mentor"].map((key) => {
    const style = getComputedStyle(document.querySelector(key));
    return [key, { background: style.backgroundColor, color: style.color, scheme: style.colorScheme }];
  })));
  assert.ok(await viewportFits());
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForFunction(() => {
    const chapterTrack = document.querySelector(".chapter-track");
    const active = chapterTrack?.querySelector("[data-chapter-active=true]");
    return active && Math.abs(parseFloat(getComputedStyle(chapterTrack, "::before").height) - active.offsetHeight) <= 1;
  });
  assert.equal(await page.locator(".lesson button.primary:visible").innerText(), "打开 loop.py");
  await page.screenshot({ path: join(screenshots, "desktop-first-lesson.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(screenshots, "mobile-first-lesson.png") });
  assert.ok(await viewportFits());
  if (workbenchBaseline) {
    await writeFile(join(screenshots, "proof.json"), JSON.stringify({ assets, theme, entry: service.base }, null, 2));
    console.log("Baseline Mini Agent default first lesson captured", service.base, browser.version());
    return;
  }
  assert.deepEqual(theme[".shell"], { background: "rgb(250, 249, 247)", color: "rgb(24, 24, 27)", scheme: "light" });
  assert.equal(theme[".rail"].background, "rgb(243, 242, 238)");
  assert.equal(theme[".mentor"].background, "rgb(243, 242, 238)");
  const mobilebar = page.getByRole("group", { name: "学习工作台面板" });
  for (const [name, target] of [["章节", ".rail"], ["导师", ".mentor"], ["学习", ".lesson"]]) {
    const item = button(mobilebar, name);
    await item.press("Enter");
    await page.locator(`${target}.mobile-active`).waitFor();
    assert.equal(await item.getAttribute("aria-pressed"), "true");
    assert.equal(await item.evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(230, 244, 241)");
    assert.ok(await viewportFits());
    if (name === "导师") await page.screenshot({ path: join(screenshots, "mobile-tutor.png") });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  const typographyCheck = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const heading = document.querySelector(".workbench-chapter h1");
    return {
      fsXl: root.getPropertyValue("--fs-xl").trim(),
      fontMono: root.getPropertyValue("--font-mono").trim(),
      h1Size: heading ? getComputedStyle(heading).fontSize : "",
      pillDots: document.querySelectorAll(".knowledge-links .knowledge-pill .knowledge-pill-dot").length,
    };
  });
  assert.equal(typographyCheck.fsXl, "28px", JSON.stringify(typographyCheck));
  assert.match(typographyCheck.fontMono, /JetBrains Mono/, JSON.stringify(typographyCheck));
  assert.equal(typographyCheck.h1Size, "28px", JSON.stringify(typographyCheck));
  assert.ok(typographyCheck.pillDots >= 1, JSON.stringify(typographyCheck));
  // P12-A: compact single-row Meta Strip and deduplicated workspace binding CTA.
  const metaStripHeight = await page.locator(".lesson-meta-strip").evaluate((node) => Math.round(node.getBoundingClientRect().height));
  assert.ok(metaStripHeight <= 56, `Expected compact Meta Strip <= 56px, got ${metaStripHeight}`);
  assert.equal(await page.locator(".resource-strip").count(), 0);
  assert.equal(await page.locator(".project-digest-bar").count(), 0);
  assert.equal(await button(page, "配置练习目录").count(), 0);
  // P12-B: unbound Mini Agent hides standalone 测试 tab; knowledge pill opens in-place quick card.
  assert.equal(await button(page, "测试").count(), 0);
  const firstKnowledgePill = page.locator(".knowledge-links .knowledge-pill").first();
  await firstKnowledgePill.click();
  const quickConceptCard = page.locator(".concept-quick-card");
  await quickConceptCard.waitFor();
  await quickConceptCard.getByRole("button", { name: "打开完整微课", exact: true }).waitFor();
  await quickConceptCard.getByRole("button", { name: "在图谱中定位", exact: true }).waitFor();
  await page.screenshot({ path: join(screenshots, "p12b-concept-quick-card.png") });
  await page.keyboard.press("Escape");
  await quickConceptCard.waitFor({ state: "hidden" });
  assert.ok(await firstKnowledgePill.evaluate((node) => node === document.activeElement));
  await firstKnowledgePill.click();
  await quickConceptCard.waitFor();
  await quickConceptCard.getByRole("button", { name: "打开完整微课", exact: true }).click();
  await page.locator(".node-study").waitFor();
  await button(page, "学习").click();
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  await firstKnowledgePill.click();
  await quickConceptCard.waitFor();
  await quickConceptCard.getByRole("button", { name: "在图谱中定位", exact: true }).click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await button(page, "返回课程").click();
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  const first = button(page, "01　消息与单次调用");
  const second = button(page, "02　Agent Loop");
  await second.click();
  await page.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
  const track = page.locator(".chapter-track");
  assert.equal(await track.evaluate((node) => getComputedStyle(node, "::before").backgroundColor), "rgb(230, 244, 241)");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await first.press("Enter");
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  const marker = await track.evaluate((node) => {
    const style = getComputedStyle(node, "::before");
    const active = node.querySelector("[data-chapter-active=true]").getBoundingClientRect();
    return { transition: style.transitionProperty, errorPx: Math.abs(node.getBoundingClientRect().top +
      new DOMMatrixReadOnly(style.transform).m42 - active.top) };
  });
  assert.equal(marker.transition, "none");
  assert.ok(marker.errorPx <= 1);
  assert.ok(await first.evaluate((node) => node === document.activeElement && node.matches(":focus-visible") &&
    getComputedStyle(node).outlineColor === "rgb(15, 118, 110)"));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const hintsRegion = page.locator(".progressive-hints");
  await hintsRegion.locator("summary").press("Enter");
  assert.equal(await hintsRegion.locator(".progressive-hints-list li").count(), 0);
  await button(hintsRegion, "显示提示 1 / 3").click();
  assert.equal(await hintsRegion.locator(".progressive-hints-list li").count(), 1);
  await hintsRegion.getByText("已查看 1 / 3 级", { exact: true }).waitFor();
  await button(hintsRegion, "显示提示 2 / 3").click();
  assert.equal(await hintsRegion.locator(".progressive-hints-list li").count(), 2);
  await button(hintsRegion, "显示提示 3 / 3").click();
  assert.equal(await hintsRegion.locator(".progressive-hints-list li").count(), 3);
  await hintsRegion.getByText("已查看全部 3 级提示", { exact: true }).waitFor();
  await hintsRegion.locator("summary").press("Space");
  assert.equal(await hintsRegion.locator(".progressive-hints-list").isVisible(), false);
  await hintsRegion.getByText("已查看 3 / 3 级", { exact: true }).waitFor();
  await page.locator(".course-progress").waitFor();
  assert.equal(await page.locator(".course-progress-meta small").textContent(), "0 / 5");
  const shellGeometry = await page.evaluate(() => {
    const header = document.querySelector(".app-header")?.getBoundingClientRect();
    const nav = document.querySelector(".rail-nav")?.getBoundingClientRect();
    const chapters = document.querySelector(".chapter-list")?.getBoundingClientRect();
    return { headerHeight: header ? Math.round(header.height) : 0, navAboveChapters: Boolean(nav && chapters && nav.bottom <= chapters.top + 1) };
  });
  assert.ok(shellGeometry.headerHeight >= 48 && shellGeometry.headerHeight <= 54, JSON.stringify(shellGeometry));
  assert.ok(shellGeometry.navAboveChapters, JSON.stringify(shellGeometry));
  // P17-A: no duplicate "+ 新建专区" button in top .app-header.
  assert.equal(await page.locator(".app-header").getByRole("button", { name: "+ 新建专区" }).count(), 0);
  await page.locator('.lesson-task-card[data-collapsed="false"]').waitFor();
  await page.locator(".editor .monaco-editor").first().waitFor();
  assert.equal(await page.getByLabel("当前练习目录").count(), 0);
  assert.ok(await button(page, "进阶：本机目录练习").isVisible());
  await button(page, "进阶：本机目录练习").click();
  const bindingDialog = page.getByRole("dialog", { name: "进阶：本机目录练习" });
  await bindingDialog.waitFor();
  // P13-B: bind a temporary local folder, verify transparent local-file notice in Guided (simulated & real) vs Assist, then unbind cleanly.
  const localPracticeDir = await mkdtemp(join(tmpdir(), "devlearn-p13b-local-"));
  await bindingDialog.getByLabel("本机绝对路径").fill(localPracticeDir);
  await bindingDialog.getByLabel("绑定方式").selectOption("initialize");
  await button(bindingDialog, "预览绑定").click();
  await button(bindingDialog, "确认绑定").click();
  await bindingDialog.waitFor({ state: "hidden" });
  const tutorBound = page.locator(".tutor");
  const summary = tutorBound.locator(".tutor-attachments summary");
  const inspectAttachments = async () => {
    if (!await summary.evaluate(el => el.parentElement.open)) await summary.press("Enter");
  };
  await inspectAttachments();
  await tutorBound.locator(".tutor-context-chip.is-local-only")
    .getByText("本机文件 · 仅本机离线", { exact: true }).waitFor();
  await tutorBound.getByLabel("调用方式").selectOption("real");
  await tutorBound.locator(".tutor-context-chip.is-external-send")
    .getByText("本机文件 · 仅发送选区/当前片段至 DoCode", { exact: true }).waitFor();
  await tutorBound.getByLabel("教学模式").selectOption("assist");
  assert.equal(await tutorBound.getByLabel("调用方式").count(), 0);
  await tutorBound.locator(".tutor-context-chip.is-local-only")
    .getByText("本机文件 · 仅本机离线", { exact: true }).waitFor();
  await tutorBound.getByLabel("教学模式").selectOption("guided");
  await tutorBound.getByLabel("调用方式").selectOption("simulated");
  await button(page, "编辑").press("Enter");
  const diskEditor = page.locator(".editor .monaco-editor").first();
  await diskEditor.locator(".view-lines").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("# 临时草稿");
  await button(page, "测试").click();
  const diskPanel = page.getByRole("region", {name:"练习测试"});
  await diskPanel.getByText(/请返回编辑/).waitFor();
  assert.ok(await button(diskPanel,"预览本步测试").isDisabled());
  await button(diskPanel,"返回编辑").press("Enter");
  await button(page, "预览保存").click();
  await button(page, "确认保存").click();
  await page.locator(".code-surface-status").filter({hasText:/已保存/}).waitFor();
  await button(page, "测试").click();
  await button(diskPanel, "预览本步测试").click();
  await button(diskPanel, "确认运行测试").click();
  await diskPanel.getByText("检查未通过", {exact:true}).waitFor();
  await page.screenshot({path:join(screenshots,"disk-failure.png")});
  await button(diskPanel, "返回编辑").press("Enter");
  await button(page, "进阶：本机目录练习").click();
  await bindingDialog.waitFor();
  await button(bindingDialog, "解除绑定").click();
  await bindingDialog.waitFor({ state: "hidden" });
  await button(page, "指导").click();
  const tutorPaneInit = page.locator(".tutor");
  await tutorPaneInit.locator(".tutor-brand-badge svg").waitFor();
  assert.equal(await tutorPaneInit.locator(".tutor-offline-banner").count(), 0);
  const statusPill = tutorPaneInit.locator(".tutor-status-pill");
  await statusPill.waitFor();
  assert.equal(await statusPill.getAttribute("data-live"), "false");
  assert.equal(await statusPill.innerText(), "设置");
  assert.equal(await tutorPaneInit.getByLabel("调用方式").inputValue(), "simulated");
  await statusPill.click();
  const tutorSettingsFromPill = page.getByRole("dialog", { name: "导师设置" });
  await tutorSettingsFromPill.waitFor();
  await tutorSettingsFromPill.locator(".settings-credential-pill").getByText("已从环境变量读取密钥", { exact: true }).waitFor();
  await button(tutorSettingsFromPill, "重新检测配置").waitFor();
  await page.keyboard.press("Escape");
  await tutorSettingsFromPill.waitFor({ state: "hidden" });
  await button(tutorPaneInit, "新对话").waitFor();
  const quickPrompts = tutorPaneInit.getByRole("region", { name: "快捷提问" });
  await quickPrompts.waitFor();
  assert.match(await summary.innerText(), /本章正文、本步代码/);
  await inspectAttachments();
  assert.equal(await quickPrompts.locator(".tutor-graph-prompt.is-intent").count(), 2);
  assert.equal(await quickPrompts.locator(".tutor-prompt-icon").count(), 2);
  assert.equal(await quickPrompts.locator(".tutor-prompt-arrow").count(), 2);
  await page.locator(".tutor-context-chip.is-auto-code").getByText("loop.py · 已自动附带本步代码", { exact: true }).waitFor();
  await page.locator(".tutor-context-chip.is-lesson").getByText("附带本章内容", { exact: true }).waitFor();
  assert.equal(await page.locator('.tutor input[type="checkbox"]').count(), 0);
  assert.equal(await page.getByLabel(/审批工具演练|获取本步反馈/).count(), 0);
  assert.ok(await viewportFits());
  const composerBox = await page.locator(".tutor-composer-box").boundingBox();
  const sendBtn = button(tutorPaneInit, "发送提问");
  assert.ok(await sendBtn.isVisible());
  const sendBtnBox = await sendBtn.boundingBox();
  assert.ok(composerBox && sendBtnBox, "Expected tutor composer and send button bounding boxes");
  assert.ok(
    sendBtnBox.x >= composerBox.x - 1
    && sendBtnBox.x + sendBtnBox.width <= composerBox.x + composerBox.width + 1
    && sendBtnBox.y + sendBtnBox.height <= composerBox.y + composerBox.height + 1,
    `Expected 发送提问 button inside .tutor-composer-box, got send=${JSON.stringify(sendBtnBox)} composer=${JSON.stringify(composerBox)}`,
  );
  await page.screenshot({ path: join(screenshots, "p13a-welcome-desktop.png") });
  await button(page, "取消自动附带本步代码").click();
  await page.locator(".tutor-context-bar").getByText(/loop\.py · 第 1 章/).waitFor();
  assert.equal(await page.getByRole("slider").count(), 0);
  const leftSplitter = page.getByRole("separator", { name: "调整导航栏宽度" });
  const rightSplitter = page.getByRole("separator", { name: "调整导师栏宽度" });
  assert.ok(await leftSplitter.isVisible() && await rightSplitter.isVisible());
  const beforeRail = Number(await leftSplitter.getAttribute("aria-valuenow"));
  assert.equal(await button(page, "重置布局").count(), 0);
  await leftSplitter.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(Number(await leftSplitter.getAttribute("aria-valuenow")), beforeRail + 12);
  assert.equal(await page.locator(".rail").evaluate((node) => Math.round(node.getBoundingClientRect().width)), beforeRail + 12);
  await button(page, "重置布局").waitFor();
  await button(page, "重置布局").click();
  assert.equal(Number(await leftSplitter.getAttribute("aria-valuenow")), beforeRail);
  assert.equal(await button(page, "重置布局").count(), 0);
  await leftSplitter.focus();
  await page.keyboard.press("ArrowRight");
  await leftSplitter.dblclick();
  assert.equal(Number(await leftSplitter.getAttribute("aria-valuenow")), beforeRail);
  await button(page, "打开 loop.py").press("Enter");
  const collapsedTaskCard = page.locator('.lesson-task-card[data-collapsed="true"]');
  await collapsedTaskCard.waitFor();
  assert.equal(await collapsedTaskCard.locator(".lesson-task-brief").count(), 0);
  assert.equal((await collapsedTaskCard.textContent())?.includes("明白模型本身不记事"), false);
  await button(collapsedTaskCard, "提示 (0/3)").click();
  await page.locator('.lesson-task-card[data-collapsed="false"]').waitFor();
  await hintsRegion.locator("summary").and(page.locator(":focus")).waitFor();
  assert.equal(await hintsRegion.locator(".progressive-hints-list li").count(), 0);
  await button(hintsRegion, "显示提示 1 / 3").press("Enter");
  await button(page, "收起讲解").click();
  await collapsedTaskCard.waitFor();
  await button(collapsedTaskCard, "提示 (1/3)").waitFor();
  await button(page, "展开完整讲解").click();
  await button(page, "收起讲解").waitFor();
  await button(page, "收起讲解").click();
  await collapsedTaskCard.waitFor();
  const editor = page.locator(".editor .monaco-editor").first();
  await editor.waitFor();
  // P11-A: enlarged editor height, resize handle, and fullscreen coding toggle with Esc focus return.
  const beforeEditorHeight = await page.locator(".code-editor").first().evaluate((node) => Math.round(node.getBoundingClientRect().height));
  assert.ok(beforeEditorHeight >= 340, `Expected enlarged editor >= 340px, got ${beforeEditorHeight}`);
  assert.ok(await page.getByRole("separator", { name: "调整代码区高度" }).isVisible());
  const codeFullscreenBtn = button(page, "全屏编码");
  await codeFullscreenBtn.click();
  await page.locator(".code-surface.is-fullscreen").waitFor();
  const exitFullscreenBtn = button(page, "退出全屏");
  assert.equal(await exitFullscreenBtn.getAttribute("aria-pressed"), "true");
  const fullEditorHeight = await page.locator(".code-surface.is-fullscreen .code-editor").evaluate((node) => Math.round(node.getBoundingClientRect().height));
  assert.ok(fullEditorHeight > beforeEditorHeight + 60, `Expected fullscreen height (${fullEditorHeight}) > ${beforeEditorHeight + 60}`);
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p11a-editor-fullscreen.png") });
  await page.keyboard.press("Escape");
  await page.locator(".code-surface.is-fullscreen").waitFor({ state: "hidden" });
  assert.equal(await button(page, "全屏编码").getAttribute("aria-pressed"), "false");
  await page.waitForFunction(() => document.activeElement?.textContent === "全屏编码");
  await editor.locator(".view-lines").click();
  await page.keyboard.press("Control+a");
  await page.locator(".tutor-selection-quote").getByText(/已选 \d+ 行/).waitFor();
  assert.equal(await page.locator(".tutor-selection-quote").isVisible(), true);
  assert.equal(await page.getByLabel("导师问题").getAttribute("placeholder"), "针对这段选中代码提问，或让导师帮你排查逻辑");
  await button(page, "清除代码选区").click();
  assert.equal(await page.locator(".tutor-selection-quote").count(), 0);
  await page.locator(".tutor-context-bar").getByText(/loop\.py · 第 1 章/).waitFor();
  assert.equal(await page.locator(".code-surface-bar").evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(28, 35, 49)");
  const darkBackground = () => page.locator(".editor .monaco-editor-background").first().evaluate((node) => getComputedStyle(node).backgroundColor);
  const editorPaint = await darkBackground();
  assert.equal(editorPaint, "rgb(20, 25, 35)");
  const findControls = {};

  async function verifyFind(filename) {
    await page.locator(".editor .monaco-editor .view-lines").last().click();
    await page.keyboard.press("Control+f");
    const find = page.locator(".editor .find-widget.visible").last();
    await find.waitFor();
    const field = find.locator(":is(input, textarea).input").first();
    await field.fill("message");
    await page.screenshot({ path: join(screenshots, filename), animations: "disabled" });
    const paint = await field.evaluate((node) => ({
      focused: node === document.activeElement,
      scheme: getComputedStyle(node).colorScheme,
      background: getComputedStyle(node).backgroundColor,
      container: getComputedStyle(node.closest(".monaco-inputbox")).backgroundColor,
    }));
    const dark = (value) => {
      const [r, g, b] = value.match(/\d+/g)?.map(Number) ?? [];
      return [r, g, b].every((channel) => Number.isFinite(channel) && channel < 100);
    };
    assert.ok(paint.focused && paint.scheme === "dark" && dark(paint.background) && dark(paint.container));
    findControls[filename] = paint;
    await page.keyboard.press("Escape");
    await find.waitFor({ state: "hidden" });
  }
  await verifyFind("dark-editor-find.png");
  await editor.locator(".view-lines").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("# 工作台视觉验收\n");
  await editor.locator(".view-lines").getByText(/工作台视觉验收/).waitFor();
  await button(page, "修改对比").press("Enter");
  await page.locator(".monaco-diff-editor").waitFor();
  await page.locator(".monaco-diff-editor .line-insert, .monaco-diff-editor .char-insert").first().waitFor({ state: "attached" });
  assert.equal(await darkBackground(), editorPaint);
  assert.equal(await page.getByLabel("代码差异").evaluate((node) => getComputedStyle(node).backgroundColor), editorPaint);
  await page.screenshot({ path: join(screenshots, "dark-diff.png") });
  await verifyFind("dark-diff-find.png");
  await button(page, "指导").press("Enter");
  const tutorPrompt = page.getByLabel("导师问题");
  assert.equal(await tutorPrompt.inputValue(), "");
  assert.ok(Boolean(await tutorPrompt.getAttribute("placeholder")));
  await page.getByLabel("调用方式").selectOption("real");
  assert.equal(await tutorPrompt.evaluate((node) => /** @type {HTMLTextAreaElement} */ (node).readOnly), false);
  await page.getByRole("button", { name: "导师状态：真实 · DeepSeek Flash，打开导师设置", exact: true }).waitFor();
  await page.getByLabel("调用方式").selectOption("simulated");
  await page.getByRole("button", { name: "导师状态：离线演示，打开导师设置" }).waitFor();
  const tutor = page.locator(".tutor");
  // P14-A: floating text-selection 问导师 inside lesson reading prose (Esc dismiss + click quotes & focuses input).
  const selectReadingText = async (containerSelector) => {
    await page.evaluate((selector) => {
      const root = document.querySelector(selector);
      if (!root) throw new Error("Reading container missing: " + selector);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (node.parentElement?.closest("button, textarea, input, summary, .reading-ask-popover")) continue;
        const text = node.textContent?.trim() ?? "";
        if (text.length >= 8) {
          const range = new Range();
          const start = node.textContent.indexOf(text);
          range.setStart(node, start);
          range.setEnd(node, Math.min(node.textContent.length, start + 14));
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          return;
        }
      }
      throw new Error("No selectable prose text found in " + selector);
    }, containerSelector);
  };
  await selectReadingText(".lesson-guide");
  const readingAskPopover = page.locator(".lesson-guide .reading-ask-popover");
  await readingAskPopover.waitFor();
  await page.keyboard.press("Escape");
  await readingAskPopover.waitFor({ state: "hidden" });
  await selectReadingText(".lesson-guide");
  await readingAskPopover.waitFor();
  await readingAskPopover.click();
  await readingAskPopover.waitFor({ state: "hidden" });
  await tutor.locator(".tutor-selection-quote").getByText(/已引用正文 · \d+ 字/).waitFor();
  assert.ok(((await tutor.locator(".tutor-selection-quote-excerpt").textContent()) ?? "").trim().length >= 4);
  assert.equal(await tutorPrompt.getAttribute("placeholder"), "针对这段引用提问，例如「为什么这里要这样做？」");
  assert.equal(await tutor.getByRole("button", { name: "清除引用选区" }).count(), 1);
  assert.ok(await tutorPrompt.evaluate((el) => el === document.activeElement));
  await button(tutor, "清除引用选区").click();
  assert.equal(await tutor.locator(".tutor-selection-quote").count(), 0);
  assert.equal(await tutorPrompt.getAttribute("placeholder"), "问问本章内容，或用 @ 引用资料");
  // P14-A / P17-A: 审批工具演练 checkbox removed; dismissible 附带本章内容 × toggles includeLessonContext.
  assert.equal(await tutor.locator('input[type="checkbox"]').count(), 0);
  await button(tutor, "取消附带本章内容").click();
  await button(tutor, "+ 附带本章内容").waitFor();
  assert.match(await summary.innerText(), /仅当前步骤信息/);
  await summary.press("Escape");
  assert.ok(await summary.evaluate(el => !el.parentElement.open && el === document.activeElement));
  const ch1NoLessonReq = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"),
  );
  await tutorPrompt.fill("如何把助手回复放回消息列表？");
  await button(page, "发送提问").press("Enter");
  const ch1NoLessonPayload = (await ch1NoLessonReq).postDataJSON();
  assert.equal(ch1NoLessonPayload.exercise, false);
  assert.equal(ch1NoLessonPayload.mode, "simulated");
  assert.equal(ch1NoLessonPayload.selection, "");
  assert.equal(ch1NoLessonPayload.codeContext, undefined);
  await inspectAttachments();
  assert.equal(ch1NoLessonPayload.includeLessonContext, false);
  await tutor.getByText("离线示例 · 已完成", { exact: true }).waitFor();
  // P17-A: offline yellow banner hides once >= 1 turn exists; Skill version lives inside collapsed 调用详情.
  assert.equal(await tutor.locator(".tutor-offline-banner").count(), 0);
  assert.equal(await tutor.locator(".tutor-meta-line").filter({ hasText: /Skill/ }).count(), 0);
  assert.equal(await tutorPrompt.inputValue(), "");
  await page.screenshot({ path: join(screenshots, "desktop-tutor-feedback.png") });
  await button(tutor, "+ 附带本章内容").click();
  await tutor.locator(".tutor-context-chip.is-lesson").getByText("附带本章内容", { exact: true }).waitFor();
  const ch1WithLessonReq = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"),
  );
  await tutorPrompt.fill("帮我拆解这一步的检查思路");
  await tutorPrompt.press("Control+Enter");
  assert.equal((await ch1WithLessonReq).postDataJSON().includeLessonContext, true);
  await tutor.locator(".tutor-user-bubble").getByText("帮我拆解这一步的检查思路", { exact: true }).waitFor();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  assert.equal(await tutorPrompt.inputValue(), "");
  assert.equal(await tutor.locator(".tutor-turn").count(), 2);
  assert.equal(await tutor.locator(".tutor-earlier-toggle").count(), 0);
  await tutor.locator(".tutor-step-badge").first().getByText("第 1 章", { exact: true }).waitFor();
  assert.equal(await tutor.locator(".tutor-followup-chip").count(), 2);
  const replaceMonacoCode = (host, code) => pasteCode(page, host, code);
  const nextAction = page.locator(".lesson button.primary:visible");
  await button(page, "编辑").click();
  await editor.waitFor();
  const exercise = page.getByRole("region", { name: "本步测试" });
  const originalCode = await readFile(resolve("content/project-packs/mini-agent/starter/loop.py"), "utf8");
  await replaceMonacoCode(editor, originalCode);
  assert.equal(await nextAction.innerText(), "运行测试");
  await nextAction.click();
  await exercise.getByText("未通过 · 0 / 2", { exact: true }).waitFor();
  assert.equal(await nextAction.innerText(), "返回编辑");
  await nextAction.press("Enter");
  await page.waitForFunction(() => document.activeElement?.closest(".monaco-editor"));
  await replaceMonacoCode(editor, originalCode.replace("# TODO 01：把助手回复追加到消息列表。",
    'messages.append({"role": "assistant", "content": reply})'));
  await exercise.getByText("代码已修改，需重新测试", {exact:true}).waitFor();
  assert.equal(await nextAction.innerText(), "重新运行");
  await nextAction.click();
  await button(exercise, "标记本章完成").waitFor();
  assert.equal(await button(page, "进入第 2 章").count(), 0);
  await page.route("**/api/progress", route => route.abort(), {times:1});
  await nextAction.click();
  await exercise.getByRole("alert").waitFor();
  assert.equal(await button(page, "进入第 2 章").count(), 0);
  await nextAction.click();
  await button(exercise, "进入第 2 章").waitFor();
  await page.screenshot({path:join(screenshots, "next-chapter.png")});
  assert.equal(await nextAction.innerText(), "进入第 2 章");
  assert.equal(await page.locator(".course-progress-meta small").textContent(), "1 / 5");
  await button(page, "进入第 2 章").click();
  await page.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
  // P13-A: cross-chapter continuity preserves Chapter 1 turns, renders current-step divider, and auto-attaches TODO 02 code.
  assert.equal(await tutor.locator(".tutor-turn").count(), 2);
  await tutor.locator(".tutor-chapter-divider.is-current").getByText("切至第 2 章 · Agent Loop", { exact: true }).waitFor();
  await tutor.locator(".tutor-context-chip.is-auto-code").getByText("loop.py · 已自动附带本步代码", { exact: true }).waitFor();
  const directBtn = button(tutor, "直接讲解");
  await directBtn.click();
  assert.equal(await directBtn.getAttribute("aria-pressed"), "true");
  const ch2RunRequest = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"),
  );
  await tutorPrompt.fill("第 2 章循环什么时候该停止？");
  await tutorPrompt.press("Control+Enter");
  const ch2Payload = (await ch2RunRequest).postDataJSON();
  assert.equal(ch2Payload.step, "loop");
  assert.match(await summary.innerText(), /本章正文、本步代码/);
  assert.equal(ch2Payload.testSummary, undefined);
  assert.equal(ch2Payload.teachingStyle, "direct");
  assert.equal(ch2Payload.codeContextPath, "loop.py");
  assert.ok(ch2Payload.codeContext && ch2Payload.codeContext.length > 0 && ch2Payload.codeContext.length <= 2048);
  await tutor.locator('.tutor-turn[data-latest="true"] .tutor-user-bubble').getByText("第 2 章循环什么时候该停止？", { exact: true }).waitFor();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  assert.equal(await tutor.locator(".tutor-turn").count(), 3);
  await tutor.locator(".tutor-chapter-divider").getByText("切至第 2 章 · Agent Loop", { exact: true }).waitFor();
  await tutor.locator('.tutor-turn[data-latest="true"] .tutor-step-badge').getByText("第 2 章", { exact: true }).waitFor();
  assert.ok(await viewportFits());
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p13a-cross-chapter-desktop.png") });
  // Verify P13-A Tutor panel zero horizontal overflow on 390×844 mobile viewport.
  await page.setViewportSize({ width: 390, height: 844 });
  await button(mobilebar, "导师").click();
  await page.locator(".mentor.mobile-active").waitFor();
  await tutor.locator(".tutor-turn").first().waitFor();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p13a-tutor-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 960 });
  // Reload page and confirm P15-A Hash URL restores Chapter 2 AND all 3 cross-chapter turns & divider from /api/history.
  await page.reload();
  await page.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
  await tutor.locator(".tutor-turn").nth(2).waitFor();
  assert.equal(await tutor.locator(".tutor-turn").count(), 3);
  await tutor.locator(".tutor-chapter-divider").getByText("切至第 2 章 · Agent Loop", { exact: true }).waitFor();
  assert.ok(await viewportFits());
  const graphButton = button(page, "知识关系图谱");
  await graphButton.press("Enter");
  const graph = page.locator(".graph");
  await graph.waitFor();
  // P17-A: Knowledge Graph hides irrelevant course chapter list in left rail.
  assert.equal(await page.locator(".rail .chapter-list").count(), 0);
  const canvasTones = [[15, 118, 110], [109, 40, 217], [24, 24, 27]];
  await page.waitForFunction((tones) => {
    const matched = new Set();
    for (const canvas of document.querySelectorAll(".graph canvas")) {
      if (!canvas.width || !canvas.height) continue;
      const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!pixels) continue;
      for (let index = 0; index < pixels.length && matched.size < tones.length; index += 4) {
        if (pixels[index + 3] !== 255) continue;
        tones.forEach(([r, g, b], tone) => {
          if (pixels[index] === r && pixels[index + 1] === g && pixels[index + 2] === b) matched.add(tone);
        });
      }
    }
    return matched.size === tones.length;
  }, canvasTones);
  const swatch = page.locator(".graph-legend span").filter({ hasText: /^领域$/ }).locator("i");
  assert.equal(await swatch.evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(15, 118, 110)");
  const dock = page.getByRole("toolbar", { name: "画布视图控制" });
  assert.ok(await dock.isVisible());
  assert.ok(await dock.getByRole("button", { name: "放大图谱" }).isVisible());
  assert.ok(await dock.getByRole("button", { name: "缩小图谱" }).isVisible());
  assert.equal(await page.getByLabel("节点类型").count(), 0);
  assert.ok(await page.locator('.graph-stage input[aria-label="搜索知识"]').isVisible());
  assert.ok(await page.locator(".graph-stage .graph-detail").isVisible());
  const fullscreenBtn = dock.getByRole("button", { name: "全屏查看" });
  await fullscreenBtn.click();
  await page.locator('.graph-stage[data-fullscreen="true"]').waitFor();
  assert.ok(await viewportFits());
  await page.keyboard.press("Escape");
  await page.locator('.graph-stage[data-fullscreen="false"]').waitFor();
  // P12-C / P17-A: desktop graph defaults to wide canvas with hidden tutor, floating detail overlay never shrinks canvas (<65% of 1440px), and 专区操作 menu works cleanly.
  assert.equal(await page.locator(".shell").getAttribute("data-view"), "graph-wide");
  assert.equal(await tutor.isVisible(), false, "Right tutor pane should default hidden on desktop graph");
  const topToolbar = page.locator(".graph-canvas-top");
  const topToolbarBox = await topToolbar.boundingBox();
  assert.ok(topToolbarBox && topToolbarBox.height <= 46, `Expected single-line .graph-canvas-top, got height=${topToolbarBox?.height}`);
  const wideStageBox = await page.locator(".graph-stage").boundingBox();
  const wideCanvasBox = await graph.boundingBox();
  assert.ok(wideStageBox && wideStageBox.width >= 1000, `Expected wide graph stage >= 1000px, got ${wideStageBox?.width}`);
  assert.ok(wideCanvasBox && wideCanvasBox.width >= Math.round(1440 * 0.65), `Expected floating detail overlay to preserve graph canvas >= 65% of 1440px (936px), got ${wideCanvasBox?.width}`);
  const detailOverlayPosition = await page.locator(".graph-detail-overlay").evaluate((el) => getComputedStyle(el).position);
  assert.equal(detailOverlayPosition, "absolute");
  await button(page, "收起详情").click();
  await page.locator(".graph-detail").waitFor({ state: "hidden" });
  const closedDetailCanvasBox = await graph.boundingBox();
  assert.ok(
    closedDetailCanvasBox && wideCanvasBox && Math.abs(closedDetailCanvasBox.width - wideCanvasBox.width) <= 2,
    `Expected detail overlay toggle not to resize canvas (${wideCanvasBox?.width} vs ${closedDetailCanvasBox?.width})`,
  );
  // P17-B regression: clicking an off-center node on the canvas updates ?node= in hash without jumping/re-centering the graph.
  let offCenterNodePoint = null;
  if (closedDetailCanvasBox) {
    const cx = closedDetailCanvasBox.x + closedDetailCanvasBox.width / 2;
    for (let x = Math.round(cx - 95); x >= Math.round(closedDetailCanvasBox.x + 50) && !offCenterNodePoint; x -= 22) {
      for (let y = Math.round(closedDetailCanvasBox.y + 85); y <= Math.round(closedDetailCanvasBox.y + closedDetailCanvasBox.height - 85); y += 22) {
        await page.mouse.move(x, y);
        const cursor = await graph.evaluate((el) => el.style.cursor);
        if (cursor === "grab") {
          offCenterNodePoint = { x, y };
          break;
        }
      }
    }
  }
  assert.ok(offCenterNodePoint, "Expected to locate an off-center left-half graph node on canvas");
  await page.mouse.click(offCenterNodePoint.x, offCenterNodePoint.y);
  await page.locator(".graph-detail").waitFor({ state: "visible" });
  await page.waitForFunction(() => window.location.hash.includes("?node="));
  await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
  await page.mouse.move(offCenterNodePoint.x + 2, offCenterNodePoint.y);
  await page.mouse.move(offCenterNodePoint.x, offCenterNodePoint.y);
  const cursorAfterClick = await graph.evaluate((el) => el.style.cursor);
  assert.equal(cursorAfterClick, "grab", "Clicking a canvas node must not re-center/jump the node away from the pointer");
  await page.locator(".graph-results summary").click();
  await page.locator(".graph-results").getByRole("button", { name: "Agent 开发", exact: true }).click();
  await page.locator(".graph-detail").waitFor({ state: "visible" });
  const zoneMenuTrigger = topToolbar.getByRole("button", { name: /^专区操作/ });
  await zoneMenuTrigger.click();
  assert.equal(await zoneMenuTrigger.getAttribute("aria-expanded"), "true");
  await topToolbar.locator(".graph-zone-menu").getByRole("menuitem", { name: "编辑图谱", exact: true }).waitFor();
  await topToolbar.locator(".graph-zone-menu").getByRole("menuitem", { name: "导出专区包", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await zoneMenuTrigger.getAttribute("aria-expanded"), "false");
  await capture("graph-desktop", ".graph", "rgb(255, 255, 255)");
  await button(page, "打开图谱导师").click();
  assert.equal(await page.locator(".shell").getAttribute("data-view"), null);
  const graphPrompts = tutor.getByRole("region", { name: "当前节点推荐关系提问" });
  await graphPrompts.waitFor();
  assert.ok(await graphPrompts.getByRole("button", { name: /^向导师询问：/ }).count() > 0);
  // P13-B: Knowledge Graph Tutor unlocks bottom composer (free Q&A + real/simulated mode + guided/direct toggle).
  assert.equal(await tutor.locator(".tutor-composer").count(), 1);
  const graphModeSelect = tutor.getByLabel("调用方式");
  await graphModeSelect.selectOption("real");
  await tutor.getByRole("button", { name: "导师状态：真实 · DeepSeek Flash，打开导师设置", exact: true }).waitFor();
  await graphModeSelect.selectOption("simulated");
  const graphPromptInput = tutor.getByLabel("导师问题");
  await graphPromptInput.fill("Agent 和工具调用的核心职责边界是什么？");
  await graphPromptInput.press("Control+Enter");
  await tutor.locator('.tutor-turn[data-latest="true"] .tutor-user-bubble')
    .getByText("Agent 和工具调用的核心职责边界是什么？", { exact: true }).waitFor();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  const narrowCanvasBox = await graph.boundingBox();
  assert.ok(
    narrowCanvasBox && wideCanvasBox && narrowCanvasBox.width < wideCanvasBox.width - 150,
    `Expected graph canvas to narrow when tutor opens (${wideCanvasBox?.width} -> ${narrowCanvasBox?.width})`,
  );
  assert.equal(await topToolbar.getByRole("button", { name: "收起导师" }).count(), 0);
  const openToolbarFits = await topToolbar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  assert.ok(openToolbarFits, "Expected .graph-canvas-top to fit without horizontal clipping when tutor is open");
  assert.ok(await viewportFits());
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.ok(await viewportFits());
  // P13-B regression: long fenced <pre> line must scroll inside .tutor-code-block without overflowing .history or clipping Chinese prose.
  const codeBlockOverflow = await tutor.evaluate((root) => {
    const response = root.querySelector('.tutor-turn[data-latest="true"] .tutor-response');
    const historyEl = root.querySelector(".history");
    const card = root.querySelector('.tutor-turn[data-latest="true"] .tutor-card');
    if (!response || !historyEl || !card) return null;
    const wrapper = document.createElement("div");
    wrapper.className = "tutor-code-block";
    wrapper.dataset.probe = "long-pre";
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = "const extremelyLongIdentifierName = await executeRegisteredAsyncToolWithStrictBoundaryChecks(callId, normalizedArgumentsPayload, abortSignal);";
    pre.appendChild(code);
    wrapper.appendChild(pre);
    response.appendChild(wrapper);
    const metrics = {
      historyNoHorizontalOverflow: historyEl.scrollWidth <= historyEl.clientWidth + 1,
      cardFitsHistory: card.getBoundingClientRect().width <= historyEl.clientWidth + 1,
      preScrollsLocally: pre.scrollWidth > pre.clientWidth,
      preFitsCard: pre.getBoundingClientRect().width <= card.getBoundingClientRect().width + 1,
    };
    wrapper.remove();
    return metrics;
  });
  assert.deepEqual(codeBlockOverflow, {
    historyNoHorizontalOverflow: true,
    cardFitsHistory: true,
    preScrollsLocally: true,
    preFitsCard: true,
  });
  // P13-B regression: dragging .pane-splitter-right expands Tutor sidebar well past 560px on 1440×900.
  const graphRightSplitter = page.locator(".pane-splitter-right");
  const rightMaxAttr = Number(await graphRightSplitter.getAttribute("aria-valuemax"));
  assert.ok(rightMaxAttr >= 700, `Expected responsive aria-valuemax >= 700 on 1440px viewport, got ${rightMaxAttr}`);
  const rightSplitterBox = await graphRightSplitter.boundingBox();
  assert.ok(rightSplitterBox);
  await page.mouse.move(rightSplitterBox.x + rightSplitterBox.width / 2, rightSplitterBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(rightSplitterBox.x - 320, rightSplitterBox.y + 120, { steps: 6 });
  await page.mouse.up();
  const expandedMentorWidth = await page.locator(".mentor").evaluate((node) => Math.round(node.getBoundingClientRect().width));
  assert.ok(expandedMentorWidth >= 560, `Expected expanded .mentor width >= 560px, got ${expandedMentorWidth}`);
  assert.ok(await viewportFits());
  await graphRightSplitter.dblclick();
  const resetMentorWidth = await page.locator(".mentor").evaluate((node) => Math.round(node.getBoundingClientRect().width));
  assert.ok(resetMentorWidth <= 310, `Expected double-click reset .mentor width ~300px, got ${resetMentorWidth}`);
  await page.screenshot({ path: join(screenshots, "p12c-graph-mentor-open.png") });
  await page.screenshot({ path: join(screenshots, "p13b-graph-tutor-desktop.png") });
  // Mobile 390×844 Graph Tutor zero horizontal overflow check.
  await page.setViewportSize({ width: 390, height: 844 });
  await button(mobilebar, "导师").click();
  await page.locator(".mentor.mobile-active").waitFor();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p13b-graph-tutor-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 960 });
  // Reload page, confirm P15-A Hash URL stays on Knowledge Graph, verify free Q&A turn persists, then click 新对话 to reset cleanly.
  await page.reload();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await graph.waitFor();
  await button(page, "打开图谱导师").click();
  await tutor.locator(".tutor-user-bubble")
    .getByText("Agent 和工具调用的核心职责边界是什么？", { exact: true }).waitFor();
  await button(tutor, "新对话").click();
  await tutor.getByRole("region", { name: "当前节点推荐关系提问" }).waitFor();
  assert.equal(await tutor.locator(".tutor-turn").count(), 0);
  await button(tutor, "收起导师").click();
  assert.equal(await page.locator(".shell").getAttribute("data-view"), "graph-wide");
  assert.equal(await tutor.isVisible(), false, "Right tutor pane should collapse back to wide graph");
  const conceptChip = page.locator(".graph-legend-chip").filter({ hasText: "概念" });
  await conceptChip.click();
  assert.equal(await conceptChip.getAttribute("aria-pressed"), "true");
  await conceptChip.click();
  assert.equal(await conceptChip.getAttribute("aria-pressed"), "false");
  await button(page, "添加标签").press("Enter");
  await page.getByLabel("标签名称").fill("待复习");
  await button(page, "保存标签").press("Enter");
  await page.getByRole("status").filter({ hasText: "已添加「待复习」。" }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("heading", { name: "知识关系图谱" }).scrollIntoViewIfNeeded();
  const visibleMobileDividers = await page.locator(".app-header-divider").evaluateAll(
    (nodes) => nodes.filter((node) => getComputedStyle(node).display !== "none").length,
  );
  assert.equal(visibleMobileDividers, 1, `Expected 1 visible mobile header divider, got ${visibleMobileDividers}`);
  assert.ok(await viewportFits());
  await capture("graph-mobile", ".graph", "rgb(255, 255, 255)");
  const drawerButton = button(page, "我的标签");
  await drawerButton.press("Enter");
  const drawer = page.getByRole("complementary", { name: "我的标签" });
  await drawer.getByRole("heading").waitFor();
  assert.ok(await drawer.getByRole("heading").evaluate((node) => node === document.activeElement));
  assert.equal(await drawer.evaluate((node) => getComputedStyle(node).animationName), "none");
  await drawer.getByText("待复习", { exact: false }).first().press("Enter");
  await drawer.getByRole("button", { name: /Agent 开发/ }).waitFor();
  assert.ok(await viewportFits());
  await capture("graph-mobile-tags", ".graph-tag-panel", "rgb(243, 242, 238)");
  await page.keyboard.press("Escape");
  assert.ok(await drawerButton.evaluate((node) => node === document.activeElement));
  const search = page.getByLabel("搜索知识");
  await search.fill("没有对应节点的验收搜索");
  await page.getByRole("status").filter({ hasText: "无匹配知识点，请调整筛选。" }).waitFor();
  await capture("graph-empty");
  await search.fill("");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1440, height: 960 });
  await button(page, "返回课程").press("Enter");
  await page.waitForFunction(() => document.activeElement?.textContent === "知识关系图谱");
  await button(page, "课程与内容").press("Enter");
  const catalog = page.getByRole("region", { name: "课程与内容" });
  await catalog.getByRole("heading", { name: "课程与内容" }).waitFor();
  assert.equal(await page.locator(".mentor").isVisible(), false);
  const crumbNoOverlap = await page.evaluate(() => {
    const crumb = document.querySelector(".app-header-crumb")?.getBoundingClientRect();
    const back = document.querySelector(".app-header-back")?.getBoundingClientRect();
    return Boolean(crumb && back && (back.left >= crumb.right - 1 || back.top >= crumb.bottom - 1));
  });
  assert.ok(crumbNoOverlap);
  await creatorAction(catalog, "导入已有内容", true);
  await button(catalog, "本机目录").press("Enter");
  await catalog.getByLabel("内容包绝对路径").waitFor();
  await page.keyboard.press("Escape");
  await catalog.getByLabel("内容包绝对路径").waitFor({ state: "hidden" });
  await capture("content");
  await button(page, "导师设置").press("Enter");
  const settingsDialog = page.getByRole("dialog", { name: "导师设置" });
  await settingsDialog.getByLabel("模型服务商").waitFor();
  await settingsDialog.getByLabel("Base URL").waitFor();
  await settingsDialog.getByLabel("模型名称").waitFor();
  // P15-A: capture desktop & mobile screenshots of upgraded TutorSettingsDialog and test local OpenAI stub + persistence.
  await page.screenshot({ path: join(screenshots, "p15a-settings-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(screenshots, "p15a-settings-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 960 });

  const wbStubKey = "sk-wb-p15a-7711";
  const wbStub = await startOpenAIStubServer(wbStubKey);
  try {
    await settingsDialog.getByLabel("模型服务商").selectOption("custom");
    await settingsDialog.getByLabel("Base URL").fill(wbStub.baseUrl);
    await settingsDialog.getByLabel("模型名称").fill("stub-local-1");
    await settingsDialog.getByLabel("API Key").fill(wbStubKey);
    assert.equal(await settingsDialog.getByLabel("新密钥保存方式").inputValue(), "temporary");
    await settingsDialog.getByLabel("Base URL").fill(wbStub.baseUrl + "/changed");
    assert.equal(await settingsDialog.getByLabel("API Key").inputValue(), "");
    await settingsDialog.getByLabel("Base URL").fill(wbStub.baseUrl);
    await settingsDialog.getByLabel("API Key").fill(wbStubKey);
    await button(settingsDialog, "测试连接").click();
    await settingsDialog.locator(".settings-test-result.is-ok").getByText(/连接成功/).waitFor();
    await settingsDialog.locator(".settings-test-result .settings-model-chip", { hasText: "stub-local-2" }).click();
    assert.equal(await settingsDialog.getByLabel("模型名称").inputValue(), "stub-local-2");
    await settingsDialog.getByRole("button", { name: "保存导师设置" }).click();
    await settingsDialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    await settingsDialog.locator(".settings-credential-pill.is-ok").getByText(/sk-••••7711/).waitFor();
    const settingsJson = await (await page.request.get(service.base + "/api/settings/tutor")).text();
    assert.equal(settingsJson.includes(wbStubKey), false);
    await settingsDialog.getByText(/本次服务密钥/).waitFor();
    await page.screenshot({path:join(screenshots, "p20-credentials.png")});
    // Restore default DoCode preset cleanly before continuing remaining workbench assertions.
    await settingsDialog.getByLabel("模型服务商").selectOption("do-code");
    await settingsDialog.getByRole("button", { name: "保存导师设置" }).press("Enter");
    await settingsDialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
  } finally {
    await wbStub.close();
  }
  // P13-B: verify one-row Clear All Tutor Chat Cache inline two-step confirmation & cancel path.
  await button(settingsDialog, "清空全部导师对话缓存").click();
  await button(settingsDialog, "确认清空（不影响进度、代码与笔记）").waitFor();
  await page.screenshot({ path: join(screenshots, "p13b-settings-clear-cache.png") });
  await button(settingsDialog, "取消").click();
  await button(settingsDialog, "清空全部导师对话缓存").waitFor();
  await capture("content-tutor-settings", ".shell");
  await page.keyboard.press("Escape");
  await settingsDialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.textContent?.includes("导师设置"));

  // P15-A: Hash URL state sync — verify hash updates, page.reload() exact restore, and browser Back/Forward navigation.
  await button(page, "返回学习位置").click();
  await button(page, "03　实现工具调用").click();
  await page.getByRole("heading", { name: "实现工具调用", exact: true }).waitFor();
  await button(page, "编辑").click();
  await page.waitForFunction(() => decodeURIComponent(window.location.hash) === "#/zone/agent-development/course/mini-agent/tools?tab=编辑");
  await page.reload();
  await page.getByRole("heading", { name: "实现工具调用", exact: true }).waitFor();
  assert.equal(await button(page, "编辑").getAttribute("aria-pressed"), "true");
  await button(page, "知识关系图谱").click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await page.waitForFunction(() => window.location.hash.startsWith("#/zone/agent-development/graph"));
  await page.reload();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "实现工具调用", exact: true }).waitFor();
  await page.goForward();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await button(page, "返回课程").click();
  await button(page, "01　消息与单次调用").click();
  await button(page, "课程与内容").click();
  await page.waitForFunction(() => window.location.hash === "#/zone/agent-development/content");
  await button(catalog, "预览轨迹课").press("Enter");
  await catalog.locator(".pack-preview").waitFor();
  await capture("content-import-preview", ".pack-preview", "rgb(243, 242, 238)");
  await button(catalog, "确认导入").press("Enter");
  await page.getByRole("heading", { name: "找到首次响应" }).waitFor();
  assert.equal((await page.locator(".lesson-footer-meta").textContent())?.includes("。。"), false);
  await capture("reading-lesson");
  await button(page, "打开 trace.txt").press("Enter");
  const readingEditor = page.getByLabel("课程原稿");
  await readingEditor.locator(".monaco-editor").waitFor();
  assert.equal(await readingEditor.locator(".monaco-editor-background").evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgb(255, 255, 255)");
  await capture("reading-original", ".code-editor", "rgb(255, 255, 255)");
  await page.getByLabel("当前项目").selectOption("mini-agent");
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  await button(page, "编辑").press("Enter");
  await page.getByLabel("Python 代码编辑器").locator(".monaco-editor").waitFor();
  assert.equal(await darkBackground(), editorPaint);
  await button(page, "修改对比").press("Enter");
  await page.getByLabel("代码差异").locator(".monaco-diff-editor").waitFor();
  assert.equal(await darkBackground(), editorPaint);
  await button(page, "课程与内容").press("Enter");
  await button(page, "返回学习位置").press("Enter");
  await page.waitForFunction(() => document.activeElement?.textContent === "课程与内容");

  // Regression: clicking 「进入图谱」 on another zone from 「课程与内容」 must sync both activeZone and left-rail course.
  const zoneSelect = page.getByRole("banner").getByLabel("切换学习专区");
  await button(page, "课程与内容").click();
  const zoneListSection = await openContentTask(page, "学习专区");
  const vibeZoneRow = zoneListSection.locator(".course-row").filter({ hasText: "Vibe Coding" });
  await button(vibeZoneRow, "进入图谱").click();
  await page.locator(".graph-heading").getByText("Vibe Coding · 1.0.0").waitFor();
  assert.equal(await zoneSelect.inputValue(), "vibe-coding");
  assert.equal(await page.locator(".rail .chapter-list").count(), 0);
  await button(page, "返回课程").click();
  await page.getByRole("heading", { name: "用清晰规格启动 AI 协作", exact: true }).waitFor();
  await page.locator(".chapter-list h2").getByText("Vibe Coding 实战入门", { exact: true }).waitFor();
  await button(page, "课程与内容").click();
  const agentZoneRow = zoneListSection.locator(".course-row").filter({ hasText: "Agent 开发" });
  await button(agentZoneRow, "进入图谱").click();
  await page.locator(".graph-heading").getByText("Agent 开发 · 1.0.0").waitFor();
  assert.equal(await zoneSelect.inputValue(), "agent-development");
  assert.equal(await page.locator(".rail .chapter-list").count(), 0);
  await button(page, "返回课程").click();
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  await page.locator(".chapter-list h2").getByText("Mini Agent", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("当前项目").inputValue(), "mini-agent");

  // P10-A: switch to Vibe Coding zone, verify external resources, clone zone, edit graph CRUD, and create course draft.
  await zoneSelect.selectOption("vibe-coding");
  await page.getByRole("heading", { name: "用清晰规格启动 AI 协作", exact: true }).waitFor();
  // P17-A: reading lessons keep 指导/原稿 tabs + top 打开 <file> CTA and remove redundant bottom 对照原稿 panel; expanded meta trigger stays soft active teal.
  await page.locator(".lesson-guide").getByText(/对照下方原稿/).waitFor();
  assert.equal(await page.locator(".lesson-guide").getByText(/对照右侧原稿/).count(), 0);
  assert.equal(await page.locator(".reading-source-panel").count(), 0);
  await button(page, "打开 spec.md").waitFor();
  const vibeResourcesTrigger = page.locator(".lesson-meta-triggers").getByRole("button", { name: /^参考资源 \(/ });
  assert.equal(await page.locator(".lesson-meta-triggers .meta-strip-icon").count(), 2);
  await vibeResourcesTrigger.click();
  assert.equal(await vibeResourcesTrigger.getAttribute("aria-expanded"), "true");
  const expandedMetaBg = await vibeResourcesTrigger.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
    return getComputedStyle(el).backgroundColor;
  });
  assert.equal(expandedMetaBg, "rgb(230, 244, 241)", `Expected soft active teal --selection on expanded meta trigger, got ${expandedMetaBg}`);
  const resourceLinks = page.locator(".resource-strip .resource-pill");
  assert.ok(await resourceLinks.count() >= 2);
  assert.equal(await resourceLinks.first().getAttribute("target"), "_blank");
  assert.match(String(await resourceLinks.first().getAttribute("href")), /^https:\/\//);
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "zone-vibe.png") });
  const openGraphZoneAction = async (label) => {
    const trigger = page.locator(".graph-canvas-top").getByRole("button", { name: /^专区操作/ });
    await trigger.click();
    await page.locator(".graph-zone-menu").getByRole("menuitem", { name: label, exact: true }).click();
  };
  await button(page, "知识关系图谱").press("Enter");
  await page.locator(".graph-heading").getByText("Vibe Coding · 1.0.0").waitFor();
  // P12-C / P17-A: built-in zone incremental editing entered via compact 专区操作 menu.
  await openGraphZoneAction("编辑图谱");
  const builtinEditor = page.locator(".graph-editor");
  await builtinEditor.waitFor();
  const lockBanner = builtinEditor.getByRole("note", { name: "内置专区增量编辑说明" });
  await lockBanner.waitFor();
  assert.equal(await builtinEditor.getByLabel("专区名称").isDisabled(), true);
  assert.equal(await builtinEditor.getByLabel("节点名称").isDisabled(), true);
  assert.equal(await button(builtinEditor, "删除当前节点").count(), 0);
  await builtinEditor.getByLabel("关系理由").fill("尝试在两个内置节点间新增关系");
  await button(builtinEditor, "添加关系").click();
  await builtinEditor.getByRole("alert").filter({ hasText: /内置知识点之间不可新增或更改关系/ }).waitFor();
  await button(builtinEditor, "+ 新增节点").click();
  await builtinEditor.getByLabel("新节点名称").fill("我的协作清单");
  await builtinEditor.getByLabel("新节点简介").fill("记录个人在 Vibe Coding 中的前置核对步骤。");
  await button(builtinEditor, "加入画布").click();
  await builtinEditor.getByLabel("起点节点").selectOption("vibe-coding");
  await builtinEditor.getByLabel("关系类型").selectOption("related_to");
  await builtinEditor.getByLabel("关系理由").fill("把个人清单挂接到 Vibe Coding 主领域。");
  await button(builtinEditor, "添加关系").click();
  await button(builtinEditor, "保存图谱").click();
  await builtinEditor.getByRole("status").filter({ hasText: "图谱已保存。" }).waitFor();
  assert.equal(await button(builtinEditor, "删除当前节点").isVisible(), true);
  await button(lockBanner, "复制为我的专区").click();
  await page.locator(".graph-heading").getByText(/Vibe Coding（我的副本）/).waitFor();
  await openGraphZoneAction("编辑图谱");
  const graphEditor = page.locator(".graph-editor");
  await graphEditor.waitFor();
  const graphSplitter = page.getByRole("separator", { name: "调整图谱侧边栏宽度" });
  const graphDrawer = page.locator(".graph-detail-drawer");
  assert.ok(await graphSplitter.isVisible());
  const defaultDrawerWidth = await graphDrawer.evaluate((node) => Math.round(node.getBoundingClientRect().width));
  await graphSplitter.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  const keyWidenedWidth = await graphDrawer.evaluate((node) => Math.round(node.getBoundingClientRect().width));
  assert.ok(keyWidenedWidth > defaultDrawerWidth + 20, `Expected keyboard resize > ${defaultDrawerWidth + 20}, got ${keyWidenedWidth}`);
  assert.ok(await viewportFits());
  const splitterBox = await graphSplitter.boundingBox();
  assert.ok(splitterBox, "Graph drawer splitter boundingBox missing");
  const dragY = splitterBox.y + splitterBox.height / 2;
  await page.mouse.move(splitterBox.x + splitterBox.width / 2, dragY);
  await page.mouse.down();
  await page.mouse.move(splitterBox.x + splitterBox.width / 2 - 64, dragY, { steps: 6 });
  await page.mouse.up();
  const dragWidenedWidth = await graphDrawer.evaluate((node) => Math.round(node.getBoundingClientRect().width));
  assert.ok(dragWidenedWidth > keyWidenedWidth + 40, `Expected pointer drag > ${keyWidenedWidth + 40}, got ${dragWidenedWidth}`);
  assert.ok(await viewportFits());
  await graphSplitter.dblclick();
  const resetDrawerWidth = await graphDrawer.evaluate((node) => Math.round(node.getBoundingClientRect().width));
  assert.ok(Math.abs(resetDrawerWidth - defaultDrawerWidth) <= 2, `Expected dblclick reset ~${defaultDrawerWidth}, got ${resetDrawerWidth}`);
  await button(graphEditor, "+ 新增节点").click();
  await graphEditor.getByLabel("新节点名称").fill("提示词评估");
  await graphEditor.getByLabel("新节点简介").fill("用回归样本集量化验证提示词变更质量。");
  await button(graphEditor, "加入画布").click();
  await graphEditor.getByLabel("起点节点").selectOption("vibe-coding");
  await graphEditor.getByLabel("关系类型").selectOption("contains");
  await graphEditor.getByLabel("关系理由").fill("Vibe Coding 实践需要持续评估提示词变更。");
  await button(graphEditor, "添加关系").click();
  await button(graphEditor, "保存图谱").click();
  await graphEditor.getByRole("status").filter({ hasText: "图谱已保存。" }).waitFor();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "zone-graph-edit.png") });
  await graphEditor.getByRole("button", { name: "删除关系 Vibe Coding 到 提示词评估" }).click();
  await button(graphEditor, "删除当前节点").click();
  await button(graphEditor, "保存图谱").click();
  await graphEditor.getByRole("status").filter({ hasText: "图谱已保存。" }).waitFor();
  await button(graphEditor, "完成编辑").click();
  await button(page, "课程与内容").press("Enter");
  await creatorAction(catalog, "新建阅读课");
  await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();

  // P10-B: link-driven authoring (GitHub + video links without manual source/rights) -> publish -> local read-only project digest -> tutor Q&A.
  await button(page, "课程设置").click();
  const p10bDrawer = page.getByRole("complementary", { name: "课程设置" });
  // P14-A: empty 共享阅读材料 defaults collapsed inside <details> and expands cleanly on click.
  const advancedMaterial = p10bDrawer.locator(".author-advanced-material");
  await advancedMaterial.waitFor();
  assert.equal(await advancedMaterial.getAttribute("open"), null);
  await advancedMaterial.locator("summary").click();
  assert.notEqual(await advancedMaterial.getAttribute("open"), null);
  await p10bDrawer.getByLabel("共享阅读材料（可选）").waitFor();
  await advancedMaterial.locator("summary").click();
  assert.equal(await advancedMaterial.getAttribute("open"), null);
  await p10bDrawer.getByLabel("课程名称").fill("链接驱动项目实战课");
  await p10bDrawer.getByLabel("课程目标").fill("结合项目仓库与视频梳理启动主线");
  const courseLinks = p10bDrawer.getByRole("region", { name: "课程学习链接" });
  await button(courseLinks, "+ 添加学习链接").click();
  await courseLinks.getByLabel("链接标题").fill("示例项目仓库");
  await courseLinks.getByLabel("链接地址（HTTPS）").fill("https://github.com/octocat/hello-world");
  await courseLinks.getByLabel("备注或视频要点（可选）").fill("关注主循环与入口");
  await button(courseLinks, "确认添加链接").click();
  await button(p10bDrawer, "关闭设置").click();

  await page.getByLabel("章节名称").fill("定位核心入口");
  await page.getByLabel("本章目标").fill("阅读项目说明与核心源码入口，梳理解析链路");
  await page.getByLabel("本章正文").fill("先浏览外部学习链接并同步项目摘要，再向导师结合源码提问。");
  await button(page, "编辑关联").click();
  const p10bPicker = page.getByRole("complementary", { name: "选择知识点" });
  await p10bPicker.getByRole("checkbox").first().check();
  await button(page, "应用到本章（1）").click();
  const chapterLinks = page.getByRole("region", { name: "本章学习链接" });
  await button(chapterLinks, "+ 添加学习链接").click();
  await chapterLinks.getByLabel("链接标题").fill("架构拆解视频");
  await chapterLinks.getByLabel("链接地址（HTTPS）").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await chapterLinks.getByLabel("备注或视频要点（可选）").fill("前 5 分钟梳理目录结构");
  await button(chapterLinks, "确认添加链接").click();
  const emptyQuestionBtnStyle = await button(page, "添加自测题").evaluate((node) => {
    const style = getComputedStyle(node);
    return { bg: style.backgroundColor, borderColor: style.borderTopColor, borderWidth: style.borderTopWidth };
  });
  assert.equal(emptyQuestionBtnStyle.bg, "rgb(255, 255, 255)", JSON.stringify(emptyQuestionBtnStyle));
  assert.equal(emptyQuestionBtnStyle.borderWidth, "1px", JSON.stringify(emptyQuestionBtnStyle));
  assert.notEqual(emptyQuestionBtnStyle.borderColor, "rgba(0, 0, 0, 0)", JSON.stringify(emptyQuestionBtnStyle));
  await button(page, "添加自测题").click();
  await page.getByLabel("题干").fill("同步项目后应先阅读哪类文件？");
  await page.getByLabel("参考答案").fill("先读 README.md，再看核心入口文件。");
  await page.getByLabel("判断依据").fill("项目摘要按说明、配置、核心入口依次精选文件。");
  await page.evaluate(() => document.querySelector(".author-chapter")?.scrollTo(0, 0));
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p10b-author-links.png") });

  await button(page, "保存草稿").click();
  await waitDraftSaved(page);
  await button(page, "发布到本机").click();
  await button(page, "确认发布").click();
  await page.getByText("课程已发布到本机。", { exact: true }).waitFor();
  await button(page, "开始学习").click();
  await page.getByRole("heading", { name: "定位核心入口", exact: true }).waitFor();
  await inspectAttachments();
  // P14-A: plain authored reading course hides redundant 指导 / 编辑 tabs & 打开 reading.txt, while showing 已感知本章正文 ×.
  assert.equal(await page.locator(".lesson-tabs").count(), 0);
  assert.equal(await button(page, "原稿").count(), 0);
  assert.equal(await button(page, "编辑").count(), 0);
  assert.equal(await button(page, "打开 reading.txt").count(), 0);
  await page.locator(".tutor-context-chip.is-lesson").getByText("附带本章内容", { exact: true }).waitFor();
  await page.locator(".lesson-meta-triggers").getByRole("button", { name: "参考资源 (2)" }).click();
  assert.equal(await page.locator(".resource-strip .resource-pill").count(), 2);
  assert.equal(await page.locator(".resource-strip .resource-pill-read").count(), 1);
  assert.equal(await page.getByLabel("调用方式").inputValue(), "simulated");

  const sampleProject = join(data, "p10b-sample-repo");
  await mkdir(join(sampleProject, "src"), { recursive: true });
  await writeFile(join(sampleProject, "README.md"), "# Sample Project\nCore loop overview.\n", "utf8");
  await writeFile(join(sampleProject, "src", "main.py"), "def main():\n    return 'ok'\n", "utf8");

  await page.locator(".lesson-meta-triggers").getByRole("button", { name: "项目读码" }).click();
  const digestBar = page.getByRole("region", { name: "Agent 项目读码" });
  await button(digestBar, "本机目录").click();
  await digestBar.getByLabel("本机只读目录路径").fill(sampleProject);
  await button(digestBar, "确认读取").click();
  await button(digestBar, "使用此项目").click();
  await digestBar.locator(".project-digest-badge").filter({hasText:/2 个文件.*仅索引/}).waitFor();
  // P17-A: keep the compact local label and full path tooltip in the single status row.
  const digestRefEl = digestBar.locator(".project-digest-ref");
  const digestRefText = (await digestRefEl.textContent()) ?? "";
  assert.match(digestRefText, /\/p10b-sample-repo/);
  assert.equal(digestRefText.includes(sampleProject), false);
  assert.equal(await digestRefEl.getAttribute("title"), sampleProject);
  await digestBar.locator(".project-digest-details > summary").click();
  await digestBar.locator(".project-digest-files").getByText("src/main.py", { exact: true }).waitFor();
  const tutorPane = page.locator(".tutor");
  await tutorPane.locator(".tutor-context-chip.is-project").getByText("已索引 2 个项目文件", { exact: true }).waitFor();
  const fullDigestCheck = digestBar.getByLabel("每轮附带全部核心源码摘要");
  assert.equal(await fullDigestCheck.isChecked(), false);
  // P14-B: @ keyboard picker, + 引用 button, chip removal, auto-clear, project digest slimming toggle, 复制回答 & 存为笔记.
  const digestPrompt = tutorPane.getByLabel("导师问题");
  await digestPrompt.click();
  await digestPrompt.type("请结合已读项目梳理入口 @main");
  const refPopover = tutorPane.locator(".tutor-ref-popover");
  await refPopover.waitFor();
  await refPopover.locator(".tutor-ref-option").filter({ hasText: "src/main.py" }).waitFor();
  await page.keyboard.press("Enter");
  await refPopover.waitFor({ state: "hidden" });
  await tutorPane.locator(".tutor-context-chip.is-reference").getByText("@src/main.py", { exact: true }).waitFor();
  await button(tutorPane, "+ 引用 (1/3)").click();
  await refPopover.waitFor();
  await refPopover.getByLabel("筛选引用资料").fill("README");
  await page.keyboard.press("Enter");
  await refPopover.waitFor({ state: "hidden" });
  await tutorPane.locator(".tutor-context-chip.is-reference").getByText("@README.md", { exact: true }).waitFor();
  await button(tutorPane, "移除引用 README.md").click();
  assert.equal(await tutorPane.locator(".tutor-context-chip.is-reference").count(), 1);
  assert.match(await summary.innerText(), /项目索引、1 项引用/);
  const p14bIndexReq = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"),
  );
  await button(tutorPane, "发送提问").click();
  const p14bIndexPayload = (await p14bIndexReq).postDataJSON();
  assert.deepEqual(p14bIndexPayload.references, [{ kind: "project_file", id: "src/main.py" }]);
  assert.equal(Boolean(p14bIndexPayload.includeFullProjectDigest), false);
  await tutorPane.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  const latestDigestReply = (await tutorPane.locator('.tutor-turn[data-latest="true"] .tutor-response').textContent()) ?? "";
  assert.match(latestDigestReply, /本机项目/);
  assert.doesNotMatch(latestDigestReply, /p10b-sample-repo/);
  assert.equal(latestDigestReply.includes(sampleProject), false);
  assert.equal(latestDigestReply.includes(":\\Users\\"), false);
  await tutorPane.getByText(/文件：src\/main\.py/).first().waitFor();
  await tutorPane.getByText(/README\.md/).first().waitFor();
  assert.equal(await tutorPane.locator(".tutor-context-chip.is-reference").count(), 0);
  assert.equal(await digestPrompt.inputValue(), "");
  // Toggle opt-in full project digest -> context strip switches and payload sets includeFullProjectDigest=true.
  await fullDigestCheck.check();
  await tutorPane.locator(".tutor-context-chip.is-project").getByText("全量源码 · 2 个文件", { exact: true }).waitFor();
  const p14bFullReq = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"),
  );
  await digestPrompt.fill("按全量源码摘要对比入口");
  await digestPrompt.press("Control+Enter");
  assert.equal((await p14bFullReq).postDataJSON().includeFullProjectDigest, true);
  await tutorPane.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  await button(tutorPane, "改为仅附带项目索引").click();
  assert.equal(await fullDigestCheck.isChecked(), false);
  await tutorPane.locator(".tutor-context-chip.is-project").getByText("已索引 2 个项目文件", { exact: true }).waitFor();
  // Reply action bar: 复制回答 & 存为笔记.
  const latestCardActions = tutorPane.locator('.tutor-turn[data-latest="true"] .tutor-card-actions');
  await latestCardActions.waitFor();
  await button(latestCardActions, "复制回答").click();
  await button(latestCardActions, "已复制").waitFor();
  await button(latestCardActions, "存为笔记").click();
  await button(latestCardActions, "✓ 已存笔记").waitFor();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p10b-project-digest.png") });
  await page.screenshot({ path: join(screenshots, "p14b-tutor-actions-desktop.png") });
  // Mobile 390×844 check with @ reference popover & reply actions bar.
  await page.setViewportSize({ width: 390, height: 844 });
  await button(mobilebar, "导师").click();
  await page.locator(".mentor.mobile-active").waitFor();
  await button(tutorPane, "+ 引用").click();
  await refPopover.waitFor();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p14b-tutor-mobile.png") });
  await page.keyboard.press("Escape");
  await refPopover.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 960 });

  await zoneSelect.selectOption("agent-development");
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();

  // P11-B: open a knowledge node study page from the graph, navigate neighbors, edit & save in-place, sync local digest, and ask tutor.
  await button(page, "知识关系图谱").click();
  await page.locator(".graph-heading").getByText("Agent 开发 · 1.0.0").waitFor();
  await page.getByLabel("搜索知识").fill("工具调用");
  await page.locator(".graph-results").getByRole("button", { name: "工具调用", exact: true }).click();
  await button(page, "打开知识点学习").click();
  const nodeRail = page.getByRole("region", { name: "知识点导航" });
  const nodeStudyPane = page.getByRole("region", { name: "知识点学习：工具调用" });
  await nodeStudyPane.getByRole("heading", { name: "工具调用", exact: true, level: 1 }).waitFor();
  await nodeStudyPane.getByRole("heading", { name: "一句话说人话", exact: true }).waitFor();
  await nodeRail.getByRole("heading", { name: "工具调用", exact: true, level: 2 }).waitFor();
  await page.locator(".app-header-crumb").filter({ hasText: "知识点 · 工具调用" }).waitFor();
  const firstNeighbor = nodeRail.getByRole("list", { name: "关联知识点" }).getByRole("button").first();
  const neighborTitle = (await firstNeighbor.locator(".node-rail-neighbor-title").textContent())?.trim() ?? "";
  assert.ok(neighborTitle.length > 0);
  await firstNeighbor.click();
  await nodeRail.getByRole("heading", { name: neighborTitle, exact: true, level: 2 }).waitFor();
  await nodeRail.getByRole("list", { name: "关联知识点" }).getByRole("button", { name: /工具调用/ }).first().click();
  await nodeStudyPane.getByRole("heading", { name: "工具调用", exact: true, level: 1 }).waitFor();

  await button(nodeStudyPane, "编辑教材").click();
  await nodeStudyPane.getByLabel("知识点正文").fill("## 我的通俗理解\n\n模型只输出调用参数，程序执行工具并把结果塞回上下文。");
  const nodeLinksEditor = nodeStudyPane.getByRole("region", { name: "知识点学习链接" });
  await button(nodeLinksEditor, "+ 添加学习链接").click();
  await nodeLinksEditor.getByLabel("链接标题").fill("工具调用示例");
  await nodeLinksEditor.getByLabel("链接地址（HTTPS）").fill("https://github.com/octocat/hello-world");
  await button(nodeLinksEditor, "确认添加链接").click();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p11b-node-edit.png") });
  await button(nodeStudyPane, "保存教材").click();
  await nodeStudyPane.getByText("教材已保存。", { exact: true }).waitFor();
  await nodeStudyPane.getByRole("heading", { name: "我的通俗理解", exact: true }).waitFor();
  await nodeStudyPane.locator(".lesson-meta-triggers").getByRole("button", { name: "参考资源 (4)" }).click();
  await nodeStudyPane.locator(".resource-strip .resource-pill").filter({ hasText: "工具调用示例" }).waitFor();

  await nodeStudyPane.locator(".lesson-meta-triggers").getByRole("button", { name: "项目读码" }).click();
  const nodeDigestBar = nodeStudyPane.getByRole("region", { name: "Agent 项目读码" });
  await button(nodeDigestBar, "本机目录").click();
  await nodeDigestBar.getByLabel("本机只读目录路径").fill(sampleProject);
  await button(nodeDigestBar, "确认读取").click();
  await button(nodeDigestBar, "使用此项目").click();
  await nodeDigestBar.locator(".project-digest-badge").filter({hasText:/2 个文件.*仅索引/}).waitFor();
  await nodeDigestBar.locator(".project-digest-details > summary").click();
  await nodeDigestBar.locator(".project-digest-files").getByText("src/main.py", { exact: true }).waitFor();

  await tutorPane.locator(".tutor-context-bar").getByText("知识点 · 工具调用", { exact: true }).waitFor();
  await tutorPane.locator(".tutor-context-chip.is-project").getByText("已索引 2 个项目文件", { exact: true }).waitFor();
  // P14-A / P25-A: floating text-selection 问导师 inside node micro-lesson reading body shows visible quote bar & focuses input.
  await selectReadingText(".node-study-reading");
  const nodeAskPopover = nodeStudyPane.locator(".reading-ask-popover");
  await nodeAskPopover.waitFor();
  await nodeAskPopover.click();
  await nodeAskPopover.waitFor({ state: "hidden" });
  await tutorPane.locator(".tutor-selection-quote").getByText(/已引用正文 · \d+ 字/).waitFor();
  assert.equal(await tutorPane.getByRole("button", { name: "清除引用选区" }).count(), 1);
  const nodePrompt = tutorPane.getByLabel("导师问题");
  assert.ok(await nodePrompt.evaluate((el) => el === document.activeElement));
  const nodeRunReq = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"),
  );
  await nodePrompt.fill("用大白话结合源码说明工具调用");
  await nodePrompt.press("Control+Enter");
  const nodeRunPayload = (await nodeRunReq).postDataJSON();
  assert.ok(nodeRunPayload.selection && nodeRunPayload.selection.length >= 2);
  await tutorPane.locator(".tutor-response").getByText(/工具调用/).first().waitFor();
  await tutorPane.locator(".tutor-response").getByText(/README\.md/).first().waitFor();
  await tutorPane.locator(".tutor-response").getByText(/src\/main\.py/).first().waitFor();
  assert.equal(await nodePrompt.inputValue(), "");
  // P14-B / P26-B: clicking 存为笔记 on Node Study appends directly and 查看笔记 jumps straight to 我的笔记 tab!
  const nodeReplyActions = tutorPane.locator('.tutor-turn[data-latest="true"] .tutor-card-actions');
  await button(nodeReplyActions, "存为笔记").click();
  await button(nodeReplyActions, "✓ 已存笔记").waitFor();
  await button(nodeReplyActions, "查看笔记").click();
  await nodeStudyPane.getByRole("tab", { name: "我的笔记", selected: true }).waitFor();
  await nodeStudyPane.locator(".node-study-personal").getByRole("heading", { name: /导师要点/ }).waitFor();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p11b-node-study.png") });
  // P13-A: resetting node tutor session clears ONLY this node scope, leaving Mini Agent course turns intact.
  await button(tutorPane, "新对话").click();
  await tutorPane.getByRole("region", { name: "快捷提问" }).waitFor();
  assert.equal(await tutorPane.locator(".tutor-turn").count(), 0);

  // P12-C: verify noted node lights up on the graph immediately, then persists after 恢复默认.
  assert.equal(await nodeRail.getByRole("button", { name: /返回知识图谱/ }).count(), 0);
  await page.getByRole("banner").getByRole("button", { name: "返回知识图谱", exact: true }).click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await page.locator(".graph-detail").getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  await page.locator('.graph-detail [data-noted="true"]').getByText("已记个人笔记", { exact: true }).waitFor();
  assert.equal(
    await page.locator(".graph").evaluate((el) => el._cyreg.cy.getElementById("tools").hasClass("noted")),
    true,
  );
  await button(page, "打开知识点学习").click();
  await nodeStudyPane.getByRole("heading", { name: "工具调用", exact: true, level: 1 }).waitFor();
  await nodeStudyPane.getByRole("tab", { name: "教材", selected: true }).waitFor();
  await nodeStudyPane.getByRole("tab", { name: "我的笔记" }).click();
  await nodeStudyPane.locator(".node-study-personal").getByRole("heading", { name: /导师要点/ }).waitFor();
  await nodeStudyPane.getByLabel("教材更多操作").press("Enter");
  await button(nodeStudyPane, "恢复默认").click();
  const resetConfirm = nodeStudyPane.getByRole("group", { name: "确认恢复默认内容" });
  await resetConfirm.waitFor();
  await button(resetConfirm, "取消").click();
  assert.equal(await resetConfirm.count(), 0);
  await nodeStudyPane.locator(".node-study-personal").getByRole("heading", { name: /导师要点/ }).waitFor();
  await nodeStudyPane.getByLabel("教材更多操作").press("Enter");
  await button(nodeStudyPane, "恢复默认").click();
  await resetConfirm.waitFor();
  await button(resetConfirm, "确认恢复默认").click();
  const resetNotice = nodeStudyPane.locator(".node-study-notice");
  await resetNotice.getByText("已恢复内置默认教材。", { exact: true }).waitFor();
  await resetNotice.getByRole("button", { name: "关闭提示", exact: true }).click();
  assert.equal(await resetNotice.count(), 0);
  await nodeStudyPane.getByRole("tab", { name: "教材", selected: true }).waitFor();
  await nodeStudyPane.getByRole("heading", { name: "一句话说人话", exact: true }).waitFor();
  await page.getByRole("banner").getByRole("button", { name: "返回知识图谱", exact: true }).click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await page.locator(".graph-detail").getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  assert.equal(await page.locator('.graph-detail [data-noted="true"]').count(), 1);
  assert.equal(
    await page.locator(".graph").evaluate((el) => el._cyreg.cy.getElementById("tools").hasClass("noted")),
    true,
  );
  // P18: manual knowledge-node mastery toggle, immediate graph badge light-up, reload persistence, and clean toggle-off.
  const masteryLegend = page.locator(".graph-legend-status.is-mastered");
  await masteryLegend.waitFor();
  const parseLegendCounts = (raw) => {
    const match = (raw ?? "").match(/已学 \((\d+)\s*\/\s*(\d+)\)/);
    assert.ok(match, `Unexpected mastery legend text: ${raw}`);
    return { done: Number(match[1]), total: Number(match[2]) };
  };
  const beforeMastery = parseLegendCounts(await masteryLegend.textContent());
  assert.equal(
    await page.locator(".graph").evaluate((el) => el._cyreg.cy.getElementById("tools").hasClass("mastered")),
    false,
  );
  await button(page, "打开知识点学习").click();
  await nodeStudyPane.getByRole("heading", { name: "工具调用", exact: true, level: 1 }).waitFor();
  const topMasteryBtn = nodeStudyPane.locator(".node-study-actions .node-mastery-btn");
  await topMasteryBtn.getByText("标记为已学", { exact: true }).waitFor();
  assert.equal(await nodeStudyPane.getByRole("button", { name: "标记为已学", exact: true }).count(), 1);
  assert.equal(await topMasteryBtn.getAttribute("aria-pressed"), "false");
  await topMasteryBtn.click();
  await topMasteryBtn.getByText("取消已学标记", { exact: true }).waitFor();
  assert.equal(await topMasteryBtn.getAttribute("aria-pressed"), "true");
  await page.getByRole("banner").getByRole("button", { name: "返回知识图谱", exact: true }).click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await page.locator(".graph-detail").getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  await page.locator('.graph-detail [data-mastered="true"]').getByText("✓ 已学", { exact: true }).waitFor();
  assert.equal(
    await page.locator(".graph").evaluate((el) => el._cyreg.cy.getElementById("tools").hasClass("mastered")),
    true,
  );
  const afterMastery = parseLegendCounts(await masteryLegend.textContent());
  assert.equal(afterMastery.done, beforeMastery.done + 1);
  assert.equal(afterMastery.total, beforeMastery.total);
  await page.getByLabel("搜索知识").fill("工具调用");
  assert.equal(
    await page.locator(".graph-results").getByRole("button", { name: "工具调用", exact: true }).getAttribute("data-mastered"),
    "true",
  );
  await page.getByLabel("搜索知识").fill("");
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p18-graph-mastered-desktop.png") });
  await page.reload();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await graph.waitFor();
  assert.equal(
    await page.locator(".graph").evaluate((el) => el._cyreg.cy.getElementById("tools").hasClass("mastered")),
    true,
  );
  const reloadedMastery = parseLegendCounts(await masteryLegend.textContent());
  assert.equal(reloadedMastery.done, beforeMastery.done + 1);
  await page.getByLabel("搜索知识").fill("工具调用");
  await page.locator(".graph-results").getByRole("button", { name: "工具调用", exact: true }).click();
  await button(page, "打开知识点学习").click();
  await nodeStudyPane.getByRole("heading", { name: "工具调用", exact: true, level: 1 }).waitFor();
  await topMasteryBtn.getByText("取消已学标记", { exact: true }).waitFor();
  await topMasteryBtn.click();
  await topMasteryBtn.getByText("标记为已学", { exact: true }).waitFor();
  assert.equal(await topMasteryBtn.getAttribute("aria-pressed"), "false");
  await page.getByRole("banner").getByRole("button", { name: "返回知识图谱", exact: true }).click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await page.locator(".graph-detail").getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  assert.equal(await page.locator('.graph-detail [data-mastered="true"]').count(), 0);
  assert.equal(
    await page.locator(".graph").evaluate((el) => el._cyreg.cy.getElementById("tools").hasClass("mastered")),
    false,
  );
  const clearedMastery = parseLegendCounts(await masteryLegend.textContent());
  assert.equal(clearedMastery.done, beforeMastery.done);
  await button(page, "返回课程").click();
  await tutorPane.locator(".tutor-turn").nth(2).waitFor();
  assert.ok((await tutorPane.locator(".tutor-turn").count()) >= 3, "Course turns must remain intact after resetting node scope");
  // P13-B: confirm one-row Clear All Tutor Chat Cache clears tutor threads while preserving course progress.
  await button(page, "导师设置").click();
  const clearDialog = page.getByRole("dialog", { name: "导师设置" });
  await button(clearDialog, "清空全部导师对话缓存").click();
  await button(clearDialog, "确认清空（不影响进度、代码与笔记）").click();
  await clearDialog.getByRole("status").filter({ hasText: "已清空全部导师对话缓存" }).waitFor();
  await page.keyboard.press("Escape");
  await clearDialog.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".course-progress-meta small").textContent(), "1 / 5");
  await tutorPane.locator(".tutor-welcome-card").waitFor();
  assert.equal(await tutorPane.locator(".tutor-turn").count(), 0);

  // P17-A: verify unconfigured credential state hides disabled model dropdown & redundant missing-key note, keeps + 引用, and shows 离线演示 at most once after first turn.
  const unconfPage = await page.context().newPage();
  try {
    await unconfPage.route("**/api/settings/tutor", async (route) => {
      if (route.request().method() === "GET") {
        const resp = await route.fetch();
        const json = await resp.json();
        json.credentialConfigured = false;
        json.credentialSource = "missing";
        json.credentialMask = null;
        await route.fulfill({ response: resp, json });
        return;
      }
      await route.continue();
    });
    await unconfPage.goto(service.base);
    await unconfPage.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
    const unconfTutor = unconfPage.locator(".tutor");
    await unconfTutor.locator(".tutor-status-pill").getByText("离线演示").waitFor();
    assert.equal(await unconfTutor.getByLabel("调用方式").count(), 0);
    assert.equal(await unconfTutor.locator(".tutor-tool-note").count(), 0);
    await unconfTutor.getByRole("button", { name: /^\+ 引用/ }).waitFor();
    await unconfTutor.getByLabel("导师问题").fill("P17-A 未配置凭据首轮提问");
    await unconfPage.route("**/api/runs", route => route.abort(), {times:1});
    await button(unconfTutor, "发送提问").click();
    await unconfTutor.getByRole("alert").waitFor();
    assert.equal(await unconfTutor.getByLabel("导师问题").inputValue(), "P17-A 未配置凭据首轮提问");
    // Hold only this retry at the existing offline approval gate. The ordinary three-part
    // template can finish in ~105 ms, before a keyboard cancellation reaches the worker.
    await unconfPage.route("**/api/runs", route => {
      const body = route.request().postDataJSON();
      assert.equal(body.mode, "simulated");
      assert.equal(body.exercise, false);
      return route.continue({ postData: JSON.stringify({ ...body, exercise: true }) });
    }, {times:1});
    await button(unconfTutor, "发送提问").click();
    await unconfTutor.getByText("允许读取本步练习反馈？", {exact:true}).waitFor();
    const cancellation = unconfPage.waitForResponse("**/api/runs/*/cancel");
    await button(unconfTutor, "取消执行").press("Enter");
    const cancelled = await cancellation;
    assert.equal(cancelled.request().method(), "POST");
    assert.equal(cancelled.status(), 200);
    assert.ok(["cancelling", "cancelled"].includes((await cancelled.json()).status));
    await unconfTutor.getByText(/离线示例 · 已取消/).waitFor();
    await unconfTutor.getByLabel("导师问题").fill("取消后再次提问");
    await unconfTutor.getByLabel("导师问题").press("Control+Enter");
    await unconfTutor.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
    console.log("P21-C offline approval fixture: POST cancel 200, cancelled, next ordinary question completed");
    assert.equal(await unconfTutor.locator(".tutor-offline-banner").count(), 0);
    const offlineCount = ((await unconfTutor.textContent()) ?? "").match(/离线演示/g)?.length ?? 0;
    assert.equal(offlineCount, 1, `Expected 离线演示 to appear exactly once in unconfigured Tutor after first turn, got ${offlineCount}`);
    // Clear the single test turn via 新对话 so Mini Agent thread remains clean for subsequent steps.
    await button(unconfTutor, "新对话").click();
    await unconfTutor.locator(".tutor-welcome-card").waitFor();
  } finally {
    await unconfPage.close();
  }

  // P11-D (1): Mini Agent unbound page editor -> complete TODO 01 -> click 运行测试 -> 2 cases pass.
  // P12-A + P12-B: chapter switch auto-focuses TODO 05, inline test drawer with expected/actual diff + ask tutor, Ctrl+Enter, scratch persistence, and 重置代码.
  assert.equal(await button(page, "测试").count(), 0);
  await button(page, "05　裁剪上下文窗口").click();
  await page.getByRole("heading", { name: "裁剪上下文窗口", exact: true }).waitFor();
  await button(page, "编辑").click();
  const miniEditor = page.locator(".editor .monaco-editor").first();
  await miniEditor.waitFor();
  await miniEditor.locator(".view-lines").getByText(/TODO\s+05/).waitFor();
  assert.equal(await miniEditor.locator(".unicode-highlight").count(), 0);
  await button(page, "01　消息与单次调用").click();
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  await button(page, "编辑").click();
  await miniEditor.waitFor();
  const miniStarter = await readFile(resolve("content/project-packs/mini-agent/starter/loop.py"), "utf8");
  // Reset to clean starter first (earlier test inserted a comment line) and run failing inline check.
  await replaceMonacoCode(miniEditor, miniStarter);
  await button(page, "运行测试").click();
  const pageTestPanel = page.getByRole("region", { name: "本步测试" });
  await pageTestPanel.getByText("未通过 · 0 / 2", { exact: true }).waitFor();
  await inspectAttachments();
  await tutorPane.locator(".tutor-context-chip.is-test-fail").getByText("测试 · 未通过", { exact: true }).waitFor();
  assert.ok(await miniEditor.isVisible(), "Monaco editor must remain visible above inline test drawer");
  await pageTestPanel.locator(".check-case-diff .is-expected").first().waitFor();
  await pageTestPanel.locator(".check-case-diff .is-actual").first().waitFor();
  assert.match(await summary.innerText(), /本步代码/);
  const askTroubleshootRequest = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"),
  );
  await pageTestPanel.getByRole("button", { name: "问导师排查", exact: true }).first().click();
  const troubleshootPayload = (await askTroubleshootRequest).postDataJSON();
  assert.match(troubleshootPayload.question, /保持角色与顺序/);
  assert.match(troubleshootPayload.testSummary, /保持角色与顺序.*期望：/);
  assert.match(troubleshootPayload.testSummary ?? "", /本步测试未通过/);
  assert.equal(troubleshootPayload.selection, "");
  assert.match(troubleshootPayload.codeContext, /^def build_messages/);
  assert.equal(troubleshootPayload.codeContextPath, "loop.py");
  await tutorPane.locator('.tutor-turn[data-latest="true"] .tutor-user-bubble').getByText(/保持角色与顺序/).waitFor();
  await tutorPane.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p12b-inline-test-fail.png") });
  await page.setViewportSize({ width: 360, height: 800 });
  await button(mobilebar, "导师").press("Enter");
  await tutorPrompt.fill("先保留问题");
  await button(mobilebar, "学习").press("Enter");
  await pageTestPanel.locator(".check-case-diff .is-actual").first().waitFor();
  assert.ok(await miniEditor.isVisible());
  await button(mobilebar, "导师").press("Enter");
  assert.equal(await tutorPrompt.inputValue(), "先保留问题");
  await tutorPrompt.fill("");
  await button(mobilebar, "学习").press("Enter");
  await page.setViewportSize({ width: 1440, height: 960 });
  const miniSolved = miniStarter.replace(
    "# TODO 01：把助手回复追加到消息列表。",
    'messages.append({"role": "assistant", "content": reply})',
  );
  await replaceMonacoCode(miniEditor, miniSolved);
  await button(page, "重置代码").waitFor();
  await page.getByLabel("调用方式").selectOption("real");
  await page.reload();
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  await page.waitForFunction(() => {
    const select = document.querySelector('select[aria-label="调用方式"]');
    return select instanceof HTMLSelectElement && select.value === "real";
  });
  await page.getByLabel("调用方式").selectOption("simulated");
  await button(page, "编辑").click();
  await miniEditor.waitFor();
  await miniEditor.locator(".view-lines").getByText(/messages\.append\(\{"role":\s+"assistant"/).waitFor();
  await button(page, "重置代码").waitFor();
  // Trigger in-place test execution via Ctrl+Enter inside Monaco editor.
  await miniEditor.locator(".view-lines").click();
  await page.keyboard.press("Control+Enter");
  await pageTestPanel.getByText("全部通过 · 2 / 2", { exact: true }).waitFor();
  assert.ok(await miniEditor.isVisible(), "Monaco editor must stay visible after Ctrl+Enter test run");
  await pageTestPanel.getByText("通过 · 保持角色与顺序", { exact: true }).waitFor();
  await pageTestPanel.getByText("通过 · 使用实际传入的内容", { exact: true }).waitFor();
  await pageTestPanel.getByRole("button", { name: "进入第 2 章", exact: true }).waitFor();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p11d-page-test.png") });
  async function checkFreshness(editor, drawer, wrong, fixed, name) {
    const run = button(page, "运行测试");
    const stale = drawer.getByText("代码已修改，需重新测试", { exact: true });
    async function ask(expectSummary) {
      await tutorPane.getByLabel("导师问题").fill("检查当前代码 " + name);
      const request = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/api/runs"));
      await button(tutorPane, "发送提问").click();
      const payload = (await request).postDataJSON();
      if (expectSummary) assert.match(payload.testSummary ?? "", expectSummary);
      else assert.equal("testSummary" in payload, false);
      const turn = tutorPane.locator('.tutor-turn[data-latest="true"]').filter({ hasText: "检查当前代码 " + name });
      await turn.getByText("离线示例 · 已完成", { exact: true }).waitFor();
    }
    await replaceMonacoCode(editor, wrong);
    await stale.waitFor({timeout: 3500});
    assert.equal(await button(drawer, "标记本章完成").count(), 0);
    assert.equal(await button(drawer, "进入第 2 章").count(), 0);
    assert.equal(await tutorPane.locator(".is-test-pass, .is-test-fail").count(), 0);
    await page.screenshot({path:join(screenshots,"p19c-stale-"+name+".png")});
    assert.doesNotMatch(await summary.innerText(), /测试结果/);
    await ask(null);
    await run.click();
    await drawer.getByText(/未通过 · 0 \/ 2/).waitFor();
    await ask(/本步测试未通过/);
    await replaceMonacoCode(editor, fixed);
    await stale.waitFor();
    await page.route("**/api/exercises/run", route => route.abort(), {times:1});
    await run.click();
    await drawer.getByText("测试未能完成", {exact:true}).first().waitFor();
    await run.click();
    await drawer.getByText("全部通过 · 2 / 2", {exact:true}).waitFor();
    assert.match(await summary.innerText(), /测试结果/);
    await ask(/本步测试全部通过/);
    await inspectAttachments();
    await button(tutorPane, "移除测试结果").click();
    assert.doesNotMatch(await summary.innerText(), /测试结果/);
    await ask(null);
  }
  await checkFreshness(miniEditor, pageTestPanel, "def build_messages(*args):\n    return []\n", miniSolved, "mini");
  const staleLabel = pageTestPanel.getByText("代码已修改，需重新测试", { exact: true });
  async function holdResult(action, label = staleLabel, reset = false) {
    const recap = pageTestPanel.locator(".practice-recap");
    const before = await recap.innerText();
    const { promise, resolve } = Promise.withResolvers();
    await page.route("**/api/exercises/run", async route => {
      const response = await route.fetch();
      await promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await button(page, "运行测试").click();
    await pageTestPanel.getByText("正在运行测试…", {exact:true}).waitFor();
    try { await action(); } finally { resolve(); }
    await label.waitFor();
    await pageTestPanel.getByText(/上次结果 · /).waitFor();
    if (reset) assert.equal(await recap.count(), 0);
    else assert.equal(await recap.innerText(), before);
    assert.equal(await tutorPane.locator(".is-test-pass").count(), 0);
  }
  await holdResult(() => replaceMonacoCode(miniEditor, miniSolved + "\n# change while running"));
  await holdResult(async () => {
    await button(page, "05　裁剪上下文窗口").click();
    await button(page, "编辑").click();
    await button(page, "01　消息与单次调用").click();
    await button(page, "编辑").click();
  }, pageTestPanel.getByText("已切换章节，需重新测试", {exact:true}));
  await button(page, "运行测试").click();
  await pageTestPanel.getByText("全部通过 · 2 / 2", {exact:true}).waitFor();
  await button(page, "05　裁剪上下文窗口").click();
  await button(page, "编辑").click();
  await replaceMonacoCode(miniEditor, miniSolved + "\n# shared file");
  await button(page, "01　消息与单次调用").click();
  await button(page, "编辑").click();
  await staleLabel.waitFor();
  await holdResult(() => button(page, "重置代码").click(), staleLabel, true);
  await replaceMonacoCode(miniEditor, miniSolved);
  await button(pageTestPanel, "收起测试").click();
  await button(pageTestPanel, "展开测试").waitFor();
  await button(page, "重置代码").click();
  assert.equal(await button(page, "重置代码").count(), 0);
  await miniEditor.locator(".view-lines").getByText(/TODO\s+01/).waitFor();
  assert.equal(
    await page.evaluate(() => localStorage.getItem("devlearn.scratch.mini-agent/1.0.0/practice-a")),
    null,
  );

  // P11-D (2): Author a custom Python code exercise -> dry-run test -> publish -> solve in page editor & run tests.
  await button(page, "课程与内容").click();
  await creatorAction(catalog, "新建阅读课");
  await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
  await button(page, "课程设置").click();
  const p11dDrawer = page.getByRole("complementary", { name: "课程设置" });
  await p11dDrawer.getByLabel("课程名称").fill("Python 实战代码课");
  await p11dDrawer.getByLabel("课程目标").fill("在页面编辑器编写 Python 函数并一键跑测");
  await p11dDrawer.getByLabel("内容来源").fill("自编 Python 代码练习");
  await p11dDrawer.getByLabel("使用说明").fill("供本机学习使用");
  await button(p11dDrawer, "关闭设置").click();
  await page.getByLabel("章节名称").fill("补全求和函数");
  await page.getByLabel("本章目标").fill("实现 sum_two(a, b) 并通过两条单元测试");
  await page.getByLabel("本章正文").fill("阅读要求后，在下方的 Python 编辑器补全 `sum_two(a, b)`。");
  await button(page, "编辑关联").click();
  const p11dPicker = page.getByRole("complementary", { name: "选择知识点" });
  await p11dPicker.getByRole("checkbox").first().check();
  await button(page, "应用到本章（1）").click();
  await button(page, "添加 Python 代码题").click();
  const questionSection = page.getByRole("region", { name: "编辑本章自测" });
  await questionSection.getByLabel("题目说明").fill("实现 sum_two(a, b)，返回两数之和。");
  // P12-C: verify Tab / Shift+Tab 4-space indentation inside Python code textarea.
  const starterField = questionSection.getByLabel("初始代码");
  await starterField.fill("def sum_two(a, b):\nraise NotImplementedError\n");
  await starterField.focus();
  await starterField.evaluate((el) => el.setSelectionRange(19, 19));
  await starterField.press("Tab");
  assert.equal(await starterField.inputValue(), "def sum_two(a, b):\n    raise NotImplementedError\n");
  await starterField.press("Shift+Tab");
  assert.equal(await starterField.inputValue(), "def sum_two(a, b):\nraise NotImplementedError\n");
  await starterField.press("Tab");
  assert.equal(await starterField.inputValue(), "def sum_two(a, b):\n    raise NotImplementedError\n");
  await questionSection.getByLabel("测试脚本").fill("def test_basic():\n    assert sum_two(2, 3) == 5\n\ndef test_negative():\n    assert sum_two(-1, 4) == 3\n");
  await questionSection.getByLabel("参考实现（可选，试跑时优先使用）").fill("def sum_two(a, b):\n    return a + b\n");
  await questionSection.getByLabel("解题思路（可选）").fill("直接返回 a + b。");
  await button(questionSection, "试跑测试").click();
  const authorTrust = questionSection.getByRole("region", { name: "确认试跑 Python 测试" });
  await authorTrust.waitFor();
  await button(authorTrust, "确认并试跑").click();
  await questionSection.getByText("全部通过 · 2 / 2", { exact: true }).waitFor();
  await questionSection.getByText("通过 · test_basic", { exact: true }).waitFor();
  await questionSection.getByText("通过 · test_negative", { exact: true }).waitFor();
  await button(page, "试学本章").click();
  await page.getByRole("region", { name: "Python 代码练习" }).getByText("solution.py", { exact: true }).waitFor();
  await button(page, "返回编辑").click();
  // P12-C: verify global Ctrl+S saves dirty authoring draft with 3-layer save feedback.
  await page.keyboard.press("Control+s");
  await waitDraftSaved(page);
  await page.locator(".author-save-toast").filter({ hasText: /草稿已保存（修订 #\d+ · \d{2}:\d{2}）/ }).waitFor();
  await button(page, "发布到本机").click();
  await button(page, "确认发布").click();
  await page.getByText("课程已发布到本机。", { exact: true }).waitFor();
  await button(page, "开始学习").click();
  await page.getByRole("heading", { name: "补全求和函数", exact: true }).waitFor();
  const customPySection = page.getByRole("region", { name: "Python 代码练习" });
  const customEditor = customPySection.locator(".editor .monaco-editor").first();
  await customEditor.waitFor();
  await replaceMonacoCode(customEditor, "def sum_two(a, b):\n    return a + b\n");
  await button(customPySection, "运行测试").click();
  const learnerTrust = customPySection.getByRole("region", { name: "确认运行自编 Python 测试" });
  await learnerTrust.waitFor();
  await learnerTrust.getByText(/当前 Windows 用户权限/).waitFor();
  const testDisclosure = learnerTrust.locator("details").filter({ hasText: "查看完整测试脚本" });
  await testDisclosure.locator("summary").press("Enter");
  assert.match(await testDisclosure.locator("pre").innerText(), /def test_negative/);
  await learnerTrust.scrollIntoViewIfNeeded();
  await learnerTrust.screenshot({path:join(screenshots,"p20-trust.png")});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await learnerTrust.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await learnerTrust.screenshot({path:join(screenshots,"p20-trust-mobile.png")});
  await page.setViewportSize({width:1440,height:960});
  await button(learnerTrust,"取消").press("Enter");
  await learnerTrust.waitFor({state:"hidden"});
  await button(customPySection, "运行测试").click();
  await button(learnerTrust, "确认并运行").click();
  const customDrawer = customPySection.getByRole("region", { name: "本步测试" });
  await customDrawer.getByText("全部通过 · 2 / 2", { exact: true }).waitFor();
  assert.ok(await customEditor.isVisible(), "Custom Python editor must stay visible above inline test drawer");
  await customDrawer.getByText("通过 · test_basic", { exact: true }).waitFor();
  await customDrawer.getByText("通过 · test_negative", { exact: true }).waitFor();
  await checkFreshness(customEditor, customDrawer, "def sum_two(a, b):\n    return 0\n", "def sum_two(a, b):\n    return a + b\n", "custom");
  await page.reload();
  await button(customPySection, "运行测试").click();
  await learnerTrust.waitFor();
  await button(learnerTrust, "确认并运行").click();
  await customDrawer.getByText("全部通过 · 2 / 2", {exact:true}).waitFor();
  const completeCustomBtn = customDrawer.getByRole("button", { name: "标记本章完成", exact: true });
  await completeCustomBtn.waitFor();
  await customPySection.scrollIntoViewIfNeeded();
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p11d-custom-python.png") });
  // P12-C: complete a linked custom chapter and verify its knowledge node is exposed on the graph.
  await completeCustomBtn.click();
  await page.locator(".lesson-completed:visible").waitFor();
  await button(page, "知识关系图谱").click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  await page.getByLabel("搜索知识").fill("Agent 开发");
  await page.locator(".graph-results").getByRole("button", { name: "Agent 开发", exact: true }).click();
  await page.locator(".graph-detail").getByRole("heading", { name: "Agent 开发", exact: true }).waitFor();
  await page.locator('.graph-detail [data-learning-status="已接触"]').waitFor();
  assert.equal(
    await page.locator(".graph").evaluate((el) => el._cyreg.cy.getElementById("agent").hasClass("exposed")),
    true,
  );

  // P16-A / P17-A: Export zone bundle modal from Graph 专区操作 menu & LocalContent, verify summary, form controls,
  // real .devlearn-zone.zip download, and desktop/mobile zero horizontal overflow.
  await openGraphZoneAction("导出专区包");
  const exportDialog = page.getByRole("dialog", { name: "导出专区包" });
  await exportDialog.waitFor();
  await exportDialog.locator(".bundle-export-summary").getByText("Agent 开发", { exact: true }).waitFor();
  await exportDialog.locator(".bundle-export-privacy").getByText(/不包含我的笔记/).waitFor();
  await exportDialog.locator(".bundle-export-course-list").getByText("Python 实战代码课", { exact: true }).waitFor();
  await exportDialog.locator(".bundle-export-python-note").getByText(/Python 代码自测题/).waitFor();
  await exportDialog.getByLabel("作者署名").fill("P16 验收作者");
  await button(exportDialog, "MIT").click();
  assert.equal(await exportDialog.getByLabel("共享协议", { exact: true }).inputValue(), "MIT");
  const notesCheckbox = exportDialog.getByLabel(/包含微课教材与教材链接/);
  assert.equal(await notesCheckbox.isChecked(), false);
  assert.ok(await viewportFits());
  assert.ok(await exportDialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.screenshot({ path: join(screenshots, "p16a-export-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await exportDialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.screenshot({ path: join(screenshots, "p16a-export-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 960 });
  const [bundleDownload] = await Promise.all([
    page.waitForEvent("download"),
    button(exportDialog, "下载专区包（.zip）").click(),
  ]);
  assert.equal(bundleDownload.suggestedFilename(), "agent-development-v1.0.0.devlearn-zone.zip");
  const downloadedPath = await bundleDownload.path();
  assert.ok(downloadedPath, "Expected downloaded bundle path");
  const downloadedBytes = await readFile(downloadedPath);
  assert.ok(downloadedBytes.length > 200, `Expected non-empty ZIP, got ${downloadedBytes.length} bytes`);
  assert.equal(downloadedBytes[0], 0x50);
  assert.equal(downloadedBytes[1], 0x4b);
  assert.equal(downloadedBytes[2], 0x03);
  assert.equal(downloadedBytes[3], 0x04);
  await exportDialog.getByRole("status").filter({
    hasText: "已生成并开始下载 agent-development-v1.0.0.devlearn-zone.zip",
  }).waitFor();
  await page.keyboard.press("Escape");
  await exportDialog.waitFor({ state: "hidden" });

  await button(page, "课程与内容").click();
  const p16ZonesSection = await openContentTask(page, "学习专区");
  const p16AgentZoneRow = p16ZonesSection.locator(".course-row").filter({ hasText: "Agent 开发" }).first();
  await p16AgentZoneRow.locator(".action-menu summary").click();
  await button(p16AgentZoneRow, "导出专区包").click();
  await exportDialog.waitFor();
  await exportDialog.locator(".bundle-export-summary").getByText("Agent 开发", { exact: true }).waitFor();
  await button(exportDialog, "取消").click();
  await exportDialog.waitFor({ state: "hidden" });

  // P16-B: Full end-to-end export -> ZIP import preview & conflict copy -> enter graph ->
  // verify imported micro-lesson & course -> clone zone and verify micro-lesson inherited + desktop/mobile zero overflow.
  const customVibeRow = p16ZonesSection.locator(".course-row").filter({ hasText: "Vibe Coding（我的副本）" }).first();
  await button(customVibeRow, "进入图谱").click();
  await page.locator(".graph-heading").getByText(/Vibe Coding（我的副本）/).waitFor();
  const originalCustomZoneId = await zoneSelect.inputValue();
  await page.getByLabel("搜索知识").fill("Vibe Coding");
  await page.locator(".graph-results").getByRole("button", { name: "Vibe Coding", exact: true }).click();
  await button(page, "打开知识点学习").click();
  const vibeNodeStudy = page.getByRole("region", { name: "知识点学习：Vibe Coding" });
  await vibeNodeStudy.getByRole("heading", { name: "Vibe Coding", exact: true, level: 1 }).waitFor();
  await button(vibeNodeStudy, "编辑教材").click();
  await vibeNodeStudy.getByLabel("知识点正文").fill("## P16-B 专属微课笔记\n\n导出并导入后依然完整保留这段微课正文。");
  await button(vibeNodeStudy, "保存教材").click();
  await vibeNodeStudy.getByText("教材已保存。", { exact: true }).waitFor();
  await page.getByRole("banner").getByRole("button", { name: "返回知识图谱", exact: true }).click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();

  await openGraphZoneAction("导出专区包");
  await exportDialog.waitFor();
  await exportDialog.locator(".bundle-export-course-list").getByText("链接驱动项目实战课", { exact: true }).waitFor();
  await exportDialog.getByLabel("作者署名").fill("P16-B 端到端作者");
  const p16bNotesCheck = exportDialog.getByLabel(/包含微课教材与教材链接/);
  assert.equal(await p16bNotesCheck.isChecked(), false);
  await p16bNotesCheck.check();
  await exportDialog.getByText(/仅分享教材和教材链接/).waitFor();
  const [p16bDownload] = await Promise.all([
    page.waitForEvent("download"),
    button(exportDialog, "下载专区包（.zip）").click(),
  ]);
  const p16bZipPath = join(data, "p16b-roundtrip.devlearn-zone.zip");
  await p16bDownload.saveAs(p16bZipPath);
  await page.keyboard.press("Escape");
  await exportDialog.waitFor({ state: "hidden" });
  await button(page, "打开知识点学习").click();
  await button(vibeNodeStudy, "编辑教材").click();
  await vibeNodeStudy.getByLabel("知识点正文").fill("本机后来添加的内容");
  await button(vibeNodeStudy, "保存教材").click();
  await vibeNodeStudy.getByText("教材已保存。", { exact: true }).waitFor();

  await button(page, "课程与内容").click();
  await creatorAction(catalog, "导入已有内容");
  const importPanel = catalog.getByRole("region", { name: "导入专区包" });
  await importPanel.waitFor();
  // Verify GitHub mode tab renders cleanly before switching back to ZIP upload.
  await button(importPanel, "粘贴 GitHub 链接").click();
  await importPanel.getByLabel("公开 GitHub 仓库或子目录链接").waitFor();
  await button(importPanel, "拉取并预览").waitFor();
  await button(importPanel, "上传 .zip 专区包").click();
  await importPanel.locator('input[type="file"]').setInputFiles(p16bZipPath);

  const importPreview = importPanel.locator(".bundle-import-preview");
  await importPreview.waitFor();
  await importPreview.getByText("Vibe Coding（我的副本）", { exact: true }).waitFor();
  await importPreview.getByText(/P16-B 端到端作者/).waitFor();
  await importPreview.locator(".bundle-import-course-list").getByText("链接驱动项目实战课", { exact: true }).waitFor();
  await importPreview.getByLabel("覆盖升级（保留已有章节进度与个人标签）").waitFor();
  assert.ok(await button(importPreview, "确认导入专区").isDisabled());
  await importPreview.getByLabel("作为教材导入正文和链接").check();
  const copyModeRadio = importPreview.getByLabel("另存为新专区副本");
  assert.equal(await copyModeRadio.isChecked(), true);
  await importPreview.getByLabel(/覆盖升级/).check();
  await importPreview.getByText(/1 个节点的教材有差异.*Vibe Coding/).waitFor();
  const replaceNotes = importPreview.getByLabel(/替换上述本地教材/);
  assert.equal(await replaceNotes.isChecked(), false);
  await page.screenshot({ path: join(screenshots, "p19b-conflict.png") });
  await replaceNotes.check();
  await copyModeRadio.check();
  assert.ok(await viewportFits());
  assert.ok(await importPanel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.screenshot({ path: join(screenshots, "p16b-import-preview-desktop.png") });

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await importPanel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.screenshot({ path: join(screenshots, "p16b-import-mobile.png") });
  const touch = await browser.newContext({ hasTouch: true, storageState: await page.context().storageState() });
  try {
    const small = await touch.newPage();
    await small.goto(page.url());
    const picker = small.getByLabel("切换学习专区");
    await picker.waitFor();
    const headerRects = [];
    for (const width of [360, 390]) {
      await small.setViewportSize({ width, height: 844 });
      for (const id of [originalCustomZoneId, "agent-development"]) {
        await picker.tap();
        await small.keyboard.press("Escape");
        await picker.selectOption(id);
        const bounds = await picker.evaluate((select) => {
          const rect = (el) => el.getBoundingClientRect().toJSON();
          return { title: select.selectedOptions[0].textContent, width: innerWidth,
            brand: rect(document.querySelector(".app-header-brand")), select: rect(select),
            back: rect(document.querySelector(".app-header-back")) };
        });
        assert.match(bounds.title, id === originalCustomZoneId ? /Vibe Coding（我的副本）/ : /Agent 开发/);
        assert.ok(bounds.brand.right < bounds.select.left && bounds.select.right < bounds.back.left &&
          bounds.back.right <= width && bounds.select.width > 70, JSON.stringify(bounds));
        headerRects.push(bounds);
        await small.locator(".app-header").screenshot({path:join(screenshots, "header-" + width + "-" + id + ".png")});
      }
      await picker.press("ArrowDown");
      assert.notEqual(await picker.inputValue(), "agent-development");
      await picker.press("Home");
      assert.equal(await picker.inputValue(), "agent-development");
      await small.keyboard.press("Tab");
      assert.ok(await small.locator(".app-header-back").evaluate(el => el === document.activeElement));
    }
    await writeFile(join(screenshots,"header.json"), JSON.stringify(headerRects, null, 2));
  } finally { await touch.close(); }
  await page.setViewportSize({ width: 1440, height: 960 });

  await button(importPreview, "确认导入专区").click();
  const importSuccess = importPanel.locator(".bundle-import-success");
  await importSuccess.waitFor();
  await importSuccess.getByText(/专区已导入：Vibe Coding（我的副本）（导入副本）/).waitFor();
  await button(importSuccess, "立即进入图谱").click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  const importedZoneId = await zoneSelect.inputValue();
  assert.notEqual(importedZoneId, originalCustomZoneId);
  assert.equal(await page.locator(".rail .chapter-list").count(), 0);
  await button(page, "返回课程").click();
  await page.locator(".chapter-list h2").getByText("链接驱动项目实战课", { exact: true }).waitFor();
  await button(page, "知识关系图谱").click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();

  // Verify imported micro-lesson is intact on the newly imported zone.
  await page.getByLabel("搜索知识").fill("Vibe Coding");
  await page.locator(".graph-results").getByRole("button", { name: "Vibe Coding", exact: true }).click();
  await button(page, "打开知识点学习").click();
  await vibeNodeStudy.getByRole("heading", { name: "P16-B 专属微课笔记", exact: true }).waitFor();

  // Clone the imported zone ("复制为我的专区") and verify micro-lesson markdown is inherited!
  await button(page, "课程与内容").click();
  const importedZoneRow = p16ZonesSection
    .locator(".course-row")
    .filter({ hasText: "Vibe Coding（我的副本）（导入副本）" })
    .first();
  await importedZoneRow.locator(".action-menu summary").click();
  await button(importedZoneRow, "复制为我的专区").click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  const clonedImportedZoneId = await zoneSelect.inputValue();
  assert.notEqual(clonedImportedZoneId, importedZoneId);
  assert.notEqual(clonedImportedZoneId, originalCustomZoneId);
  await page.getByLabel("搜索知识").fill("Vibe Coding");
  await page.locator(".graph-results").getByRole("button", { name: "Vibe Coding", exact: true }).click();
  await button(page, "打开知识点学习").click();
  await vibeNodeStudy.getByRole("heading", { name: "P16-B 专属微课笔记", exact: true }).waitFor();

  // One-click cascade delete UX: delete the imported zone (with its bundled course) from OUTSIDE that zone,
  // then delete the course-free cloned zone from INSIDE that zone and verify clean fallback to Agent 开发.
  await button(page, "课程与内容").click();
  const exactImportedTitle = page.locator(".content-card-title-row strong", {
    hasText: /^Vibe Coding（我的副本）（导入副本）$/,
  });
  const cascadeTargetRow = p16ZonesSection
    .locator(".course-row")
    .filter({ has: exactImportedTitle })
    .first();
  await cascadeTargetRow.locator(".action-menu summary").click();
  await button(cascadeTargetRow, "删除专区").click();
  const cascadeConfirm = cascadeTargetRow.getByRole("group", { name: "确认删除专区" });
  await cascadeConfirm.waitFor();
  await cascadeConfirm.getByText(/该专区包含 1 门课程（链接驱动项目实战课）/).waitFor();
  await button(cascadeConfirm, "一并删除专区及关联内容").click();
  await catalog.getByRole("status").filter({ hasText: /已删除自建专区「Vibe Coding（我的副本）（导入副本）」及其关联内容/ }).waitFor();
  assert.equal(
    await p16ZonesSection.locator(".course-row").filter({ has: exactImportedTitle }).count(),
    0,
  );
  // Delete the currently active cloned zone (0 courses) -> crisp 确认删除专区 & automatic fallback to agent-development.
  const activeClonedRow = p16ZonesSection
    .locator(".course-row")
    .filter({ hasText: "当前专区" })
    .first();
  await activeClonedRow.locator(".action-menu summary").click();
  await button(activeClonedRow, "删除专区").click();
  const simpleConfirm = activeClonedRow.getByRole("group", { name: "确认删除专区" });
  await simpleConfirm.waitFor();
  await button(simpleConfirm, "确认删除专区").click();
  await page.waitForFunction(() => {
    const sel = document.querySelector('select[aria-label="切换学习专区"]');
    return sel instanceof HTMLSelectElement && sel.value === "agent-development";
  });

  await page.context().clearCookies();
  await button(page, "课程与内容").press("Enter");
  await button(page, "导师设置").press("Enter");
  await page.getByRole("alert").filter({ hasText: /本机会话已失效/ }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("heading", { name: "课程与内容" }).isVisible(), true);
  await capture("session-expired", ".session-notice", "rgb(254, 243, 199)");
  await button(page, "重新配对").press("Enter");
  await page.getByRole("heading", { name: "DevLearn 本机配对" }).waitFor();
  await writeFile(join(screenshots, "proof.json"), JSON.stringify({ assets, theme, paints, canvasTones, marker, editorPaint, findControls,
    entry: service.base, edge: browser.version(), mobile: "390×844 viewport" }, null, 2));
  console.log("Site visual checks passed: entry, recovery, workbench, dark Diff, graph, tags, settings, import, light reading and session expiry", service.base);
}

async function verifyAutoPair(service) {
  // 1. Invalid #pair= token must scrub URL hash immediately, attempt POST /api/pair once, and fall back to manual pairing screen.
  const invalidContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const page = await invalidContext.newPage();
    let pairRequests = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url().endsWith("/api/pair")) pairRequests += 1;
    });
    await page.goto(`${service.base}/#pair=InvalidCode12345`);
    await page.getByRole("heading", { name: "DevLearn 本机配对" }).waitFor();
    assert.equal(await page.evaluate(() => window.location.hash), "");
    await page.getByRole("status").filter({ hasText: /自动配对未成功/ }).waitFor();
    assert.equal(pairRequests, 1, `Expected exactly 1 auto-pair attempt, got ${pairRequests}`);
  } finally {
    await invalidContext.close();
  }

  // 2. Valid #pair=<code> token must scrub URL hash and land directly in the connected workspace without manual form submission.
  const validContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const page = await validContext.newPage();
    await page.goto(`${service.base}/#pair=${service.code}`);
    await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
    const settledHash = await page.evaluate(() => window.location.hash);
    assert.equal(settledHash.includes("pair="), false, `Expected #pair= scrubbed from hash, got ${settledHash}`);
    assert.match(settledHash, /^#\/zone\//);
    // 3. Normal app hash routes remain preserved and are never scrubbed.
    await page.goto(`${service.base}/#/zone/agent-development/content`);
    await page.getByRole("region", { name: "课程与内容" }).getByRole("heading", { name: "课程与内容" }).waitFor();
    assert.equal(await page.evaluate(() => window.location.hash), "#/zone/agent-development/content");
  } finally {
    await validContext.close();
  }
  console.log("P17-B #pair= auto-pairing checks passed", service.base);
}

async function verifyCourseEvidence(service, restart = false) {
  const page = await pair(service, !restart);
  page.setDefaultTimeout(8000);
  const node = "#/zone/agent-development/node/agent-development/stream";
  const legend = page.locator(".graph-legend-status.is-exposed");
  if (!restart) {
    await button(page, "预览轨迹课").press("Enter");
    await button(page, "确认导入").press("Enter");
    await page.getByRole("heading", { name: "找到首次响应" }).waitFor();
    await button(page, "标记完成").press("Enter");
    await page.locator(".lesson-completed:visible").waitFor();
    await button(page, "知识关系图谱").press("Enter");
    await legend.filter({ hasText: /2\s*\/\s*22/ }).waitFor();
    await page.waitForLoadState("networkidle");
    await page.reload();
  } else {
    await button(page, "课程与内容").waitFor();
    await page.goto(service.base + node);
    await page.locator(".node-evidence-chip[data-learning-status=已接触]").first().waitFor();
    await button(page, "返回知识图谱").press("Enter");
  }
  await legend.filter({ hasText: /2\s*\/\s*22/ }).waitFor();
  await page.getByLabel("搜索知识").fill("流式输出");
  const item = button(page.locator(".graph-results"), "流式输出");
  await item.press("Enter");
  assert.equal(await item.getAttribute("data-learning-status"), "已接触");
  await page.locator(".graph-detail").getByText("已接触", { exact: true }).waitFor();
  assert.ok(await page.locator(".graph").evaluate(el => el._cyreg.cy.getElementById("stream").hasClass("exposed")));
  await page.screenshot({ path: join(screenshots, restart ? "restart.png" : "refresh.png") });
  await button(page, "打开知识点学习").press("Enter");
  await page.waitForURL(service.base + "/" + node);
  await page.locator(".node-evidence-chip[data-learning-status=已接触]").first().waitFor();
  await page.waitForLoadState("networkidle");
  await page.reload();
  await page.locator(".node-evidence-chip[data-learning-status=已接触]").first().waitFor();
  if (restart) {
    await page.setViewportSize({width:390, height:844});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({path:join(screenshots,"node-mobile.png")});
    await verifyNativeZoom(page, service);
  }
  await page.waitForLoadState("networkidle");
  await page.context().close();
  console.log("P19-D / P33 2/22 exposed graph, canvas, detail, direct micro-lesson", restart ? "restart" : "refresh", service.base);
}

async function verifyEditing(service) {
  const page = await pair(service);
  page.setDefaultTimeout(6500);
  const content = page.url();
  await creatorAction(page, "新建阅读课", true);
  const title = page.getByLabel("章节名称");
  await title.fill("跨历史保存");
  const draft = page.url();
  const confirm = page.getByRole("dialog", { name: "处理未保存编辑" });
  await page.goBack();
  await confirm.waitFor();
  await page.waitForURL(draft);
  assert.equal(await button(confirm, "继续编辑").evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Escape");
  assert.equal(await title.inputValue(), "跨历史保存");
  await page.goBack();
  await button(confirm, "保存并离开").click();
  await page.waitForURL(content);
  await page.goForward();
  await title.waitFor();
  assert.equal(await title.inputValue(), "跨历史保存");
  await page.goto(service.base + "#/zone/agent-development/node/agent-development/tools");
  await button(page, "编辑教材").click();
  const original = page.url();
  const input = page.getByLabel("知识点正文");
  await input.fill("中".repeat(11000));
  await page.getByText(/正文超过UTF-8/).waitFor();
  assert.ok(await button(page, "保存教材").isDisabled());
  await input.fill("a".repeat(32001));
  await page.getByText(/正文超过32000/).waitFor();
  await input.fill("中🧭abc");
  await page.locator(".node-rail-neighbor").first().press("Enter");
  await button(confirm, "继续编辑").click();
  assert.equal(page.url(), original);
  assert.equal(await input.inputValue(), "中🧭abc");
  await page.route("**/knowledge/nodes/agent-development/tools", route => route.abort(), { times: 1 });
  await page.locator(".node-rail-neighbor").first().click();
  await button(confirm, "保存并离开").click();
  await confirm.getByRole("alert").waitFor();
  await page.screenshot({path:join(screenshots,"retry.png")});
  await button(confirm, "保存并离开").click();
  await page.waitForURL(url => url.href !== original);
  await page.goBack();
  await page.waitForURL(original);
  await button(page, "编辑教材").click();
  assert.equal(await input.inputValue(), "中🧭abc");
  const other = await page.context().newPage();
  await other.goto(original);
  await button(other, "编辑教材").click();
  await other.getByLabel("知识点正文").fill("另一窗口");
  await button(other, "保存教材").click();
  await button(other, "编辑教材").waitFor();
  await input.fill("冲突内容");
  await button(page, "保存教材").click();
  await page.getByText(/内容已更新。请先复制/).waitFor();
  assert.equal(await input.inputValue(), "冲突内容");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({path:join(screenshots,"conflict.png")});
  await button(page, "放弃修改并重新载入").click();
  await button(page, "编辑教材").click();
  assert.equal(await input.inputValue(), "另一窗口");
  await button(page, "取消").first().click();
  await page.getByRole("tab", { name: "我的笔记" }).click();
  await other.getByRole("tab", { name: "我的笔记" }).click();
  await button(page, "编辑笔记").press("Enter");
  await button(other, "编辑笔记").click();
  await other.getByLabel("笔记正文").fill("私人笔记 · 另一窗口");
  await button(other, "保存笔记").click();
  await other.getByText("笔记已保存。").waitFor();
  const privateInput = page.getByLabel("笔记正文");
  await privateInput.fill("私人草稿");
  await button(page, "保存笔记").press("Enter");
  await page.getByText(/内容已更新。请先复制/).waitFor();
  assert.equal(await privateInput.inputValue(), "私人草稿");
  await button(page, "放弃修改并重新载入").click();
  await page.locator(".node-study-personal").getByText("私人笔记 · 另一窗口").waitFor();
  await button(page, "编辑笔记").scrollIntoViewIfNeeded();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({path:join(screenshots,"p20-personal-mobile.png")});
  await button(page, "编辑教材").click();
  assert.equal(await input.inputValue(), "另一窗口");
  await input.fill("放弃这一稿");
  await page.goForward();
  await confirm.waitFor();
  await page.waitForURL(original);
  await button(confirm, "放弃修改").click();
  await page.waitForURL(url => url.href !== original);
  await page.context().close();
  console.log("P19-A author history, neighbor, limits, retry, two windows and forward discard passed", service.base);
}

async function graphPoint(page, name) {
  const canvas = page.locator(".graph");
  await canvas.scrollIntoViewIfNeeded();
  const point = await canvas.evaluate(async el => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const cy = el._cyreg.cy;
    const n = cy.getElementById("session");
    const rect = el.getBoundingClientRect();
    const x = rect.left + n.renderedPosition().x, y = rect.top + n.renderedPosition().y;
    const hit = document.elementFromPoint(x, y);
    return { x, y, hit: hit?.tagName, visible: el.contains(hit), zoom: cy.zoom(), pan: cy.pan(),
      position: n.position(), focused: n.hasClass("focus"), count: cy.nodes().length,
      detailLeft: document.querySelector(".graph-detail-overlay").getBoundingClientRect().left,
      width: innerWidth, ratio: devicePixelRatio, overflow: document.documentElement.scrollWidth > innerWidth };
  });
  if (name) {
    const path = join(screenshots, name + ".png");
    if (point.ratio === 1.25) {
      const capture = await page.context().newCDPSession(page);
      await writeFile(path, Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64"));
    } else await page.screenshot({path});
    await writeFile(join(screenshots, name + ".json"), JSON.stringify(point, null, 2));
  }
  return point;
}

async function selectGraphSession(page) {
  await page.getByLabel("搜索知识").fill("会话");
  const result = page.locator(".graph-results").getByRole("button", { name: /会话$/ }).first();
  await result.press("Enter");
  await page.locator(".graph-detail h2").getByText("会话", {exact:true}).waitFor();
}

async function verifyGraphVisibility(service) {
  const page = await pair(service, false);
  page.setDefaultTimeout(7000);
  await page.setViewportSize({width:1280, height:860});
  await page.route("**/api/knowledge/tags", route => route.abort(), {times:1});
  await button(page, "知识关系图谱").click();
  await button(page, "重新加载标签").click();
  await button(page, "添加标签").waitFor();
  await button(page, "收起详情").click();
  await button(page, "适应视图").click();
  const start = await graphPoint(page, "edge-fit");
  assert.ok(start.visible && start.count === 22);
  await page.mouse.click(start.x, start.y);
  await page.locator(".graph-detail h2").getByText("会话", {exact:true}).waitFor();
  const detail = await graphPoint(page, "edge-detail");
  await button(page, "打开图谱导师").click();
  const tutor = await graphPoint(page, "edge-tutor");
  for (const width of [1280, 1024]) {
    await page.setViewportSize({width,height:860});
    const point = await graphPoint(page, "controls-" + width);
    assert.ok(point.visible && point.focused && !point.overflow, JSON.stringify(point));
    for (const selector of [".graph-detail h2", ".graph-detail-head small", ".graph-detail-close", ".graph-search-input"]) {
      assert.ok(await page.locator(selector).evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + 4, r.top + r.height / 2));
      }), selector + " obscured at " + width);
    }
  }
  await page.setViewportSize({width:1280,height:860});
  const widened = await graphPoint(page);
  await button(page.locator(".tutor"), "收起导师").click();
  const back = await graphPoint(page, "edge-back");
  for (const p of [detail, tutor, back]) {
    assert.ok(p.visible && p.focused && !p.overflow, JSON.stringify(p));
    assert.deepEqual(p.position, start.position);
    assert.equal(p.zoom, start.zoom);
  }
  assert.deepEqual(widened.pan, back.pan);
  const graph = page.locator(".graph");
  const search = page.getByLabel("搜索知识");
  const clear = button(page, "清除筛选与选择");
  await page.emulateMedia({reducedMotion:"reduce"});
  for (const width of [390, 360]) {
    await page.setViewportSize({width, height:800});
    await clear.click();
    await button(page, "适应视图").click();
    const fit = await graphPoint(page, "fit-" + width);
    assert.ok(fit.visible && !fit.overflow, JSON.stringify(fit));
    const blocked = await graph.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el._cyreg.cy.nodes().filter(n => {
        const {x,y} = n.renderedPosition();
        return !el.contains(document.elementFromPoint(r.left + x, r.top + y));
      }).map(n => n.id());
    });
    assert.deepEqual(blocked, [], "All 22 centers must clear the toolbar and dock at " + width);
    // Two independent taps on the same node must not become a Cytoscape double-tap.
    await sleep(350);
    await page.mouse.click(fit.x, fit.y);
    await page.locator(".graph-detail h2").getByText("会话", {exact:true}).waitFor();
    const selected = await graphPoint(page, "detail-" + width);
    assert.ok(selected.visible && selected.focused && !selected.overflow);
    assert.deepEqual(selected.pan, fit.pan);
  }
  const label = id => graph.evaluate((el, id) => el._cyreg.cy.getElementById(id).style("label"), id);
  await clear.click();
  await button(page, "缩小图谱").press("Enter");
  assert.equal(await label("session"), "");
  await search.fill("会话");
  await page.waitForFunction(() => document.querySelector(".graph")._cyreg.cy.getElementById("session").style("label") === "会话");
  await selectGraphSession(page);
  await search.fill("");
  assert.equal(await label("session"), "会话");
  assert.equal(await label("messages"), "");
  const small = await graphPoint(page, "overview");
  assert.ok(small.visible && small.zoom < 0.75);
  await button(page, "打开知识点学习").press("Enter");
  await page.locator(".node-study-actions .node-mastery-btn").click();
  await page.locator('.node-study-actions .node-mastery-btn[aria-pressed="true"]').waitFor();
  await button(page, "返回知识图谱").click();
  await page.locator('.graph-detail [data-mastered="true"]').waitFor();
  await page.setViewportSize({width:1280,height:860});
  for (let i = 0; i < 4; i++) await button(page, "放大图谱").press("Enter");
  assert.equal(await label("messages"), "消息");
  await button(page, "适应视图").click();
  const zoomed = await graphPoint(page, "restored-labels");
  const neighbor = await graph.evaluate(el => el._cyreg.cy.getElementById("messages").renderedPosition());
  const rect = await graph.boundingBox();
  await page.mouse.click(rect.x + neighbor.x, rect.y + neighbor.y);
  await page.locator(".graph-detail h2").getByText("消息", {exact:true}).waitFor();
  await selectGraphSession(page);
  await search.fill("");
  const grab = await graphPoint(page);
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x - 34, grab.y + 50, {steps:12});
  await page.mouse.up();
  const moved = await graphPoint(page, "drag");
  assert.notDeepEqual(moved.position, zoomed.position);
  await button(page, "添加标签").click();
  await page.getByLabel("标签名称").fill("复习会话");
  await button(page, "保存标签").click();
  await button(page, "移除标签 复习会话").waitFor();
  await button(page, "我的标签").click();
  await page.locator(".graph-tag-panel").getByText(/复习会话/).first().waitFor();
  await page.keyboard.press("Escape");
  await button(page, "打开知识点学习").click();
  await button(page, "返回知识图谱").click();
  await button(page, "移除标签 复习会话").waitFor();
  await page.locator('.graph-detail [data-mastered="true"]').waitFor();
  assert.match(await page.locator(".graph-legend-status.is-mastered").innerText(), /1\s*\/\s*22/);
  assert.deepEqual((await graphPoint(page, "return")).position, moved.position);
  await verifyNativeZoom(page, service);
  await page.route("**/api/knowledge/graph", async route => {
    const response = await route.fetch();
    await route.fulfill({json:{...await response.json(), nodes:[], edges:[], lessons:{}}});
  }, {times:1});
  await page.reload();
  await page.getByText("当前图谱暂无知识点。").waitFor();
  assert.equal(await page.locator(".graph-detail h2").count(), 0);
  await page.reload();
  await selectGraphSession(page);
  await button(page, "移除标签 复习会话").waitFor();
  assert.deepEqual((await graphPoint(page, "reload")).position, moved.position);
  await page.context().close();
  console.log("P21-D graph visibility passed", service.base);
}

async function pasteCode(page, editorHost, code) {
  await editorHost.locator(".view-lines").click();
  await page.keyboard.press("Control+a");
  await editorHost.evaluate((node, text) => {
    const target =
      (document.activeElement && node.contains(document.activeElement) ? document.activeElement : null)
      ?? node.querySelector("textarea.inputarea, .native-edit-context");
    if (!target) throw new Error("Monaco input target not found");
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    target.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, code.replaceAll("\r\n", "\n"));
}

async function verifyExportFocus(page, action, trigger) {
  await action.press("Enter");
  const dialog = page.getByRole("dialog", { name: "导出专区包" });
  await dialog.locator("h2:focus").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await trigger.and(page.locator(":focus")).waitFor({timeout:2500});
  console.log("Export returned focus to", await trigger.evaluate(el => el.getAttribute("aria-label") || el.innerText));
}

async function verifyZoneMenu(page, capture) {
  const zone = (await openContentTask(page, "学习专区")).locator(".course-row").filter({hasText:"Agent 开发"}).first();
  const more = zone.locator(".action-menu summary");
  await more.press("Enter");
  await page.keyboard.press("Tab");
  const first = button(zone, "导出专区包");
  await first.waitFor();
  assert.ok(await first.evaluate(el => el === document.activeElement));
  assert.ok(await button(zone, "复制为我的专区").evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2));
  }));
  await capture();
  await page.keyboard.press("Escape");
  assert.ok(await more.evaluate(el => el === document.activeElement && !el.parentElement.open));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  assert.ok(await first.evaluate(el => el === document.activeElement));
  await verifyExportFocus(page, first, more);
}

async function verifyCandidate(page) {
  const preview = page.locator(".candidate");
  await preview.getByRole("heading", {name:"项目预览"}).waitFor();
  assert.match(await preview.innerText(), /3 个文件 · 4\.6 KiB/);
  assert.ok(await preview.locator("h3").evaluate(el => Number(getComputedStyle(el).fontWeight) >= 600));
  assert.deepEqual((await preview.locator("li code").allTextContents()).sort(), ["README.md", "loop.py", "tests/test_loop.py"]);
  for (const name of ["放弃预览", "使用此项目"]) {
    assert.ok(await button(preview,name).evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) &&
        document.documentElement.scrollWidth <= innerWidth && el.closest(".candidate").scrollWidth <= el.closest(".candidate").clientWidth;
    }), name + " must be visible and clickable");
  }
}

async function verifyProjectReading(service) {
  const page = await pair(service, false);
  page.setDefaultTimeout(8000);
  await page.setViewportSize({width:1440,height:960});
  const shot = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({path:join(screenshots,name+".png")});
  };
  const panel = page.getByRole("region", {name:"Agent 项目读码"});
  const menu = panel.locator(".action-menu summary");
  const click = async name => {
    if (["切换来源","清除缓存","重新同步"].includes(name)) await menu.press("Enter");
    await button(panel,name).press("Enter");
  };
  const project = page.getByRole("button",{name:/^项目读码/});
  const path = panel.getByLabel("本机只读目录路径");
  const draft = page.getByLabel("导师问题");
  const attached = page.locator(".tutor-attachments summary");
  const full = panel.getByLabel("每轮附带全部核心源码摘要");
  const dirs = [join(data,"mini-agent"), join(data,"agent-playground"),
    join(data,"第二个本机项目 带空格和较长中文路径","保留原始路径与目录分隔符","乙项目")];
  for (const dir of dirs) {
    await mkdir(join(dir,"tests"),{recursive:true});
    await writeFile(join(dir,"loop.py"),"print('offline')\n".padEnd(2662));
    if (dir !== dirs[0]) {
      await writeFile(join(dir,"README.md"),"# Offline fixture\n".padEnd(1229));
      await writeFile(join(dir,"tests","test_loop.py"),"def test_loop(): pass\n".padEnd(819));
    }
  }
  const digest = () => page.evaluate(async () => (await fetch("/api/projects/mini-agent/digest")).json());
  const writes = [];
  page.on("request", r => { if(r.method() !== "GET" && r.url().includes("/digest")) writes.push(new URL(r.url()).pathname); });
  await project.waitFor();
  const other = await page.context().newPage();
  await other.goto(service.base);
  await button(other,"打开 loop.py").waitFor();
  const layout = await page.evaluate(() => [".rail",".mentor",".lesson-task-card",".lesson-read-head"].map(selector => document.querySelector(selector).clientWidth));
  assert.ok(Math.abs(layout[0]-216)<2 && Math.abs(layout[1]-300)<2 && layout[2]>820 && layout[2]===layout[3],JSON.stringify(layout));
  console.log("1440 rail, tutor, reading and actions", layout);
  const controls = await page.locator(".tutor-composer-foot").evaluate(foot =>
    [...foot.querySelectorAll("button,select")].map(el => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.y + r.height / 2), r.width, el.scrollWidth <= el.clientWidth];
    }));
  console.log("1440 tutor controls [centerY, width, fits]", controls);
  assert.ok(controls.length === 2 && controls.every(([y,,fits]) => fits && Math.abs(y-controls[0][0]) <= 4));
  await shot("first");
  await page.setViewportSize({width:1280,height:860});
  await page.emulateMedia({reducedMotion:"reduce"});
  const file = await button(page,"打开 loop.py").boundingBox();
  const read = await project.boundingBox();
  assert.ok(file.x < read.x && Math.abs(file.y - read.y) < 3 && read.y < 400);
  const text = await page.locator(".lesson-guide:visible").evaluate(el => [el.clientWidth,getComputedStyle(el).fontSize]);
  assert.ok(text[0] > 600 && text[1] === "15px", JSON.stringify(text));
  await shot("desktop-1280");
  await page.setViewportSize({width:1440,height:960});
  // P25-A: prose selection -> 问导师 shows always-visible quote bar WITHOUT expanding 本轮附带, updates placeholder, no duplicate clear buttons.
  const quotedSnippet = await page.evaluate(() => {
    const root = document.querySelector(".lesson-guide");
    if (!root) throw new Error("Missing .lesson-guide");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest("button, textarea, input, summary, .reading-ask-popover")) continue;
      const text = node.textContent?.trim() ?? "";
      if (text.length >= 10) {
        const range = new Range();
        const start = node.textContent.indexOf(text);
        const end = Math.min(node.textContent.length, start + 14);
        range.setStart(node, start);
        range.setEnd(node, end);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return node.textContent.slice(start, end).trim();
      }
    }
    throw new Error("No selectable text in .lesson-guide");
  });
  await page.locator(".lesson-guide .reading-ask-popover").click();
  const quoteBar = page.locator(".tutor-selection-quote");
  await quoteBar.waitFor();
  assert.equal(await page.locator(".tutor-attachments").evaluate((el) => el.open), false);
  assert.ok(((await quoteBar.locator(".tutor-selection-quote-excerpt").textContent()) ?? "").includes(quotedSnippet));
  assert.equal(await draft.getAttribute("placeholder"), "针对这段引用提问，例如「为什么这里要这样做？」");
  await attached.click();
  assert.equal(await page.locator(".tutor").getByRole("button", { name: "清除引用选区" }).count(), 1);
  assert.equal(await page.locator(".tutor-context-chip.is-selection").count(), 0);
  await attached.click();
  await shot("p25-selection-quote");
  await button(quoteBar, "清除引用选区").click();
  assert.equal(await quoteBar.count(), 0);
  assert.equal(await draft.getAttribute("placeholder"), "问问本章内容，或用 @ 引用资料");

  // P25-C: expanding 参考资源 exposes 读入 buttons for both doc & GitHub resources; clicking 读入 preselects without auto-fetching.
  await page.locator(".lesson-meta-triggers").getByRole("button", { name: "参考资源 (4)" }).click();
  assert.equal(await page.locator(".resource-strip .resource-pill-read").count(), 4);
  await page.getByRole("button", { name: "读取「Python asyncio 官方文档」供导师参考" }).click();
  await panel.getByText(/将联网提取静态网页正文/).waitFor();
  await panel.locator(".digest-steps").getByText("1 选择来源").waitFor();
  await panel.locator(".digest-subtitle").getByText(/让右侧 AI 导师只读分析外部项目或参考文档/).waitFor();
  const presetSelect = panel.getByLabel("参考资源");
  assert.equal(await presetSelect.inputValue(), "https://docs.python.org/3/library/asyncio.html");
  assert.ok(await button(panel, "确认读取").evaluate((el) => el === document.activeElement));
  assert.equal(await panel.locator("form code").count(), 0);
  assert.equal(writes.length, 0);
  await presetSelect.selectOption("https://github.com/anthropics/anthropic-sdk-python");
  await panel.getByText(/将联网读取公开 GitHub 项目/).waitFor();
  await panel.locator(".digest-preset-note").getByText(/推荐看点：对照生产级消息结构与工具调用请求格式/).waitFor();
  await shot("confirm");
  await page.keyboard.press("Escape");
  await project.press("Enter");
  await click("本机目录");
  await path.fill(dirs[0]);
  assert.equal(await panel.locator("form code").count(), 0);
  assert.equal(writes.length,0);
  await click("确认读取");
  await button(panel,"使用此项目").waitFor();
  assert.equal(await digest(),null);
  assert.doesNotMatch(await panel.innerText(), /替换本机缓存|当前仍使用/);
  await shot("initial-preview");
  await click("使用此项目");
  const guide = panel.locator(".digest-applied-guide");
  await guide.getByText(/已接入 mini-agent.*目录与文件索引/).waitFor();
  await panel.locator(".project-digest-details > summary").click();
  await panel.locator(".project-digest-optin-hint").getByText(/省上下文默认仅传索引/).waitFor();
  await button(guide, "去向导师提问").click();
  assert.ok(await draft.evaluate(el => el === document.activeElement));
  await guide.getByRole("button", { name: "关闭提示" }).click();
  await guide.waitFor({ state: "hidden" });
  await full.check();
  await draft.fill("先保留草稿 @loop");
  await page.locator(".tutor-ref-option").filter({hasText:"loop.py"}).last().click();
  const question = await draft.inputValue();
  const original = await digest();
  const staleDraft = other.getByLabel("导师问题");
  await staleDraft.fill("未看到项目时的提问");
  let otherRequests = 0;
  other.on("request",req=>{ if(req.url().endsWith("/api/runs")) otherRequests++; });
  const refused = other.waitForResponse(r => r.url().endsWith("/api/runs"));
  await staleDraft.press("Control+Enter");
  const response = await refused;
  assert.equal(response.request().postDataJSON().projectDigestVersion, null);
  assert.equal(response.status(),409);
  await other.getByText(/项目缓存已变更/).waitFor();
  assert.equal(await staleDraft.inputValue(),"未看到项目时的提问");
  await other.screenshot({path:join(screenshots,"stale-tab.png")});
  assert.equal(otherRequests,1);
  assert.match(await other.locator(".tutor-attachments summary").innerText(),/项目索引/);
  const resend = other.waitForResponse(r => r.url().endsWith("/api/runs"));
  await staleDraft.press("Control+Enter");
  assert.ok((await resend).ok());
  await other.getByText("离线示例 · 已完成",{exact:true}).waitFor();
  assert.equal(otherRequests,2);
  await other.close();
  assert.match(await attached.innerText(),/全量源码、1 项引用/);
  await menu.press("Enter");
  await page.keyboard.press("Tab");
  assert.ok(await button(panel,"重新同步").evaluate(e => e === document.activeElement));
  await shot("project-menu");
  await page.keyboard.press("Escape");
  assert.ok(await menu.evaluate(e => e === document.activeElement));
  await click("重新同步");
  assert.equal(await panel.locator(".digest-target-code").getAttribute("title"), dirs[0]);
  assert.ok(!(await panel.innerText()).includes(dirs[0]));
  await click("取消");
  assert.equal(writes.length,2);
  await click("切换来源");
  await click("本机目录");
  await path.fill(dirs[1]);
  const held = Promise.withResolvers(), resume = Promise.withResolvers();
  await page.route("**/digest/preview",async route=>{
    const response = await route.fetch();
    held.resolve();
    await resume.promise;
    await route.fulfill({response});
  },{times:1});
  await click("确认读取");
  await held.promise;
  const readingBtns = await panel.locator(".project-digest-reading-actions button").evaluateAll(els =>
    els.map(el => { const r = el.getBoundingClientRect(); return Math.round(r.y + r.height / 2); }),
  );
  assert.ok(readingBtns.length === 2 && Math.abs(readingBtns[0] - readingBtns[1]) <= 2, JSON.stringify(readingBtns));
  await shot("reading");
  await click("收起");
  const cancelled = page.waitForResponse(r=>r.url().endsWith("/digest/cancel"));
  await button(page,"取消读取").click();
  resume.resolve();
  assert.ok((await cancelled).ok());
  assert.deepEqual(await digest(),original);
  await click("切换来源");
  await click("本机目录");
  await path.fill(join(data,"不存在"));
  await click("确认读取");
  const missingAlert = panel.getByRole("alert");
  await missingAlert.waitFor();
  const missingText = await missingAlert.innerText();
  assert.match(missingText, /未找到该本机目录或无法读取/);
  assert.doesNotMatch(missingText, /练习文件/);
  await button(panel, "重新读取").waitFor();
  await shot("error");
  assert.deepEqual(await digest(),original);
  await path.fill(dirs[1]);
  await click("确认读取");
  await verifyCandidate(page);
  assert.match(await panel.innerText(), /当前仍使用 mini-agent.*附带源码/);
  await shot("preview");
  await project.press("Enter");
  const beforeReopen = writes.length;
  await project.press("Enter");
  await verifyCandidate(page);
  assert.equal(writes.length,beforeReopen);
  await panel.locator(".project-digest-tree summary").press("Enter");
  await panel.locator(".project-digest-tree pre").waitFor();
  await panel.locator(".project-digest-tree summary").press("Enter");
  await click("放弃预览");
  await page.setViewportSize({width:1280,height:860});
  await click("切换来源");
  await click("本机目录");
  await path.fill(dirs[2]);
  await click("确认读取");
  await verifyCandidate(page);
  const longPreviewPath = panel.locator(".candidate-source small");
  assert.equal(await longPreviewPath.innerText(), "保留原始路径与目录分隔符/乙项目");
  assert.equal(await longPreviewPath.getAttribute("title"), dirs[2]);
  assert.ok(!(await panel.innerText()).includes(dirs[2]));
  await shot("preview-long-1280");
  await click("放弃预览");
  await page.setViewportSize({width:1440,height:960});
  assert.deepEqual(await digest(),original);
  assert.match(await attached.innerText(),/全量源码、1 项引用/);
  await click("切换来源");
  await click("本机目录");
  await path.fill(dirs[1]);
  await click("确认读取");
  await page.route("**/digest/apply", route => route.fulfill({
    status: 409,
    contentType: "application/json",
    body: JSON.stringify({ detail: "预览已过期，请重新读取。" }),
  }), { times: 1 });
  await click("使用此项目");
  await panel.getByRole("alert").getByText(/预览已过期/).waitFor();
  assert.equal(await path.inputValue(), dirs[1]);
  await button(panel, "重新读取").press("Enter");
  await button(panel, "使用此项目").waitFor();
  await click("使用此项目");
  await attached.getByText(/项目索引/).waitFor();
  assert.doesNotMatch(await attached.innerText(),/全量源码|项引用/);
  assert.equal(await draft.inputValue(),question);
  const updated = await digest();
  assert.equal(updated.target,dirs[1]);
  await shot("used");
  const sent = page.waitForRequest(r=>r.url().endsWith("/api/runs"));
  await draft.press("Control+Enter");
  const payload = (await sent).postDataJSON();
  assert.ok(!payload.includeFullProjectDigest && !payload.references && payload.projectDigestVersion===updated.fetchedAt);
  await page.getByText("离线示例 · 已完成",{exact:true}).waitFor();
  await panel.locator(".project-digest-details > summary").click();
  const refBtn = panel.getByRole("button", { name: "引用 loop.py 向导师提问" });
  await refBtn.click();
  await panel.getByText(/已将 loop\.py 加入右侧导师引用/).waitFor();
  assert.ok(await draft.evaluate(el => el === document.activeElement));
  await attached.getByText(/1 项引用/).waitFor();
  await refBtn.click();
  await panel.getByText(/已引用 loop\.py/).waitFor();
  assert.ok(await draft.evaluate(el => el === document.activeElement));
  await page.reload();
  await attached.getByText(/项目索引/).waitFor();
  await project.press("Enter");
  await click("清除缓存");
  await click("返回");
  assert.deepEqual(await digest(),updated);
  await click("清除缓存");
  await shot("clear");
  await click("确认清除");
  await panel.getByText("已清除本机缓存。").waitFor();
  assert.equal(await digest(),null);
  await button(page, "知识关系图谱").press("Enter");
  await button(page, "适应视图").waitFor();
  const list = page.locator(".graph-results");
  await list.locator("summary").press("Enter");
  await button(list,"会话").press("Enter");
  await page.locator(".graph-detail h2").getByText("会话", {exact:true}).waitFor();
  assert.equal(await button(list,"会话").getAttribute("aria-pressed"), "true");
  await shot("graph-keyboard");
  const graphMore = page.locator(".graph-zone-menu-trigger");
  await graphMore.press("Enter");
  await verifyExportFocus(page, page.getByRole("menuitem", {name:"导出专区包"}), graphMore);
  await page.setViewportSize({width:1280,height:860});
  await button(page,"打开图谱导师").press("Enter");
  await page.locator(".mentor .tutor:visible").waitFor();
  await shot("graph-tutor");
  await button(page,"课程与内容").press("Enter");
  await verifyZoneMenu(page, () => shot("catalog-menu"));
  await page.setViewportSize({width:1440,height:960});
  await shot("catalog");
  await learningAction((await openContentTask(page, "我的课程")).locator(".course-row").filter({ hasText: "Mini Agent" })).press("Enter");
  await button(page, "打开 loop.py").waitFor();
  await verifyNativeZoom(page, service);
  console.log("P23 project preview, late cancel, failure, discard, replacement, reference reset and clear passed",writes);
  await page.context().close();
}

async function verifyCoaching(service) {
  const page = await pair(service, false);
  page.setDefaultTimeout(8000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const tutor = page.locator(".tutor");
  const test = page.getByRole("region", { name: "本步测试" });
  const ask = test.locator(".check-ask-tutor-btn");
  const summary = tutor.locator(".tutor-attachments summary");
  const turns = [];
  let requests = 0;
  page.on("request", r => { if (r.url().endsWith("/api/runs") && r.method() === "POST") requests++; });
  const send = async (control, name) => {
    const response = page.waitForResponse(r => r.url().endsWith("/api/runs") && r.request().method() === "POST");
    await control.press("Enter");
    const res = await response;
    assert.ok(res.ok(), name + " " + res.status());
    const { key, ...body } = res.request().postDataJSON();
    await page.waitForFunction(id => sessionStorage.getItem("devlearn.last") === id, (await res.json()).runId);
    const latest = tutor.locator('.tutor-turn[data-latest="true"]');
    await latest.getByText("离线示例 · 已完成", { exact: true }).waitFor();
    const answer = await latest.locator(".tutor-response").innerText();
    turns.push({ name, body, answer });
    await writeFile(join(screenshots, "turns.json"), JSON.stringify(turns, null, 2));
    await page.screenshot({path:join(screenshots, name + ".png")});
    return {body, answer};
  };
  await button(page, "打开 loop.py").click();
  await button(page, "运行测试").click();
  await test.getByText("未通过 · 0 / 2", {exact:true}).waitFor();
  async function ladder(first, chapter) {
    const replies = [first.answer];
    assert.equal(first.body.coachAction, "diagnose");
    for (const [action, label] of [["locate","再给一点提示"], ["example","看个小例子"], ["suggest","看局部建议"]]) {
      const step = await send(button(tutor, label), chapter + "-" + action);
      assert.equal(step.body.coachAction, action);
      assert.equal(step.body.testSummary, first.body.testSummary);
      replies.push(step.answer);
    }
    assert.equal(new Set(replies).size, 4);
    assert.doesNotMatch(replies.slice(0, 2).join(" "), /return await tool|messages\.append/);
    await tutor.getByText("可以返回编辑区重测，或继续提问。").waitFor();
  }
  const recap = test.locator(".practice-recap");
  for (const count of [1,2,3]) {
    if (count > 1) await button(test, "重新运行").press("Enter");
    await recap.getByText(new RegExp("本次已测试 " + count + " 次")).waitFor();
  }
  assert.match(await recap.innerText(), /同一项连续未通过/);
  assert.equal(requests, 0);
  await page.screenshot({path:join(screenshots,"streak.png")});
  const second = await send(ask.nth(1), "second");
  // Hold the local worker in its existing approval state, never grant the tool.
  await page.route("**/api/runs", route => {
    const { coachAction, ...body } = route.request().postDataJSON();
    assert.equal(coachAction, "locate");
    return route.continue({postData:JSON.stringify({...body, exercise:true})});
  }, {times:1});
  await button(tutor, "再给一点提示").click();
  await tutor.getByText("允许读取本步练习反馈？", {exact:true}).waitFor();
  await button(tutor, "取消执行").press("Enter");
  await tutor.getByText("离线示例 · 已取消").waitFor();
  await button(tutor, "再给一点提示").waitFor();
  assert.match(await recap.innerText(), /已获导师帮助 1 次/);
  // Terminal snapshots from a stub: neither timeout nor empty success consumes a step.
  const previous = await page.evaluate(async () =>
    (await fetch("/api/runs/" + sessionStorage.getItem("devlearn.last"))).json());
  for (const status of ["failed", "completed"]) {
    const runId = crypto.randomUUID();
    await page.route("**/api/runs", route => route.fulfill({json:{
      ...previous, runId, status, text:"", reason: status === "failed" ? "model_timeout" : null,
    }}), {times:1});
    await button(tutor, "再给一点提示").press("Enter");
    await page.waitForFunction(id => sessionStorage.getItem("devlearn.last") === id, runId);
    await button(tutor, "再给一点提示").waitFor();
    assert.match(await recap.innerText(), /已获导师帮助 1 次/);
  }
  await ladder(second, "messages");
  assert.match(await recap.innerText(), /3 次，已获导师帮助 4 次/);
  assert.match(second.body.question, /使用实际传入的内容/);
  assert.match(second.body.testSummary, /使用实际传入的内容.*期望：.*另一个回复.*实际：/);
  assert.equal(second.body.practiceState?.attempts, 3);
  assert.equal(second.body.practiceState?.streak, 0);
  assert.equal(second.body.practiceState?.failedLabel, undefined);
  assert.ok(second.body.codeContext && !second.body.selection);
  assert.doesNotMatch(second.answer, /保持角色与顺序|你好/);
  const prompt = tutor.getByLabel("导师问题");
  await prompt.fill("再核对一次");
  const follow = await send(button(tutor, "发送提问"), "follow");
  assert.equal(follow.body.testSummary, second.body.testSummary);
  assert.equal(follow.body.practiceState?.streak, 0);
  assert.equal(follow.body.practiceState?.failedLabel, undefined);
  const first = await send(ask.first(), "first");
  assert.match(first.body.testSummary, /保持角色与顺序.*你好/);
  assert.equal(first.body.practiceState?.streak, 3);
  assert.equal(first.body.practiceState?.failedLabel, "保持角色与顺序");
  assert.doesNotMatch(first.answer, /另一个问题/);
  await summary.click();
  await button(tutor, "取消自动附带本步代码").click();
  await button(tutor, "取消附带本章内容").click();
  await button(tutor, "移除测试结果").click();
  await prompt.fill("不附带时怎么排查");
  const removed = await send(ask.nth(1), "removed");
  const retry = await send(button(tutor, "发送提问"), "without");
  for (const { body } of [removed, retry]) {
    assert.ok(!body.selection && !body.testSummary && !body.practiceState && !body.codeContext && !body.includeLessonContext && !body.references);
    assert.doesNotMatch(body.question, /另一个|使用实际|保持角色|期望|实际：/);
  }
  const editor = page.locator(".editor .monaco-editor").first();
  const starter = await readFile(resolve("content/project-packs/mini-agent/starter/loop.py"), "utf8");
  async function check(code, expected) {
    await pasteCode(page, editor, code);
    await button(test, "重新运行").click();
    await test.getByText(expected, {exact:true}).waitFor();
  }
  await check("def build_messages(:", "未通过 · 0 / 1");
  assert.match(await recap.innerText(), /已测试 3 次/);
  assert.doesNotMatch(await recap.innerText(), /连续/);
  await page.screenshot({path:join(screenshots,"load-after-streak.png")});
  await check(starter.replace("# TODO 01：把助手回复追加到消息列表。",
    'messages.append({"role":"assistant","content":"收到" if question == "你好" else "x" * 1500})'), "未通过 · 1 / 2");
  assert.doesNotMatch(await recap.innerText(), /连续/);
  const partial = await send(ask.first(), "partial");
  assert.match(partial.body.testSummary, /1\/2.*使用实际传入.*实际：.*x+…/);
  assert.ok([...partial.body.testSummary].length <= 1200);
  await check("def build_messages(:", "未通过 · 0 / 1");
  const syntax = await send(ask.first(), "syntax");
  assert.match(syntax.body.testSummary, /语法错误/);
  assert.doesNotMatch(syntax.body.testSummary, /期望：|实际：/);
  const transfer = button(test, "换个情境试试");
  assert.equal(await transfer.count(), 0);
  const beforePass = requests;
  const solved = starter.replace("# TODO 01：把助手回复追加到消息列表。",
    'messages.append({"role":"assistant","content":reply})');
  await check(solved, "全部通过 · 2 / 2");
  await transfer.waitFor();
  assert.match(await recap.innerText(), /5 次，已获导师帮助 7 次/);
  await page.route("**/api/exercises/run", route => route.abort(), {times:1});
  await button(test, "重新运行").click();
  await test.getByRole("alert").waitFor();
  assert.match(await recap.innerText(), /5 次/);
  assert.equal(await transfer.count(), 0);
  await button(test, "重新运行").click();
  await transfer.waitFor();
  await recap.getByText(/6 次，已获导师帮助 7 次/).waitFor();
  assert.equal(requests, beforePass);
  for (const width of [360,390]) {
    await page.setViewportSize({width, height:844});
    await button(page.getByRole("group", {name:"学习工作台面板"}), "学习").click();
    await recap.scrollIntoViewIfNeeded();
    await page.screenshot({path:join(screenshots, "recap-" + width + ".png")});
    assert.ok(await test.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({width:1280,height:860});
  await page.screenshot({path:join(screenshots,"transfer-entry.png")});
  async function decline(control) {
    // Fail closed even if the confirmation regresses. No real POST can leave the page.
    const block = route => route.abort();
    await page.route("**/api/runs", block);
    const mode = tutor.getByLabel("调用方式");
    await mode.selectOption("real");
    const count = requests;
    let message = "";
    page.once("dialog", async dialog => { message = dialog.message(); await dialog.dismiss(); });
    await control.press("Enter");
    assert.match(message, /本轮附带/);
    assert.equal(requests, count);
    await mode.selectOption("simulated");
    await page.unroute("**/api/runs", block);
  }
  await decline(transfer);
  const prediction = await send(transfer, "prediction");
  assert.equal(prediction.body.coachAction, "transfer");
  assert.match(prediction.answer, /杭州/);
  assert.doesNotMatch(prediction.answer, /user、user/);
  assert.equal(
    await prompt.getAttribute("placeholder"),
    "直接输入你的预测和理由，回车发送；或点上方「查看解释」",
  );
  // Failure during transfer_answer preserves both learner draft and prediction state for retry.
  await prompt.fill("我觉得是 user、assistant、user，因为角色要交替");
  await page.route("**/api/runs", route => route.abort(), { times: 1 });
  await prompt.press("Enter");
  await tutor.getByRole("alert").waitFor();
  assert.equal(await prompt.inputValue(), "我觉得是 user、assistant、user，因为角色要交替");
  await button(tutor, "查看解释").waitFor();
  // Press Enter directly in composer to submit transfer_answer; prediction state stays active for multi-turn follow-up.
  const transferAnswer1 = await send(prompt, "transfer-answer-1");
  assert.equal(transferAnswer1.body.coachAction, "transfer_answer");
  assert.equal(transferAnswer1.body.question, "我觉得是 user、assistant、user，因为角色要交替");
  assert.match(transferAnswer1.answer, /反问自己/);
  assert.doesNotMatch(transferAnswer1.answer, /user、user、assistant/);
  assert.equal(await prompt.inputValue(), "");
  await button(tutor, "查看解释").waitFor();
  assert.equal(
    await prompt.getAttribute("placeholder"),
    "直接输入你的预测和理由，回车发送；或点上方「查看解释」",
  );
  await prompt.fill("前两条都是用户说的，那应该可以连续两个 user");
  const transferAnswer2 = await send(button(tutor, "发送提问"), "transfer-answer-2");
  assert.equal(transferAnswer2.body.coachAction, "transfer_answer");
  assert.equal(transferAnswer2.body.question, "前两条都是用户说的，那应该可以连续两个 user");
  await button(tutor, "查看解释").waitFor();
  await decline(button(tutor, "查看解释"));
  const explanation = await send(button(tutor, "查看解释"), "explanation");
  assert.equal(explanation.body.coachAction, "explain");
  assert.match(explanation.answer, /user、user、assistant/);
  assert.equal(await button(tutor, "查看解释").count(), 0);
  assert.equal(await prompt.getAttribute("placeholder"), "问问本章内容，或用 @ 引用资料");
  assert.equal(requests, beforePass + 5);
  assert.equal(await page.locator(".course-progress-meta small").textContent(), "0 / 5");
  await check(starter, "未通过 · 0 / 2");
  assert.equal(await transfer.count(), 0);
  await button(page, "03　实现工具调用").click();
  await button(page, "编辑").click();
  await button(page, "运行测试").click();
  await ask.first().waitFor();
  assert.match(await recap.innerText(), /1 次，尚无导师反馈/);
  await button(page, "01　消息与单次调用").click();
  await button(page, "编辑").click();
  assert.match(await recap.innerText(), /7 次，已获导师帮助 7 次/);
  await button(page, "03　实现工具调用").click();
  await button(page, "编辑").click();
  const tool = await send(ask.first(), "tools");
  await ladder(tool, "tools");
  const toolSolved = starter.replace(/raise NotImplementedError\("练习 03：等待工具"\)/, "return await tool(argument)");
  await check(toolSolved.replace('f"unknown_tool:{name}"', '"未找到"'), "未通过 · 3 / 4");
  const missing = await send(ask.first(), "missing");
  assert.match(missing.body.testSummary, /识别未知工具/);
  const locate = await send(button(tutor, "再给一点提示"), "missing-locate");
  assert.match(locate.answer, /查表失败/);
  assert.doesNotMatch(locate.answer, /argument|await tool/);
  await send(button(tutor, "看个小例子"), "missing-example");
  const local = await send(button(tutor, "看局部建议"), "missing-suggest");
  assert.match(local.answer, /两个未登记/);
  assert.ok(!local.answer.includes(locate.answer));
  await button(tutor, "新对话").click();
  await tutor.locator(".tutor-welcome-card").waitFor();
  if (!await summary.evaluate(el => el.parentElement.open)) await summary.click();
  await button(tutor, "直接讲解").click();
  const direct = await send(ask.first(), "direct");
  assert.equal(direct.body.teachingStyle, "direct");
  assert.match(direct.answer, /unknown_tool/);
  assert.doesNotMatch(direct.answer, /await tool/);
  assert.match(await recap.innerText(), /2 次，已获导师帮助 9 次/);
  await check(toolSolved, "全部通过 · 4 / 4");
  assert.match(await recap.innerText(), /3 次，已获导师帮助 9 次/);
  await page.screenshot({path:join(screenshots,"direct-passed.png")});
  await button(page, "重置代码").click();
  await recap.waitFor({state:"hidden"});
  await button(page, "01　消息与单次调用").click();
  await button(page, "编辑").click();
  assert.equal(await recap.count(), 0);
  await check(solved, "全部通过 · 2 / 2");
  assert.match(await recap.innerText(), /1 次，尚无导师反馈/);
  await page.screenshot({path:join(screenshots,"no-hints.png")});
  await page.reload();
  await editor.waitFor();
  assert.equal(await recap.count(), 0);
  await pasteCode(page, editor, "def build_messages(:");
  await button(page, "运行测试").click();
  await test.getByText("未通过 · 0 / 1", {exact:true}).waitFor();
  await send(ask.first(), "first-load");
  assert.match(await recap.innerText(), /本次尚无有效测试，已获导师帮助 1 次/);
  await check(solved, "全部通过 · 2 / 2");
  assert.match(await recap.innerText(), /1 次，已获导师帮助 1 次/);
  await page.screenshot({path:join(screenshots,"first-load-passed.png")});
  await verifyNativeZoom(page,service);
  console.log("P22 A-D case, dismissal, cancellation, coaching, transfer, practice and reset passed", service.base);
  await page.context().close();
}

async function verifySelectionLimit(service) {
  const page = await pair(service, false);
  page.setDefaultTimeout(7500);
  const desktop = process.argv.includes("--desktop");
  await page.setViewportSize(desktop ? { width: 1280, height: 860 } : { width: 360, height: 844 });
  const panel = page.getByRole("group", { name: "学习工作台面板" });
  const prompt = page.getByLabel("导师问题");
  const runs = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/api/runs")) runs.push(req.postDataJSON());
  });
  await button(page, "打开 loop.py").click();
  await button(page, "运行测试").click();
  await page.getByText("未通过 · 0 / 2", { exact: true }).waitFor();
  const editor = page.locator(".editor .monaco-editor .view-lines").first();
  await editor.click();
  await page.keyboard.press("Control+a");
  if (!desktop) await button(panel, "导师").click();
  await prompt.fill("为什么失败？ @工具调用");
  await page.locator(".tutor-ref-option").filter({ hasText: "工具调用" }).first().click();
  const draft = await prompt.inputValue();
  await prompt.press("Control+Enter");
  const warning = page.getByText(/选区超过 2048 字/);
  await warning.waitFor();
  assert.ok(await button(page, "发送提问").isDisabled());
  assert.match(await page.locator(".tutor-attachments summary").innerText(), /本章正文、选区、测试结果、1 项引用/);
  await page.screenshot({ path: join(screenshots, "selection-limit.png") });
  assert.equal(runs.length, 0);
  const summary = page.locator(".tutor-attachments summary");
  await summary.click();
  await button(page, "清除代码选区").click();
  await warning.waitFor({ state: "hidden" });
  assert.match(await summary.innerText(), /本章正文、测试结果、1 项引用/);
  assert.equal(await prompt.inputValue(), draft);
  if (!desktop) await button(panel, "学习").click();
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  if (!desktop) await button(panel, "导师").click();
  await warning.waitFor({state: "hidden"});
  assert.equal(await prompt.inputValue(), draft);
  const response = page.waitForResponse(r => r.url().endsWith("/api/runs") && r.request().method() === "POST");
  await prompt.press("Control+Enter");
  assert.ok((await response).ok());
  assert.equal(runs.length, 1);
  const original = await readFile(resolve("content/project-packs/mini-agent/starter/loop.py"), "utf8");
  assert.equal(runs[0].selection, original.split(/\r?\n/)[0]);
  assert.ok(runs[0].includeLessonContext && runs[0].references.length === 1 && runs[0].testSummary && !runs[0].codeContext);
  await page.locator(".tutor-response").first().waitFor();
  await page.context().close();
  console.log("P21-C oversized selection blocked before POST, reselected line sent with test, lesson and reference", service.base);
}

async function verifyP26Notes(service) {
  const page = await pair(service, false);
  page.setDefaultTimeout(10000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const viewportFits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const tutor = page.locator(".tutor");
  const prompt = tutor.getByLabel("导师问题");
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();

  const selectInside = async (selector, maxChars = 18) => page.evaluate(async ({ sel, limit }) => {
    const root = document.querySelector(sel);
    if (!root) throw new Error("Missing container: " + sel);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest("button, summary, details, .tutor-save-selection-popover")) continue;
      const text = node.textContent?.trim() ?? "";
      if (text.length >= 6) {
        const start = node.textContent.indexOf(text);
        const end = Math.min(node.textContent.length, start + Math.min(limit, text.length));
        const range = new Range();
        range.setStart(node, start);
        range.setEnd(node, end);
        // Put the text in view before selection, as a learner would. Scrolling after
        // selection closes the popover by design.
        const history = root.closest(".history");
        const textRect = range.getBoundingClientRect();
        if (history && textRect.top < history.getBoundingClientRect().top + 44) {
          history.scrollTop += textRect.top - history.getBoundingClientRect().top - 48;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return selection?.toString().trim() ?? "";
      }
    }
    throw new Error("No selectable text found inside " + sel);
  }, { sel: selector, limit: maxChars });

  // 1. Course chapter 1 (multi-target: messages + loop): ask tutor, verify ignored button selection, Esc dismiss, error recovery, multi-target excerpt save, and cross-page 查看笔记 jump.
  await prompt.fill("请说明消息结构和对话历史的关系");
  await prompt.press("Control+Enter");
  const latestTurn = tutor.locator('.tutor-turn[data-latest="true"]');
  await latestTurn.getByText("离线示例 · 已完成", { exact: true }).waitFor();
  const fullReplyText = ((await latestTurn.locator(".tutor-response").textContent()) ?? "").trim();
  assert.ok(fullReplyText.length > 24);

  // Selecting text inside a reply action button must NOT open excerpt popover.
  await page.evaluate(() => {
    const btn = document.querySelector('.tutor-turn[data-latest="true"] .tutor-card-actions button');
    if (!btn || !btn.firstChild) throw new Error("Missing reply action button");
    const range = new Range();
    range.selectNodeContents(btn);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  assert.equal(await tutor.locator(".tutor-save-selection-popover").count(), 0);

  // Select a partial excerpt inside completed .tutor-response -> popover appears & stays inside 300px tutor pane.
  const courseExcerpt = await selectInside('.tutor-turn[data-latest="true"] .tutor-response[data-saveable-reply]', 14);
  assert.ok(courseExcerpt.length >= 4 && courseExcerpt.length < fullReplyText.length);
  const popover = tutor.locator(".tutor-save-selection-popover");
  await popover.waitFor();
  const clampedCheck = await page.evaluate(() => {
    const hist = document.querySelector(".history").getBoundingClientRect();
    const pop = document.querySelector(".tutor-save-selection-popover").getBoundingClientRect();
    return {
      okLeft: pop.left >= hist.left - 1,
      okRight: pop.right <= hist.right + 1,
      histLeft: hist.left,
      histRight: hist.right,
      popLeft: pop.left,
      popRight: pop.right,
    };
  });
  assert.ok(clampedCheck.okLeft && clampedCheck.okRight, `Popover overflowed tutor column: ${JSON.stringify(clampedCheck)}`);

  // Escape dismisses popover cleanly.
  await page.keyboard.press("Escape");
  await popover.waitFor({ state: "hidden" });

  // Re-select excerpt, open multi-target menu, verify menu stays inside 300px tutor column, and capture screenshot.
  await selectInside('.tutor-turn[data-latest="true"] .tutor-response[data-saveable-reply]', 14);
  await popover.waitFor();
  await popover.getByRole("button", { name: "存选中片段 ▾", exact: true }).click();
  const excerptMenu = popover.getByRole("menu", { name: "选择摘记目标知识点" });
  await excerptMenu.waitFor();
  const menuClamped = await page.evaluate(() => {
    const hist = document.querySelector(".history").getBoundingClientRect();
    const menu = document.querySelector(".tutor-save-selection-menu").getBoundingClientRect();
    return menu.left >= hist.left - 1 && menu.right <= hist.right + 1;
  });
  assert.ok(menuClamped, "Multi-target excerpt menu overflowed 300px tutor column");
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p26-reply-excerpt.png") });

  // Error path: simulated 400 limit error shows inline Chinese alert without swallowing error.
  await page.route("**/api/knowledge/nodes/agent-development/messages/append", (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ detail: "个人笔记正文超过 32 KiB 上限，请先精简后再保存。" }),
    }),
  { times: 1 });
  await excerptMenu.getByRole("menuitem", { name: "消息", exact: true }).click();
  await latestTurn.locator('.tutor-action-error[role="alert"]').getByText(/超过 32 KiB 上限/).waitFor();

  // Recovery: re-select excerpt and save to 消息; verify ONLY the excerpt was sent.
  await selectInside('.tutor-turn[data-latest="true"] .tutor-response[data-saveable-reply]', 14);
  await popover.waitFor();
  await popover.getByRole("button", { name: "存选中片段 ▾", exact: true }).click();
  await excerptMenu.waitFor();
  const appendReq = page.waitForRequest((req) =>
    req.method() === "POST" && req.url().endsWith("/api/knowledge/nodes/agent-development/messages/append"),
  );
  await excerptMenu.getByRole("menuitem", { name: "消息", exact: true }).click();
  const appendPayload = (await appendReq).postDataJSON();
  assert.equal(appendPayload.markdown, courseExcerpt);
  assert.ok(appendPayload.markdown.length < fullReplyText.length);
  await latestTurn.locator(".tutor-excerpt-saved").getByText("✓ 已存摘记至「消息」", { exact: true }).waitFor();
  const jumpBtn = button(latestTurn.locator(".tutor-card-actions"), "查看笔记");
  await jumpBtn.waitFor();

  // Cross-page direct jump from course page -> target node's 我的笔记 tab at top of viewport!
  await jumpBtn.click();
  const msgNodePane = page.getByRole("region", { name: "知识点学习：消息" });
  await msgNodePane.getByRole("heading", { name: "消息", exact: true, level: 1 }).waitFor();
  const msgNotesTab = msgNodePane.getByRole("tab", { name: "我的笔记" });
  const msgMaterialTab = msgNodePane.getByRole("tab", { name: "教材" });
  assert.equal(await msgNotesTab.getAttribute("aria-selected"), "true");
  assert.equal(await msgNotesTab.locator(".node-study-tab-dot").count(), 1);
  const msgPersonal = msgNodePane.locator(".node-study-personal");
  await msgPersonal.getByText(courseExcerpt).waitFor();
  const personalBox = await msgPersonal.boundingBox();
  assert.ok(personalBox && personalBox.y < 420, `Expected notes panel near top without scrolling, got y=${personalBox?.y}`);
  const personalText = (await msgPersonal.textContent()) ?? "";
  assert.ok(personalText.includes(courseExcerpt));
  assert.equal(personalText.includes(fullReplyText), false);
  assert.ok(await viewportFits());
  await page.screenshot({ path: join(screenshots, "p26-node-notes-tab.png") });

  // 2. Keyboard navigation (ArrowLeft / ArrowRight) on NodeStudy tablist.
  await msgNotesTab.focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await msgMaterialTab.getAttribute("aria-selected"), "true");
  assert.ok(await msgMaterialTab.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("ArrowRight");
  assert.equal(await msgNotesTab.getAttribute("aria-selected"), "true");
  assert.ok(await msgNotesTab.evaluate((el) => el === document.activeElement));

  // 3. Navigate to a neighbor node with empty notes: opens on 教材 by default, empty state guidance, single-target excerpt save + same-node jump + whole-reply save intact.
  await page.goto(`${service.base}/#/zone/agent-development/node/agent-development/tools`);
  const toolsPane = page.getByRole("region", { name: "知识点学习：工具调用" });
  await toolsPane.getByRole("heading", { name: "工具调用", exact: true, level: 1 }).waitFor();
  const toolsMaterialTab = toolsPane.getByRole("tab", { name: "教材" });
  const toolsNotesTab = toolsPane.getByRole("tab", { name: "我的笔记" });
  assert.equal(await toolsMaterialTab.getAttribute("aria-selected"), "true");
  assert.equal(await toolsNotesTab.locator(".node-study-tab-dot").count(), 0);
  await toolsNotesTab.click();
  await toolsPane.locator(".node-study-notes-empty").getByText(/还没有个人笔记/).waitFor();
  await toolsMaterialTab.click();

  await prompt.fill("用一句话总结工具调用的职责");
  await prompt.press("Control+Enter");
  const nodeTurn = tutor.locator('.tutor-turn[data-latest="true"]');
  await nodeTurn.getByText("离线示例 · 已完成", { exact: true }).waitFor();
  const nodeExcerpt = await selectInside('.tutor-turn[data-latest="true"] .tutor-response[data-saveable-reply]', 12);
  await popover.waitFor();
  const singleSaveBtn = popover.getByRole("button", { name: "存选中片段", exact: true });
  await singleSaveBtn.waitFor();
  const singleAppendReq = page.waitForRequest((req) =>
    req.method() === "POST" && req.url().endsWith("/api/knowledge/nodes/agent-development/tools/append"),
  );
  await singleSaveBtn.click();
  assert.equal((await singleAppendReq).postDataJSON().markdown, nodeExcerpt);
  await nodeTurn.locator(".tutor-excerpt-saved").getByText("✓ 已存摘记", { exact: true }).waitFor();
  assert.equal(await toolsNotesTab.locator(".node-study-tab-dot").count(), 1);
  await button(nodeTurn.locator(".tutor-card-actions"), "查看笔记").click();
  assert.equal(await toolsNotesTab.getAttribute("aria-selected"), "true");
  await toolsPane.locator(".node-study-personal").getByText(nodeExcerpt).waitFor();

  // Whole-reply 存为笔记 button still works intact and 查看笔记 jumps from 教材 -> 我的笔记.
  await toolsMaterialTab.click();
  assert.equal(await toolsMaterialTab.getAttribute("aria-selected"), "true");
  await button(nodeTurn.locator(".tutor-card-actions"), "存为笔记").click();
  await button(nodeTurn.locator(".tutor-card-actions"), "✓ 已存笔记").waitFor();
  await button(nodeTurn.locator(".tutor-card-actions"), "查看笔记").click();
  assert.equal(await toolsNotesTab.getAttribute("aria-selected"), "true");

  // 1280px desktop fit check + native 125% Edge zoom check.
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.ok(await viewportFits());
  await verifyNativeZoom(page, service);
  await page.context().close();
  console.log("P26 reply excerpt save, multi-target picker, error recovery, node tabs, cross-page jump and native 125% passed", service.base);
}

async function verifyP27(service) {
  const page = await pair(service);
  const p32 = process.argv.includes("--p32");
  const repairInputs = [];
  const p27StubKey = "p27-e2e-local-stub-token";
  const p27Quote = "空列表输入时返回 0，否则返回元素求和。";
  const p27MarkdownReply = [
    "## 常见漏项如下",
    "",
    "验收条件里最容易漏掉的是**“看起来正常”式的模糊表述**；在**（可选）**字段与**「关键」**步骤里，也常用**“非目标”与 `spec.md`**来约束。",
    "",
    "| 漏项类型 | 典型写法 | 改写建议 |",
    "|---|---|---|",
    "| **“模糊表述”** | 页面看起来正常 | 断言 `status === 200` |",
    "| 边界缺失 | ~~忽略空输入~~ | 空串返回 422 |",
    "",
    "```python",
    'raw = "**not_bold**"',
    "```",
  ].join("\n");

  const p27Stub = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.headers.authorization !== `Bearer ${p27StubKey}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "stub-p27-1" }] }));
        return;
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const userMsg = (body.messages ?? []).findLast((m) => m.role === "user");
        const userText = typeof userMsg?.content === "string"
          ? userMsg.content
          : Array.isArray(userMsg?.content)
            ? userMsg.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
            : "";
        let replyText = p27MarkdownReply;
        const reviewPrefix = "请按系统要求评审以下章节数据并仅输出单个 JSON 对象：\n";
        if (userText.startsWith(reviewPrefix)) {
          const prompt = JSON.parse(userText.slice(reviewPrefix.length));
          if (p32 && prompt.kind === "fix_code") repairInputs.push(prompt.testError);
          if (prompt.exerciseKind === "python_code") {
            replyText = JSON.stringify({
              kind: "suggestion",
              feedback: "已生成 Python 5 件套与迁移思考题，覆盖常规与空列表边界。",
              quote: p27Quote,
              exercise: {
                kind: "python_code",
                prompt: "实现 safe_sum(nums)，空列表返回 0，否则返回元素求和。",
                starterCode: "def safe_sum(nums):\n    # TODO: 补全实现\n    raise NotImplementedError\n",
                testCode:
                  "def test_basic():\n    assert safe_sum([1, 2, 3]) == 6\n\n"
                  + "def test_empty():\n    assert safe_sum([]) == 0\n\n"
                  + "def test_negative():\n    assert safe_sum([-2, 5]) == 3\n",
                answer: "def safe_sum(nums):\n    return sum(nums) if nums else 0\n",
                rationale: "优先处理空列表返回 0，再返回元素总和。",
                transferPrompt: "如果 nums 里混入了 None，直接调用 sum(nums) 会发生什么？",
                transferPoints: "累加阶段会抛出 TypeError；应先过滤或校验元素类型。",
              },
            });
          }
        }
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
        const chunk1 = {
          id: "chatcmpl-p27",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "stub-p27-1",
          choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
        };
        const chunk2 = {
          id: "chatcmpl-p27",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "stub-p27-1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 30, completion_tokens: 45, total_tokens: 75 },
        };
        const write = chunk => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        const finish = () => {
          write(chunk2);
          res.end("data: [DONE]\n\n");
        };
        const sample = p32 && userText.match(/"question":"P32 回复对照 (普通|长篇)"/u);
        if (sample) {
          const label = "P32 流式样本";
          const line = "**结果**保留消息与工具的顺序。";
          const amount = sample[1] === "长篇" ? 35 : 1;
          let sequence = 0;
          const timer = setInterval(() => {
            if (++sequence <= 48) {
              write({ ...chunk1, choices: [{ index: 0, delta: {
                ...(sequence === 1 ? { role: "assistant" } : {}),
                content: `${label} ${sequence}。 ${line.repeat(amount)}\n\n`,
              }, finish_reason: null }] });
            }
          }, 40);
          res.on("close", () => clearInterval(timer));
        } else {
          write(chunk1);
          finish();
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => p27Stub.listen(0, "127.0.0.1", resolve));
  const stubBaseUrl = `http://127.0.0.1:${p27Stub.address().port}/v1`;
  const viewportFits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

  try {
    // 1. P27-A: Fresh session starts in offline demo per D-05; then configure local 127.0.0.1 stub and verify Markdown rendering.
    await page.goto(`${service.base}/#/zone/vibe-coding/course/vibe-coding-starter/spec-first`);
    await page.getByRole("heading", { name: "用清晰规格启动 AI 协作", exact: true }).waitFor();
    const tutor = page.locator(".tutor");
    assert.equal(await tutor.locator(".tutor-status-pill").getAttribute("data-live"), "false");
    await tutor.locator(".tutor-status-pill").click();
    const settingsDialog = page.getByRole("dialog", { name: "导师设置" });
    await settingsDialog.waitFor();
    await settingsDialog.getByLabel("模型服务商").selectOption("custom");
    await settingsDialog.getByLabel("Base URL").fill(stubBaseUrl);
    await settingsDialog.getByLabel("模型名称").fill("stub-p27-1");
    await settingsDialog.getByLabel("API Key").fill(p27StubKey);
    await button(settingsDialog, "测试连接").click();
    await settingsDialog.locator(".settings-test-result.is-ok").waitFor();
    await button(settingsDialog, "保存导师设置").click();
    await settingsDialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    await page.keyboard.press("Escape");
    await settingsDialog.waitFor({ state: "hidden" });

    await tutor.getByLabel("调用方式").selectOption("real");
    await tutor.locator("textarea").fill("P27A_MD_CHECK 请列出常见漏项");
    await button(tutor, "发送提问").click();
    const mdResponse = tutor.locator(".tutor-turn[data-latest] .tutor-response");
    await mdResponse.locator(".md-table-wrap table").waitFor();
    await mdResponse.locator("h3.md-heading-2").getByText("常见漏项如下", { exact: true }).waitFor();
    const mdCheck = await mdResponse.evaluate((el) => ({
      strongTexts: Array.from(el.querySelectorAll("strong")).map((n) => n.textContent),
      tableRows: el.querySelectorAll(".md-table-wrap tbody tr").length,
      tableCols: el.querySelectorAll(".md-table-wrap thead th").length,
      codeText: el.querySelector("pre code")?.textContent ?? "",
      delText: el.querySelector("del")?.textContent ?? "",
      hasZeroWidth: (el.textContent ?? "").includes("\u200B"),
      hasRawPipes: (el.textContent ?? "").includes("|---|---|---|"),
      proseHasRawStars: Array.from(el.querySelectorAll("p")).some((p) => (p.textContent ?? "").includes("**")),
    }));
    assert.ok(mdCheck.strongTexts.includes("“看起来正常”式的模糊表述"), JSON.stringify(mdCheck));
    assert.ok(mdCheck.strongTexts.includes("（可选）"), JSON.stringify(mdCheck));
    assert.ok(mdCheck.strongTexts.includes("「关键」"), JSON.stringify(mdCheck));
    assert.ok(mdCheck.strongTexts.includes("“非目标”与 spec.md"), JSON.stringify(mdCheck));
    assert.equal(mdCheck.tableRows, 2);
    assert.equal(mdCheck.tableCols, 3);
    assert.ok(mdCheck.codeText.includes('raw = "**not_bold**"'));
    assert.equal(mdCheck.delText, "忽略空输入");
    assert.equal(mdCheck.hasZeroWidth, false);
    assert.equal(mdCheck.hasRawPipes, false);
    assert.equal(mdCheck.proseHasRawStars, false);
    assert.ok(await viewportFits(), "P27-A 1440px viewport overflow");
    await page.screenshot({ path: join(screenshots, "p27a-markdown-1440.png") });

    await page.setViewportSize({ width: 1280, height: 800 });
    assert.ok(await viewportFits(), "P27-A 1280px viewport overflow");
    await page.screenshot({ path: join(screenshots, "p27a-markdown-1280.png") });
    await page.setViewportSize({ width: 1440, height: 900 });

    if (p32) {
      const comparison = [];
      for (const sample of ["普通", "长篇", "普通", "长篇"]) {
        const input = tutor.getByLabel("导师问题");
        await input.fill(`P32 回复对照 ${sample}`);
        await button(tutor, "发送提问").click();
        const latest = tutor.locator(".tutor-turn[data-latest] .tutor-response");
        await latest.getByText(/P32 流式样本 4。/).waitFor();
        const stability = page.evaluate(async () => {
          const longTasks = [];
          const frameGaps = [];
          const observer = new PerformanceObserver(list =>
            longTasks.push(...list.getEntries().map(entry => Math.round(entry.duration))));
          observer.observe({ type: "longtask" });
          await new Promise(resolve => requestAnimationFrame(start => {
            let previous = start;
            function frame(now) {
              frameGaps.push(now - previous);
              previous = now;
              if (now - start < 500) requestAnimationFrame(frame);
              else resolve();
            }
            requestAnimationFrame(frame);
          }));
          observer.disconnect();
          return { longTasks, maxFrameGapMs: Math.round(Math.max(...frameGaps)) };
        });
        const startTyping = performance.now();
        await input.press("End");
        await page.keyboard.type("流式期间输入");
        assert.equal(await input.inputValue(), "流式期间输入");
        const typingMs = Math.round(performance.now() - startTyping);
        const history = tutor.locator(".history");
        await history.hover();
        await page.mouse.wheel(0, -680);
        const sampleStats = await stability;
        const scroll = await history.evaluate(el => el.scrollTop);
        const renderedChars = (await latest.textContent()).length;
        const cancelStarted = performance.now();
        const [cancel] = await Promise.all([
          page.waitForResponse(response => response.url().endsWith("/cancel")),
          button(tutor, "取消执行").click(),
        ]);
        assert.equal(cancel.status(), 200);
        assert.ok(["cancelling", "cancelled"].includes((await cancel.json()).status));
        await tutor.locator(".tutor-turn[data-latest] .tutor-status-meta").getByText(/已取消/).waitFor();
        comparison.push({ sample, typingMs, scroll, renderedChars, cancelMs: Math.round(performance.now()-cancelStarted), ...sampleStats });
      }
      await writeFile(join(screenshots, "p32-stream-comparison.json"), JSON.stringify(comparison, null, 2));
      console.log("P32 stream comparison", JSON.stringify(comparison));
    }

    // 2. P27-C2: Reading-course self-test 「请导师点评」 in offline mode (non-leaking, preserves input & progress).
    await tutor.getByLabel("调用方式").selectOption("simulated");
    const selfTestSection = page.getByRole("region", { name: "本章自测" });
    const reviewBtn = button(selfTestSection, "请导师点评");
    assert.equal(await reviewBtn.isDisabled(), true, "请导师点评 must be disabled on empty attempt");
    const attemptBox = selfTestSection.getByLabel("我的作答");
    await attemptBox.fill("写清本次不做能防止 AI 乱改无关模块。");
    assert.equal(await reviewBtn.isEnabled(), true);
    await reviewBtn.click();
    const selfTestReply = tutor.locator(".tutor-turn[data-latest] .tutor-response");
    await selfTestReply.getByText(/离线演示模式下不直接透露参考答案/).waitFor();
    const selfTestReplyText = (await selfTestReply.textContent()) ?? "";
    assert.equal(selfTestReplyText.includes("可重复执行的检查标准"), false);
    assert.equal(await attemptBox.inputValue(), "写清本次不做能防止 AI 乱改无关模块。");
    assert.equal(await page.locator('.rail-chapter[data-active="true"] .rail-chapter-done').count(), 0);
    await page.screenshot({ path: join(screenshots, "p27c-reading-selftest-review.png") });

    // Re-enable real mode (writes devlearn.tutorMode="real"), then verify Author automatically honors it without manual re-select.
    await tutor.getByLabel("调用方式").selectOption("real");

    // 3. P27-B: Authoring a Python code exercise in Vibe Coding zone (quick chips, offline block, real structured preview, pre-adopt test, dual check).
    await page.goto(`${service.base}/#/zone/vibe-coding/content`);
    await creatorMenu(page).waitFor();
    await creatorAction(page, "新建阅读课");
    await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();

    // Automatically honors stored real mode preference when credential is configured.
    const reviewBox = page.locator(".author-review");
    assert.equal(await reviewBox.getByLabel("调用方式").inputValue(), "real");

    await button(page, "课程设置").click();
    const courseSettings = page.getByRole("complementary", { name: "课程设置" });
    await courseSettings.getByLabel("课程名称").fill("P27 跨专区 Python 实战");
    await button(courseSettings, "关闭设置").click();
    await page.getByLabel("章节名称").fill("安全求和练习");
    await page.getByLabel("本章目标").fill("实现 safe_sum 并处理空列表边界");
    await page.getByLabel("本章正文").fill(`核心要求：${p27Quote}`);

    const questionSection = page.getByRole("region", { name: "编辑本章自测" });
    await button(questionSection, "添加 Python 代码题").click();
    await button(reviewBox, "核心函数实现").click();
    assert.ok((await reviewBox.getByLabel("出题意图（可选）").inputValue()).includes("Python"));
    await page.keyboard.press("Control+s");
    await waitDraftSaved(page);

    // Offline guard: cannot adopt simulated suggestion.
    await reviewBox.getByLabel("调用方式").selectOption("simulated");
    await button(reviewBox, "按目标生成代码题").click();
    await page.getByRole("region", { name: "本次发送的材料" }).waitFor();
    await button(page, "确认发送本章材料").click();
    const sugRegion = page.getByRole("region", { name: "本章建议" });
    await sugRegion.locator(".author-offline-tag").getByText("离线演示 · 不可采纳", { exact: true }).waitFor();
    assert.equal(await button(sugRegion, "替换本章原题").count(), 0);
    await button(sugRegion, "放弃建议").click();

    // Real mode via local stub: structured preview + pre-adopt trial run + adopt + dual verification.
    await reviewBox.getByLabel("调用方式").selectOption("real");
    await button(reviewBox, "按目标生成代码题").click();
    await page.getByRole("region", { name: "本次发送的材料" }).waitFor();
    await button(page, "确认发送本章材料").click();
    const suggestedPreview = sugRegion.locator(".author-exercise-preview").filter({ hasText: "建议题" });
    await suggestedPreview.waitFor();
    await suggestedPreview.getByText("迁移情境思考题").waitFor();
    const p31 = p32 || process.argv.includes("--p31");
    const trialRequests = [];
    const inspectRequests = [];
    page.on("request", req => {
      if (req.url().endsWith("/test-python")) trialRequests.push(req.postDataJSON());
      if (req.url().endsWith("/exercises/inspect")) inspectRequests.push(req.postDataJSON());
    });
    const beforeInspect = performance.now();
    await button(sugRegion, "试跑建议题").click();
    const trustBanner = sugRegion.getByRole("region", { name: "确认试跑 Python 测试" });
    await button(trustBanner, "确认并试跑").waitFor();
    const firstInspectMs = Math.round(performance.now() - beforeInspect);
    assert.equal(trialRequests.length, 0);
    await button(trustBanner, "确认并试跑").click();
    await sugRegion.getByText("全部通过 · 3 / 3", { exact: true }).waitFor();
    await button(sugRegion, "替换本章原题").click();
    await page.getByText("已替换本章原题，并保存草稿。").waitFor();
    await questionSection.locator(".author-transfer-filled").getByText("已填", { exact: true }).waitFor();

    const dualTrust = questionSection.getByRole("region", { name: "确认试跑 Python 测试" });
    const single = button(questionSection, "试跑测试");
    const dual = button(questionSection, "双向试跑校验");
    const script = questionSection.getByLabel("测试脚本");
    const dualRegion = questionSection.getByRole("region", { name: "双向试跑校验结果" });
    if (p32) {
      const reference = questionSection.getByLabel(/参考实现（可选/);
      const originalCode = await reference.inputValue();
      const originalTests = await script.inputValue();
      const passed = questionSection.getByText("全部通过 · 3 / 3", { exact: true });
      const fix = button(questionSection, "把报错发给 AI 修复");
      const runSingle = async () => {
        await single.click();
        await button(dualTrust, "确认并试跑").press("Enter");
      };
      const delayTrial = async (status) => {
        let arrive, release;
        const arrived = new Promise(resolve => { arrive = resolve; });
        const held = new Promise(resolve => { release = resolve; });
        await page.route("**/test-python", async route => {
          const response = status ? undefined : await route.fetch();
          arrive();
          await held;
          await route.fulfill(status ? { status, json: { detail: "P32 延迟试跑失败" } } : { response });
        }, { times: 1 });
        return { arrived, release };
      };

      const success = await delayTrial();
      await runSingle();
      await success.arrived;
      await script.fill(originalTests + "\n# P32 修改测试");
      success.release();
      await questionSection.getByRole("button", { name: "试跑测试", exact: true }).waitFor();
      assert.equal(await passed.count(), 0, "迟到成功不能用于新测试脚本");
      await runSingle();
      await passed.waitFor();
      await reference.fill(originalCode + "\n# P32 修改参考实现");
      await passed.waitFor({ state: "hidden" });

      // A new chapter exists locally only. Leaving and returning to the old one also
      // invalidates a pending trial, even when its code is byte-for-byte unchanged.
      await button(page, "添加章节").press("Enter");
      const secondChapter = page.locator(".author-outline button[data-chapter-active]").nth(1);
      const firstChapter = page.locator(".author-outline button[data-chapter-active]").first();
      await firstChapter.press("Enter");
      const failure = await delayTrial(503);
      await runSingle();
      await failure.arrived;
      await secondChapter.press("Enter");
      await firstChapter.press("Enter");
      failure.release();
      await questionSection.getByRole("button", { name: "试跑测试", exact: true }).waitFor();
      assert.equal(await questionSection.getByText(/P32 延迟试跑失败/).count(), 0);
      await secondChapter.press("Enter");
      await button(page, "删除本章").press("Enter");

      const broken = "def safe_sum(nums):\n    return 99\n";
      await reference.fill(broken);
      await script.fill(originalTests.replace("test_basic", "test_p32_first_failure"));
      await page.keyboard.press("Control+s");
      await waitDraftSaved(page);
      await runSingle();
      await fix.click();
      const materials = page.getByRole("region", { name: "本次发送的材料" });
      const failureSummary = materials.locator(".author-preview-block")
        .filter({ hasText: "附带的试跑报错摘要" }).locator("code");
      await failureSummary.filter({ hasText: /test_p32_first_failure/ }).waitFor();
      await script.fill(originalTests.replace("test_basic", "test_p32_current_failure"));
      await materials.waitFor({ state: "hidden" });
      assert.equal(await fix.count(), 0);
      await page.keyboard.press("Control+s");
      await waitDraftSaved(page);
      await runSingle();
      const pendingRepair = page.waitForRequest(req => req.url().endsWith("/prepare-review"));
      await fix.click();
      const repair = (await pendingRepair).postDataJSON();
      assert.match(repair.testError, /test_p32_current_failure/);
      assert.doesNotMatch(repair.testError, /test_p32_first_failure/);
      await failureSummary.filter({ hasText: /test_p32_current_failure/ }).waitFor();
      await page.setViewportSize({ width: 1280, height: 860 });
      assert.ok(await viewportFits());
      await materials.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, "p32-current-failure-1280.png") });
      await page.setViewportSize({ width: 1440, height: 900 });
      await button(page, "确认发送本章材料").click();
      await sugRegion.waitFor();
      assert.equal(repairInputs.length, 1);
      assert.match(repairInputs[0], /test_p32_current_failure/);
      assert.doesNotMatch(repairInputs[0], /test_p32_first_failure/);
      await fix.click();
      await failureSummary.filter({ hasText: /test_p32_current_failure/ }).waitFor();
      // Same input can successfully retry after a transient run failure. A prepared
      // repair from the previous execution cannot survive the retry either.
      await runSingle();
      await materials.waitFor({ state: "hidden" });
      await fix.waitFor();
      await reference.fill(originalCode);
      await script.fill(originalTests);
      await page.keyboard.press("Control+s");
      await waitDraftSaved(page);
      await runSingle();
      await passed.waitFor();
      await questionSection.screenshot({ path: join(screenshots, "p32-retry-1440.png") });
      console.log("P32 obsolete successes/failures, chapter return, current AI repair payload and retry passed");
    }
    if (p31) {
      const beforeInspection = trialRequests.length;
      const original = await script.inputValue();
      await script.fill(original + "\nif False:\n    open('local-fixture')\n");
      let releaseRead;
      const held = new Promise(resolve => { releaseRead = resolve; });
      await page.route("**/exercises/inspect", async route => {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response }).catch(() => {});
      }, { times: 1 });
      await single.press("Enter");
      await dualTrust.getByText("正在本机预检…").waitFor();
      assert.ok(await single.isDisabled());
      await button(dualTrust, "取消").press("Enter");
      releaseRead();
      await dualTrust.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.textContent === "试跑测试");
      assert.equal(trialRequests.length, beforeInspection);

      await page.route("**/exercises/inspect", route => route.fulfill({
        status: 503, json: { detail: "本机预检暂不可用，请重试。" },
      }), { times: 1 });
      await single.press("Enter");
      await dualTrust.getByRole("alert").waitFor();
      assert.equal(await button(dualTrust, "确认并试跑").count(), 0);
      await button(dualTrust, "重新预检").press("Enter");
      await dualTrust.getByText("发现需要核对的操作").waitFor();
      assert.ok(await dualTrust.locator("details").filter({ hasText: "查看完整测试脚本" }).evaluate(el => el.open));
      await dualTrust.screenshot({ path: join(screenshots, "p31-author-findings.png") });
      await script.fill(original + "\ndef invalid(:\n");
      await dualTrust.waitFor({ state: "hidden" });
      await single.press("Enter");
      await dualTrust.getByText(/测试脚本第 .* 行有语法错误/).waitFor();
      assert.equal(await button(dualTrust, "确认并试跑").count(), 0);
      await script.fill(original + "\nif False:\n    open('local-fixture')\n");
      assert.equal(trialRequests.length, beforeInspection);
    }

    const beforeDual = trialRequests.length;
    await dual.click();
    await button(dualTrust, "确认并试跑").waitFor();
    assert.equal(trialRequests.length, beforeDual);
    const dualInspectCount = inspectRequests.length;
    await button(dualTrust, "确认并试跑").click();
    await dualRegion.getByText("✓ 校验通过（非白给题）", { exact: true }).waitFor();
    assert.equal(await dualRegion.getAttribute("data-passed"), "true");
    assert.deepEqual(trialRequests.slice(beforeDual).map(req => req.role), ["reference", "starter"]);
    if (p31) {
      await page.route("**/test-python", route => route.request().postDataJSON().role === "starter"
        ? route.fulfill({ status: 503, json: { detail: "测试进程暂不可用" } })
        : route.continue());
      await dual.click();
      await dualRegion.getByText(/测试进程暂不可用/).waitFor();
      assert.notEqual(await dualRegion.getAttribute("data-passed"), "true");
      await page.unroute("**/test-python");
      await dual.click();
      await dualRegion.getByText("✓ 校验通过（非白给题）", { exact: true }).waitFor();
      assert.equal(inspectRequests.length, dualInspectCount);
      assert.equal(trialRequests.length - beforeDual, 6);
      console.log("P31 author first preflight ms", firstInspectMs, "dual runs per attempt 2, repeat inspections 0");
    }
    assert.ok(await viewportFits(), "P27-B 1440px viewport overflow");
    await page.screenshot({ path: join(screenshots, "p27b-author-dual-check.png") });

    // Publish and open the non-mini-agent custom Python course.
    if (p31) {
      await page.keyboard.press("Control+s");
      await waitDraftSaved(page);
    }
    await button(page, "发布到本机").click();
    await page.locator('.author-publish-card[data-state="ready"]').waitFor();
    await button(page, "确认发布").click();
    await page.getByText("课程已发布到本机。", { exact: true }).waitFor();
    await button(page, "开始学习").click();
    await page.getByRole("heading", { name: "安全求和练习", exact: true }).waitFor();

    // 4. P27-C1: Custom Python exercise coaching + transfer loop in offline mode.
    await tutor.getByLabel("调用方式").selectOption("simulated");
    const customEditor = page.locator(".editor .monaco-editor").first();
    await customEditor.waitFor();
    await button(page, "运行测试").click();
    const runTrust = page.getByRole("region", { name: "确认运行自编 Python 测试" });
    await runTrust.waitFor();
    if (p31) {
      await runTrust.getByText("发现需要核对的操作").waitFor();
      await runTrust.screenshot({ path: join(screenshots, "p31-learning-1440.png") });
      await page.setViewportSize({ width: 1280, height: 860 });
      assert.ok(await viewportFits());
      await runTrust.screenshot({ path: join(screenshots, "p31-learning-1280.png") });
      await page.setViewportSize({ width: 1440, height: 960 });
    }
    const learningInspectCount = inspectRequests.length;
    await button(runTrust, "确认并运行").click();
    await page.getByText(/未通过 · 0 \/ 3/).waitFor();

    await button(page, "问导师排查").first().click();
    const coachingBar = tutor.locator(".tutor-followups");
    await button(coachingBar, "再给一点提示").waitFor();
    await button(coachingBar, "再给一点提示").click();
    await button(coachingBar, "看个小例子").waitFor();

    // Replace code in Monaco with passing solution, re-run, and complete transfer -> transfer_answer -> explain!
    await pasteCode(page, customEditor, "def safe_sum(nums):\n    return sum(nums) if nums else 0\n");
    await button(page, "运行测试").click();
    await page.getByText("全部通过 · 3 / 3", { exact: true }).waitFor();
    assert.equal(inspectRequests.length, learningInspectCount);
    await button(page, "换个情境试试").waitFor();
    await button(page, "换个情境试试").click();
    await tutor.locator(".tutor-turn[data-latest] .tutor-response").getByText(/如果 nums 里混入了 None/).waitFor();
    await tutor.locator("textarea").fill("我预测 sum(nums) 会自动忽略 None 返回其他元素的和。");
    await button(tutor, "发送提问").click();
    await tutor.locator(".tutor-turn[data-latest] .tutor-response").getByText(/收到你的预测/).waitFor();
    await button(coachingBar, "查看解释").click();
    await tutor.locator(".tutor-turn[data-latest] .tutor-response").getByText(/TypeError/).waitFor();
    assert.ok(await viewportFits(), "P27-C 1440px viewport overflow");
    await page.screenshot({ path: join(screenshots, "p27c-custom-python-transfer.png") });

    // 5. Native 125% Edge zoom verification on Vibe Coding Markdown table + bold view.
    await verifyNativeZoom(page, service);
    await page.context().close();
    console.log("P27-A/B/C full browser E2E passed", service.base);
  } finally {
    await new Promise((resolve) => p27Stub.close(resolve));
  }
}

async function verifyP28(service) {
  const page = await pair(service, false);
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const shot = async (name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} overflowed`);
    await page.screenshot({ path: join(screenshots, `${name}.png`) });
  };

  // B2: Fresh profile shows compact onboarding banner with 3 actions + dismiss persistence.
  await button(page, "打开 loop.py").waitFor();
  const onboarding = page.locator(".onboarding-banner");
  await onboarding.waitFor({ state: "visible" });
  await onboarding.getByText(/欢迎使用 DevLearn/).waitFor();
  await button(onboarding, "从第 1 章开始").waitFor();
  await button(onboarding, "浏览知识图谱").waitFor();
  await button(onboarding, "配置 AI 模型").waitFor();
  const dismissOnboardingBtn = onboarding.getByRole("button", { name: "关闭新手引导", exact: true });
  assert.equal((await dismissOnboardingBtn.textContent())?.trim(), "不再提示");
  await shot("p28-onboarding-1440");

  await button(onboarding, "配置 AI 模型").click();
  const onboardingSettings = page.getByRole("dialog", { name: "导师设置" });
  await onboardingSettings.waitFor();
  await page.keyboard.press("Escape");
  await onboardingSettings.waitFor({ state: "hidden" });
  await onboarding.waitFor({ state: "visible" });

  await dismissOnboardingBtn.click();
  await onboarding.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => localStorage.getItem("devlearn.onboardingDismissed")), "1");
  await page.reload();
  await button(page, "打开 loop.py").waitFor();
  assert.equal(await onboarding.count(), 0);

  // A1: Desktop 1440px collapse/expand, reload persistence, reset layout, 1280px shortcuts, unread dot.
  const initialWidths = await page.evaluate(() => [
    Math.round(document.querySelector(".rail").getBoundingClientRect().width),
    Math.round(document.querySelector(".mentor").getBoundingClientRect().width),
  ]);
  assert.ok(Math.abs(initialWidths[0] - 216) <= 2 && Math.abs(initialWidths[1] - 300) <= 2, JSON.stringify(initialWidths));
  const collapseRailBtn = page.getByRole("button", { name: "收起目录栏", exact: true });
  const collapseRightBtn = page.getByRole("button", { name: "收起导师栏", exact: true });
  assert.equal(await collapseRailBtn.getAttribute("aria-pressed"), "true");
  assert.equal(await collapseRightBtn.getAttribute("aria-pressed"), "true");
  assert.equal(await button(page, "重置布局").count(), 0);

  await collapseRailBtn.click();
  await page.locator('.shell[data-rail-collapsed="true"]').waitFor();
  assert.equal(await page.locator(".rail").isVisible(), false);
  await page.getByRole("button", { name: "展开目录栏", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "展开目录栏", exact: true }).getAttribute("aria-pressed"), "false");

  await collapseRightBtn.click();
  await page.locator('.shell[data-rail-collapsed="true"][data-right-collapsed="true"]').waitFor();
  assert.equal(await page.locator(".mentor").isVisible(), false);
  await shot("p28-collapsed-focus-1440");

  // Reload persistence: both panels remain collapsed after reload.
  await page.reload();
  await page.locator('.shell[data-rail-collapsed="true"][data-right-collapsed="true"]').waitFor();
  assert.equal(await page.locator(".rail").isVisible(), false);
  assert.equal(await page.locator(".mentor").isVisible(), false);

  // Header reset button restores expanded panels and default widths.
  await page.getByRole("button", { name: "重置布局", exact: true }).click();
  await page.locator(".rail").waitFor({ state: "visible" });
  await page.locator(".mentor").waitFor({ state: "visible" });
  const resetWidths = await page.evaluate(() => [
    Math.round(document.querySelector(".rail").getBoundingClientRect().width),
    Math.round(document.querySelector(".mentor").getBoundingClientRect().width),
  ]);
  assert.ok(Math.abs(resetWidths[0] - 216) <= 2 && Math.abs(resetWidths[1] - 300) <= 2, JSON.stringify(resetWidths));
  assert.equal(await button(page, "重置布局").count(), 0);

  // Desktop 1280px shortcuts: Alt+[, Alt+], Alt+/
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press("Alt+BracketLeft");
  await page.locator('.shell[data-rail-collapsed="true"]').waitFor();
  await page.keyboard.press("Alt+BracketLeft");
  await page.locator(".rail").waitFor({ state: "visible" });
  await page.keyboard.press("Alt+BracketRight");
  await page.locator('.shell[data-right-collapsed="true"]').waitFor();
  await shot("p28-right-collapsed-1280");

  await page.keyboard.press("Alt+Slash");
  await page.locator(".mentor").waitFor({ state: "visible" });
  const composerEl = await page.getByLabel("导师问题").elementHandle();
  await page.waitForFunction((el) => el === document.activeElement, composerEl);

  // Collapsed right-tutor unread dot when a reply finishes in background.
  await page.getByLabel("导师问题").fill("请简短总结这一步的核心目标");
  await page.getByRole("button", { name: "发送提问", exact: true }).click();
  await page.keyboard.press("Alt+BracketRight");
  await page.locator('.shell[data-right-collapsed="true"]').waitFor();
  await page.locator(".header-layout-unread").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByRole("button", { name: "展开导师栏", exact: true }).click();
  await page.locator(".mentor").waitFor({ state: "visible" });
  assert.equal(await page.locator(".header-layout-unread").count(), 0);

  // Verify right-tutor toggle is absent on Graph and Content views.
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, "课程与内容").click();
  await page.getByRole("heading", { name: "课程与内容", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: /目录栏/ }).count(), 1);
  assert.equal(await page.getByRole("button", { name: /导师栏/ }).count(), 0);
  await button(page, "知识关系图谱").click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: /目录栏/ }).count(), 1);
  assert.equal(await page.getByRole("button", { name: /导师栏/ }).count(), 0);
  await button(page, "返回课程").click();
  await button(page, "打开 loop.py").waitFor();

  // A2: Multi-file local project reading preview selective checkboxes.
  const selectiveDir = join(data, "p28-selective-project");
  await mkdir(join(selectiveDir, "src"), { recursive: true });
  await writeFile(join(selectiveDir, "README.md"), "# Selective Project\nArchitecture overview.\n".padEnd(1100));
  await writeFile(join(selectiveDir, "package.json"), '{"name":"selective-project","version":"1.0.0"}\n'.padEnd(900));
  await writeFile(join(selectiveDir, "src", "main.py"), "def main():\n    return 'ok'\n".padEnd(1300));

  const projectTrigger = page.getByRole("button", { name: /^项目读码/ });
  await projectTrigger.click();
  const digestPanel = page.getByRole("region", { name: "Agent 项目读码" });
  await button(digestPanel, "本机目录").click();
  await digestPanel.getByLabel("本机只读目录路径").fill(selectiveDir);
  await button(digestPanel, "确认读取").click();
  const candidate = digestPanel.locator(".candidate");
  await candidate.getByRole("heading", { name: "项目预览" }).waitFor();
  assert.match(await candidate.innerText(), /已选 3 \/ 3 个文件/);

  const pkgCheck = candidate.getByLabel("选择文件 package.json");
  const readmeCheck = candidate.getByLabel("选择文件 README.md");
  const mainCheck = candidate.getByLabel("选择文件 src/main.py");
  await pkgCheck.uncheck();
  assert.match(await candidate.innerText(), /已选 2 \/ 3 个文件/);
  await button(candidate, "全选").waitFor();
  await shot("p28-selective-preview-1440");

  // Uncheck remaining files -> 0 selected disables Apply and shows hint.
  await readmeCheck.uncheck();
  await mainCheck.uncheck();
  assert.match(await candidate.innerText(), /已选 0 \/ 3 个文件/);
  await candidate.getByText("请至少保留 1 个文件", { exact: true }).waitFor();
  assert.equal(await button(candidate, "使用此项目").isDisabled(), true);

  // Restore all, then uncheck package.json and apply subset.
  await button(candidate, "全选").click();
  assert.equal(await button(candidate, "使用此项目").isDisabled(), false);
  await pkgCheck.uncheck();
  await button(candidate, "使用此项目").click();
  await digestPanel.getByText(/2 个文件/).waitFor();
  const savedDigest = await page.evaluate(async () => (await fetch("/api/projects/mini-agent/digest")).json());
  assert.deepEqual(savedDigest.files.map((item) => item.path), ["README.md", "src/main.py"]);
  assert.equal(savedDigest.target, null);

  // A3: Real learning evidence on Knowledge Node & Graph Detail.
  await button(page, "标记完成").click();
  await page.locator(".lesson-completed:visible").waitFor();

  await button(page, "知识关系图谱").click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  const resultsDetails = page.locator(".graph-results");
  await resultsDetails.locator("summary").click();
  await resultsDetails.getByRole("button", { name: "Agent Loop", exact: true }).click();
  const graphDrawer = page.getByRole("region", { name: "图谱详情" });
  await graphDrawer.getByText("关联章节 1 / 3 已完成", { exact: true }).waitFor();
  assert.equal(await graphDrawer.locator('.graph-lessons button[data-completed="true"]').count(), 1);
  await shot("p28-graph-evidence-1440");

  await button(graphDrawer, "打开知识点学习").click();
  const nodeMain = page.getByRole("region", { name: "知识点学习：Agent Loop" });
  await nodeMain.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
  const evidenceStrip = nodeMain.locator(".node-evidence-strip");
  await evidenceStrip.getByText("关联章节 1 / 3 已完成", { exact: true }).waitFor();
  assert.equal(await evidenceStrip.getByText("已记个人笔记", { exact: true }).count(), 0);
  const nodeRail = page.getByRole("region", { name: "知识点导航" });
  await nodeRail.getByText("关联课程（1 / 3 已完成）", { exact: true }).waitFor();
  assert.equal(await nodeRail.locator('.node-rail-lesson[data-completed="true"]').count(), 1);

  // Save a personal note and verify real evidence updates immediately.
  await nodeMain.getByRole("tab", { name: "我的笔记" }).click();
  await button(nodeMain, "编辑笔记").click();
  await nodeMain.getByLabel("笔记正文").fill("Agent Loop 核心：先追加消息，再循环判断工具调用直到结束。");
  await button(nodeMain, "保存笔记").click();
  await evidenceStrip.getByText("已记个人笔记", { exact: true }).waitFor();
  await evidenceStrip.getByText("关联章节 1 / 3 已完成", { exact: true }).waitFor();
  await shot("p28-node-evidence-1440");

  // An unlinked node shows its learning status without unrelated evidence.
  await page.goto(`${service.base}/#/zone/agent-development/node/agent-development/python`);
  const pythonMain = page.getByRole("region", { name: "知识点学习：Python" });
  await pythonMain.getByRole("heading", { name: "Python", exact: true, level: 1 }).waitFor();
  const pythonEvidence = pythonMain.locator(".node-evidence-strip");
  await pythonEvidence.getByText("尚未学习", { exact: true }).waitFor();
  assert.equal(await pythonEvidence.locator('[data-evidence="notes"], [data-evidence="lessons"]').count(), 0);

  // B2: Once a lesson is completed, clearing onboardingDismissed still does not show onboarding banner.
  await page.evaluate(() => localStorage.removeItem("devlearn.onboardingDismissed"));
  await page.goto(service.base);
  await button(page, "打开 loop.py").waitFor();
  assert.equal(await page.locator(".onboarding-banner").count(), 0);

  // B1: In-app one-click personal .db backup export with inline confirmation, SQLite verification & restore command.
  await button(page, "课程与内容").click();
  await page.getByRole("heading", { name: "课程与内容", exact: true }).waitFor();
  const backupSection = await openContentTask(page, "数据备份");
  await backupSection.waitFor();
  await button(backupSection, "导出学习库备份").click();
  const backupConfirm = backupSection.getByRole("group", { name: "确认导出学习库备份" });
  await backupConfirm.waitFor();
  await backupConfirm.getByText(/可能含读码缓存和历史代码.*快照未加密，不含 API 密钥.*切勿当作专区包分享/).waitFor();
  await backupSection.scrollIntoViewIfNeeded();
  await shot("p28-backup-confirm-1440");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button(backupConfirm, "确认导出备份").click(),
  ]);
  const backupFilename = download.suggestedFilename();
  assert.match(backupFilename, /^devlearn-backup-\d{8}-\d{6}\.db$/, backupFilename);
  const downloadedPath = await download.path();
  assert.ok(downloadedPath, "Expected Playwright download path");
  const downloadedBytes = await readFile(downloadedPath);
  assert.equal(downloadedBytes.subarray(0, 16).toString("utf8"), "SQLite format 3\0");
  await backupSection.getByRole("status").filter({ hasText: `已导出学习库备份：${backupFilename}` }).waitFor();

  const restoreDetails = backupSection.locator(".content-backup-restore");
  await restoreDetails.locator("summary").click();
  await restoreDetails.locator("code").filter({ hasText: /--restore .* --into/ }).waitFor();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: service.base });
  await button(restoreDetails, "复制恢复命令").click();
  await button(restoreDetails, "已复制").waitFor();
  const restoreCommand = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(restoreCommand.replaceAll("\r\n", "\n"), await restoreDetails.locator("code").textContent());
  assert.match(restoreCommand, /runtime.*python\.exe[\s\S]+backend.*python\.exe/);
  await writeFile(join(screenshots, "restore-command.ps1"), restoreCommand);
  await shot("p32-restore-command");

  // P35 H1: ZoneBundleImportPanel tabs keep inline-flex layout, pressed styling, and zero overflow at 1440/1280.
  await creatorAction(page, "导入已有内容");
  const importPanel = page.getByRole("region", { name: "导入专区包" });
  await importPanel.waitFor();
  const importTabs = importPanel.locator(".bundle-import-tabs");
  const tabStyle = await importTabs.evaluate((el) => {
    const cs = getComputedStyle(el);
    const buttons = Array.from(el.querySelectorAll("button"));
    const active = buttons.find((b) => b.getAttribute("aria-pressed") === "true");
    const activeStyle = active ? getComputedStyle(active) : null;
    return {
      display: cs.display,
      gap: cs.gap,
      hasDeadClass: el.classList.contains("content-scope-toggle"),
      buttonCount: buttons.length,
      sameRow: buttons.length === 2 && Math.abs(buttons[0].getBoundingClientRect().top - buttons[1].getBoundingClientRect().top) <= 2,
      activeFontWeight: activeStyle ? Number(activeStyle.fontWeight) : 0,
    };
  });
  assert.ok(tabStyle.display === "flex" || tabStyle.display === "inline-flex", `Expected flex layout on .bundle-import-tabs, got ${tabStyle.display}`);
  assert.equal(tabStyle.gap, "6px");
  assert.equal(tabStyle.hasDeadClass, false);
  assert.equal(tabStyle.buttonCount, 2);
  assert.equal(tabStyle.sameRow, true);
  assert.ok(tabStyle.activeFontWeight >= 600, `Expected pressed tab font-weight >= 600, got ${tabStyle.activeFontWeight}`);
  await shot("p35-bundle-import-tabs-1440");
  await button(importTabs, "粘贴 GitHub 链接").click();
  assert.equal(await button(importTabs, "粘贴 GitHub 链接").getAttribute("aria-pressed"), "true");
  assert.equal(await button(importTabs, "上传 .zip 专区包").getAttribute("aria-pressed"), "false");
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot("p35-bundle-import-tabs-1280");
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(importPanel, "收起").click();

  await verifyNativeZoom(page, service);
  await page.context().close();
  console.log("P28-A/B full browser E2E passed", service.base);
}

async function verifyTutorHeader(page) {
  const header = page.locator(".tutor-header-actions");
  await header.getByLabel("调用方式").waitFor();
  const controls = await header.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return [...el.children].map(child => {
      const box = child.getBoundingClientRect();
      return { x: box.x, y: box.y + box.height / 2, fits: box.right <= bounds.right + 1 };
    });
  });
  assert.ok(controls.every(item => item.fits && Math.abs(item.y - controls[0].y) <= 3), JSON.stringify(controls));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

async function verifyP30(service) {
  const page = await pair(service, false);
  page.setDefaultTimeout(10000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const tutor = page.locator(".tutor");
  const latest = tutor.locator(".tutor-turn[data-latest=true]");
  const mode = tutor.getByLabel("调用方式");
  const prompt = tutor.getByLabel("导师问题");
  const seconds = tutor.locator(".tutor-wait-seconds");
  const shoot = name => page.screenshot({ path: join(screenshots, name + ".png") });
  const plans = new Map();
  const fixtureKey = "P30_LOOPBACK_FIXTURE";
  const stub = await startOpenAIStubServer(fixtureKey, (text) =>
    [...plans].find(([question]) => text.includes(question))?.[1]);
  const planFor = (question, options = {}) => {
    const plan = { beforeFirst: Promise.withResolvers(), ...options };
    plans.set(question, plan);
    return plan;
  };
  const send = async (question, real = false) => {
    await prompt.fill(question);
    if (real) page.once("dialog", dialog => dialog.accept());
    const run = page.waitForResponse(r => r.url().endsWith("/api/runs") && r.request().method() === "POST");
    await button(tutor, "发送提问").press("Enter");
    const response = await run;
    assert.ok(response.ok());
    return response.json();
  };
  try {
    await page.locator(".onboarding-banner").getByText(/默认离线演示体验.*Ollama.*API Key/).waitFor();
    await verifyTutorHeader(page);
    assert.deepEqual(await tutor.locator(".tutor-composer-foot :is(button, select)").count(), 2);
    await send("请解释消息列表。");
    await latest.getByText("离线示例 · 已完成", { exact: true }).waitFor();
    await latest.getByText("存为笔记时将保存离线示例内容。", { exact: true }).waitFor();
    const saveReply = latest.getByRole("button", { name: /^存为笔记/ });
    await saveReply.click();
    const noteMenu = latest.getByRole("menu", { name: "选择目标知识点" });
    if (await noteMenu.isVisible()) await noteMenu.getByRole("menuitem").first().click();
    await latest.getByText("已保存（离线示例内容）", { exact: true }).waitFor();
    await shoot("offline-reply-saved");

    await tutor.locator(".tutor-status-pill").click();
    const settings = page.getByRole("dialog", { name: "导师设置" });
    await settings.getByLabel("模型服务商").selectOption("custom");
    await settings.getByLabel("Base URL").fill(stub.baseUrl);
    await settings.getByLabel("模型名称").fill("stub-local-1");
    await settings.getByLabel("API Key").fill(fixtureKey);
    await button(settings, "测试连接").click();
    await settings.locator(".settings-test-result.is-ok").waitFor();
    await button(settings, "保存导师设置").click();
    await settings.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    await mode.selectOption("real");
    await verifyTutorHeader(page);
    await shoot("desktop-1440");
    await page.setViewportSize({ width: 1280, height: 860 });
    await verifyTutorHeader(page);
    await shoot("desktop-1280");
    const streamed = planFor("验证首段", { beforeFinish: Promise.withResolvers() });
    assert.equal((await send("验证首段", true)).mode, "real");
    await seconds.waitFor();
    await shoot("waiting");
    streamed.beforeFirst.resolve();
    await latest.locator(".tutor-response").getByText("本地桩模型实时回答。").waitFor();
    await seconds.waitFor({ state: "hidden" });
    streamed.beforeFinish.resolve();
    await latest.locator(".tutor-status-meta").getByText(/已完成/).waitFor();
    assert.equal(await latest.locator(".tutor-offline-label").count(), 0);
    assert.equal(await tutor.locator(".tutor-offline-label").count(), 1);

    const cancelled = planFor("验证取消");
    await send("验证取消", true);
    await seconds.waitFor();
    const cancel = page.waitForResponse(r => /\/api\/runs\/.*\/cancel$/.test(r.url()));
    await button(tutor, "取消执行").press("Enter");
    await seconds.waitFor({ state: "hidden" });
    assert.ok((await cancel).ok());
    await latest.locator(".tutor-status-meta").getByText(/已取消/).waitFor();
    cancelled.beforeFirst.resolve();
    const failed = planFor("验证失败", { fail: true });
    await send("验证失败", true);
    await seconds.waitFor();
    failed.beforeFirst.resolve();
    await latest.locator(".tutor-status-meta").getByText(/失败/).waitFor();
    await seconds.waitFor({ state: "hidden" });
    const switched = planFor("验证切章");
    await send("验证切章", true);
    await seconds.waitFor();
    await button(page, "02　Agent Loop").press("Enter");
    await seconds.waitFor({ state: "hidden" });
    switched.beforeFirst.resolve();
    await latest.locator(".tutor-status-meta").getByText(/已完成/).waitFor();
    await page.goto(service.base);
    await page.getByRole("heading", { name: "Agent Loop", level: 1 }).waitFor();
    await page.goto(service.base + "/#/zone/agent-development/course/mini-agent/tools");
    await page.getByRole("heading", { name: "实现工具调用", level: 1 }).waitFor();
    await page.evaluate(() => localStorage.setItem("devlearn.lastPosition",
      JSON.stringify({ zoneId: "agent-development", project: "missing-course", step: "tools" })));
    await page.goto(service.base);
    await page.getByRole("heading", { name: "消息与单次调用", level: 1 }).waitFor();
    await page.evaluate(() => localStorage.setItem("devlearn.lastPosition",
      JSON.stringify({ zoneId: "agent-development", project: "mini-agent", step: "missing-step" })));
    await page.goto(service.base);
    await page.getByRole("heading", { name: "消息与单次调用", level: 1 }).waitFor();
    await page.evaluate(() => localStorage.setItem("devlearn.lastPosition", "{broken"));
    await page.goto(service.base);
    await page.getByRole("heading", { name: "消息与单次调用", level: 1 }).waitFor();
    await verifyNativeZoom(page, service);
    await mode.selectOption("simulated");
    await send("取消和失败后继续问。");
    await latest.getByText("离线示例 · 已完成", { exact: true }).waitFor();

    await button(page, "打开 loop.py").click();
    const editor = page.locator(".monaco-editor").first();
    await editor.waitFor();
    await editor.locator(".view-lines").click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.insertText("# P30 local fixture\n");
    await page.keyboard.press("Control+End");
    assert.equal(await editor.locator(".sticky-widget:visible").count(), 0);
    await button(page, "修改对比").click();
    await page.locator(".monaco-diff-editor").waitFor();
    assert.equal(await page.locator(".monaco-diff-editor .sticky-widget:visible").count(), 0);
    await button(page, "进阶：本机目录练习").click();
    const binding = page.getByRole("dialog", { name: "进阶：本机目录练习" });
    await binding.getByText(/默认使用页面内练习即可/).waitFor();
    await page.keyboard.press("Escape");

    await button(page, "指导").click();
    const project = page.getByRole("button", { name: /^项目读码/ });
    await project.click();
    const panel = page.getByRole("region", { name: "Agent 项目读码" });
    const source = join(data, "P30 短路径验证", "读码项目");
    await mkdir(source, { recursive: true });
    await writeFile(join(source, "main.py"), "print('local fixture')\n");
    await button(panel, "本机目录").click();
    await panel.getByLabel("本机只读目录路径").fill(source);
    const shortPath = "P30 短路径验证/读码项目";
    const heldRead = Promise.withResolvers();
    await page.route("**/digest/preview", async route => {
      const response = await route.fetch();
      await heldRead.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await button(panel, "确认读取").click();
    const readingPath = panel.locator(".project-digest-reading code");
    await readingPath.waitFor();
    assert.equal(await readingPath.innerText(), shortPath);
    assert.equal(await readingPath.getAttribute("title"), source);
    heldRead.resolve();
    const previewPath = panel.locator(".candidate-source small");
    await previewPath.waitFor();
    assert.equal(await previewPath.innerText(), shortPath);
    assert.equal(await previewPath.getAttribute("title"), source);
    await shoot("short-path-preview");
    await button(panel, "使用此项目").press("Enter");
    const hint = panel.locator(".digest-applied-guide");
    const hintClose = button(hint, "关闭提示");
    await hintClose.focus();
    await sleep(5200);
    assert.ok(await hint.isVisible(), "focused guide did not expire");
    await hint.hover();
    await project.focus();
    await sleep(5200);
    assert.ok(await hint.isVisible(), "hovered guide did not expire");
    await page.mouse.move(1, 1);
    await hint.waitFor({ state: "hidden" });
    const details = panel.locator(".project-digest-details");
    const full = panel.getByLabel("每轮附带全部核心源码摘要");
    assert.equal(await full.isVisible(), false);
    await details.locator(":scope > summary").press("Enter");
    const cachedPath = details.locator("p > span[title]");
    assert.equal(await cachedPath.innerText(), shortPath);
    assert.equal(await cachedPath.getAttribute("title"), source);
    await full.check();
    await details.locator(":scope > summary").press("Enter");
    await panel.getByText(/仅索引/).waitFor({ state: "hidden" });
    await panel.getByText(/附带源码/).waitFor();
    await project.click();
    assert.match(await project.innerText(), /附带源码/);
    await project.click();
    await panel.getByLabel("项目操作").press("Enter");
    await button(panel, "重新同步").press("Enter");
    const syncPath = panel.locator(".digest-target-code");
    assert.equal(await syncPath.innerText(), shortPath);
    assert.equal(await syncPath.getAttribute("title"), source);
    await button(panel, "取消").click();
    await shoot("digest-collapsed");

    await button(page, "知识关系图谱").click();
    await button(page, "适应视图").click();
    await button(page, "我的标签").click();
    await page.getByRole("complementary", { name: "我的标签" }).waitFor();
    await button(page, "关闭标签").click();
    await page.getByLabel("搜索知识").fill("工具调用");
    await button(page, "工具调用").click();
    const graphProof = await page.locator(".graph").evaluate(el => {
      const cy = el._cyreg.cy;
      const edge = cy.edges(".near").first();
      edge.emit("mouseover");
      return { color: edge.style("color"), padding: edge.style("text-background-padding") };
    });
    assert.notEqual(graphProof.color, "");
    assert.equal(graphProof.padding, "4px");
    await shoot("graph-edge");
    await button(page, "打开知识点学习").click();
    const node = page.getByRole("region", { name: "知识点学习：工具调用" });
    await button(node, "标记为已学").waitFor();
    assert.equal(await button(node, "标记为已学").count(), 1);
    await button(node, "编辑教材").click();
    await node.getByLabel("知识点正文").fill("### P30 临时教材\n离线界面回归。");
    await button(node, "保存教材").click();
    const notice = node.locator(".node-study-notice");
    await notice.getByText("教材已保存。", { exact: true }).waitFor();
    await notice.waitFor({ state: "hidden", timeout: 5000 });
    assert.equal(await button(node, "恢复默认").isVisible(), false);
    await node.getByLabel("教材更多操作").press("Enter");
    await button(node, "恢复默认").press("Enter");
    const reset = node.getByRole("group", { name: "确认恢复默认内容" });
    await reset.waitFor();
    assert.ok(await button(reset, "取消").evaluate(el => el === document.activeElement));
    await shoot("reset-confirm");
    await button(reset, "确认恢复默认").press("Enter");
    await notice.getByText("已恢复内置默认教材。").waitFor();
    const editMaterial = button(node, "编辑教材");
    await editMaterial.and(page.locator(":focus")).waitFor({ timeout: 2000 });
    assert.ok(await editMaterial.evaluate(el => el === document.activeElement));

    await button(page, "课程与内容").click();
    const content = page.getByRole("region", { name: "课程与内容" });
    assert.equal(await content.locator(".content-head-actions button").count(), 2);
    await creatorAction(content, "导入已有内容", true);
    await content.getByRole("region", { name: "导入专区包" }).waitFor();
    await button(content, "本机目录").press("Enter");
    const packPath = content.getByLabel("内容包绝对路径");
    await packPath.fill(join(data, "不存在"));
    await button(content, "预览导入").click();
    await content.getByRole("alert").waitFor();
    await packPath.fill(resolve("test/fixtures/p4-course"));
    await button(content, "预览导入").click();
    await button(content, "确认导入").waitFor();
    const discard = page.waitForResponse(r => r.url().endsWith("/api/packs/cancel"));
    await button(content, "专区包（ZIP / GitHub）").press("Enter");
    assert.ok((await discard).ok());
    assert.equal(await button(content, "确认导入").count(), 0);
    await shoot("import-content");
    await button(content, "本机目录").press("Enter");
    await button(content, "预览导入").click();
    await button(content, "确认导入").click();
    await content.getByText(/已安装 响应轨迹练习/).waitFor();
    console.log("P30 2.1–2.9 production Edge, loopback first token/cancel/failure/switch, 1440/1280 and native 125% passed");
  } finally {
    for (const plan of plans.values()) {
      plan.beforeFirst.resolve();
      plan.beforeFinish?.resolve();
    }
    await page.context().close();
    await stub.close();
  }
}

async function captureP28Assets(service) {
  const assetsDir = resolve("docs/assets");
  await mkdir(assetsDir, { recursive: true });
  const page = await pair(service, false);
  page.setDefaultTimeout(12_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  // 1. workbench-study.png: Clean 3-column workbench on Mini Agent Ch.1 with offline tutor reply.
  await button(page, "打开 loop.py").waitFor();
  const onboarding = page.locator(".onboarding-banner");
  if (await onboarding.isVisible()) {
    await onboarding.getByRole("button", { name: "关闭新手引导", exact: true }).click();
    await onboarding.waitFor({ state: "hidden" });
  }
  await page.getByLabel("导师问题").fill("为什么每次调用模型都要把之前的 user 和 assistant 消息一起放进列表？");
  await page.getByRole("button", { name: "发送提问", exact: true }).click();
  await page.getByText("离线示例 · 已完成", { exact: true }).waitFor({ timeout: 15_000 });
  await page.locator(".lesson").evaluate((el) => { el.scrollTop = 0; });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(assetsDir, "workbench-study.png") });

  // Mark Ch.1 completed so Graph & Node Study show authentic learning evidence.
  await button(page, "标记完成").click();
  await page.locator(".lesson-completed:visible").waitFor();

  // 2. knowledge-graph.png: Wide Knowledge Graph with Agent Loop selected & real learning evidence.
  await button(page, "知识关系图谱").click();
  await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
  const resultsDetails = page.locator(".graph-results");
  await resultsDetails.locator("summary").click();
  await resultsDetails.getByRole("button", { name: "Agent Loop", exact: true }).click();
  const graphDrawer = page.getByRole("region", { name: "图谱详情" });
  await graphDrawer.getByText("关联章节 1 / 3 已完成", { exact: true }).waitFor();
  await sleep(300);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(assetsDir, "knowledge-graph.png") });

  // 3. node-study-notes.png: Agent Loop Node Study with evidence chips, Material/My Notes tabs & clean study note.
  await button(graphDrawer, "打开知识点学习").click();
  const nodeMain = page.getByRole("region", { name: "知识点学习：Agent Loop" });
  await nodeMain.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
  await nodeMain.getByRole("tab", { name: "我的笔记" }).click();
  await button(nodeMain, "编辑笔记").click();
  await nodeMain.getByLabel("笔记正文").fill(
    "### Agent Loop 排查清单\n\n- 每轮先把工具结果按对应 `call_id` 追加回消息历史，再决定是否继续调用。\n- 必须设置明确的轮次上限与错误兜底，防止异常工具触发死循环。",
  );
  await button(nodeMain, "保存笔记").click();
  await nodeMain.locator(".node-evidence-strip").getByText("已记个人笔记", { exact: true }).waitFor();
  const closeNotice = nodeMain.getByRole("button", { name: "关闭提示", exact: true });
  if (await closeNotice.isVisible()) await closeNotice.click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(assetsDir, "node-study-notes.png") });

  // 4. author-ai-exercise.png: Course Authoring with Python code exercise + AI exercise authoring controls.
  await button(page, "课程与内容").click();
  await creatorAction(page, "新建阅读课");
  await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
  await button(page, "课程设置").click();
  const courseSettings = page.getByRole("complementary", { name: "课程设置" });
  await courseSettings.getByLabel("课程名称").fill("Agent 工具容错实战");
  await button(courseSettings, "关闭设置").click();
  await page.getByLabel("章节名称").fill("第 1 章：超时重试边界");
  await page.getByLabel("本章目标").fill("实现带次数上限的安全调用包装函数，防止瞬时失败中断主循环");
  await page.getByLabel("本章正文").fill(
    "在 Agent 调用外部工具时，网络抖动会导致偶发失败。\n\n常见工程实践是限定最大重试次数：成功立即返回，超限时抛出明确异常，避免无限阻塞。",
  );
  const questionSection = page.getByRole("region", { name: "编辑本章自测" });
  await button(questionSection, "添加 Python 代码题").click();
  await questionSection.getByLabel(/题目说明/).fill("补全 `run_with_retry(fn, max_retries)`，最多重试 `max_retries` 次，全部失败后抛出最后一次异常。");
  await questionSection.getByLabel(/初始代码/).fill(
    "def run_with_retry(fn, max_retries=2):\n    # TODO: 最多执行 max_retries + 1 次\n    return fn()\n",
  );
  await questionSection.getByLabel(/测试脚本/).fill(
    "def test_recovers_after_once():\n    calls = [0]\n    def flaky():\n        calls[0] += 1\n        if calls[0] == 1:\n            raise RuntimeError('temporary')\n        return 'ok'\n    assert run_with_retry(flaky, 2) == 'ok'\n\ndef test_exhausted_raises():\n    try:\n        run_with_retry(lambda: (_ for _ in ()).throw(RuntimeError('down')), 1)\n        assert False, 'expected RuntimeError'\n    except RuntimeError:\n        pass\n",
  );
  await questionSection.getByLabel(/参考实现/).fill(
    "def run_with_retry(fn, max_retries=2):\n    last_err = None\n    for _ in range(max_retries + 1):\n        try:\n            return fn()\n        except Exception as err:\n            last_err = err\n    raise last_err\n",
  );
  await page.keyboard.press("Control+s");
  await waitDraftSaved(page);
  await button(questionSection, "双向试跑校验").click();
  const trustBanner = questionSection.getByRole("region", { name: "确认试跑 Python 测试" });
  await trustBanner.waitFor();
  await button(trustBanner, "确认并试跑").click();
  await questionSection.locator(".author-dual-pill.is-ok").getByText(/校验通过/).waitFor({ timeout: 15_000 });
  await questionSection.locator(".author-dual-check").evaluate((el) => {
    el.scrollIntoView({ block: "center", behavior: "instant" });
  });
  await sleep(150);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(assetsDir, "author-ai-exercise.png") });

  await page.context().close();
  console.log("P28 sanitized 1440px docs/assets screenshots captured:", assetsDir);
}

async function measureP33Reading(page, service, label) {
  await page.goto(service.base + "/#/zone/agent-development/node/agent-development/pi");
  const article = page.locator(".node-study-reading");
  await article.waitFor();
  const stats = [];
  const left = (collapsed) => button(page, collapsed ? "展开目录栏" : "收起目录栏");
  const right = (collapsed) => button(page, collapsed ? "展开导师栏" : "收起导师栏");
  for (const [state, next] of [
    ["both-open", null], ["left-closed", () => page.keyboard.press("Alt+BracketLeft")],
    ["both-closed", () => right(false).click()], ["right-closed", () => left(true).click()],
  ]) {
    await next?.();
    await article.evaluate(async el => {
      await Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {})));
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await article.evaluate(el => {
      const width = node => Math.round(node?.getBoundingClientRect().width ?? 0);
      const root = el.closest(".node-study");
      const shell = el.closest(".shell");
      const guide = el.closest(".lesson");
      const pane = guide.getBoundingClientRect(), aligned = root.getBoundingClientRect();
      return {
        viewport: innerWidth, zoom: devicePixelRatio, article: width(el), header: width(root.querySelector("header")),
        code: width(el.querySelector("pre")), tabs: width(root.querySelector(".node-study-tabs")),
        available: Math.round(guide.clientWidth - parseFloat(getComputedStyle(guide).paddingLeft) - parseFloat(getComputedStyle(guide).paddingRight)),
        centerError: Math.abs(Math.round((pane.left + pane.right - aligned.left - aligned.right) / 2)),
        noOverflow: document.documentElement.scrollWidth <= innerWidth,
        leftClosed: shell.dataset.railCollapsed === "true", rightClosed: shell.dataset.rightCollapsed === "true",
      };
    });
    assert.equal(layout.leftClosed, state === "left-closed" || state === "both-closed");
    assert.equal(layout.rightClosed, state === "right-closed" || state === "both-closed");
    assert.ok(layout.noOverflow);
    if (!process.argv.includes("--p33-before")) {
      assert.equal(layout.article, Math.min(layout.available, state === "both-open" ? 760 : state === "both-closed" ? 1080 : 920));
      assert.equal(layout.article, layout.header);
      assert.ok(layout.centerError <= 9);
    }
    stats.push({ label, state, ...layout });
    const capture = await page.context().newCDPSession(page);
    const shot = Buffer.from((await capture.send("Page.captureScreenshot")).data, "base64");
    await capture.detach();
    await writeFile(join(screenshots, `${label}-${state}.png`), shot);
  }
  await right(true).click();
  return stats;
}

async function measureCourseGuide(page, label) {
  const chapter = page.locator('.workbench-chapter[data-tab="指导"]');
  await chapter.locator(".lesson-guide pre").first().waitFor();
  const layout = await chapter.evaluate(el => {
    const bounds = node => node.getBoundingClientRect();
    const pane = bounds(el.closest("main"));
    const frame = bounds(el);
    const article = el.querySelector(".lesson-guide");
    const section = el.querySelector(".lesson-task-card") ?? article;
    const header = el.querySelector(".lesson-read-head") ?? el.querySelector(".project-resources-area");
    const code = bounds(article.querySelector("pre"));
    return { width: innerWidth, zoom: devicePixelRatio, frame: frame.width,
      left: frame.left - pane.left, right: pane.right - frame.right,
      heading: bounds(el.querySelector("h1")).left - frame.left,
      card: bounds(section).left - frame.left, actions: bounds(header).left - frame.left,
      code: code.width, prose: Number.parseFloat(getComputedStyle(article.querySelector("p")).maxInlineSize),
      overflow: document.documentElement.scrollWidth > innerWidth };
  });
  assert.equal(layout.overflow, false, JSON.stringify(layout));
  assert.ok(layout.left >= 23 && layout.right >= 23 && Math.abs(layout.left - layout.right) <= 2, JSON.stringify(layout));
  assert.ok(layout.heading <= 1 && layout.card <= 1 && layout.actions <= 1, JSON.stringify(layout));
  assert.ok(layout.code >= layout.frame - 48 && layout.prose >= 910 && layout.prose <= 1030, JSON.stringify(layout));
  return { label, ...layout };
}

async function verifyP33Supplement(service) {
  const page = await pair(service, false);
  const layout = [];
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 960 });
    layout.push(await measureCourseGuide(page, String(width)));
    await page.screenshot({ path: join(screenshots, `guide-${width}.png`) });
  }
  assert.ok(layout[0].left <= 32 && layout[1].left <= 32);
  assert.equal(layout[2].frame, 1040);
  await page.keyboard.press("Alt+BracketLeft");
  layout.push(await measureCourseGuide(page, "one-closed"));
  assert.equal(layout.at(-1).frame, 1120);
  await page.keyboard.press("Alt+BracketRight");
  layout.push(await measureCourseGuide(page, "both-closed"));
  assert.equal(layout.at(-1).frame, 1200);
  await page.keyboard.press("Alt+BracketLeft");
  await page.keyboard.press("Alt+BracketRight");
  await page.setViewportSize({ width: 1440, height: 960 });
  const hints = page.locator(".progressive-hints");
  const summary = hints.locator("summary");
  assert.equal(await hints.getAttribute("open"), null);
  await hints.getByText("已查看 0 / 3 级").waitFor();
  await summary.press("Enter");
  await summary.and(page.locator(":focus-visible")).waitFor();
  assert.equal(await hints.locator("li").count(), 0);
  await button(hints, "显示提示 1 / 3").press("Enter");
  await hints.getByText("已查看 1 / 3 级").waitFor();
  assert.equal(await hints.locator(".progressive-hints-list > li").count(), 1);
  await summary.press("Space");
  assert.equal(await hints.locator(".progressive-hints-list").isVisible(), false);
  await summary.press("Enter");
  assert.equal(await hints.locator(".progressive-hints-list > li").count(), 1);
  await page.screenshot({ path: join(screenshots, "hints-one.png") });

  const health = await (await page.request.get(service.base + "/api/health")).json();
  const headers = { Origin: service.base, "X-CSRF-Token": health.csrf };
  const path = "/projects/mini-agent?workspace=practice-";
  const read = async (endpoint) => (await page.request.get(service.base + "/api" + endpoint)).json();
  const mini = await read(path + "a");
  for (const { id } of mini.lessons) {
    const response = await page.request.post(service.base + "/api/progress", {
      headers, data: { workspace: "practice-a", step: id, packVersion: mini.version },
    });
    assert.equal(response.status(), 200, await response.text());
  }
  await page.reload();
  const count = page.locator(".course-progress-meta small");
  await count.getByText("5 / 5", { exact: true }).waitFor();
  await page.route("**/api/progress", route => route.fulfill({
    status: 503, json: { detail: "进度保存失败，请重试" },
  }), { times: 1 });
  await button(page, "取消完成").press("Enter");
  await page.getByText("进度保存失败，请重试", { exact: true }).waitFor();
  assert.equal(await count.textContent(), "5 / 5");
  await button(page, "取消完成").press("Enter");
  await count.getByText("4 / 5", { exact: true }).waitFor();
  await page.reload();
  await count.getByText("4 / 5", { exact: true }).waitFor();
  assert.equal((await read(path + "b")).progress.messages, "new");
  assert.equal((await read(path + "a")).progress.loop, "completed");
  await button(page, "课程与内容").click();
  const row = page.getByRole("tabpanel", { name: "我的课程" }).locator(".course-row").filter({ hasText: "Mini Agent" });
  await button(row, "继续学习").waitFor();
  await row.getByText(/4 \/ 5 章已完成/).waitFor();
  await button(page, "返回学习位置").press("Enter");
  await button(page, "标记完成").press("Enter");
  await count.getByText("5 / 5", { exact: true }).waitFor();

  let release;
  const pauseWrite = new Promise(resolve => { release = resolve; });
  await page.route("**/api/progress", async route => {
    await pauseWrite;
    await route.continue();
  }, { times: 1 });
  const outbound = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/api/progress"));
  await button(page, "取消完成").press("Enter");
  assert.deepEqual((await outbound).postDataJSON(), {
    workspace: "practice-a", step: "messages", packVersion: mini.version, completed: false,
  });
  try {
    await button(page, "知识关系图谱").click();
    await page.getByLabel("搜索知识").fill("Agent Loop");
    const entry = button(page.locator(".graph-results"), "Agent Loop");
    await entry.press("Enter");
    assert.equal(await entry.getAttribute("data-learning-status"), "已接触");
    const detail = page.locator(".graph-detail");
    await detail.locator('[data-learning-status="已接触"]').waitFor();
    await detail.getByText("关联章节 3 / 3 已完成", { exact: true }).waitFor();
    assert.ok(await page.locator(".graph").evaluate(el => el._cyreg.cy.getElementById("loop").hasClass("exposed")));
    await button(detail, "打开知识点学习").click();
    const evidence = page.locator(".node-evidence-strip");
    await evidence.getByText("已接触", { exact: true }).waitFor();
    await button(page, "标记为已学").press("Enter");
    await evidence.locator('[data-learning-status="已学"]').waitFor();
    await button(page, "取消已学标记").press("Enter");
    await evidence.locator('[data-learning-status="已接触"]').waitFor();
    await page.getByRole("tab", { name: "我的笔记" }).click();
    await button(page, "编辑笔记").click();
    const note = page.getByLabel("笔记正文");
    const draft = "迟到的课程进度更新应保留本机笔记草稿。";
    await note.fill(draft);
    release();
    await evidence.getByText("关联章节 2 / 3 已完成", { exact: true }).waitFor();
    assert.equal(await note.inputValue(), draft);
    await button(page, "保存笔记").press("Enter");
    await evidence.getByText("已记个人笔记").waitFor();
    await page.screenshot({ path: join(screenshots, "node-exposed.png") });
    await button(page, "返回知识图谱").press("Enter");
    const notedCanvas = await page.locator(".graph").evaluate(el => {
      const node = el._cyreg.cy.getElementById("loop");
      return { exposed: node.hasClass("exposed"), noted: node.hasClass("noted"), ring: node.style("underlay-color") };
    });
    assert.deepEqual(notedCanvas, { exposed: true, noted: true, ring: "rgb(115,145,138)" });
    await page.goto(service.base + "/#/zone/agent-development/node/agent-development/pi");
    await button(page, "标记为已学").press("Enter");
    await page.locator('.node-evidence-strip [data-learning-status="已学"]').waitFor();
    await button(page, "返回知识图谱").press("Enter");
    const legend = page.locator(".graph-legend");
    const counts = await legend.locator(".graph-legend-status").allTextContents();
    const totals = counts.filter(text => /已学|已接触|尚未学习/.test(text)).map(text => {
      const [, own, all] = text.match(/\((\d+) \/ (\d+)\)/);
      return [Number(own), Number(all)];
    });
    assert.equal(totals.length, 3);
    assert.ok(totals.every(([own]) => own > 0));
    assert.ok(totals.every(([, all]) => all === totals.reduce((sum, [own]) => sum + own, 0)));
    await page.screenshot({ path: join(screenshots, "graph-statuses.png") });
  } finally {
    release();
  }
  layout.push(await verifyNativeZoom(page, service));
  await writeFile(join(screenshots, "guide-widths.json"), JSON.stringify(layout, null, 2));
  console.log("P33 supplement passed: guide widths, keyboard, staged hints, undo/retry, cross-workspace scope, delayed refresh, draft and graph", layout);
  await page.context().close();
}

async function verifyP33(service) {
  const page = await pair(service, false);
  const metrics = [];
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    metrics.push(...await measureP33Reading(page, service, String(width)));
  }
  metrics.push(...await verifyNativeZoom(page, service));
  await writeFile(join(screenshots, "reading-widths.json"), JSON.stringify(metrics, null, 2));
  if (process.argv.includes("--p33-before")) return;
  console.log("P33 reading measurements", JSON.stringify(metrics.map(({ label, state, article }) => [label, state, article])));

  const req = page.request;
  const auth = await (await req.get(service.base + "/api/health")).json();
  const headers = { Origin: service.base, "X-CSRF-Token": auth.csrf };
  const call = async (path, body, method = "POST") => {
    const response = await req.fetch(service.base + "/api" + path, { method, headers, data: body });
    assert.equal(response.status(), 200, await response.text());
    return response.json();
  };
  const nodePath = "/knowledge/nodes/agent-development/pi";
  const node = await (await req.get(service.base + "/api" + nodePath)).json();
  const wide = "宽内容".repeat(110);
  const trailingProse = Array.from({ length: 12 }, () => "后续阅读段落，供检查收栏时的正文阅读位置。".repeat(8)).join("\n\n");
  await call(nodePath, { target: "material", revision: node.revision,
    markdown: node.markdown + "\n\n```text\n" + wide + "\n```\n\n| 标记 | 样例 |\n|---|---|\n| 内容 | " + wide + " |\n\n" + trailingProse,
  }, "PUT");
  await call(nodePath + "/append", { markdown: "P33 本机笔记" });
  await page.reload();
  await page.locator(".node-study-reading .md-table-wrap").waitFor();
  const readingAnchor = page.locator(".node-study-reading pre").last();
  await page.locator(".node-study").evaluate(el => {
    const animate = el.animate.bind(el);
    el.dataset.p33Motion = "";
    el.animate = (frames, options) => {
      el.dataset.p33Motion = JSON.stringify({ frames, duration: options.duration });
      return animate(frames, options);
    };
  });
  await readingAnchor.evaluate(el => el.scrollIntoView({ block: "center" }));
  const main = page.locator("main.lesson");
  assert.ok(await main.evaluate(el => el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight > 100));
  const anchorIsVisible = () => readingAnchor.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const pane = el.closest("main").getBoundingClientRect();
    return bounds.bottom > pane.top && bounds.top < pane.bottom;
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press("Alt+BracketLeft");
  assert.equal(await page.locator(".node-study").getAttribute("data-p33-motion"), "");
  assert.ok(await anchorIsVisible(), "Reduced motion fold left the reading anchor off screen");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.press("Alt+BracketRight");
  const motion = JSON.parse(await page.locator(".node-study").getAttribute("data-p33-motion"));
  assert.deepEqual(motion, { frames: [{ opacity: 0.9 }, { opacity: 1 }], duration: 120 });
  assert.ok(await main.evaluate(el => el.scrollTop > 0));
  assert.ok(await anchorIsVisible(), "Folding with motion left the reading anchor off screen");
  assert.ok(await readingAnchor.evaluate(el => el.scrollWidth > el.clientWidth));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(screenshots, "reading-wide-content.png") });
  const notes = page.getByRole("tab", { name: "我的笔记", exact: true });
  await page.getByRole("tab", { name: "教材", exact: true }).press("ArrowRight");
  await notes.and(page.locator(":focus")).waitFor();
  await page.getByText("P33 本机笔记", { exact: true }).waitFor();
  const notesWidth = (await page.locator(".node-study-reading").boundingBox()).width;
  assert.equal(notesWidth, 1080);
  await page.screenshot({ path: join(screenshots, "reading-notes-1920.png") });
  await button(page, "课程与内容").press("Enter");
  assert.equal(await page.locator(".shell").getAttribute("data-rail-collapsed"), "true");
  await page.keyboard.press("Alt+BracketLeft");
  await page.getByRole("region", { name: "最近学习", exact: true }).getByText(/Pi SDK/).waitFor();
  await page.screenshot({ path: join(screenshots, "catalog-recent-study.png") });
  await page.keyboard.press("Alt+BracketLeft");
  await button(page, "返回学习位置").press("Enter");
  await page.locator(".node-study h1").waitFor();
  await page.getByText("P33 本机笔记", { exact: true }).waitFor();
  await button(page, "课程与内容").and(page.locator(":focus")).waitFor();
  assert.equal(await page.locator(".shell").getAttribute("data-right-collapsed"), "true");

  for (let index = 1; index <= 5; index++) {
    const zone = index === 5 ? "vibe-coding" : "agent-development";
    const draft = await call("/author/drafts", { knowledgePack: zone });
    const saved = await call("/author/drafts/" + draft.id, {
      revision: draft.revision, document: { ...draft.document, title: "P33 阅读课 " + index,
        chapters: [{ ...draft.document.chapters[0], title: "测试章节", markdown: "仅供离线验收。" }] },
    });
    if (index <= 3) {
      const path = "/author/drafts/" + draft.id;
      const preview = await call(path + "/publication", { revision: saved.revision });
      assert.ok(preview.token);
      await call(path + "/publish", { revision: saved.revision, token: preview.token });
    }
  }

  const coursePath = "/projects/mini-agent?workspace=practice-a";
  const mini = await (await req.get(service.base + "/api" + coursePath)).json();
  const learningUrl = service.base + "/#/zone/agent-development/course/mini-agent/messages";
  await page.goto(learningUrl);
  await page.reload();
  await button(page, "打开 loop.py").waitFor();
  await button(page, "课程与内容").press("Enter");
  await page.locator("#content-panel-0").getByRole("button", { name: "开始学习", exact: true }).waitFor();
  await button(page, "返回学习位置").press("Enter");
  await call("/progress", { workspace: "practice-a", project: "mini-agent", step: mini.lessons[0].id, packVersion: mini.version });
  await page.reload();
  await button(page, "打开 loop.py").waitFor();
  await page.keyboard.press("Alt+BracketRight");
  const ordinary = (await page.locator(".workbench-chapter").boundingBox()).width;
  assert.ok(ordinary > 760);
  await button(page, "课程与内容").press("Enter");
  await page.locator("#content-panel-0").getByRole("button", { name: "继续学习", exact: true }).waitFor();
  await button(page, "返回学习位置").press("Enter");
  for (const { id } of mini.lessons.slice(1)) {
    await call("/progress", { workspace: "practice-a", project: "mini-agent", step: id, packVersion: mini.version });
  }
  await page.reload();
  await page.locator(".lesson-completed:visible").waitFor();
  const courseReads = [];
  const trackCourseReads = request => {
    if (/\/api\/projects\/[^/?]+\?workspace=/.test(request.url())) courseReads.push(request.url());
  };
  page.on("request", trackCourseReads);
  await button(page, "课程与内容").click();
  const courseTab = page.getByRole("tab", { name: "我的课程", exact: true });
  const courses = page.getByRole("tabpanel", { name: "我的课程" });
  const miniRow = courses.locator(".course-row").filter({ hasText: "Mini Agent" });
  await button(miniRow, "复习课程").waitFor();
  await miniRow.getByText(/5 \/ 5 章已完成/).waitFor();
  const unknown = courses.locator(".course-row").filter({ hasText: "P33 阅读课 1" });
  await button(unknown, "进入课程").waitFor();
  await moreActions(unknown).press("Enter");
  await button(unknown, "移除课程").press("Enter");
  await button(unknown, "取消移除").press("Enter");
  await moreActions(unknown).and(page.locator(":focus")).waitFor();
  await page.getByLabel("课程与草稿筛选范围").selectOption("all");
  assert.equal(await courses.locator(".course-row:not(.content-card-bundled)").count(), 5);
  assert.equal(courseReads.length, 0, "Changing the catalog must not request every course");
  page.off("request", trackCourseReads);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: join(screenshots, "courses-1440.png") });
  await courseTab.press("ArrowRight");
  const draftTab = page.getByRole("tab", { name: "编课草稿", exact: true });
  await draftTab.and(page.locator(":focus")).waitFor();
  const drafts = page.getByRole("tabpanel", { name: "编课草稿" });
  assert.equal(await drafts.locator(".course-row").count(), 5);
  await page.getByLabel("草稿发布状态").selectOption("published");
  assert.equal(await drafts.locator(".course-row").count(), 3);
  await page.getByLabel("草稿发布状态").selectOption("draft");
  assert.equal(await drafts.locator(".course-row").count(), 2);
  await page.getByLabel("课程与草稿筛选范围").selectOption("zone");
  assert.equal(await drafts.locator(".course-row").count(), 1);
  await page.getByLabel("草稿发布状态").selectOption("all");
  await page.screenshot({ path: join(screenshots, "drafts-1440.png") });
  await button(drafts.locator(".course-row").filter({ hasText: "P33 阅读课 1" }), "继续编课").press("Enter");
  await page.getByLabel("本章正文").fill("P33 保存返回验收。");
  await button(page, "保存草稿").press("Enter");
  await waitDraftSaved(page);
  await button(page, "返回课程与内容").press("Enter");
  await draftTab.and(page.locator(":focus")).waitFor();
  await draftTab.press("End");
  await page.getByRole("tabpanel", { name: "数据备份" }).waitFor();
  await page.getByRole("tab", { name: "数据备份" }).press("ArrowLeft");
  await page.getByRole("tabpanel", { name: "学习专区" }).waitFor();
  await page.getByRole("tab", { name: "学习专区" }).press("Home");
  await button(miniRow, "复习课程").press("Enter");
  await page.locator(".lesson-completed:visible").waitFor();
  assert.deepEqual((await (await req.get(service.base + "/api" + coursePath)).json()).progress,
    Object.fromEntries(mini.lessons.map(({ id }) => [id, "completed"])));
  await button(page, "打开 loop.py").press("Enter");
  const editor = page.getByLabel("Python 代码编辑器").locator(".monaco-editor");
  await editor.waitFor();
  await pasteCode(page, editor, "# P33_SCRATCH");
  const scratchLine = editor.locator(".view-lines").getByText(/P33_SCRATCH/);
  await scratchLine.waitFor();
  await button(page, "课程与内容").press("Enter");
  await page.getByRole("banner").getByLabel("切换学习专区").selectOption("vibe-coding");
  await button(page, "返回学习位置").press("Enter");
  await scratchLine.waitFor();
  await page.keyboard.press("Alt+BracketLeft");
  await button(page, "知识关系图谱").click();
  await page.locator(".graph-canvas-wrap").waitFor();
  const graphUrl = page.url();
  await button(page, "课程与内容").click();
  await button(page, "返回学习位置").press("Enter");
  await page.waitForURL(graphUrl);
  await page.locator(".graph-canvas-wrap").waitFor();

  await page.route("**/api/author/drafts", route => route.fulfill({
    status: 503, json: { detail: "P33 模拟草稿读取失败" },
  }), { times: 1 });
  await page.reload();
  await button(page, "课程与内容").click();
  await openContentTask(page, "编课草稿");
  await page.getByRole("alert").filter({ hasText: "P33 模拟草稿读取失败" }).waitFor();
  await button(page, "重试读取草稿").press("Enter");
  await button(page.getByRole("tabpanel", { name: "编课草稿" }).locator(".course-row").filter({ hasText: "P33 阅读课 1" }),
    "继续编课").waitFor();
  await page.context().close();
  console.log("P33 categories, trusted progress, review, draft return, filters, cancellation, keyboard and collapsed navigation passed");
}

async function verifyP34A(service) {
  const p34Dir = resolve("test-results", "p34-a");
  await mkdir(p34Dir, { recursive: true });
  const page = await pair(service, false);
  page.setDefaultTimeout(12000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

  let runPostCount = 0;
  let lastRunPayload = null;
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/api/runs")) {
      runPostCount += 1;
      try {
        lastRunPayload = JSON.parse(req.postData() || "null");
      } catch {
        lastRunPayload = null;
      }
    }
  });

  // 1. Built-in zone: Agent 开发 / Agent Loop
  await page.goto(`${service.base}/#/zone/agent-development/node/agent-development/loop`);
  await page.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
  const tutor = page.locator(".tutor");
  const selfCheckBtn = button(page.locator(".node-study-actions"), "让导师考考我");
  await selfCheckBtn.waitFor();
  assert.equal(await fits(), true, "1440 node page must not overflow horizontally");

  // Prepare normal Q&A draft + @ reference to verify preservation across self-check
  const normalInput = tutor.getByLabel("导师问题");
  await normalInput.fill("我的普通提问草稿保留测试");
  await tutor.locator(".tutor-ref-trigger").click();
  await tutor.locator(".tutor-ref-option").first().click();
  await tutor.locator(".tutor-attachments summary").waitFor();

  // Click 让导师考考我 -> enters prep state without sending any POST /api/runs
  const beforePrepRuns = runPostCount;
  await selfCheckBtn.click();
  const prepCard = tutor.locator(".tutor-selfcheck-card");
  await prepCard.waitFor();
  assert.equal(runPostCount, beforePrepRuns, "Entering self-check prep must NOT auto-send a run");
  await prepCard.getByText("仅基于当前已保存教材，不含私人笔记与项目源码。").waitFor();
  await button(prepCard, "配置模型").waitFor();
  await button(prepCard, "出一道题").waitFor();
  await page.screenshot({ path: join(p34Dir, "p34a-prep-1440.png") });

  // Return to normal Q&A -> draft & @ ref restored intact
  await button(prepCard, "返回提问").click();
  assert.equal(await tutor.getByLabel("导师问题").inputValue(), "我的普通提问草稿保留测试");
  const refSummary = (await tutor.locator(".tutor-attachments summary").textContent()) ?? "";
  assert.ok(refSummary.includes("1 项引用"), `Expected preserved reference in summary, got: ${refSummary}`);

  // Re-enter prep and click 出一道题 (offline demo)
  await selfCheckBtn.click();
  await button(prepCard, "出一道题").click();
  const latestTurn = tutor.locator('.tutor-turn[data-latest="true"]');
  await latestTurn.getByText("离线示例 · 已完成", { exact: true }).waitFor();
  await latestTurn.getByText("自检出题", { exact: true }).waitFor();
  await latestTurn.getByText(/\[离线演示模板\]/).waitFor();
  assert.equal(runPostCount, beforePrepRuns + 1, "Ask must fire exactly 1 POST /api/runs");
  assert.equal(lastRunPayload?.coachAction, "node_check_ask");
  assert.equal("references" in (lastRunPayload ?? {}), false);
  assert.equal("selection" in (lastRunPayload ?? {}), false);
  assert.equal("projectDigestVersion" in (lastRunPayload ?? {}), false);

  // Offline demo self-check turn MUST NOT be saveable to personal notes
  assert.equal(await latestTurn.locator(".tutor-response").getAttribute("data-saveable-reply"), null);
  assert.equal(await latestTurn.locator(".tutor-card-actions").getByRole("button", { name: "存为笔记" }).count(), 0);
  await latestTurn.getByText("离线演示自检模板不存为笔记").waitFor();

  const answerInput = tutor.getByLabel("自检作答", { exact: true });
  await answerInput.waitFor();
  await page.screenshot({ path: join(p34Dir, "p34a-answering-1440.png") });

  // P35 H3: Reading selection quote & project file 「引用提问」 must warn cleanly without mutating self-check or normal Q&A
  await answerInput.fill("自检期间草稿不应被引用操作清空");
  await answerInput.blur();
  await page.evaluate(() => {
    const root = document.querySelector(".node-study-reading");
    if (!root) throw new Error("Missing .node-study-reading");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest("button, pre, code")) continue;
      const text = (node.textContent ?? "").trim();
      if (text.length >= 8) {
        const range = new Range();
        const start = node.textContent.indexOf(text);
        range.setStart(node, start);
        range.setEnd(node, Math.min(node.textContent.length, start + 12));
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return;
      }
    }
    throw new Error("No selectable text in .node-study-reading");
  });
  const nodeQuotePopover = page.locator(".node-study-reading .reading-ask-popover");
  await nodeQuotePopover.waitFor();
  await nodeQuotePopover.click();
  await nodeQuotePopover.waitFor({ state: "hidden" });
  const selfCheckNotice = tutor.locator(".tutor-selfcheck-notice");
  await selfCheckNotice.getByText(/当前处于知识点自检，请先退出自检后再引用正文提问/).waitFor();
  assert.equal(await answerInput.inputValue(), "自检期间草稿不应被引用操作清空");
  assert.equal(await answerInput.evaluate((el) => el === document.activeElement), false, "Blocked quote must not focus self-check textarea");
  await button(selfCheckNotice, "关闭自检提示").click();
  await selfCheckNotice.waitFor({ state: "hidden" });

  // Project file 「引用提问」 during self-check warns locally and does NOT add to normal Q&A refs
  const nodeDigestPanel = page.locator(".project-resources-area");
  await button(nodeDigestPanel, "项目读码").click();
  await button(nodeDigestPanel, "本机目录").click();
  await nodeDigestPanel.getByLabel("本机只读目录路径").fill(resolve("test/fixtures/p4-course"));
  await button(nodeDigestPanel, "确认读取").click();
  await button(nodeDigestPanel, "使用此项目").waitFor();
  await button(nodeDigestPanel, "使用此项目").click();
  const digestDetails = nodeDigestPanel.locator(".project-digest-details");
  await digestDetails.locator(":scope > summary").click();
  await digestDetails.locator(".project-digest-ref-btn").first().click();
  await nodeDigestPanel.getByRole("status").filter({ hasText: /当前处于知识点自检，请先退出自检后再引用资料提问/ }).waitFor();
  assert.equal(await answerInput.inputValue(), "自检期间草稿不应被引用操作清空");
  assert.equal(await answerInput.evaluate((el) => el === document.activeElement), false, "Blocked project file ref must not focus self-check textarea");
  await button(nodeDigestPanel, "项目读码").click();

  // Failure retry keeps learner answer draft intact
  await page.route("**/api/runs", (route) => route.fulfill({
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({ detail: "P34-A 模拟提交失败" }),
  }), { times: 1 });
  await answerInput.fill("失败重试需要保留的作答草稿");
  await button(tutor, "提交作答").click();
  await tutor.getByRole("alert").filter({ hasText: "P34-A 模拟提交失败" }).waitFor();
  assert.equal(await answerInput.inputValue(), "失败重试需要保留的作答草稿");

  // Attempt 1 submit succeeds -> enters feedback phase
  await answerInput.fill("再查一次价格");
  await button(tutor, "提交作答").click();
  await tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="answer"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("自检点评", { exact: true }).waitFor();
  await button(tutor, "再出一道").waitFor();

  // Attempt 2 retry -> completes cleanly
  await answerInput.fill("把查价结果回填消息列表再交回模型比较");
  await button(tutor, "提交作答").click();
  await tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="answer"]').getByText("把查价结果回填消息列表再交回模型比较").waitFor();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();

  // Refresh recovery: active un-exited question recovers cleanly to feedback state
  await page.reload();
  await page.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
  await tutor.getByLabel("自检作答", { exact: true }).waitFor();
  await button(tutor, "再出一道").waitFor();

  // Editing saved material immediately marks active question as expired
  await button(page.locator(".node-study-actions"), "编辑教材").click();
  const matTextarea = page.getByLabel("知识点正文");
  await matTextarea.fill("## 更新教材\n\nAgent Loop 每轮执行工具后，必须把工具结果写回消息列表再交回模型继续推理，否则模型看不到工具输出。");
  await button(page.locator(".node-study-actions"), "保存教材").click();
  await tutor.locator(".tutor-selfcheck-card.is-expired").waitFor();
  await tutor.getByText(/教材已更新，原自检题已过期/).waitFor();
  await page.screenshot({ path: join(p34Dir, "p34a-expired-1440.png") });

  // Re-ask on updated material -> explain -> exit
  await button(tutor, "重新出题").click();
  await tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="ask"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  await button(tutor, "看讲解").click();
  await tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="explain"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("自检讲解", { exact: true }).waitFor();
  await tutor.getByText("自检已讲解", { exact: true }).waitFor();
  await button(tutor, "再出一道").waitFor();

  // Exit self-check -> normal Q&A returns, does NOT auto-resume on refresh, and H3 left normal Q&A refs/selection untouched
  await button(tutor, "退出自检").click();
  await tutor.getByLabel("导师问题").waitFor();
  assert.equal(await tutor.locator(".tutor-selection-quote").count(), 0, "Blocked reading quote must not leak into normal Q&A");
  const restoredSummary = (await tutor.locator(".tutor-attachments summary").textContent()) ?? "";
  assert.equal(restoredSummary.includes("项引用"), false, `Blocked project ref must not add refs into normal Q&A, got: ${restoredSummary}`);
  await page.reload();
  await page.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
  await tutor.getByLabel("导师问题").waitFor();
  assert.equal(await tutor.locator(".tutor-selfcheck-area").count(), 0, "Exited self-check must not auto-resume after reload");

  // Mastery button stayed completely untouched
  assert.equal(await page.locator(".node-mastery-btn").getAttribute("aria-pressed"), "false");

  // Check 1280px desktop layout overflow & native 125% zoom
  await page.setViewportSize({ width: 1280, height: 800 });
  await selfCheckBtn.click();
  await tutor.locator(".tutor-selfcheck-card").waitFor();
  assert.equal(await fits(), true, "1280 self-check prep must have zero horizontal overflow");
  await page.screenshot({ path: join(p34Dir, "p34a-prep-1280.png") });
  await button(tutor, "返回提问").click();
  await verifyNativeZoom(page, service);

  // 2. P35 H4: Custom zone created out-of-band -> direct hash navigation works without manual reload
  const customZone = await page.evaluate(async () => {
    const csrf = sessionStorage.getItem("devlearn.csrf") || "";
    const res = await fetch("/api/zones", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify({ title: "P34 自检自建专区", summary: "测试空教材引导" }),
    });
    if (!res.ok) throw new Error("Failed to create zone: " + res.status);
    return res.json();
  });
  const customNodeId = customZone.nodes[0].id;
  const customNodeTitle = customZone.nodes[0].title;
  const customNodeHash = `#/zone/${customZone.packId}/node/${customZone.packId}/${customNodeId}`;
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(`${service.base}/${customNodeHash}`);
  await page.getByRole("heading", { name: customNodeTitle, exact: true, level: 1 }).waitFor();
  await page.locator(".node-selfcheck-btn").waitFor();
  assert.ok(page.url().includes(customNodeHash), `Expected hash to stay on ${customNodeHash}, got ${page.url()}`);
  const runsBeforeCustom = runPostCount;
  await button(page.locator(".node-study-actions"), "让导师考考我").click();
  const customPrep = tutor.locator(".tutor-selfcheck-card");
  await customPrep.waitFor();
  assert.equal(runPostCount, runsBeforeCustom, "Empty material prep must send zero run requests");
  await customPrep.getByText(/缺少有效已保存教材/).waitFor();
  assert.equal(await button(customPrep, "出一道题").isDisabled(), true);
  await page.screenshot({ path: join(p34Dir, "p34a-empty-material.png") });

  // Click 补充教材 -> opens material editor directly -> save -> 出一道题 becomes enabled & runs
  await button(customPrep, "补充教材").click();
  const customTextarea = page.getByLabel("知识点正文");
  await customTextarea.waitFor();
  await customTextarea.fill("缓存穿透是指查询根本不存在的数据，每次都会绕过缓存直达数据库，常用布隆过滤器或缓存空对象缓解。");
  await button(page.locator(".node-study-actions"), "保存教材").click();
  await page.locator(".node-study-notice").waitFor();
  assert.equal(await button(customPrep, "出一道题").isDisabled(), false);
  await button(customPrep, "出一道题").click();
  const customAsk1Turn = tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="ask"]');
  await customAsk1Turn.getByText("离线示例 · 已完成", { exact: true }).waitFor();
  const askText1 = (await customAsk1Turn.locator(".tutor-response").textContent()) ?? "";
  const customAnswerInput = tutor.getByLabel("自检作答", { exact: true });
  await customAnswerInput.waitFor();

  // 3. P34-R3 & P34-R4: offline draft confirmation + 3-template rotation on 再出一道
  await customAnswerInput.fill("离线作答进入反馈态");
  await button(tutor, "提交作答").click();
  await tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="answer"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();

  await customAnswerInput.fill("未提交的新作答草稿_R3");
  await button(tutor, "再出一道").click();
  const confirmBar = tutor.locator(".tutor-selfcheck-confirm");
  await confirmBar.waitFor();
  await confirmBar.getByText("当前作答尚未提交，确定换题吗？").waitFor();
  assert.equal(await fits(), true, "P34-R3 confirm bar must not overflow horizontally");
  await button(confirmBar, "继续编辑").click();
  await confirmBar.waitFor({ state: "hidden" });
  assert.equal(await customAnswerInput.inputValue(), "未提交的新作答草稿_R3");

  await button(tutor, "再出一道").click();
  await confirmBar.waitFor();
  await button(confirmBar, "确认换题").click();
  const customAsk2Turn = tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="ask"]');
  await customAsk2Turn.getByText("离线示例 · 已完成", { exact: true }).waitFor();
  const askText2 = (await customAsk2Turn.locator(".tutor-response").textContent()) ?? "";
  assert.notEqual(askText2, askText1, "P34-R4 offline 再出一道 must rotate to a different question template");

  // Empty draft 再出一道 fires immediately without confirmation
  await customAnswerInput.fill("第二次离线作答");
  await button(tutor, "提交作答").click();
  await tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="answer"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
  assert.equal(await customAnswerInput.inputValue(), "");
  await button(tutor, "再出一道").click();
  assert.equal(await tutor.locator(".tutor-selfcheck-confirm").count(), 0, "Empty draft 再出一道 must not prompt");
  const customAsk3Turn = tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="ask"]');
  await customAsk3Turn.getByText("离线示例 · 已完成", { exact: true }).waitFor();
  const askText3 = (await customAsk3Turn.locator(".tutor-response").textContent()) ?? "";
  assert.equal(new Set([askText1, askText2, askText3]).size, 3, "P34-R4 offline asks must rotate across 3 distinct templates");

  // 4. P34-R1, P34-R2, P34-R3, P35 H2 & M1 (real local stub): mode switch expiry + draft preservation, M1 cancel label, insufficient UI, disabled call-mode & textarea while submitting, and in-flight material edit expiry
  const stubKey = "local-p34r-browser-stub-77ee";
  const stubRequests = [];
  const slowStarted = Promise.withResolvers();
  const slowGate = Promise.withResolvers();
  const slowAskStarted = Promise.withResolvers();
  const slowAskGate = Promise.withResolvers();
  const stub = await startOpenAIStubServer(stubKey, (_userText, body) => {
    const idx = stubRequests.length;
    stubRequests.push(JSON.stringify(body.messages ?? []));
    if (idx === 0) {
      return { replyText: "现有教材缺少可用于判断机制的依据，请先补充教材。" };
    }
    if (idx === 1) {
      return { replyText: "【真实题1】如果布隆过滤器把不存在的键误判为存在，这次请求会怎么流转？" };
    }
    if (idx === 2) {
      slowStarted.resolve();
      return {
        replyText: "依据成立：布隆过滤器存在假阳性，误判后会穿透到下一层存储核验。",
        beforeFirst: slowGate,
      };
    }
    slowAskStarted.resolve();
    return {
      replyText: "【真实题2】旧教材飞行期间生成的问题不应进入作答态。",
      beforeFirst: slowAskGate,
    };
  });

  try {
    await customAnswerInput.fill("跨模式不丢失草稿_R1_SECRET");
    await tutor.locator(".tutor-status-pill").click();
    const settingsDialog = page.getByRole("dialog", { name: "导师设置" });
    await settingsDialog.waitFor();
    await settingsDialog.getByLabel("模型服务商").selectOption("custom");
    await settingsDialog.getByLabel("Base URL").fill(stub.baseUrl);
    await settingsDialog.getByLabel("模型名称").fill("stub-local-1");
    await settingsDialog.getByLabel("API Key").fill(stubKey);
    await button(settingsDialog, "保存导师设置").click();
    await settingsDialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    await page.keyboard.press("Escape");
    await settingsDialog.waitFor({ state: "hidden" });

    // Switch call mode simulated -> real: old offline question expires immediately, unsent draft preserved, 0 calls to stub
    await tutor.getByLabel("调用方式").selectOption("real");
    const modeExpiredCard = tutor.locator(".tutor-selfcheck-card.is-expired");
    await modeExpiredCard.waitFor();
    await modeExpiredCard.getByText(/调用方式或模型服务商已变更/).waitFor();
    await modeExpiredCard.getByText(/跨模式不丢失草稿_R1_SECRET/).waitFor();
    await button(modeExpiredCard, "退出自检").waitFor();
    assert.equal(stubRequests.length, 0, "Switching mode must NOT send offline self-check to real stub");

    // Clicking 重新出题 with preserved unsent draft prompts confirmation -> M1 cancel label is 「暂不换题」 -> 确认换题 -> stub returns insufficient
    await button(modeExpiredCard, "重新出题").click();
    await confirmBar.waitFor();
    await button(confirmBar, "暂不换题").waitFor();
    assert.equal(await confirmBar.getByRole("button", { name: "继续编辑", exact: true }).count(), 0, "M1 expired confirm must not show 继续编辑");
    await button(confirmBar, "暂不换题").click();
    await confirmBar.waitFor({ state: "hidden" });
    await modeExpiredCard.waitFor();

    await button(modeExpiredCard, "重新出题").click();
    await confirmBar.waitFor();
    await button(confirmBar, "确认换题").click();
    const insufTurn = tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="ask"]');
    await insufTurn.getByText("自定义模型 · 已完成", { exact: true }).waitFor();
    await insufTurn.getByText("依据不足", { exact: true }).waitFor();
    const insufArea = tutor.locator('.tutor-selfcheck-area[data-phase="insufficient"]');
    await insufArea.waitFor();
    await insufArea.getByText("教材依据不足", { exact: true }).waitFor();
    await button(insufArea, "补充教材").waitFor();
    await button(insufArea, "返回提问").waitFor();
    assert.equal(await tutor.getByLabel("自检作答", { exact: true }).count(), 0, "Insufficient ask must NOT show answer box");
    assert.equal(await tutor.getByRole("button", { name: "看讲解" }).count(), 0, "Insufficient ask must NOT show 看讲解");
    assert.equal(stubRequests[0].includes("跨模式不丢失草稿_R1_SECRET"), false, "Offline draft must NEVER leak to real stub");
    assert.equal(await fits(), true, "P34-R2 insufficient card must not overflow horizontally");

    // Reload after insufficient ask -> must NOT recover into answering mode
    await page.reload();
    await page.locator(".node-selfcheck-btn").waitFor();
    await tutor.getByLabel("导师问题").waitFor();
    assert.equal(await tutor.locator(".tutor-selfcheck-area").count(), 0, "Insufficient ask must not auto-resume after reload");

    // Real ask #2 (valid) + slow real answer submit -> textarea MUST be disabled while in flight
    await button(page.locator(".node-study-actions"), "让导师考考我").click();
    await button(tutor.locator(".tutor-selfcheck-card"), "出一道题").click();
    const validRealAskTurn = tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="ask"]');
    await validRealAskTurn.getByText(/【真实题1】/).waitFor();
    await validRealAskTurn.getByText("自定义模型 · 已完成", { exact: true }).waitFor();
    await customAnswerInput.waitFor();
    await customAnswerInput.fill("慢速提交期间应禁用输入框");
    await button(tutor, "提交作答").click();
    await slowStarted.promise;
    assert.equal(await customAnswerInput.isDisabled(), true, "P34-R3 self-check textarea must be disabled while submitting");
    assert.equal(await tutor.getByLabel("调用方式").isDisabled(), true, "P35 H2 call-mode select must be disabled while busy");
    slowGate.resolve();
    await tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="answer"]').getByText("自定义模型 · 已完成", { exact: true }).waitFor();
    assert.equal(await customAnswerInput.isDisabled(), false, "Self-check textarea must re-enable after completion");
    assert.equal(await tutor.getByLabel("调用方式").isDisabled(), false, "Call-mode select must re-enable after completion");
    assert.equal(await customAnswerInput.inputValue(), "");

    // P35 H2: Saving material while a self-check ask is in flight must land directly in expired(material), NOT answering
    await button(tutor, "再出一道").click();
    await slowAskStarted.promise;
    assert.equal(await tutor.getByLabel("调用方式").isDisabled(), true, "P35 H2 call-mode select must be disabled while asking");
    await button(page.locator(".node-study-actions"), "编辑教材").click();
    await page.getByLabel("知识点正文").fill("缓存穿透更新版：布隆过滤器在拦截不存在键后，还需配合短 TTL 空值缓存兜底误判与删除延迟。");
    await button(page.locator(".node-study-actions"), "保存教材").click();
    await page.locator(".node-study-notice").waitFor();
    slowAskGate.resolve();
    await tutor.locator('.tutor-turn[data-latest="true"][data-selfcheck="ask"]').getByText("自定义模型 · 已完成", { exact: true }).waitFor();
    const raceExpiredArea = tutor.locator('.tutor-selfcheck-area[data-phase="expired"]');
    await raceExpiredArea.waitFor();
    await raceExpiredArea.getByText(/教材已更新，原自检题已过期/).waitFor();
    assert.equal(await tutor.getByLabel("自检作答", { exact: true }).count(), 0, "P35 H2 in-flight material edit must NOT enter answering phase");
  } finally {
    slowGate.resolve();
    slowAskGate.resolve();
    await stub.close();
  }

  // P35 H4 negative path: truly nonexistent zone hash refreshes at most once and falls back cleanly to default course
  await page.goto(`${service.base}/#/zone/p35-nonexistent-zone/node/p35-nonexistent-zone/missing-node`);
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  assert.ok(page.url().includes("#/zone/agent-development/course/"), `Expected fallback to default course, got ${page.url()}`);

  await page.context().close();
  console.log("P34-A + P34-R1/R2/R3/R4 built-in & custom zone self-check lifecycle, isolation, insufficient basis, draft guard, no-repeat & 125% zoom passed");
}

async function verifyP34B(service) {
  const p34bDir = resolve("test-results", "p34-b");
  await mkdir(p34bDir, { recursive: true });
  const stubKey = "local-p34b-browser-stub-44dd";
  const seenStubSystems = [];
  const longCodeReply = [
    "**先看这次请求有没有带上历史消息。** 上一轮你说过名字，这一轮只发当前问题时模型看不到上一句。",
    "",
    "在当前章节的最小消息列表里，可以对照下面这段示例检查传入结构：",
    "",
    "```python",
    'def build_messages_with_long_diagnostic_signature(user_question_text: str, assistant_reply_text: str, include_audit_marker: bool = False) -> list[dict[str, str]]:',
    '    return [{"role": "user", "content": user_question_text}, {"role": "assistant", "content": assistant_reply_text}]',
    "```",
  ].join("\n");
  const stub = await startOpenAIStubServer(stubKey, (_userText, body) => {
    const sys = (body.messages ?? [])
      .filter((m) => m.role === "system" || m.role === "developer")
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    seenStubSystems.push(sys);
    return { replyText: longCodeReply };
  });

  const page = await pair(service, false);
  try {
    page.setDefaultTimeout(12000);
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
    const tutor = page.locator("aside.tutor");
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

    // 1. Ordinary chat in guided mode -> follow-up chips MUST be 「再给一点提示」 + 「举个具体例子」
    const promptInput = tutor.getByLabel("导师问题", { exact: true });
    await promptInput.fill("模型为什么不记得我的名字？");
    await promptInput.press("Control+Enter");
    await tutor.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
    const followups = tutor.locator(".tutor-followups");
    await followups.waitFor();
    assert.deepEqual(
      await followups.locator("button").allInnerTexts(),
      ["再给一点提示", "举个具体例子"],
      "Guided ordinary chat must keep original follow-up chips",
    );

    // 2. Switch teachingStyle to 「直接讲解」 -> follow-up chips become 「换个说法」 + 「举个具体例子」
    const summary = tutor.locator(".tutor-attachments > summary");
    if (!await summary.evaluate((el) => el.parentElement.open)) await summary.click();
    const directBtn = button(tutor, "直接讲解");
    await directBtn.click();
    assert.equal(await directBtn.getAttribute("aria-pressed"), "true");
    assert.deepEqual(
      await followups.locator("button").allInnerTexts(),
      ["换个说法", "举个具体例子"],
      "Direct ordinary chat must replace first follow-up chip with 「换个说法」",
    );
    assert.equal(await followups.getByRole("button", { name: "再给一点提示", exact: true }).count(), 0);

    // Clicking 「换个说法」 sends cleanly with teachingStyle="direct"
    const rephraseReq = page.waitForRequest((req) =>
      req.method() === "POST" && req.url().endsWith("/api/runs"),
    );
    await button(followups, "换个说法").click();
    const rephrasePayload = (await rephraseReq).postDataJSON();
    assert.equal(rephrasePayload.question, "换个说法");
    assert.equal(rephrasePayload.teachingStyle, "direct");
    await tutor.locator('.tutor-turn[data-latest="true"] .tutor-user-bubble').getByText("换个说法", { exact: true }).waitFor();
    await tutor.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
    assert.equal(await tutor.locator(".tutor-turn").count(), 2);
    await page.screenshot({ path: join(p34bDir, "p34b-direct-followups-1440.png") });

    // 3. Open 「导师设置」 -> verify default plain, switch concise -> save -> verify turns & teachingStyle preserved
    await button(page, "导师设置").click();
    const dialog = page.getByRole("dialog", { name: "导师设置" });
    await dialog.waitFor();
    const exprSelect = dialog.getByLabel("表达偏好");
    await exprSelect.waitFor();
    assert.equal(await exprSelect.inputValue(), "plain");
    assert.deepEqual(
      await exprSelect.locator("option").allInnerTexts(),
      ["通俗易懂（默认）", "只看重点", "深入原理"],
    );

    await exprSelect.selectOption("concise");
    await dialog.getByText(/2–3 条短要点/).waitFor();
    await button(dialog, "保存导师设置").click();
    await dialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    await button(dialog, "关闭设置").click();
    await dialog.waitFor({ state: "hidden" });

    // Existing conversation turns AND teachingStyle ("direct") MUST remain intact after saving expressionStyle
    assert.equal(await tutor.locator(".tutor-turn").count(), 2, "Saving expressionStyle must not clear conversation turns");
    if (!await summary.evaluate((el) => el.parentElement.open)) await summary.click();
    assert.equal(
      await button(tutor, "直接讲解").getAttribute("aria-pressed"),
      "true",
      "Saving expressionStyle must not reset teachingStyle",
    );

    // 4. Switch to deep + configure local OpenAI stub -> save -> reload -> verify persistence
    await button(page, "导师设置").click();
    await dialog.waitFor();
    assert.equal(await dialog.getByLabel("表达偏好").inputValue(), "concise");
    await dialog.getByLabel("模型服务商").selectOption("custom");
    await dialog.getByLabel("Base URL").fill(stub.baseUrl);
    await dialog.getByLabel("模型名称").fill("stub-local-1");
    await dialog.getByLabel("API Key").fill(stubKey);
    await dialog.getByLabel("表达偏好").selectOption("deep");
    await dialog.getByText(/底层机理/).waitFor();
    await page.screenshot({ path: join(p34bDir, "p34b-settings-1440.png") });
    await button(dialog, "保存导师设置").click();
    await dialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    await button(dialog, "关闭设置").click();
    await dialog.waitFor({ state: "hidden" });

    await page.reload();
    await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
    await tutor.locator(".tutor-turn").nth(1).waitFor();
    assert.equal(await tutor.locator(".tutor-turn").count(), 2, "Conversation turns must persist after reload");
    await button(page, "导师设置").click();
    await dialog.waitFor();
    assert.equal(await dialog.getByLabel("表达偏好").inputValue(), "deep");
    await button(dialog, "关闭设置").click();
    await dialog.waitFor({ state: "hidden" });

    // 5. Switch to real model (local 127.0.0.1 stub) and send a question returning a long fenced code block
    const callMode = tutor.getByLabel("调用方式", { exact: true });
    await callMode.waitFor();
    await callMode.selectOption("real");
    await promptInput.fill("给一个消息构造示例");
    await promptInput.press("Control+Enter");
    const latestTurn = tutor.locator('.tutor-turn[data-latest="true"]');
    await latestTurn.getByText("自定义模型 · 已完成", { exact: true }).waitFor();
    await latestTurn.locator(".tutor-code-block pre").waitFor();

    assert.ok(seenStubSystems.length >= 1, "Real local stub must have received the request");
    const sentSys = seenStubSystems.at(-1);
    assert.ok(sentSys.includes("</lesson_markdown_context>"));
    assert.ok(
      sentSys.indexOf("</lesson_markdown_context>") < sentSys.indexOf("当前表达偏好：深入原理（deep）"),
      "Real stack must inject expressionStyle preset AFTER dynamic.text",
    );

    // Verify 300px tutor sidebar rendering & fenced long code horizontal scroll without page overflow at 1440px and 1280px
    for (const [label, width, height, shotName] of [
      ["1440", 1440, 960, "p34b-code-sidebar-1440.png"],
      ["1280", 1280, 800, "p34b-code-sidebar-1280.png"],
    ]) {
      await page.setViewportSize({ width, height });
      await sleep(100);
      assert.equal(await fits(), true, `P34-B ${label}px must have zero horizontal overflow`);
      const layout = await page.evaluate(() => {
        const tutorEl = document.querySelector("aside.tutor");
        const pre = document.querySelector(".tutor-turn[data-latest='true'] .tutor-code-block pre");
        const card = document.querySelector(".tutor-turn[data-latest='true'] .tutor-card");
        return {
          tutorWidth: tutorEl ? Math.round(tutorEl.getBoundingClientRect().width) : 0,
          preScrollWidth: pre ? pre.scrollWidth : 0,
          preClientWidth: pre ? pre.clientWidth : 0,
          cardFits: card && tutorEl
            ? card.getBoundingClientRect().right <= tutorEl.getBoundingClientRect().right + 1
            : false,
        };
      });
      assert.ok(layout.tutorWidth >= 260 && layout.tutorWidth <= 360, `Expected compact ~300px sidebar at ${label}px, got ${layout.tutorWidth}`);
      assert.ok(layout.preScrollWidth > layout.preClientWidth, `Long code block must scroll horizontally inside sidebar at ${label}px`);
      assert.equal(layout.cardFits, true, `Tutor card must fit inside sidebar at ${label}px`);
      await page.screenshot({ path: join(p34bDir, shotName) });
    }

    // 6. Native 125% zoom check
    await verifyNativeZoom(page, service);
    console.log("P34-B expression preferences, direct follow-up chip, real-stack injection & 1280/1440/125% sidebar layout passed");
  } finally {
    await page.context().close();
    await stub.close();
  }
}

async function verifyP37_0(service) {
  const p37Dir = resolve("test-results", "p37-0");
  await mkdir(p37Dir, { recursive: true });
  const bundleWorkDir = await mkdtemp(join(tmpdir(), "devlearn-p37-0-"));
  const runZonePack = async (...args) => {
    const child = spawn(resolve("backend/.venv/Scripts/python.exe"), ["scripts/zone_pack.py", ...args], {
      env: { ...process.env, PYTHONUTF8: "1" },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const [code] = await once(child, "exit");
    assert.equal(code, 0, `zone_pack.py ${args.join(" ")} failed (exit ${code}): ${stderr}`);
  };

  const page = await pair(service, true);
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const uploadBundlePreview = async (zipPath) => {
    const importPanel = page.locator(".bundle-import-panel");
    if (!(await importPanel.isVisible())) {
      await creatorAction(page, "导入已有内容");
      await importPanel.waitFor();
    }
    await importPanel.locator('input[type="file"]').setInputFiles(zipPath);
    const previewCard = page.locator(".bundle-import-preview");
    await previewCard.waitFor();
    return previewCard;
  };

  const selectUpgradeWithReplace = async (previewCard) => {
    await previewCard.getByLabel("作为教材导入正文和链接").check();
    await previewCard.getByLabel("覆盖升级（保留已有章节进度与个人标签）").check();
    await previewCard.getByLabel("用包内正文和参考资料替换上述本地教材，保留我的笔记").check();
  };

  const openRequestLineNode = async () => {
    await button(page, "01　先找方法和目标").click();
    await page.getByRole("heading", { name: "先找方法和目标", exact: true }).waitFor();
    await button(page, "知识：请求行").click();
    const quickCard = page.getByRole("dialog", { name: "知识点速览：请求行" });
    await quickCard.waitFor();
    await button(quickCard, "打开完整微课").click();
    await page.getByRole("region", { name: "知识点学习：请求行" }).waitFor();
  };

  const openHttpChapter2 = async () => {
    const ch2Btn = button(page, "02　用状态码决定下一步");
    await ch2Btn.waitFor();
    await ch2Btn.click();
    await page.getByRole("heading", { name: "用状态码决定下一步", exact: true }).waitFor();
  };

  try {
    await page.setViewportSize({ width: 1440, height: 900 });

    // 1. Build v1.0.0, v1.0.1 (course version unchanged), and v1.0.2 (course version bumped) via scripts/zone_pack.py.
    const srcDir = join(bundleWorkDir, "http-workshop");
    const zipV100 = join(bundleWorkDir, "http-v1.0.0.devlearn-zone.zip");
    const zipV101 = join(bundleWorkDir, "http-v1.0.1.devlearn-zone.zip");
    const zipV102 = join(bundleWorkDir, "http-v1.0.2.devlearn-zone.zip");
    await runZonePack("init", srcDir);
    await runZonePack("build", srcDir, zipV100);

    const bundleJsonPath = join(srcDir, "bundle.json");
    const courseManifestPath = join(srcDir, "courses", "read-http-request", "manifest.json");
    const chapter2Path = join(srcDir, "courses", "read-http-request", "lessons", "read-status.md");
    const nodeMaterialPath = join(srcDir, "zone", "nodes", "request-line.md");

    // v1.0.1: bump zone version to 1.0.1, keep course version at 1.0.0, revise chapter 2 + node material.
    const bundleV101 = JSON.parse(await readFile(bundleJsonPath, "utf8"));
    bundleV101.version = "1.0.1";
    await writeFile(bundleJsonPath, JSON.stringify(bundleV101, null, 2) + "\n", "utf8");
    const originalCh2 = await readFile(chapter2Path, "utf8");
    await writeFile(
      chapter2Path,
      originalCh2 + "\n若预期路径是 /guides，先对照请求中的 /guide（同版本正文修订-P37-0）。\n",
      "utf8",
    );
    const originalNodeMaterial = await readFile(nodeMaterialPath, "utf8");
    await writeFile(
      nodeMaterialPath,
      originalNodeMaterial + "\n微课补充要点：先看方法再看请求目标与 Host（微课修订版-101）。\n",
      "utf8",
    );
    await runZonePack("build", srcDir, zipV101);

    // v1.0.2: bump both zone version and course version to 1.0.2, revise chapter 2 + node material again.
    const bundleV102 = JSON.parse(await readFile(bundleJsonPath, "utf8"));
    bundleV102.version = "1.0.2";
    await writeFile(bundleJsonPath, JSON.stringify(bundleV102, null, 2) + "\n", "utf8");
    const courseV102 = JSON.parse(await readFile(courseManifestPath, "utf8"));
    courseV102.version = "1.0.2";
    await writeFile(courseManifestPath, JSON.stringify(courseV102, null, 2) + "\n", "utf8");
    await writeFile(
      chapter2Path,
      originalCh2 + "\n若预期路径是 /guides，先对照请求中的 /guide（升版本正文修订-P37-0）。\n",
      "utf8",
    );
    await writeFile(
      nodeMaterialPath,
      originalNodeMaterial + "\n微课补充要点：先看方法再看请求目标与 Host（微课修订版-102）。\n",
      "utf8",
    );
    await runZonePack("build", srcDir, zipV102);

    // 2. Import v1.0.0 with materials.
    const previewV100 = await uploadBundlePreview(zipV100);
    await previewV100.getByLabel("作为教材导入正文和链接").check();
    await button(previewV100, "确认导入专区").click();
    await page.locator(".bundle-import-success").filter({ hasText: /专区已导入/ }).waitFor();

    // Open zone graph -> content -> start HTTP course in the same browser window.
    await button(page, "立即进入图谱").click();
    await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
    await button(page, "课程与内容").click();
    const httpCourseRow = (await openContentTask(page, "我的课程"))
      .locator(".course-row")
      .filter({ hasText: "如何读懂一次 HTTP 请求" });
    await learningAction(httpCourseRow).click();

    // Complete chapter 1 and verify chapter 2 original body.
    await page.getByRole("heading", { name: "先找方法和目标", exact: true }).waitFor();
    await button(page, "标记完成").click();
    await page.locator(".lesson-completed:visible").waitFor();
    await openHttpChapter2();
    await page.locator(".lesson-guide").getByText(/先抄下原请求的主机和目标/).waitFor();
    assert.equal(await page.locator(".lesson-guide").getByText(/同版本正文修订-P37-0/).count(), 0);

    // Open node "请求行", verify original material, write and save a personal note.
    await openRequestLineNode();
    const nodeRegion = page.getByRole("region", { name: "知识点学习：请求行" });
    await nodeRegion.getByText(/请求行的三个位置/).waitFor();
    assert.equal(await nodeRegion.getByText(/微课修订版-101/).count(), 0);
    await nodeRegion.getByRole("tab", { name: /我的笔记/ }).click();
    await button(nodeRegion, "编辑笔记").click();
    await nodeRegion.getByLabel("笔记正文").fill("我的私人笔记：P37-0 必须保留");
    await button(nodeRegion, "保存笔记").click();
    await nodeRegion.getByText("笔记已保存。", { exact: true }).waitFor();
    await nodeRegion.getByRole("tab", { name: "教材", exact: true }).click();
    await nodeRegion.getByText(/请求行的三个位置/).waitFor();

    // Return to course chapter 2.
    await button(page, "学习").click();
    await openHttpChapter2();

    // 3. R2: Preview upgrade v1.0.1 and CANCEL -> old body, old material, progress & note remain unchanged.
    await button(page, "课程与内容").click();
    const cancelPreview = await uploadBundlePreview(zipV101);
    await selectUpgradeWithReplace(cancelPreview);
    await button(cancelPreview, "取消").click();
    await cancelPreview.waitFor({ state: "hidden" });

    await button(page, "返回学习位置").click();
    await page.getByRole("heading", { name: "用状态码决定下一步", exact: true }).waitFor();
    await page.locator(".lesson-guide").getByText(/先抄下原请求的主机和目标/).waitFor();
    assert.equal(await page.locator(".lesson-guide").getByText(/同版本正文修订-P37-0/).count(), 0);
    assert.equal(await button(page, "01　先找方法和目标").getAttribute("aria-description"), "已完成");

    await openRequestLineNode();
    await nodeRegion.getByText(/请求行的三个位置/).waitFor();
    assert.equal(await nodeRegion.getByText(/微课修订版-101/).count(), 0);
    await nodeRegion.getByRole("tab", { name: /我的笔记/ }).click();
    await nodeRegion.getByText("我的私人笔记：P37-0 必须保留").waitFor();

    // 4. R2: Preview upgrade v1.0.1 and simulate confirm failure -> no cache corruption or stale overwrite.
    await button(page, "学习").click();
    await openHttpChapter2();
    await button(page, "课程与内容").click();
    const failPreview = await uploadBundlePreview(zipV101);
    await selectUpgradeWithReplace(failPreview);
    await page.route("**/api/zones/bundles/confirm", async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "模拟升级写入失败" }),
      });
    }, { times: 1 });
    await button(failPreview, "确认导入专区").click();
    await page.locator(".bundle-import-error").filter({ hasText: /模拟升级写入失败/ }).waitFor();
    await button(failPreview, "取消").click();
    await failPreview.waitFor({ state: "hidden" });

    await button(page, "返回学习位置").click();
    await page.getByRole("heading", { name: "用状态码决定下一步", exact: true }).waitFor();
    assert.equal(await page.locator(".lesson-guide").getByText(/同版本正文修订-P37-0/).count(), 0);

    // 5. R1 (course version unchanged 1.0.0 -> 1.0.0, bundle v1.0.1): upgrade & replace material WITHOUT page reload.
    await button(page, "课程与内容").click();
    const upgradeV101Preview = await uploadBundlePreview(zipV101);
    await selectUpgradeWithReplace(upgradeV101Preview);
    await button(upgradeV101Preview, "确认导入专区").click();
    await page.locator(".bundle-import-success").filter({ hasText: /专区已升级/ }).waitFor();

    await button(page, "返回学习位置").click();
    await page.getByRole("heading", { name: "用状态码决定下一步", exact: true }).waitFor();
    await page.locator(".lesson-guide").getByText(/同版本正文修订-P37-0/).waitFor();
    assert.equal(await button(page, "01　先找方法和目标").getAttribute("aria-description"), "已完成");

    await openRequestLineNode();
    await nodeRegion.getByText(/微课修订版-101/).waitFor();
    await nodeRegion.getByRole("tab", { name: /我的笔记/ }).click();
    await nodeRegion.getByText("我的私人笔记：P37-0 必须保留").waitFor();
    await nodeRegion.getByRole("tab", { name: "教材", exact: true }).click();

    // 6. R1 + R2 (course version bumped 1.0.0 -> 1.0.2, bundle v1.0.2) + late /api/projects/... response race.
    // Switch briefly to built-in zone, then intercept the first /api/projects/read-http-request fetch so it holds v1.0.1.
    const zoneSelect = page.getByLabel("切换学习专区");
    await zoneSelect.selectOption("agent-development");
    await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();

    let staleCapturedResolve;
    const staleCaptured = new Promise((resolveDone) => { staleCapturedResolve = resolveDone; });
    let releaseStaleResolve;
    const releaseStale = new Promise((resolveDone) => { releaseStaleResolve = resolveDone; });
    let staleDeliveredResolve;
    const staleDelivered = new Promise((resolveDone) => { staleDeliveredResolve = resolveDone; });
    let interceptedOnce = false;

    const projectRouteHandler = async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() !== "GET" || url.pathname !== "/api/projects/read-http-request") {
        await route.continue();
        return;
      }
      if (!interceptedOnce) {
        interceptedOnce = true;
        const response = await route.fetch();
        const body = await response.text();
        assert.ok(body.includes("同版本正文修订-P37-0"), "Captured stale response must contain pre-upgrade v1.0.1 text");
        staleCapturedResolve();
        await releaseStale;
        await route.fulfill({ response, body });
        staleDeliveredResolve();
        return;
      }
      await route.continue();
    };
    await page.route("**/api/projects/read-http-request*", projectRouteHandler);

    try {
      // Switching back to http-workshop triggers GET /api/projects/read-http-request (held with old v1.0.1 payload).
      await zoneSelect.selectOption("http-workshop");
      await staleCaptured;

      // Upgrade to v1.0.2 while the old v1.0.1 request is still in flight.
      await button(page, "课程与内容").click();
      const upgradeV102Preview = await uploadBundlePreview(zipV102);
      await selectUpgradeWithReplace(upgradeV102Preview);
      await button(upgradeV102Preview, "确认导入专区").click();
      await page.locator(".bundle-import-success").filter({ hasText: /专区已升级/ }).waitFor();

      await button(page, "返回学习位置").click();
      await openHttpChapter2();
      await page.locator(".lesson-guide").getByText(/升版本正文修订-P37-0/).waitFor();
      assert.equal(await page.locator(".lesson-guide").getByText(/同版本正文修订-P37-0/).count(), 0);
      assert.equal(await button(page, "01　先找方法和目标").getAttribute("aria-description"), "已完成");

      // Release the delayed old v1.0.1 response and verify it does NOT overwrite the upgraded v1.0.2 body.
      releaseStaleResolve();
      await staleDelivered;
      await sleep(300);
      await page.locator(".lesson-guide").getByText(/升版本正文修订-P37-0/).waitFor();
      assert.equal(await page.locator(".lesson-guide").getByText(/同版本正文修订-P37-0/).count(), 0);
      assert.equal(await button(page, "01　先找方法和目标").getAttribute("aria-description"), "已完成");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(p37Dir, "upgraded-course-1440.png") });

      // Open node "请求行" WITHOUT page reload -> verify v1.0.2 material + preserved personal note.
      await openRequestLineNode();
      await nodeRegion.getByText(/微课修订版-102/).waitFor();
      assert.equal(await nodeRegion.getByText(/微课修订版-101/).count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(p37Dir, "upgraded-node-material-1440.png") });

      await nodeRegion.getByRole("tab", { name: /我的笔记/ }).click();
      await nodeRegion.getByText("我的私人笔记：P37-0 必须保留").waitFor();
      await page.screenshot({ path: join(p37Dir, "upgraded-node-notes-1440.png") });

      // Verify built-in Mini Agent course was not broken by targeted cache invalidation.
      await zoneSelect.selectOption("agent-development");
      await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
    } finally {
      releaseStaleResolve();
      await page.unroute("**/api/projects/read-http-request*", projectRouteHandler);
    }

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("P37-0 bundle upgrade instant course & node material sync (R1 + R2) passed", service.base);
  } finally {
    await page.context().close();
    await rm(bundleWorkDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function inspectZoneZip(zipPath) {
  const script = [
    "import json, sys, zipfile",
    "zf = zipfile.ZipFile(sys.argv[1])",
    "names = sorted(zf.namelist())",
    "texts = {n: zf.read(n).decode('utf-8', 'replace') for n in names}",
    "print(json.dumps({'names': names, 'texts': texts}, ensure_ascii=False))",
  ].join("\n");
  const child = spawn(resolve("backend/.venv/Scripts/python.exe"), ["-c", script, zipPath], {
    env: { ...process.env, PYTHONUTF8: "1" },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, `ZIP inspection failed (${code}): ${stderr}`);
  return JSON.parse(stdout);
}

async function verifyP37_A(service) {
  const p37aDir = resolve("test-results", "p37-a");
  await mkdir(p37aDir, { recursive: true });
  const workDir = await mkdtemp(join(tmpdir(), "devlearn-p37-a-"));

  const httpSampleMd = [
    "# 如何读懂一次 HTTP 请求",
    "",
    "受众是第一次看到浏览器网络记录的学习者。",
    "",
    "## 先找方法和目标",
    "",
    "```http",
    "GET /guide?lang=zh HTTP/1.1",
    "# 围栏注释不应拆章",
    "## 围栏里的二级标题也不应拆章",
    "Host: learning.example",
    "Accept: text/html",
    "```",
    "",
    "### 三级标题留在正文内",
    "",
    "先圈出第一行开头的 `GET`。中间的 `/guide?lang=zh` 是请求目标，再找到 `Host` 为 `learning.example`。",
    "",
    "## 用状态码决定下一步",
    "",
    "~~~text",
    "## 波浪线围栏里的标题也不应拆章",
    "HTTP/1.1 404 Not Found",
    "~~~",
    "",
    "状态行 `HTTP/1.1 404 Not Found` 中的 `404` 表示服务端未找到目标资源的当前表示。",
  ].join("\n");



  const page = await pair(service, true);
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const draftCreateRequests = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/api/author/drafts")) {
      draftCreateRequests.push(req.postDataJSON());
    }
  });

  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

  try {
    await page.setViewportSize({ width: 1440, height: 900 });

    // 0. Create a custom zone "HTTP 请求入门" so we can verify target zone display, publish, node notes & ZIP export.
    const zonesPanel = await openContentTask(page, "学习专区");
    await button(zonesPanel, "新建学习专区").click();
    const createZoneDialog = page.getByRole("dialog", { name: "新建学习专区" });
    await createZoneDialog.waitFor();
    await createZoneDialog.getByLabel("专区名称").fill("HTTP 请求入门");
    await createZoneDialog.getByLabel("专区简介（可选）").fill("用虚构报文辨认请求行与状态码");
    await button(createZoneDialog, "创建并进入图谱").click();
    await page.getByRole("heading", { name: "知识关系图谱", exact: true }).waitFor();
    const zoneMatch = page.url().match(/#\/zone\/([^/?#]+)\/graph/);
    assert.ok(zoneMatch, `Expected zone graph hash route, got ${page.url()}`);
    const customZoneId = decodeURIComponent(zoneMatch[1]);

    // Add shareable node material & private note on root node "HTTP 请求入门" to test M3 ZIP privacy later.
    await page.goto(`${service.base}/#/zone/${encodeURIComponent(customZoneId)}/node/${encodeURIComponent(customZoneId)}/root`);
    const rootNodeRegion = page.getByRole("region", { name: /知识点学习：HTTP 请求入门/ });
    await rootNodeRegion.waitFor();
    await button(rootNodeRegion, "编辑教材").click();
    await rootNodeRegion.getByLabel("知识点正文").fill("可分享微课教材：先读请求行，再看状态码。");
    await button(rootNodeRegion, "保存教材").click();
    await rootNodeRegion.getByText("教材已保存。", { exact: true }).waitFor();
    await rootNodeRegion.getByRole("tab", { name: /我的笔记/ }).click();
    await button(rootNodeRegion, "编辑笔记").click();
    await rootNodeRegion.getByLabel("笔记正文").fill("PRIVATE_NOTE_P37A_SECRET 仅自己可见的私人备忘。");
    await button(rootNodeRegion, "保存笔记").click();
    await rootNodeRegion.getByText("笔记已保存。", { exact: true }).waitFor();

    // Return to 课程与内容 -> 编课草稿 tab (empty state shows Markdown entry too).
    await button(page, "课程与内容").click();
    await openContentTask(page, "编课草稿");
    assert.equal(await fits(), true);

    // 1. M1 & M2: Open dialog, verify target zone pill, empty input blocked, Esc closes cleanly with 0 POSTs.
    await creatorAction(page, "从 Markdown 创建");
    const dialog = page.getByRole("dialog", { name: "从 Markdown 创建阅读课" });
    await dialog.waitFor();
    await dialog.locator(".md-import-zone-pill").getByText("目标专区：HTTP 请求入门", { exact: true }).waitFor();
    await button(dialog, "预览拆章").click();
    await dialog.getByRole("alert").getByText(/请先粘贴 Markdown 原文/).waitFor();
    await page.screenshot({ path: join(p37aDir, "p37a-input-1440.png") });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await creatorMenu(page).and(page.locator(":focus")).waitFor();
    assert.equal(draftCreateRequests.length, 0, "Empty check and Escape cancel must send zero POST /api/author/drafts");

    // 2. M2: 13 chapters, >16,000 chars, >80 title blocked; merge fixes 13 -> 12; cancel leaves 0 drafts.
    await creatorAction(page, "从 Markdown 创建");
    await dialog.waitFor();
    const thirteenMd = [
      "# " + "超长课程标题".repeat(16),
      ...Array.from({ length: 13 }, (_, i) => `## 第 ${i + 1} 章\n\n${i === 0 ? "正".repeat(16005) : `第 ${i + 1} 章正文。`}`),
    ].join("\n\n");
    await dialog.getByLabel("Markdown 原文").fill(thirteenMd);
    await button(dialog, "预览拆章").click();
    await dialog.locator(".md-import-issues.is-error").getByText(/超过最多 12 章/).waitFor();
    await dialog.locator(".md-import-issues.is-error").getByText(/课程名称超过 80 字符/).waitFor();
    await dialog.locator(".md-import-issues.is-error").getByText(/第 1 章正文超过 16,000 字符/).waitFor();
    assert.equal(await dialog.getByRole("button", { name: /创建草稿/ }).isDisabled(), true);
    await page.screenshot({ path: join(p37aDir, "p37a-blocked-13ch-1440.png") });

    // Merge chapter 13 into chapter 12, shorten title and chapter 1 body -> create button becomes enabled.
    await dialog.locator(".md-import-chapter").nth(12).getByRole("button", { name: "合并到上一章" }).click();
    assert.equal(await dialog.locator(".md-import-chapter").count(), 12);
    await dialog.getByLabel("课程名称").fill("修正后的十二章课");
    await dialog.locator(".md-import-chapter").first().getByRole("button", { name: "展开编辑" }).click();
    await dialog.getByLabel("第 1 章正文").fill("精简后的第一章正文。");
    assert.equal(await dialog.getByRole("button", { name: /创建草稿/ }).isDisabled(), false);
    // Cancel after fixing -> still zero POSTs and zero drafts.
    await button(dialog, "取消").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(draftCreateRequests.length, 0);

    // 3. M1: No-H2 plain text defaults to 1 chapter, allows filling title, and file import (.md) loads HTTP sample.
    await creatorAction(page, "从 Markdown 创建");
    await dialog.waitFor();
    await dialog.getByLabel("Markdown 原文").fill("一段没有二级标题的快速学习笔记。");
    await button(dialog, "预览拆章").click();
    assert.equal(await dialog.locator(".md-import-chapter").count(), 1);
    assert.equal(await dialog.getByRole("button", { name: /创建草稿/ }).isDisabled(), true);
    await dialog.getByLabel("第 1 章标题").fill("手动补填单章标题");
    assert.equal(await dialog.getByRole("button", { name: /创建草稿/ }).isDisabled(), false);

    // Return to input and load local .md file with P36 HTTP sample.
    await button(dialog, "返回修改原文").click();
    const sampleMdPath = join(workDir, "http-sample.md");
    await writeFile(sampleMdPath, httpSampleMd, "utf8");
    await dialog.locator('input[type="file"]').setInputFiles(sampleMdPath);
    await dialog.locator(".md-import-file-hint").getByText(/已载入：http-sample\.md/).waitFor();
    await button(dialog, "预览拆章").click();

    // Verify 2 chapters, fenced # / ## not split, preamble options preserve manual chapter edits & confirm only when preamble content modified.
    assert.equal(await dialog.locator(".md-import-chapter").count(), 2);
    assert.equal(await dialog.getByLabel("课程名称").inputValue(), "如何读懂一次 HTTP 请求");
    assert.equal(await dialog.getByLabel("第 1 章标题").inputValue(), "先找方法和目标");
    assert.equal(await dialog.getByLabel("第 2 章标题").inputValue(), "用状态码决定下一步");

    // P37-R2: Edit Ch2 title & body (expanded), switch merge_first -> as_chapter -> Ch2 moves to Ch3 with edits & expanded state intact!
    await dialog.getByLabel("第 2 章标题").fill("手改的新章名");
    await dialog.locator(".md-import-chapter").nth(1).getByRole("button", { name: "展开编辑" }).click();
    await dialog.getByLabel("第 2 章正文").fill("这是作者改过的第二章。");
    await dialog.getByRole("radio", { name: /作为独立「导语」章/ }).check();
    assert.equal(await dialog.locator(".md-import-chapter").count(), 3);
    assert.equal(await dialog.getByLabel("第 1 章标题").inputValue(), "导语");
    assert.equal(await dialog.getByLabel("第 3 章标题").inputValue(), "手改的新章名");
    assert.equal(await dialog.getByLabel("第 3 章正文").inputValue(), "这是作者改过的第二章。");

    // Edit 「导语」章 -> switching to as_objective shows inline confirm; cancel preserves edits; confirm switches while keeping Ch3 edits!
    await dialog.locator(".md-import-chapter").first().getByRole("button", { name: "展开编辑" }).click();
    await dialog.getByLabel("第 1 章正文", { exact: true }).fill("作者改过的导语章正文。");
    await dialog.getByRole("radio", { name: /填入课程目标/ }).click();
    const preambleConfirm = dialog.getByRole("group", { name: "确认切换导语处理方式" });
    await preambleConfirm.waitFor();
    await button(preambleConfirm, "取消").click();
    await preambleConfirm.waitFor({ state: "hidden" });
    assert.equal(await dialog.locator(".md-import-chapter").count(), 3);
    assert.equal(await dialog.getByLabel("第 1 章正文", { exact: true }).inputValue(), "作者改过的导语章正文。");

    await dialog.getByRole("radio", { name: /填入课程目标/ }).click();
    await preambleConfirm.waitFor();
    // P37-R2 recheck: editing course title while confirm banner is open MUST NOT revert when confirming!
    await dialog.getByLabel("课程名称").fill("确认前新改课名");
    await button(preambleConfirm, "确认切换").click();
    await preambleConfirm.waitFor({ state: "hidden" });
    assert.equal(await dialog.getByLabel("课程名称").inputValue(), "确认前新改课名");
    assert.equal(await dialog.locator(".md-import-chapter").count(), 2);
    assert.equal(
      await dialog.getByRole("textbox", { name: /课程目标/ }).inputValue(),
      "受众是第一次看到浏览器网络记录的学习者。",
    );
    assert.equal(await dialog.getByLabel("第 2 章标题").inputValue(), "手改的新章名");
    assert.equal(await dialog.getByLabel("第 2 章正文").inputValue(), "这是作者改过的第二章。");

    // P37-R2 recheck: in as_chapter, delete original Ch1, round-trip merge_first <-> as_chapter twice -> preamble appears ONLY once!
    await dialog.getByRole("radio", { name: /作为独立「导语」章/ }).check();
    await dialog.locator(".md-import-chapter").nth(1).getByRole("button", { name: "删除第 2 章" }).click();
    assert.equal(await dialog.locator(".md-import-chapter").count(), 2);
    for (let round = 0; round < 2; round += 1) {
      await dialog.getByRole("radio", { name: /并入第 1 章开头/ }).check();
      assert.equal(await dialog.locator(".md-import-chapter").count(), 1);
      await dialog.getByRole("radio", { name: /作为独立「导语」章/ }).check();
      assert.equal(await dialog.locator(".md-import-chapter").count(), 2);
    }
    assert.equal(await dialog.getByLabel("第 2 章标题").inputValue(), "手改的新章名");
    assert.equal(await dialog.getByLabel("第 2 章正文").inputValue(), "这是作者改过的第二章。");

    // Re-preview clean HTTP sample from input for subsequent M3 assertions.
    await button(dialog, "返回修改原文").click();
    await button(dialog, "预览拆章").click();
    await dialog.getByRole("radio", { name: /填入课程目标/ }).check();

    // Capture preview screenshots at 1440px and 1280px.
    assert.equal(await fits(), true);
    await page.screenshot({ path: join(p37aDir, "p37a-preview-1440.png") });
    await page.setViewportSize({ width: 1280, height: 800 });
    assert.equal(await fits(), true);
    await page.screenshot({ path: join(p37aDir, "p37a-preview-1280.png") });
    await page.setViewportSize({ width: 1440, height: 900 });

    // 4. M2: Simulate invalid/missing target zone (404) -> preserves preview & input, leaves 0 drafts.
    await page.route("**/api/author/drafts", async (route) => {
      if (route.request().method() === "POST") {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ detail: "知识包不存在或已被移除" }),
        });
        return;
      }
      await route.continue();
    }, { times: 1 });
    await dialog.getByRole("button", { name: "创建草稿（2 章）" }).click();
    await dialog.locator(".md-import-alert").getByText(/知识包不存在或已被移除/).waitFor();
    assert.equal(await dialog.getByLabel("课程名称").inputValue(), "如何读懂一次 HTTP 请求");
    assert.equal(await dialog.locator(".md-import-chapter").count(), 2);

    // 5. M2: Double-click protection during delayed POST -> only ONE real POST leaves the page.
    let releaseCreate;
    const delayedCreate = new Promise((resolveDone) => { releaseCreate = resolveDone; });
    let realPostCount = 0;
    const slowHandler = async (route) => {
      if (route.request().method() === "POST") {
        realPostCount += 1;
        await delayedCreate;
        await route.continue();
        return;
      }
      await route.continue();
    };
    await page.route("**/api/author/drafts", slowHandler);
    try {
      const createBtn = dialog.getByRole("button", { name: /创建草稿/ });
      await createBtn.click();
      // Attempt second rapid click while request is in flight.
      await createBtn.click({ force: true }).catch(() => {});
      releaseCreate();
      await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
    } finally {
      releaseCreate?.();
      await page.unroute("**/api/author/drafts", slowHandler);
    }
    assert.equal(realPostCount, 1, "Double clicking 创建草稿 must only submit once");

    // 6. M3: Verify Author editor content, trial, reopen, dual-tab revision conflict, publish, complete ch1, edit ch2 & republish.
    await page.getByRole("heading", { name: "第 1 章 · 先找方法和目标" }).waitFor();
    const ch1Body = await page.getByLabel("本章正文").inputValue();
    assert.match(ch1Body, /## 围栏里的二级标题也不应拆章/);
    assert.match(ch1Body, /### 三级标题留在正文内/);
    await page.screenshot({ path: join(p37aDir, "p37a-author-1440.png") });

    // Trial chapter 1
    await button(page, "试学本章").click();
    await page.locator(".author-prose").getByText(/先圈出第一行开头的/).waitFor();
    await button(page, "返回编辑").click();

    // Return to 课程与内容 -> verify only 1 draft exists and original blank 新建阅读课 still works, then reopen HTTP draft.
    await button(page, "返回课程与内容").click();
    const draftsPanel = await openContentTask(page, "编课草稿");
    assert.equal(await draftsPanel.locator(".course-row").filter({ hasText: "如何读懂一次 HTTP 请求" }).count(), 1);

    // M1: verify original blank 新建阅读课 still creates 1 blank chapter cleanly (then delete it).
    await creatorAction(page, "新建阅读课");
    await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
    assert.equal(await page.getByLabel("章节名称").inputValue(), "");
    assert.equal(await page.getByLabel("本章正文").inputValue(), "");
    await button(page, "返回课程与内容").click();
    const blankRow = (await openContentTask(page, "编课草稿")).locator(".course-row").filter({ hasText: "未命名阅读课" });
    await moreActions(blankRow).click();
    await button(blankRow, "删除草稿").click();
    await button(blankRow, "确认删除草稿").click();
    await page.getByText("草稿已删除。", { exact: true }).waitFor();

    // Reopen HTTP draft
    const httpDraftRow = (await openContentTask(page, "编课草稿"))
      .locator(".course-row")
      .filter({ hasText: "如何读懂一次 HTTP 请求" });
    await button(httpDraftRow, "继续编课").click();
    await page.getByRole("heading", { name: "第 1 章 · 先找方法和目标" }).waitFor();

    // Dual-tab revision conflict protection
    const otherTab = await page.context().newPage();
    try {
      await otherTab.goto(page.url());
      await otherTab.getByRole("heading", { name: "第 1 章 · 先找方法和目标" }).waitFor();
      await button(otherTab, "02　用状态码决定下一步").click();
      const otherBody = otherTab.getByLabel("本章正文");
      await otherBody.fill((await otherBody.inputValue()) + "\n\n另一标签补充句。");
      await button(otherTab, "保存草稿").click();
      await waitDraftSaved(otherTab);
    } finally {
      await otherTab.close();
    }

    await button(page, "02　用状态码决定下一步").click();
    const tab1Body = page.getByLabel("本章正文");
    const ch2Original = await tab1Body.inputValue();
    await tab1Body.fill(ch2Original + "\n\n当前标签保留的修订句。");
    await button(page, "保存草稿").click();
    await page.getByRole("alert").getByText(/草稿已在别处更新/).waitFor();
    await button(page, "查看最新修订").click();
    await button(page, "保留我的编辑以重新保存").click();
    await button(page, "保存草稿").click();
    await waitDraftSaved(page);

    // Publish v1.0.0 -> study -> complete chapter 1
    await button(page, "发布到本机").click();
    await button(page, "确认发布").click();
    await page.getByText("课程已发布到本机。", { exact: true }).waitFor();
    await button(page, "开始学习").click();
    await page.getByRole("heading", { name: "先找方法和目标", exact: true }).waitFor();
    await button(page, "标记完成").click();
    await page.locator(".lesson-completed:visible").waitFor();

    // In-place edit chapter 2 and republish (v1.0.1)
    await button(page, "课程与内容").click();
    const publishedDraftRow = (await openContentTask(page, "编课草稿"))
      .locator(".course-row")
      .filter({ hasText: "如何读懂一次 HTTP 请求" });
    await button(publishedDraftRow, "继续编课").click();
    await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
    await button(page, "02　用状态码决定下一步").click();
    await page.getByLabel("本章正文").fill(
      ch2Original + "\n\n若预期路径是 /guides，先对照请求中的 /guide（P37-A 原地再发布修订）。",
    );
    await button(page, "保存草稿").click();
    await waitDraftSaved(page);
    await button(page, "更新已发布课程").click();
    await page.getByText(/版本 1\.0\.1/).waitFor();
    await button(page, "确认更新发布").click();
    await page.getByText("已发布课程已更新。", { exact: true }).waitFor();
    await button(page, "开始学习").click();

    // Verify chapter 1 completion preserved & chapter 2 shows updated body
    await page.getByRole("heading", { name: "先找方法和目标", exact: true }).waitFor();
    await page.locator(".lesson-completed:visible").waitFor();
    await button(page, "02　用状态码决定下一步").click();
    await page.locator(".lesson-guide").getByText(/P37-A 原地再发布修订/).waitFor();

    // Verify private note still preserved on node
    await page.goto(`${service.base}/#/zone/${encodeURIComponent(customZoneId)}/node/${encodeURIComponent(customZoneId)}/root`);
    await rootNodeRegion.waitFor();
    await rootNodeRegion.getByRole("tab", { name: /我的笔记/ }).click();
    await rootNodeRegion.getByText(/PRIVATE_NOTE_P37A_SECRET/).waitFor();

    // Export zone bundle WITHOUT materials and WITH materials, inspect both ZIPs for privacy
    await button(page, "课程与内容").click();
    const zonesTab = await openContentTask(page, "学习专区");
    const httpZoneRow = zonesTab.locator(".course-row").filter({ hasText: "HTTP 请求入门" });
    await moreActions(httpZoneRow).click();
    await button(httpZoneRow, "导出专区包").click();
    const exportDialog = page.getByRole("dialog", { name: "导出专区包" });
    await exportDialog.waitFor();
    await exportDialog.getByText("如何读懂一次 HTTP 请求").waitFor();

    const dlNoMatPromise = page.waitForEvent("download");
    await button(exportDialog, "下载专区包（.zip）").click();
    const dlNoMat = await dlNoMatPromise;
    const zipNoMatPath = join(workDir, "http-no-materials.zip");
    await dlNoMat.saveAs(zipNoMatPath);

    await exportDialog.getByLabel(/包含微课教材与教材链接/).check();
    const dlWithMatPromise = page.waitForEvent("download");
    await button(exportDialog, "下载专区包（.zip）").click();
    const dlWithMat = await dlWithMatPromise;
    const zipWithMatPath = join(workDir, "http-with-materials.zip");
    await dlWithMat.saveAs(zipWithMatPath);
    await button(exportDialog, "关闭").click();

    const noMatZip = await inspectZoneZip(zipNoMatPath);
    const withMatZip = await inspectZoneZip(zipWithMatPath);
    const noMatAllText = Object.values(noMatZip.texts).join("\n");
    const withMatAllText = Object.values(withMatZip.texts).join("\n");
    assert.ok(noMatAllText.includes("P37-A 原地再发布修订"), "Exported course must include updated ch2 body");
    assert.equal(noMatZip.names.some((name) => name.startsWith("zone/nodes/")), false, "No-material ZIP must omit zone/nodes/*");
    assert.equal(noMatAllText.includes("PRIVATE_NOTE_P37A_SECRET"), false, "No-material ZIP must contain zero private notes");
    assert.ok(withMatZip.names.some((name) => name.startsWith("zone/nodes/")), "With-material ZIP must include node material");
    assert.ok(withMatAllText.includes("可分享微课教材"), "With-material ZIP must include shareable material");
    assert.equal(withMatAllText.includes("PRIVATE_NOTE_P37A_SECRET"), false, "With-material ZIP must contain zero private notes");

    // 7. Native 125% zoom check on Markdown import dialog
    await verifyNativeZoom(page, service);

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("P37-A Markdown split import, validation, double-click guard, conflict, republish & ZIP privacy (M1-M3) passed", service.base);
  } finally {
    await page.context().close();
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function verifyP37_B(service) {
  const p37bDir = resolve("test-results", "p37-b");
  await mkdir(p37bDir, { recursive: true });

  const stubKey = "sk-p37b-e2e-7788";
  const privateNoteSecret = "PRIVATE_NOTE_NEVER_SENT_P37B";
  const quoteStatus = "状态码 404 表示目标资源不存在，500 表示服务端异常。";
  const quoteHeader = "HTTP 请求头负责传递 Host 与 Accept 等元信息。";
  const quoteRel = "HTTP 协议通过状态码反馈响应，并与请求头共同组成报文。";
  const pastedMaterial = `${quoteRel}\n${quoteStatus}`;

  const seenPayloads = [];
  let lateMode = false;
  let lateReceivedResolve;
  let lateReceived = new Promise((r) => { lateReceivedResolve = r; });
  let lateFinishResolve;
  let lateFinish = new Promise((r) => { lateFinishResolve = r; });

  const stub = await startOpenAIStubServer(stubKey, (userText, body) => {
    seenPayloads.push(JSON.stringify(body));
    if (lateMode) {
      lateReceivedResolve?.();
      return {
        beforeFinish: { promise: lateFinish },
        replyText: JSON.stringify({
          kind: "suggestion",
          feedback: "迟到的提取结果",
          nodes: [
            {
              title: "迟到候选节点",
              type: "concept",
              summary: "绝不应覆盖已更新的修订",
              quote: quoteStatus,
            },
          ],
          edges: [],
          gaps: [],
        }),
      };
    }
    return {
      replyText: JSON.stringify({
        kind: "suggestion",
        feedback: "已从草稿与材料中提炼 HTTP 状态码和请求头概念。",
        nodes: [
          {
            title: "HTTP 协议",
            type: "domain",
            summary: "与已有根节点同名，应由后端跳过",
            quote: quoteRel,
          },
          {
            title: "幽灵概念",
            type: "concept",
            summary: "伪造引文，应被后端过滤",
            quote: "材料中完全不存在的伪造引文",
          },
          {
            title: "HTTP 状态码",
            type: "concept",
            summary: "标识服务端处理结果的数字分类，如 404 与 500。",
            quote: quoteStatus,
          },
          {
            title: "HTTP 请求头",
            type: "concept",
            summary: "在请求中传递 Host 与 Accept 等元信息。",
            quote: quoteHeader,
          },
        ],
        edges: [
          {
            sourceTitle: "HTTP 协议",
            targetTitle: "HTTP 状态码",
            kind: "contains",
            reason: "HTTP 协议通过状态码表达响应结果。",
            quote: quoteRel,
          },
          {
            sourceTitle: "HTTP 状态码",
            targetTitle: "HTTP 请求头",
            kind: "related_to",
            reason: "状态码与请求头共同构成完整 HTTP 报文。",
            quote: quoteRel,
          },
        ],
        gaps: ["材料尚未展开缓存控制头"],
      }),
    };
  });

  const page = await pair(service, true);
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  try {
    await page.setViewportSize({ width: 1440, height: 900 });

    // Seed an editable custom zone, a private note on its root node, and a draft in that zone.
    const seeded = await page.evaluate(async ({ secret, headerQuote }) => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const post = async (path, body, method = "POST") => {
        const resp = await fetch("/api" + path, {
          method,
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify(body),
        });
        if (!resp.ok) throw new Error(`${method} ${path} failed: ${resp.status} ${await resp.text()}`);
        return resp.json();
      };
      const zone = await post("/zones", { title: "HTTP 协议", summary: "理解 HTTP 请求与响应骨架" });
      const nodeStudy = await (await fetch(`/api/knowledge/nodes/${zone.packId}/root`)).json();
      await post(`/knowledge/nodes/${zone.packId}/root`, {
        target: "personal",
        revision: nodeStudy.personal.revision,
        markdown: `${secret}：仅自己可见的私人想法。`,
        resources: [],
      }, "PUT");
      const draft = await post("/author/drafts", {
        knowledgePack: zone.packId,
        title: "HTTP 报文草稿",
        chapters: [
          { title: "请求头基础", markdown: headerQuote },
          { title: "未勾选草稿章", markdown: "UNSELECTED_DRAFT_CH_MARKER_P37B" },
        ],
      });
      return { zoneId: zone.packId, draftId: draft.id };
    }, { secret: privateNoteSecret, headerQuote: quoteHeader });

    await page.goto(`${service.base}/#/zone/${seeded.zoneId}/graph`);
    await button(page, "专区操作").waitFor();

    // Open GraphEditor -> GraphAiAssist
    await button(page, "专区操作").click();
    await page.getByRole("menuitem", { name: "编辑图谱" }).click();
    const editor = page.locator(".graph-editor");
    await editor.waitFor();
    await button(editor, "AI 提取节点与关系").click();
    const aiPanel = editor.locator(".graph-ai-panel");
    await aiPanel.waitFor();

    // P37-R4: Verify accurate privacy & context scope notice
    await aiPanel.locator(".graph-ai-privacy").getByText(/将向模型发送所选课程\/草稿的标题、章节名、章节目标与正文、粘贴材料、聚焦方向及当前专区图谱结构.*不会向模型发送私人笔记与学习进度/).waitFor();

    // P37-R3 recheck: single pasted input > 6000 chars MUST preserve full text (no silent tail loss) & block submit!
    const longSinglePaste = "甲".repeat(6000) + "尾部哨兵";
    const pasteBox = aiPanel.getByLabel(/粘贴大纲或教程材料/);
    await pasteBox.fill(longSinglePaste);
    assert.equal((await pasteBox.inputValue()).length, 6004, "Single >6000 paste must preserve full text without silent tail truncation");
    assert.ok((await pasteBox.inputValue()).endsWith("尾部哨兵"));
    await aiPanel.getByRole("alert").getByText(/超过 6,000 字上限.*未截断/).waitFor();
    assert.equal(await button(aiPanel, "开始提取").isDisabled(), true, "Single >6000 paste must disable extract until shortened");
    await pasteBox.fill("");

    // 1. G2: Offline mode returns insufficient with zero fake nodes/edges.
    await aiPanel.getByLabel(/粘贴大纲或教程材料/).fill(pastedMaterial);
    await button(aiPanel, "开始提取").click();
    await aiPanel.locator(".graph-ai-result.is-insufficient").waitFor();
    await aiPanel.locator(".graph-ai-result.is-insufficient").getByText(/离线演示模式/).waitFor();
    assert.equal(await aiPanel.locator(".graph-ai-list").count(), 0, "Offline mode must yield zero candidate lists");
    assert.equal(await button(aiPanel, "填入图谱编辑器").count(), 0, "Offline mode must not allow adopting candidates");

    // 2. Configure local 127.0.0.1 OpenAI stub via "配置模型" inside AI panel.
    await aiPanel.locator(".graph-ai-result.is-insufficient").getByRole("button", { name: "配置模型" }).click();
    const settingsDialog = page.getByRole("dialog", { name: "导师设置" });
    await settingsDialog.waitFor();
    await settingsDialog.getByLabel("模型服务商").selectOption("custom");
    await settingsDialog.getByLabel("Base URL").fill(stub.baseUrl);
    await settingsDialog.getByLabel("模型名称").fill("stub-local-1");
    await settingsDialog.getByLabel("API Key").fill(stubKey);
    await button(settingsDialog, "保存导师设置").click();
    await settingsDialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    assert.equal((await settingsDialog.textContent())?.includes(stubKey), false);
    await page.keyboard.press("Escape");
    await settingsDialog.waitFor({ state: "hidden" });

    // 3. G1 + G3 + P37-R3: Switch to real mode, select ONLY chapter 1 of zone draft (not chapter 2) + pasted material, extract!
    await aiPanel.getByLabel("调用方式").selectOption("real");
    await aiPanel.getByLabel("选择章节 请求头基础").check();
    await button(aiPanel, "开始提取").click();
    await aiPanel.getByRole("list", { name: "候选知识点列表" }).waitFor();

    // Verify stub received zero private notes, zero API keys, zero unselected draft chapter, and zero internal node id
    assert.equal(seenPayloads.length, 1);
    assert.equal(seenPayloads[0].includes(privateNoteSecret), false, "Stub payload must never include private notes");
    assert.equal(seenPayloads[0].includes(stubKey), false, "Stub payload must never include API key");
    assert.ok(seenPayloads[0].includes("HTTP 请求头负责传递"), "Stub payload must include selected draft chapter");
    assert.equal(
      seenPayloads[0].includes("UNSELECTED_DRAFT_CH_MARKER_P37B"),
      false,
      "Unselected draft chapter must NEVER appear in stub payload",
    );

    // Verify backend filtered ghost node & recorded existing match
    assert.equal(await aiPanel.getByText("幽灵概念").count(), 0, "Invalid-quote ghost node must be filtered by backend");
    await aiPanel.getByText(/已跳过与当前图谱同名的节点：HTTP 协议/).waitFor();
    await aiPanel.getByText(/材料尚未展开缓存控制头/).waitFor();

    const overflow1440 = await page.evaluate(() => {
      const panel = document.querySelector(".graph-ai-panel");
      return {
        doc: document.documentElement.scrollWidth <= innerWidth,
        panel: panel ? panel.scrollWidth <= panel.clientWidth + 1 : false,
      };
    });
    assert.equal(overflow1440.doc, true, "1440px must have zero doc horizontal overflow");
    assert.equal(overflow1440.panel, true, "1440px GraphAiAssist panel must have zero horizontal overflow");
    await page.screenshot({ path: join(p37bDir, "p37b-preview-1440.png") });

    // 4. G1: Unchecking candidate node 2 auto-disables & unchecks dependent edge; re-checking restores it.
    const node2Checkbox = aiPanel.getByLabel("勾选候选节点 HTTP 请求头");
    const edge2Checkbox = aiPanel.getByLabel("勾选候选关系 HTTP 状态码 到 HTTP 请求头");
    assert.equal(await edge2Checkbox.isChecked(), true);
    await node2Checkbox.uncheck();
    assert.equal(await edge2Checkbox.isDisabled(), true, "Dependent edge must be disabled when node is unchecked");
    assert.equal(await edge2Checkbox.isChecked(), false, "Dependent edge must be unchecked when node is unchecked");
    await aiPanel.getByText(/已随节点「HTTP 请求头」取消勾选/).waitFor();

    await node2Checkbox.check();
    assert.equal(await edge2Checkbox.isDisabled(), false, "Dependent edge must re-enable when node is re-checked");
    assert.equal(await edge2Checkbox.isChecked(), true, "Dependent edge must auto-restore checked state");

    // Uncheck node 2 again and edit node 1 title inline -> edge 1 title updates live!
    await node2Checkbox.uncheck();
    await aiPanel.getByLabel("候选节点 1 名称").fill("状态码分类");
    await aiPanel.getByText("HTTP 协议 → 状态码分类").waitFor();
    await aiPanel.getByRole("list", { name: "候选关系列表" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(p37bDir, "p37b-candidates-1440.png") });

    // 5. G1: Fill into GraphEditor (unsaved frontend state ONLY) -> verify reload discards without DB write!
    await button(aiPanel, "填入图谱编辑器").click();
    await aiPanel.waitFor({ state: "hidden" });
    await editor.getByText("已填入 1 个节点、1 条关系，请核对后点击「保存图谱」。").waitFor();
    await editor.getByRole("heading", { name: "知识点（2）" }).waitFor();
    await editor.getByRole("heading", { name: "关系边（1）" }).waitFor();

    // Reload WITHOUT clicking 保存图谱 -> DB must still be revision 1 with only root node!
    await page.reload();
    await button(page, "专区操作").waitFor();
    const afterDiscard = await page.evaluate(async (zid) => (await fetch(`/api/knowledge/graph?pack=${zid}`)).json(), seeded.zoneId);
    assert.equal(afterDiscard.revision, 1, "Discarding filled draft must not mutate DB revision");
    assert.equal(afterDiscard.nodes.length, 1, "Discarding filled draft must not persist nodes");
    assert.equal(afterDiscard.edges.length, 0, "Discarding filled draft must not persist edges");

    // 6. G1: Extract again, uncheck node 2, rename node 1, fill AND click 保存图谱 -> persists to DB!
    await button(page, "专区操作").click();
    await page.getByRole("menuitem", { name: "编辑图谱" }).click();
    await editor.waitFor();
    await button(editor, "AI 提取节点与关系").click();
    await aiPanel.waitFor();
    await aiPanel.getByRole("checkbox", { name: "HTTP 报文草稿", exact: true }).check();
    await aiPanel.getByLabel(/粘贴大纲或教程材料/).fill(pastedMaterial);
    await button(aiPanel, "开始提取").click();
    await aiPanel.getByRole("list", { name: "候选知识点列表" }).waitFor();
    await aiPanel.getByLabel("勾选候选节点 HTTP 请求头").uncheck();
    await aiPanel.getByLabel("候选节点 1 名称").fill("状态码分类");
    await button(aiPanel, "填入图谱编辑器").click();
    await aiPanel.waitFor({ state: "hidden" });
    await button(editor, "保存图谱").click();
    await editor.getByText("图谱已保存。").waitFor();

    const afterSave = await page.evaluate(async (zid) => (await fetch(`/api/knowledge/graph?pack=${zid}`)).json(), seeded.zoneId);
    assert.equal(afterSave.revision, 2, "Saving graph must bump revision to 2");
    assert.ok(afterSave.nodes.some((n) => n.title === "状态码分类"), "Renamed candidate node must be persisted");
    assert.equal(afterSave.nodes.some((n) => n.title === "HTTP 请求头"), false, "Unchecked node must not be persisted");
    assert.equal(afterSave.edges.length, 1, "Only the non-blocked edge must be persisted");

    await page.setViewportSize({ width: 1280, height: 720 });
    const overflow1280 = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.equal(overflow1280, true, "1280px must have zero horizontal overflow");
    await page.screenshot({ path: join(p37bDir, "p37b-saved-1280.png") });

    // 7. G2: Late-response protection — revision changes while extract is in-flight, late response must be discarded!
    lateMode = true;
    await button(editor, "AI 提取节点与关系").click();
    await aiPanel.waitFor();
    await aiPanel.getByLabel(/粘贴大纲或教程材料/).fill(pastedMaterial);
    await button(aiPanel, "开始提取").click();
    await lateReceived;

    // While extraction is in-flight at revision 2, manually add a node and save -> bumps to revision 3.
    await button(editor, "+ 新增节点").click();
    await editor.getByLabel("新节点名称").fill("手动优先节点");
    await editor.getByLabel("新节点简介").fill("在 AI 提取完成前手动保存的节点");
    await button(editor, "加入画布").click();
    await button(editor, "保存图谱").click();
    await editor.getByText("图谱已保存。").waitFor();

    // Now release the old revision-2 extraction response and verify it does NOT appear or overwrite.
    lateFinishResolve?.();
    await sleep(400);
    assert.equal(await page.getByText("迟到候选节点").count(), 0, "Late response from old revision must be discarded");
    const afterLate = await page.evaluate(async (zid) => (await fetch(`/api/knowledge/graph?pack=${zid}`)).json(), seeded.zoneId);
    assert.equal(afterLate.revision, 3);
    assert.ok(afterLate.nodes.some((n) => n.title === "手动优先节点"));

    // 7b. P37-R5: Unmount while initial POST /ai/extract response is delayed -> must still send /cancel so next run can start immediately!
    lateMode = false;
    let releaseDelayedPost;
    const delayedPostGate = new Promise((r) => { releaseDelayedPost = r; });
    const cancelledRunIds = [];
    let delayedRunId = "";
    const delayStartRoute = async (route) => {
      if (route.request().method() === "POST" && route.request().url().endsWith("/ai/extract")) {
        const resp = await route.fetch();
        const bodyText = await resp.text();
        try { delayedRunId = JSON.parse(bodyText).runId || ""; } catch {}
        await delayedPostGate;
        await route.fulfill({ response: resp, body: bodyText });
        return;
      }
      await route.continue();
    };
    const cancelSpy = (req) => {
      const m = req.url().match(/\/api\/runs\/([^/]+)\/cancel$/);
      if (m && req.method() === "POST") cancelledRunIds.push(m[1]);
    };
    page.on("request", cancelSpy);
    await page.route(`**/api/zones/${seeded.zoneId}/ai/extract`, delayStartRoute);
    try {
      lateMode = true;
      lateReceived = new Promise((r) => { lateReceivedResolve = r; });
      lateFinish = new Promise((r) => { lateFinishResolve = r; });
      await aiPanel.getByLabel(/粘贴大纲或教程材料/).fill(pastedMaterial);
      await button(aiPanel, "开始提取").click();
      await lateReceived;
      // Close (unmount) panel BEFORE the initial POST response arrives at the browser!
      await button(aiPanel, "收起").click();
      await aiPanel.waitFor({ state: "hidden" });
      // Release delayed POST response -> useAuthorStream MUST send /cancel for delayedRunId!
      releaseDelayedPost();
      lateFinishResolve?.();
      await page.waitForFunction(
        () => true,
      );
      await sleep(350);
    } finally {
      releaseDelayedPost?.();
      lateFinishResolve?.();
      await page.unroute(`**/api/zones/${seeded.zoneId}/ai/extract`, delayStartRoute);
      page.off("request", cancelSpy);
      lateMode = false;
    }
    assert.ok(delayedRunId, "Expected delayed POST to yield a real runId");
    assert.ok(cancelledRunIds.includes(delayedRunId), `Unmount before POST reply must cancel run ${delayedRunId}, saw: ${cancelledRunIds.join(",")}`);
    // Verify backend run reached terminal state AND a new task can start immediately!
    const cancelledState = await page.evaluate(
      async ({ zid, rid }) => (await fetch(`/api/zones/${zid}/ai/tasks/${rid}`)).json(),
      { zid: seeded.zoneId, rid: delayedRunId },
    );
    assert.ok(["cancelled", "completed", "failed"].includes(cancelledState.status), `Expected terminal status, got ${cancelledState.status}`);

    // 7c. P37-R3 + P37-R6: Over-6000 warning + confirmTrim AND duplicate existing node title skips ambiguous edge cleanly!
    await page.evaluate(async (zid) => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const post = async (path, body, method = "POST") => {
        const resp = await fetch("/api" + path, {
          method,
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify(body),
        });
        if (!resp.ok) throw new Error(`${method} ${path} failed: ${resp.status} ${await resp.text()}`);
        return resp.json();
      };
      const cur = await (await fetch(`/api/knowledge/graph?pack=${zid}`)).json();
      // Add a duplicate-titled existing node "HTTP 协议" to test P37-R6 ambiguous edge handling
      await post(`/zones/${zid}`, {
        revision: cur.revision,
        title: cur.title,
        summary: cur.summary,
        sources: cur.sources,
        nodes: [
          ...cur.nodes,
          { id: "http-dup", title: "HTTP 协议", type: "concept", summary: "同名对照节点", evidence: [], projectId: null },
        ],
        edges: cur.edges,
      }, "PUT");
      // Create a 2-chapter long draft (> 6000 chars total) in same zone
      await post("/author/drafts", {
        knowledgePack: zid,
        title: "超长排错草稿",
        chapters: [
          { title: "超长甲", markdown: `超长甲起始：${"甲".repeat(3600)}` },
          { title: "超长乙", markdown: `超长乙起始：${"乙".repeat(3600)}` },
        ],
      });
    }, seeded.zoneId);
    await page.reload();
    await button(page, "专区操作").click();
    await page.getByRole("menuitem", { name: "编辑图谱" }).click();
    await editor.waitFor();
    await button(editor, "AI 提取节点与关系").click();
    await aiPanel.waitFor();

    // Check both long chapters -> over-6000 warning shown & 开始提取 disabled until confirm checkbox checked!
    await aiPanel.getByRole("checkbox", { name: "超长排错草稿", exact: true }).check();
    const trimBox = aiPanel.getByRole("group", { name: "材料超限确认" });
    await trimBox.waitFor();
    assert.equal(await button(aiPanel, "开始提取").isDisabled(), true, "Over-6000 must disable extract until explicitly confirmed");
    await trimBox.getByRole("checkbox").check();
    assert.equal(await button(aiPanel, "开始提取").isDisabled(), false);

    // Uncheck long draft, paste material & extract -> duplicate existing title "HTTP 协议" causes edge 1 to be skipped with clear notice!
    await aiPanel.getByRole("checkbox", { name: "超长排错草稿", exact: true }).uncheck();
    await aiPanel.getByLabel("选择章节 请求头基础").check();
    await aiPanel.getByLabel(/粘贴大纲或教程材料/).fill(pastedMaterial);
    await button(aiPanel, "开始提取").click();
    await aiPanel.getByRole("list", { name: "候选知识点列表" }).waitFor();
    await aiPanel.getByText(/当前图谱存在同名已有节点（HTTP 协议），已自动跳过 1 条存在歧义的候选关系/).waitFor();

    // 7d. P37-R6 recheck: duplicate node added in UNSAVED GraphEditor state WHILE extraction is in-flight -> skipped on arrival!
    await page.evaluate(async (zid) => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const cur = await (await fetch(`/api/knowledge/graph?pack=${zid}`)).json();
      const resp = await fetch(`/api/zones/${zid}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({
          revision: cur.revision,
          title: cur.title,
          summary: cur.summary,
          sources: cur.sources,
          nodes: cur.nodes.filter((n) => n.id !== "http-dup"),
          edges: cur.edges,
        }),
      });
      if (!resp.ok) throw new Error(`cleanup dup node failed: ${resp.status}`);
    }, seeded.zoneId);
    await page.reload();
    await button(page, "专区操作").click();
    await page.getByRole("menuitem", { name: "编辑图谱" }).click();
    await editor.waitFor();
    await button(editor, "AI 提取节点与关系").click();
    await aiPanel.waitFor();

    let releaseDuringResp;
    const duringGate = new Promise((r) => { releaseDuringResp = r; });
    let duringStartedResolve;
    const duringStarted = new Promise((r) => { duringStartedResolve = r; });
    const delayDuringRoute = async (route) => {
      if (route.request().method() === "POST" && route.request().url().endsWith("/ai/extract")) {
        const resp = await route.fetch();
        const bodyText = await resp.text();
        duringStartedResolve();
        await duringGate;
        await route.fulfill({ response: resp, body: bodyText });
        return;
      }
      await route.continue();
    };
    await page.route(`**/api/zones/${seeded.zoneId}/ai/extract`, delayDuringRoute);
    try {
      await aiPanel.getByLabel("选择章节 请求头基础").check();
      await aiPanel.getByLabel(/粘贴大纲或教程材料/).fill(pastedMaterial);
      await button(aiPanel, "开始提取").click();
      await duringStarted;
      // Add unsaved duplicate "HTTP 协议" node in GraphEditor BEFORE extraction reply reaches UI!
      await button(editor, "+ 新增节点").click();
      await editor.getByLabel("新节点名称").fill("HTTP 协议");
      await editor.getByLabel("新节点简介").fill("提取期间新增的同名节点");
      await button(editor, "加入画布").click();
      releaseDuringResp();
      await aiPanel.getByRole("list", { name: "候选知识点列表" }).waitFor();
      await aiPanel.getByText(/当前图谱存在同名已有节点（HTTP 协议），已自动跳过 1 条存在歧义的候选关系/).waitFor();
    } finally {
      releaseDuringResp?.();
      await page.unroute(`**/api/zones/${seeded.zoneId}/ai/extract`, delayDuringRoute);
    }

    // 8. Native 125% zoom check
    await verifyNativeZoom(page, service);

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("P37-B Graph AI extract, offline D-05, linked review, discard/save, privacy & late-response guard (G1-G3) passed", service.base);
  } finally {
    lateFinishResolve?.();
    await page.context().close();
    await stub.close();
  }
}

async function verifyP37_C(service) {
  const p37cDir = resolve("test-results", "p37-c");
  await mkdir(p37cDir, { recursive: true });
  const stubKey = "p37c-browser-stub-key-42";
  const privateNoteSecret = "PRIVATE_NOTE_P37C_DO_NOT_SEND";
  const ch1Quote = "先圈出第一行开头的 GET，再核对请求目标 /guide?lang=zh 与 Host 首部。";
  const ch1Body = `读取一次 HTTP 请求时，${ch1Quote}\n\n如果服务端返回 404，请先核对路径拼写。`;
  const ch2Body = "第二章讨论如何读取响应头与 Content-Length。";
  const lessonQuote = "请求行依次包含方法 GET、请求目标 /guide?lang=zh 与协议版本 HTTP/1.1。";

  const seenPayloads = [];
  let stubPhase = "normal";
  let lateChapterReceivedResolve;
  let lateChapterReceived = new Promise((r) => { lateChapterReceivedResolve = r; });
  let lateChapterReleaseResolve;
  let lateChapterRelease = new Promise((r) => { lateChapterReleaseResolve = r; });

  let lateNodeReceivedResolve;
  let lateNodeReceived = new Promise((r) => { lateNodeReceivedResolve = r; });
  let lateNodeReleaseResolve;
  let lateNodeRelease = new Promise((r) => { lateNodeReleaseResolve = r; });

  const stub = await startOpenAIStubServer(stubKey, (userText, body) => {
    const serialized = JSON.stringify(body);
    seenPayloads.push(serialized);
    const systemText = JSON.stringify(body.messages?.find((m) => m.role === "system")?.content ?? "");
    const isNodeMaterial = systemText.includes("微课教材编写助手");

    if (isNodeMaterial) {
      if (stubPhase === "late-node") {
        lateNodeReceivedResolve?.();
        return {
          beforeFinish: { promise: lateNodeRelease },
          replyText: JSON.stringify({
            kind: "suggestion",
            feedback: "迟到的节点微课草稿",
            quote: lessonQuote,
            markdown: "## 迟到微课\n\n绝不应出现在已切换的节点上。",
            gaps: [],
          }),
        };
      }
      return {
        replyText: JSON.stringify({
          kind: "suggestion",
          feedback: "已基于关联章节起草「请求行」概念微课，结构便于知识点自检。",
          quote: lessonQuote,
          markdown: [
            "## 核心含义",
            "",
            "请求行位于 HTTP/1.1 请求的第一行，依次声明方法、请求目标与协议版本。",
            "",
            "## 关键机制与边界",
            "",
            "当请求目标仅包含路径与查询串（如 `/guide?lang=zh`）时，需要结合 `Host` 首部才能定位完整主机。",
            "",
            "## 常见误区",
            "",
            "不要把查询字符串 `?lang=zh` 误当成独立首部，它属于请求目标的一部分。",
          ].join("\n"),
          gaps: ["所选章节尚未展开 POST 请求体结构"],
        }),
      };
    }

    if (stubPhase === "late-chapter") {
      lateChapterReceivedResolve?.();
      return {
        beforeFinish: { promise: lateChapterRelease },
        replyText: JSON.stringify({
          kind: "suggestion",
          feedback: "迟到的第一章建议",
          objective: "迟到目标：绝不应覆盖第二章",
          knowledgeLinks: [
            { nodeId: "request-line", reason: "迟到关联", quote: ch1Quote },
          ],
          missingConcepts: [],
        }),
      };
    }

    return {
      replyText: JSON.stringify({
        kind: "suggestion",
        feedback: "已根据正文提炼可观察目标，推荐补充关联「请求行」，并过滤无效节点。",
        objective: "能够从 HTTP/1.1 请求中标出方法、请求目标路径与 Host 首部。",
        knowledgeLinks: [
          { nodeId: "request-line", reason: "正文直接拆解请求行中的方法与请求目标。", quote: ch1Quote },
          { nodeId: "status-code", reason: "正文提及 404 状态码排错。", quote: "如果服务端返回 404，请先核对路径拼写。" },
          { nodeId: "nonexistent-node-id", reason: "编造节点应被后端过滤。", quote: ch1Quote },
        ],
        missingConcepts: [
          { title: "Host 首部", reason: "正文提到核对 Host 首部，但当前图谱暂未建立该节点。" },
        ],
      }),
    };
  });

  const page = await pair(service, true);
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  try {
    await page.setViewportSize({ width: 1440, height: 900 });

    // Seed custom zone (3 nodes), published course linked to request-line, private note on request-line, and 2-chapter draft.
    const seeded = await page.evaluate(async ({ secret, body1, body2, lQuote }) => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const apiReq = async (path, body, method = "POST") => {
        const resp = await fetch("/api" + path, {
          method,
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify(body),
        });
        if (!resp.ok) throw new Error(`${method} ${path} failed: ${resp.status} ${await resp.text()}`);
        return resp.json();
      };
      const zone = await apiReq("/zones", { title: "HTTP 创作闭环区", summary: "演示 P37-C 章节与微课 AI 辅助" });
      const zid = zone.packId;
      await apiReq(`/zones/${zid}`, {
        revision: zone.revision,
        title: zone.title,
        summary: zone.summary,
        sources: {},
        nodes: [
          ...zone.nodes,
          { id: "request-line", title: "请求行", type: "concept", summary: "标出方法、目标与版本。", evidence: [], projectId: null },
          { id: "status-code", title: "响应状态码", type: "concept", summary: "表示服务端响应状态。", evidence: [], projectId: null },
        ],
        edges: [
          { id: "root.contains.request-line", source: "root", target: "request-line", kind: "contains", reason: "HTTP 请求由请求行起始。", evidence: [] },
          { id: "request-line.related_to.status-code", source: "request-line", target: "status-code", kind: "related_to", reason: "请求目标与响应状态码成对核对。", evidence: [] },
        ],
      }, "PUT");

      // Publish a course linked to request-line so NodeStudy shows it as a selectable lesson reference.
      const pubDraft = await apiReq("/author/drafts", {
        knowledgePack: zid,
        title: "HTTP 报文入门课",
        chapters: [
          { title: "拆解请求行", objective: "读出请求行三个位置", markdown: `核心要点：${lQuote}` },
        ],
      });
      pubDraft.document.chapters[0].knowledgeIds = ["request-line"];
      const pubSaved = await apiReq(`/author/drafts/${pubDraft.id}`, { revision: pubDraft.revision, document: pubDraft.document });
      const pubPrev = await apiReq(`/author/drafts/${pubDraft.id}/publication`, { revision: pubSaved.revision });
      await apiReq(`/author/drafts/${pubDraft.id}/publish`, { revision: pubSaved.revision, token: pubPrev.token });

      // Write private note on request-line (MUST NEVER be sent to model!)
      const reqNode = await (await fetch(`/api/knowledge/nodes/${zid}/request-line`)).json();
      await apiReq(`/knowledge/nodes/${zid}/request-line`, {
        target: "personal",
        revision: reqNode.personal.revision,
        markdown: `## 私人备忘\n\n${secret}`,
        resources: [],
      }, "PUT");

      // Create working 2-chapter draft for C1 testing
      const workDraft = await apiReq("/author/drafts", {
        knowledgePack: zid,
        title: "HTTP 排错实战草稿",
        chapters: [
          { title: "先找方法和目标", objective: "旧手写目标：先读第一行", markdown: body1 },
          { title: "核对响应头", objective: "原有第二章目标", markdown: body2 },
        ],
      });
      workDraft.document.chapters[0].knowledgeIds = ["status-code"];
      const workSaved = await apiReq(`/author/drafts/${workDraft.id}`, { revision: workDraft.revision, document: workDraft.document });
      return { zoneId: zid, draftId: workSaved.id };
    }, { secret: privateNoteSecret, body1: ch1Body, body2: ch2Body, lQuote: lessonQuote });

    // ==================== Part C1: Author page ChapterAiAssist ====================
    await page.goto(`${service.base}/#/author/${seeded.draftId}`);
    await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();

    await button(page, "AI 补目标与关联").click();
    const chAi = page.getByRole("region", { name: "AI 补目标与知识点关联" });
    await chAi.waitFor();

    // 1. Offline mode (D-05): returns insufficient with zero adoptable objective/links.
    await button(chAi, "生成目标与关联建议").click();
    await chAi.locator(".chapter-ai-result.is-insufficient").waitFor();
    await chAi.locator(".chapter-ai-result.is-insufficient").getByText(/离线演示模式/).waitFor();
    assert.equal(await button(chAi, "填入本章草稿").count(), 0, "Offline mode must not allow adopting suggestions");

    // 2. Configure local 127.0.0.1 OpenAI stub via "配置模型"
    await chAi.locator(".chapter-ai-result.is-insufficient").getByRole("button", { name: "配置模型" }).click();
    const settingsDialog = page.getByRole("dialog", { name: "导师设置" });
    await settingsDialog.waitFor();
    await settingsDialog.getByLabel("模型服务商").selectOption("custom");
    await settingsDialog.getByLabel("Base URL").fill(stub.baseUrl);
    await settingsDialog.getByLabel("模型名称").fill("stub-local-1");
    await settingsDialog.getByLabel("API Key").fill(stubKey);
    await button(settingsDialog, "保存导师设置").click();
    await settingsDialog.getByRole("status").filter({ hasText: "导师设置已保存。" }).waitFor();
    await page.keyboard.press("Escape");
    await settingsDialog.waitFor({ state: "hidden" });

    // 3. Unsaved dirty guard: editing chapter title prompts to save first, and inline "立即保存草稿" resolves it.
    await page.getByLabel("章节名称").fill("先找方法和目标（修订）");
    await chAi.getByText(/请先保存草稿再生成建议/).waitFor();
    assert.equal(await button(chAi, "生成目标与关联建议").isDisabled(), true);
    await button(chAi, "立即保存草稿").click();
    await waitDraftSaved(page);
    assert.equal(await button(chAi, "生成目标与关联建议").isDisabled(), false);

    // 4. Switch to real mode & generate suggestions
    await chAi.getByLabel("调用方式").selectOption("real");
    await button(chAi, "生成目标与关联建议").click();
    await chAi.getByRole("list", { name: "推荐知识点列表" }).waitFor();

    // Verify existing vs suggested objective diff (unchecked by default so never silently overwrites)
    const diffBox = chAi.getByRole("group", { name: "学习目标对比" });
    await diffBox.waitFor();
    await diffBox.getByText("旧手写目标：先读第一行").waitFor();
    await diffBox.getByText("能够从 HTTP/1.1 请求中标出方法、请求目标路径与 Host 首部。").waitFor();
    const adoptObjBox = chAi.getByLabel("采纳建议学习目标");
    assert.equal(await adoptObjBox.isChecked(), false, "Existing hand-written objective must not be pre-checked for overwrite");

    // Verify already-linked node marked 「已关联」 & disabled, unlinked node checked, ghost node filtered, missing concept shown
    const reqLinkCheck = chAi.getByLabel("勾选推荐知识点 请求行");
    const statusLinkCheck = chAi.getByLabel("勾选推荐知识点 响应状态码");
    assert.equal(await reqLinkCheck.isChecked(), true);
    assert.equal(await statusLinkCheck.isDisabled(), true);
    assert.equal(await statusLinkCheck.isChecked(), false);
    assert.equal(await chAi.getByText("nonexistent-node-id").count(), 0);
    await chAi.getByText(/后端已自动过滤 1 条/).waitFor();
    await chAi.getByRole("note", { name: "建议前往图谱补充的新概念" }).getByText("Host 首部").waitFor();

    const chOverflow1440 = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.equal(chOverflow1440, true, "P37-C Author 1440px must have zero horizontal overflow");
    await page.screenshot({ path: join(p37cDir, "p37c-chapter-assist-1440.png") });

    // 5. Opt in to objective + apply to draft -> updates objective & links WITHOUT modifying body!
    const bodyBeforeApply = await page.getByLabel("本章正文").inputValue();
    await adoptObjBox.check();
    await button(chAi, "填入本章草稿").click();
    assert.equal(
      await page.getByLabel("本章目标", { exact: true }).inputValue(),
      "能够从 HTTP/1.1 请求中标出方法、请求目标路径与 Host 首部。",
    );
    assert.equal(
      await page.getByLabel("本章正文").inputValue(),
      bodyBeforeApply,
      "Applying ChapterAiAssist must NEVER mutate chapter markdown body",
    );
    const chapterTags = page.getByRole("region", { name: "本章知识点" });
    await chapterTags.getByText("请求行", { exact: true }).waitFor();
    await chapterTags.getByText("响应状态码", { exact: true }).waitFor();
    await button(page, "保存草稿").click();
    await waitDraftSaved(page);

    // 6. Late-response protection + P37-R1 hand-written objective protection (both timings, explicit re-check, saving guard, 29+2 cap)!
    // 6a. Timing A: Empty objective -> save -> start delayed suggestion -> type hand-written objective while waiting -> suggestion arrives -> NOT pre-checked, clicking 填入 keeps hand-written objective!
    await page.getByLabel("本章目标", { exact: true }).fill("");
    await button(page, "保存草稿").click();
    await waitDraftSaved(page);
    // Remove request-line link so suggestion can apply it even without objective
    await button(page, "编辑关联").click();
    const linkPicker = page.getByRole("complementary", { name: "选择知识点" });
    await linkPicker.waitFor();
    await linkPicker.getByRole("checkbox", { name: "请求行", exact: true }).uncheck();
    await button(linkPicker, "应用到本章（1）").click();
    await button(page, "保存草稿").click();
    await waitDraftSaved(page);

    stubPhase = "late-chapter";
    await button(chAi, "生成目标与关联建议").click();
    await lateChapterReceived;
    await page.getByLabel("本章目标", { exact: true }).fill("等待时手写的目标，需保留");
    lateChapterReleaseResolve?.();
    await chAi.getByRole("list", { name: "推荐知识点列表" }).waitFor();
    assert.equal(
      await chAi.getByLabel("采纳建议学习目标").isChecked(),
      false,
      "P37-R1 Timing A: objective typed while waiting MUST NOT be pre-checked",
    );
    await button(chAi, "填入本章草稿").click();
    assert.equal(
      await page.getByLabel("本章目标", { exact: true }).inputValue(),
      "等待时手写的目标，需保留",
      "P37-R1 Timing A: clicking apply MUST preserve hand-written objective typed while waiting",
    );
    await page.getByRole("region", { name: "本章知识点" }).getByText("请求行", { exact: true }).waitFor();

    // 6b. Timing B: Empty objective -> suggestion returns first (pre-checked) -> author edits objective -> auto-unchecks -> clicking apply preserves hand-written objective; then explicit re-check DOES apply!
    stubPhase = "normal";
    await page.getByLabel("本章目标", { exact: true }).fill("");
    await button(page, "编辑关联").click();
    await linkPicker.waitFor();
    await linkPicker.getByRole("checkbox", { name: "请求行", exact: true }).uncheck();
    await button(linkPicker, "应用到本章（1）").click();
    await button(page, "保存草稿").click();
    await waitDraftSaved(page);

    await button(chAi, "生成目标与关联建议").click();
    await chAi.getByRole("list", { name: "推荐知识点列表" }).waitFor();
    assert.equal(await chAi.getByLabel("采纳建议学习目标").isChecked(), true, "Empty objective should be pre-checked initially");
    await page.getByLabel("本章目标", { exact: true }).fill("返回后手写的新目标");
    assert.equal(
      await chAi.getByLabel("采纳建议学习目标").isChecked(),
      false,
      "P37-R1 Timing B: editing objective after suggestion returns MUST auto-uncheck objective adoption",
    );
    await button(chAi, "填入本章草稿").click();
    assert.equal(
      await page.getByLabel("本章目标", { exact: true }).inputValue(),
      "返回后手写的新目标",
      "P37-R1 Timing B: clicking apply MUST preserve hand-written objective and only apply knowledge link",
    );
    // Now author explicitly re-checks objective -> apply DOES update objective!
    await chAi.getByLabel("采纳建议学习目标").check();
    // Verify saving-in-progress disables 填入本章草稿!
    let releaseSaveGate;
    const saveGate = new Promise((r) => { releaseSaveGate = r; });
    const slowSaveRoute = async (route) => {
      if (route.request().method() === "POST" && route.request().url().endsWith(`/api/author/drafts/${seeded.draftId}`)) {
        await saveGate;
      }
      await route.continue();
    };
    await page.route(`**/api/author/drafts/${seeded.draftId}`, slowSaveRoute);
    try {
      await button(page, "保存草稿").click();
      await page.waitForFunction(() => {
        const btns = Array.from(document.querySelectorAll(".chapter-ai-applybar button.primary"));
        return btns.length > 0 && btns[0].disabled === true;
      });
      releaseSaveGate();
      await waitDraftSaved(page);
    } finally {
      releaseSaveGate?.();
      await page.unroute(`**/api/author/drafts/${seeded.draftId}`, slowSaveRoute);
    }
    // Saving bumped revision -> regenerate & explicitly re-check after editing objective
    await button(chAi, "生成目标与关联建议").click();
    await chAi.getByRole("list", { name: "推荐知识点列表" }).waitFor();
    await chAi.getByLabel("采纳建议学习目标").check();
    await button(chAi, "填入本章草稿").click();
    assert.equal(
      await page.getByLabel("本章目标", { exact: true }).inputValue(),
      "能够从 HTTP/1.1 请求中标出方法、请求目标路径与 Host 首部。",
      "P37-R1: explicit re-check must apply suggested objective",
    );
    await button(page, "保存草稿").click();
    await waitDraftSaved(page);

    // 6c. P37-R5 recheck: first cancel returns 503 -> error shown & retry cancel succeeds to cancelled & next task starts cleanly!
    lateChapterReceived = new Promise((r) => { lateChapterReceivedResolve = r; });
    lateChapterRelease = new Promise((r) => { lateChapterReleaseResolve = r; });
    stubPhase = "late-chapter";
    let cancelAttempts = 0;
    const flakyCancelRoute = async (route) => {
      if (route.request().method() === "POST" && /\/api\/runs\/[^/]+\/cancel$/.test(route.request().url())) {
        cancelAttempts += 1;
        if (cancelAttempts === 1) {
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ detail: "模拟取消瞬断" }),
          });
          return;
        }
      }
      await route.continue();
    };
    await page.route("**/api/runs/*/cancel", flakyCancelRoute);
    try {
      await button(chAi, "生成目标与关联建议").click();
      await lateChapterReceived;
      await button(chAi, "取消").click();
      await chAi.getByRole("alert").getByText(/取消失败.*重试/).waitFor();
      assert.equal(cancelAttempts, 1);
      // Retry cancel -> second POST /cancel actually hits backend and cancels the run!
      await button(chAi, "取消").click();
      await chAi.getByRole("alert").getByText(/任务已取消/).waitFor();
      assert.equal(cancelAttempts, 2, "Retry cancel after 503 must send a second POST /cancel");
    } finally {
      lateChapterReleaseResolve?.();
      await page.unroute("**/api/runs/*/cancel", flakyCancelRoute);
      stubPhase = "normal";
    }
    // Verify next task can start and complete cleanly right after retried cancellation!
    await button(chAi, "生成目标与关联建议").click();
    await chAi.getByRole("list", { name: "推荐知识点列表" }).waitFor();

    // 6c-2. Late-response protection when switching chapters
    lateChapterReceived = new Promise((r) => { lateChapterReceivedResolve = r; });
    lateChapterRelease = new Promise((r) => { lateChapterReleaseResolve = r; });
    stubPhase = "late-chapter";
    await button(chAi, "生成目标与关联建议").click();
    await lateChapterReceived;
    await button(page, "02　核对响应头").click();
    await page.getByRole("heading", { name: /第 2 章/ }).waitFor();
    lateChapterReleaseResolve?.();
    await sleep(350);
    assert.equal(await page.getByText("迟到目标：绝不应覆盖第二章").count(), 0, "Late chapter_assist response must be discarded after switching chapters");
    assert.equal(await page.getByLabel("本章目标", { exact: true }).inputValue(), "原有第二章目标");
    stubPhase = "normal";

    // 6d. P37-R1 29-link cap count consistency: zone with 31 nodes, chapter has 29 links, AI recommends 2 new -> only 1 selectable & notice says 1!
    const capDraftId = await page.evaluate(async ({ body1 }) => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const apiReq = async (path, body, method = "POST") => {
        const resp = await fetch("/api" + path, {
          method,
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify(body),
        });
        if (!resp.ok) throw new Error(`${method} ${path} failed: ${resp.status} ${await resp.text()}`);
        return resp.json();
      };
      const z = await apiReq("/zones", { title: "三十关联上限测试区", summary: "测试 29+2 计数一致" });
      const extraNodes = Array.from({ length: 28 }, (_, i) => ({
        id: `n-${i + 1}`,
        title: `概念 ${i + 1}`,
        type: "concept",
        summary: `说明 ${i + 1}`,
        evidence: [],
        projectId: null,
      }));
      await apiReq(`/zones/${z.packId}`, {
        revision: z.revision,
        title: z.title,
        summary: z.summary,
        sources: {},
        nodes: [
          ...z.nodes,
          ...extraNodes,
          { id: "request-line", title: "请求行", type: "concept", summary: "请求行", evidence: [], projectId: null },
          { id: "status-code", title: "响应状态码", type: "concept", summary: "状态码", evidence: [], projectId: null },
        ],
        edges: [],
      }, "PUT");
      const d = await apiReq("/author/drafts", {
        knowledgePack: z.packId,
        title: "上限草稿",
        chapters: [{ title: "上限章", objective: "保持目标", markdown: body1 }],
      });
      d.document.chapters[0].knowledgeIds = ["root", ...extraNodes.map((n) => n.id)];
      await apiReq(`/author/drafts/${d.id}`, { revision: d.revision, document: d.document });
      return d.id;
    }, { body1: ch1Body });
    await page.goto(`${service.base}/#/author/${capDraftId}`);
    await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
    await button(page, "AI 补目标与关联").click();
    const capAi = page.getByRole("region", { name: "AI 补目标与知识点关联" });
    await capAi.waitFor();
    await capAi.getByLabel("调用方式").selectOption("real");
    await button(capAi, "生成目标与关联建议").click();
    await capAi.getByRole("list", { name: "推荐知识点列表" }).waitFor();
    await capAi.getByText(/当前最多还可新增 1 个/).waitFor();
    assert.equal(await capAi.getByLabel("勾选推荐知识点 请求行").isChecked(), true);
    assert.equal(await capAi.getByLabel("勾选推荐知识点 响应状态码").isDisabled(), true);
    await button(capAi, "填入本章草稿").click();
    await capAi.getByText(/已补充 1 个知识点关联/).waitFor();
    assert.equal(await capAi.getByText(/已补充 2 个知识点关联/).count(), 0);
    await button(page, "保存草稿").click();
    await waitDraftSaved(page);

    // ==================== Part C2: NodeStudy page NodeMaterialAiAssist ====================
    await page.goto(`${service.base}/#/zone/${seeded.zoneId}/node/${seeded.zoneId}/request-line`);
    const nodeRegion = page.getByRole("region", { name: "知识点学习：请求行" });
    await nodeRegion.waitFor();

    // Confirm private note exists before entering edit mode
    await nodeRegion.getByRole("tab", { name: /我的笔记/ }).click();
    await nodeRegion.getByText(privateNoteSecret).waitFor();
    await nodeRegion.getByRole("tab", { name: "教材", exact: true }).click();

    await button(nodeRegion, "编辑教材").click();
    await button(nodeRegion, "AI 起草微课").click();
    const nodeAi = nodeRegion.getByRole("region", { name: "AI 起草微课教材" });
    await nodeAi.waitFor();
    await nodeAi.locator(".node-ai-privacy").getByText(/将向模型发送所选关联章节的课程名、章节名、章节目标与正文、粘贴材料、编写侧重及当前知识点上下文.*不会向模型发送私人笔记与学习进度/).waitFor();

    // P37-R3 recheck: single pasted input > 6000 chars preserves tail & blocks submit without silent truncation!
    const nodePasteBox = nodeAi.getByLabel(/补充参考材料/);
    await nodePasteBox.fill("甲".repeat(6000) + "微课尾部哨兵");
    assert.equal((await nodePasteBox.inputValue()).length, 6006);
    assert.ok((await nodePasteBox.inputValue()).endsWith("微课尾部哨兵"));
    await nodeAi.getByRole("alert").getByText(/超过 6,000 字上限.*未截断/).waitFor();
    assert.equal(await button(nodeAi, "开始起草微课").isDisabled(), true);

    // P37-R3: Multi-source over-6000 warning & explicit confirm checkbox on NodeMaterialAiAssist
    await nodePasteBox.fill("补".repeat(5995));
    const nodeTrimConfirm = nodeAi.getByRole("group", { name: "参考材料超限确认" });
    await nodeTrimConfirm.waitFor();
    assert.equal(await button(nodeAi, "开始起草微课").isDisabled(), true);
    await nodeTrimConfirm.getByRole("checkbox").check();
    assert.equal(await button(nodeAi, "开始起草微课").isDisabled(), false);
    await nodePasteBox.fill("");
    await nodeTrimConfirm.waitFor({ state: "hidden" });

    // 7. Offline mode (D-05): switch to simulated -> returns insufficient with zero draft preview.
    await nodeAi.getByLabel("调用方式").selectOption("simulated");
    await button(nodeAi, "开始起草微课").click();
    await nodeAi.locator(".node-ai-result.is-insufficient").waitFor();
    await nodeAi.locator(".node-ai-result.is-insufficient").getByText(/离线演示模式/).waitFor();
    assert.equal(await nodeAi.locator(".node-ai-preview-md").count(), 0);

    // 8. Real mode via local stub: select linked chapter, generate preview, verify privacy & safe Markdown preview!
    await nodeAi.getByLabel("调用方式").selectOption("real");
    await button(nodeAi, "开始起草微课").click();
    const previewMd = nodeAi.locator(".node-ai-preview-md");
    await previewMd.waitFor();
    await previewMd.getByRole("heading", { name: "核心含义" }).waitFor();
    await nodeAi.getByText(`原文依据：「${lessonQuote}」`).waitFor();
    await nodeAi.getByText("所选章节尚未展开 POST 请求体结构").waitFor();

    // CRITICAL PRIVACY CHECK across every request sent to local stub
    assert.ok(seenPayloads.length >= 2);
    const lastNodePayload = seenPayloads.at(-1);
    assert.ok(lastNodePayload.includes(lessonQuote), "Stub payload must include selected linked lesson text");
    for (const payload of seenPayloads) {
      assert.equal(payload.includes(privateNoteSecret), false, "Stub payload must NEVER contain knowledge_notes private note");
      assert.equal(payload.includes("私人备忘"), false, "Stub payload must NEVER contain personal note heading");
      assert.equal(payload.includes(stubKey), false, "Stub payload must NEVER leak API key in body");
    }

    const nodeOverflow1440 = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.equal(nodeOverflow1440, true, "P37-C NodeStudy 1440px must have zero horizontal overflow");
    await page.screenshot({ path: join(p37cDir, "p37c-node-material-preview-1440.png") });

    // 9. Empty editor -> direct fill via 「填入教材编辑框」 (no extra confirm)
    const editorTextarea = nodeRegion.getByLabel("知识点正文");
    await editorTextarea.fill("");
    await button(nodeAi, "填入教材编辑框").click();
    assert.match(await editorTextarea.inputValue(), /## 核心含义/);

    // 10. Non-empty editor -> 「追加到末尾」 preserves existing text; 「替换当前内容」 requires inline double-confirm!
    await editorTextarea.fill("## 原有手写内容\n\n请保留这段手写说明。");
    await button(nodeAi, "追加到末尾").click();
    const appendedVal = await editorTextarea.inputValue();
    assert.ok(appendedVal.includes("原有手写内容"), "Append must keep existing content");
    assert.ok(appendedVal.includes("## 核心含义"), "Append must add drafted micro-lesson");

    await editorTextarea.fill("## 原有手写内容\n\n请保留这段手写说明。");
    await button(nodeAi, "替换当前内容").click();
    const replaceConfirm = nodeAi.getByRole("group", { name: "确认替换当前教材内容" });
    await replaceConfirm.waitFor();
    // Before confirming, original content MUST still be intact
    assert.match(await editorTextarea.inputValue(), /原有手写内容/);
    await button(replaceConfirm, "取消").click();
    await replaceConfirm.waitFor({ state: "hidden" });
    assert.match(await editorTextarea.inputValue(), /原有手写内容/);

    // Trigger replace confirm again at 1280px, capture screenshot, then confirm replace
    await page.setViewportSize({ width: 1280, height: 800 });
    await button(nodeAi, "替换当前内容").click();
    await replaceConfirm.waitFor();
    const overflow1280 = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.equal(overflow1280, true, "P37-C 1280px must have zero horizontal overflow");
    await page.screenshot({ path: join(p37cDir, "p37c-node-replace-confirm-1280.png") });
    await button(replaceConfirm, "确认替换当前编辑内容").click();
    const replacedVal = await editorTextarea.inputValue();
    assert.equal(replacedVal.includes("原有手写内容"), false, "Confirmed replace must replace existing editor content");
    assert.match(replacedVal, /## 核心含义/);

    // Save material -> reading view displays new micro-lesson & private note stays untouched!
    await button(nodeRegion, "保存教材").click();
    await nodeRegion.getByText("教材已保存。", { exact: true }).waitFor();
    await nodeRegion.locator(".node-study-reading").getByRole("heading", { name: "核心含义" }).waitFor();
    await nodeRegion.getByRole("tab", { name: /我的笔记/ }).click();
    await nodeRegion.getByText(privateNoteSecret).waitFor();
    await nodeRegion.getByRole("tab", { name: "教材", exact: true }).click();

    // 11. Late-response protection on NodeStudy: start drafting on request-line, switch node to status-code before stub returns -> discarded!
    stubPhase = "late-node";
    await button(nodeRegion, "编辑教材").click();
    await button(nodeRegion, "AI 起草微课").click();
    await nodeAi.waitFor();
    await button(nodeAi, "开始起草微课").click();
    await lateNodeReceived;
    // Switch to neighbor node "响应状态码" via left rail
    await page.locator(".node-rail").getByRole("button", { name: /响应状态码/ }).click();
    await page.getByRole("region", { name: "知识点学习：响应状态码" }).waitFor();
    lateNodeReleaseResolve?.();
    await sleep(350);
    assert.equal(await page.getByText("迟到微课").count(), 0, "Late node_material response must be discarded after switching nodes");

    // 12. Native 125% zoom check (plus screenshot of NodeMaterialAiAssist under 125% zoom)
    const zoomPage = await page.context().newPage();
    try {
      await zoomPage.setViewportSize({ width: 1440, height: 900 });
      await zoomPage.goto(`${service.base}/#/zone/${seeded.zoneId}/node/${seeded.zoneId}/request-line`);
      const zoomNodeRegion = zoomPage.getByRole("region", { name: "知识点学习：请求行" });
      await zoomNodeRegion.waitFor();
      await button(zoomNodeRegion, "编辑教材").click();
      await button(zoomNodeRegion, "AI 起草微课").click();
      await zoomNodeRegion.getByRole("region", { name: "AI 起草微课教材" }).waitFor();
      const cdp = await zoomPage.context().newCDPSession(zoomPage);
      await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.25 });
      await sleep(150);
      assert.equal(
        await zoomPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        true,
        "P37-C NodeMaterialAiAssist at 125% scale must not cause horizontal overflow",
      );
      await zoomPage.screenshot({ path: join(p37cDir, "p37c-node-ai-zoom125.png") });
      await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    } finally {
      await zoomPage.close();
    }
    await verifyNativeZoom(page, service);

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("P37-C Chapter AI assist + Node material AI draft, privacy, non-destructive apply, late-response guard & 1440/1280/125% passed", service.base);
  } finally {
    lateChapterReleaseResolve?.();
    lateNodeReleaseResolve?.();
    await page.context().close();
    await stub.close();
  }
}

async function verifyP38(service) {
  const page = await pair(service, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const base = service.base + "/api";
  const health = await (await page.request.get(base + "/health")).json();
  const headers = { Origin: service.base, "X-CSRF-Token": health.csrf };
  const call = async (path, data, method = "POST") => {
    const res = await page.request.fetch(base + path, { method, headers, data });
    assert.equal(res.status(), 200, await res.text());
    return res.json();
  };
  const drafts = () => call("/author/drafts", undefined, "GET");
  const draftRequests = [];
  const modelRequests = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/api/author/drafts")) draftRequests.push(request.postDataJSON());
    if (request.method() === "POST" && /\/tasks$|\/api\/runs$/.test(request.url())) modelRequests.push(request.url());
  });
  const zones = await openContentTask(page, "学习专区");
  const guide = page.locator(".content-creator-guide > summary");
  await guide.press("Enter");
  await page.getByText("完整指南 · GitHub", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await guide.and(page.locator(":focus")).waitFor();
  const trigger = creatorMenu(page);
  await trigger.press("Enter");
  for (const label of ["新建阅读课", "从 Markdown 创建", "新建学习专区", "导入已有内容"]) {
    await button(page.locator(".action-menu-labeled"), label).waitFor();
  }
  await page.screenshot({ path: join(screenshots, "creator-menu-1440.png") });
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  await creatorAction(page, "导入已有内容", true);
  const bundlePanel = page.getByRole("region", { name: "导入专区包" });
  await bundlePanel.waitFor();
  await button(page, "本机目录").press("Enter");
  await page.locator(".content-import-panel").filter({ hasText: /目录/ }).waitFor();
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  const markdown = page.getByRole("dialog", { name: "从 Markdown 创建阅读课" });
  const source = (await readFile("docs/COURSE_DEVELOPER_GUIDE.md", "utf8")).match(/~~~markdown\r?\n([\s\S]*?)\r?\n~~~/)[1];
  const preview = async () => {
    await markdown.getByLabel("Markdown 原文").fill(source);
    await button(markdown, "预览拆章").press("Enter");
    await markdown.getByRole("heading", { name: "预览拆章结果" }).waitFor();
    await markdown.getByRole("radio", { name: /填入课程目标/ }).check();
  };
  const empty = (await drafts()).length;
  await creatorAction(page, "从 Markdown 创建", true);
  await preview();
  await page.keyboard.press("Escape");
  await markdown.waitFor({ state: "hidden" });
  await trigger.and(page.locator(":focus")).waitFor();
  await zones.waitFor();
  assert.equal((await drafts()).length, empty);
  assert.equal(draftRequests.length, 0);

  const makeZone = async title => {
    await creatorAction(page, "新建学习专区", true);
    const dialog = page.getByRole("dialog", { name: "新建学习专区" });
    await dialog.getByLabel("专区名称").fill(title);
    await button(dialog, "创建并进入图谱").press("Enter");
    const rail = page.getByRole("region", { name: "图谱详情" });
    await rail.getByRole("heading", { name: `已创建「${title}」` }).waitFor();
    return { rail, id: await page.getByLabel("切换学习专区").inputValue() };
  };
  const { rail, id } = await makeZone("P38 请求专区");
  await page.screenshot({ path: join(screenshots, "zone-guide-1440.png") });
  await button(rail, "从 Markdown 创建").press("Enter");
  await preview();
  await page.keyboard.press("Escape");
  await button(rail, "从 Markdown 创建").and(page.locator(":focus")).waitFor();
  await button(rail, "从 Markdown 创建").press("Enter");
  await markdown.getByText("目标专区：P38 请求专区").waitFor();
  await preview();
  await page.route("**/api/author/drafts", route => route.fulfill({
    status: 503, json: { detail: "演练创建失败" },
  }), { times: 1 });
  await button(markdown, "创建草稿（2 章）").click();
  await markdown.getByRole("alert").getByText("演练创建失败").waitFor();
  assert.equal((await drafts()).length, empty);
  await button(markdown, "创建草稿（2 章）").click();
  await page.getByRole("heading", { name: "第 1 章 · 先找方法和目标" }).waitFor();
  assert.deepEqual(draftRequests.map(request => request.knowledgePack), [id, id]);
  const active = (await drafts()).find(draft => draft.document.title === "如何读懂一次 HTTP 请求");
  assert.equal(active.document.knowledgePack, id);
  assert.deepEqual(active.document.chapters.map(chapter => chapter.title), ["先找方法和目标", "用状态码决定下一步"]);

  const list = page.locator(".author-completion-guide");
  assert.equal(await list.getAttribute("open"), null);
  await list.locator("summary").press("Enter");
  await list.getByText("正文齐备 2 / 2", { exact: true }).waitFor();
  await button(list, "本章目标 0 / 2").press("Enter");
  const objective = page.getByLabel("本章目标");
  await objective.and(page.locator(":focus")).waitFor();
  await objective.fill("读懂请求行。");
  await button(list, "本章目标 1 / 2").press("Enter");
  await page.getByRole("heading", { name: "第 2 章 · 用状态码决定下一步" }).waitFor();
  await objective.and(page.locator(":focus")).waitFor();
  await button(list, "关联知识点 0 / 2").press("Enter");
  await button(page, "编辑关联").and(page.locator(":focus")).waitFor();
  assert.equal(await objective.inputValue(), "读懂请求行。");
  await objective.fill("");
  await button(page, "编辑关联").click();
  const picker = page.getByRole("complementary", { name: "选择知识点" });
  await picker.getByRole("checkbox", { name: "P38 请求专区" }).check();
  await button(picker, "应用到本章（1）").click();
  await button(list, "关联知识点 1 / 2").waitFor();
  await button(page, "下移").click();
  await button(list, "关联知识点 1 / 2").press("Enter");
  await page.getByRole("heading", { name: "第 1 章 · 用状态码决定下一步" }).waitFor();
  await button(page, "下移").click();
  await button(list, "关联知识点 1 / 2").press("Enter");
  await page.getByRole("heading", { name: "第 2 章 · 用状态码决定下一步" }).waitFor();
  await button(list, "自测 0 / 2").press("Enter");
  await button(page, "添加自测题卡").and(page.locator(":focus")).waitFor();
  await button(page, "添加自测题卡").click();
  await button(list, "自测 0 / 2").press("Enter");
  await page.getByLabel(/题目（Markdown）/).and(page.locator(":focus")).waitFor();
  assert.equal(modelRequests.length, 0);
  await page.screenshot({ path: join(screenshots, "completion-guide-1440.png") });
  await button(page, "保存草稿").click();
  await waitDraftSaved(page);
  await button(page, "发布到本机").click();
  await page.getByRole("region", { name: "发布检查" }).getByText(/填写题干/).waitFor();
  await button(page, "返回草稿").click();
  await page.getByLabel(/题目（Markdown）/).fill("只填题干即可发布开放思考题");
  await button(list, "自测 1 / 2").waitFor();
  page.once("dialog", dialog => dialog.accept());
  await button(page, "移除自测题").click();
  await button(page, "保存草稿").click();
  await waitDraftSaved(page);
  await button(page, "试学本章").click();
  await page.locator(".author-prose").getByText(/第一行的 GET 是方法/).waitFor();
  await button(page, "返回编辑").click();
  const currentBody = await page.getByLabel("本章正文").inputValue();
  await button(page, "AI 补目标与关联").click();
  const assist = page.getByRole("region", { name: "AI 补目标与知识点关联" });
  await page.route(`**/api/author/drafts/${active.id}/tasks`, route => route.fulfill({
    json: { runId: "p38-timeout-fixture", status: "failed", reason: "model_timeout", text: "", seq: 0 },
  }), { times: 1 });
  await button(assist, "生成目标与关联建议").click();
  await assist.getByText(/模型响应超时/).waitFor();
  await button(assist, "生成目标与关联建议").click();
  await assist.locator(".chapter-ai-result.is-insufficient").waitFor();
  assert.equal(await page.getByLabel("本章正文").inputValue(), currentBody);
  assert.equal(await button(assist, "填入本章草稿").count(), 0);
  await button(page, "AI 补目标与关联").click();

  const otherZone = (await call("/zones", { title: "P38 另一区" })).packId;
  const seedCourse = async (zoneId, title) => {
    const draft = await call("/author/drafts", { knowledgePack: zoneId, title,
      chapters: [{ title: "公开章", markdown: "公开正文。" }] });
    const route = "/author/drafts/" + draft.id;
    const preview = await call(route + "/publication", { revision: draft.revision });
    return call(route + "/publish", { revision: draft.revision, token: preview.token });
  };
  await seedCourse(id, "P38 本区另一门");
  await seedCourse(otherZone, "如何读懂一次 HTTP 请求");
  await call("/author/drafts", { knowledgePack: id, title: "P38_UNPUBLISHED_FIXTURE" });
  const nodePath = `/knowledge/nodes/${id}/root`;
  const root = await call(nodePath, undefined, "GET");
  await call(nodePath, { target: "material", revision: root.revision, markdown: "P38 可分享教材", resources: [] }, "PUT");
  await call(nodePath + "/append", { markdown: "P38_PRIVATE_FIXTURE" });

  await button(page, "发布到本机").click();
  await page.getByRole("region", { name: "发布检查" }).waitFor();
  await button(page.getByRole("region", { name: "发布检查" }), "返回草稿").click();
  assert.equal(await page.locator(".author-publish-receipt").count(), 0);
  await button(page, "发布到本机").click();
  await page.route("**/api/author/drafts/*/publish", route => route.fulfill({
    status: 409, json: { detail: "演练修订冲突" },
  }), { times: 1 });
  await button(page, "确认发布").click();
  await page.getByRole("alert").getByText("演练修订冲突").waitFor();
  assert.equal(await page.locator(".author-publish-receipt").count(), 0);
  await button(page, "确认发布").click();
  const receipt = page.locator(".author-publish-receipt");
  await receipt.getByRole("status").waitFor();
  const published = (await drafts()).find(item => item.id === active.id).publishedId;
  const courseRoute = `/projects/${published}?workspace=practice-a`;
  const publishedView = await call(courseRoute, undefined, "GET");
  await call("/progress", { project: published, workspace: "practice-a", step: active.document.chapters[0].id,
    packVersion: publishedView.version });
  await page.screenshot({ path: join(screenshots, "published-1440.png") });
  const share = button(receipt, "导出专区包");
  const dialog = page.getByRole("dialog", { name: "导出专区包" });
  const summaryPath = `**/api/zones/${id}/bundle/summary`;
  await page.route(summaryPath, route => route.fulfill({ status: 503, json: { detail: "演练摘要失败" } }), { times: 1 });
  await share.press("Enter");
  await dialog.getByText("演练摘要失败").waitFor();
  assert.equal(await button(dialog, "下载专区包（.zip）").count(), 0);
  await page.route(summaryPath, async route => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, courses: json.courses.filter(course => course.title !== "如何读懂一次 HTTP 请求") } });
  }, { times: 1 });
  await button(dialog, "重试读取摘要").click();
  await dialog.getByText(/找不到本次要导出的课程/).waitFor();
  await button(dialog, "重试读取摘要").click();
  await dialog.getByText("P38 请求专区", { exact: true }).waitFor();
  assert.ok(await dialog.getByRole("checkbox", { name: /如何读懂一次 HTTP 请求/ }).isChecked());
  assert.ok(!(await dialog.getByRole("checkbox", { name: /P38 本区另一门/ }).isChecked()));
  assert.ok(!(await dialog.getByRole("checkbox", { name: /包含微课教材/ }).isChecked()));
  const exported = page.waitForEvent("download");
  await button(dialog, "下载专区包（.zip）").click();
  const zipPath = join(screenshots, "selected-course.zip");
  await (await exported).saveAs(zipPath);
  const plainZip = await inspectZoneZip(zipPath);
  assert.deepEqual(JSON.parse(plainZip.texts["bundle.json"]).courses.map(item => item.id), [published]);
  assert.ok(plainZip.names.includes("zone/graph.json"));
  assert.ok(!plainZip.names.some(name => name.startsWith("zone/nodes/")));
  assert.doesNotMatch(Object.values(plainZip.texts).join("\n"), /P38_PRIVATE_FIXTURE|P38_UNPUBLISHED_FIXTURE|"progress"/);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: join(screenshots, "selected-export-1280.png") });
  await page.keyboard.press("Escape");
  await share.and(page.locator(":focus")).waitFor();
  await page.getByRole("navigation", { name: "编课章节" }).getByRole("button", { name: /用状态码决定下一步/ }).click();
  await page.getByLabel("本章正文").fill("新版只改第二章。");
  await receipt.waitFor({ state: "hidden" });
  await button(page, "保存草稿").click();
  await waitDraftSaved(page);
  await button(page, "更新已发布课程").click();
  await button(page, "确认更新发布").click();
  await share.press("Enter");
  await dialog.getByText("P38 请求专区", { exact: true }).waitFor();
  assert.ok(await dialog.getByRole("checkbox", { name: /如何读懂一次 HTTP 请求/ }).isChecked());
  assert.ok(!(await dialog.getByRole("checkbox", { name: /P38 本区另一门/ }).isChecked()));
  await dialog.getByRole("checkbox", { name: /包含微课教材/ }).check();
  const materialDownload = page.waitForEvent("download");
  await button(dialog, "下载专区包（.zip）").click();
  const materialZipPath = join(screenshots, "selected-course-with-material.zip");
  await (await materialDownload).saveAs(materialZipPath);
  const materialZip = await inspectZoneZip(materialZipPath);
  assert.match(materialZip.texts["zone/nodes/root.md"], /P38 可分享教材/);
  assert.doesNotMatch(Object.values(materialZip.texts).join("\n"), /P38_PRIVATE_FIXTURE|P38_UNPUBLISHED_FIXTURE|"progress"/);
  assert.deepEqual(JSON.parse(materialZip.texts["bundle.json"]).courses.map(item => item.id), [published]);
  await page.keyboard.press("Escape");
  await share.and(page.locator(":focus")).waitFor();
  await button(receipt, "开始学习").click();
  await page.getByRole("heading", { name: "先找方法和目标", exact: true, level: 1 }).waitFor();
  await page.locator(".lesson-completed:visible").waitFor();
  await page.locator(".chapter-list").getByRole("button", { name: /用状态码决定下一步/ }).click();
  await page.getByText("新版只改第二章。", { exact: true }).waitFor();
  assert.match((await call(nodePath, undefined, "GET")).personal.markdown, /P38_PRIVATE_FIXTURE/);

  await button(page, "课程与内容").click();
  const blankZone = await makeZone("P38 空白专区");
  await button(blankZone.rail, "从 Markdown 创建").click();
  await preview();
  await page.goto(service.base + "/#/zone/agent-development/content");
  await markdown.waitFor({ state: "hidden" });
  await creatorMenu(page).waitFor();
  assert.equal(draftRequests.length, 2);
  const editZone = await makeZone("P38 图谱专区");
  await button(editZone.rail, "编辑图谱").click();
  await page.locator(".graph-editor").and(page.locator(":focus")).waitFor();
  await page.getByText("可从已保存的课程草稿提取知识点与关系。", { exact: true }).waitFor();
  await button(page, "完成编辑").click();
  assert.equal(await page.locator(".graph-creator-guide").count(), 0);
  await page.goto(service.base + `/#/zone/${editZone.id}/graph`);
  await button(page, "打开知识点学习").waitFor();
  assert.equal(await page.locator(".graph-creator-guide").count(), 0);
  await button(page, "课程与内容").click();
  const direct = await makeZone("P38 直接空白");
  await button(direct.rail, "新建阅读课").click();
  await page.getByLabel("本章正文").waitFor();
  assert.equal(await page.getByLabel("本章正文").inputValue(), "");
  assert.equal(draftRequests.at(-1).knowledgePack, direct.id);
  await verifyNativeZoom(page, service);
  await page.context().close();
  console.log("P38 keyboard menu and guide, scoped creation, optional editor hints, share preselection, failure and recovery, native 125% passed");
}

async function verifyP40(service) {
  const { execFileSync } = await import("node:child_process");
  const shots = resolve("test-results", "p40-visual");
  await mkdir(shots, { recursive: true });
  const page = await pair(service, false);
  await page.setViewportSize({ width: 1440, height: 900 });

  // 1. Built-in mini-agent intact: Monaco editor + inline page check still works.
  await page.getByRole("heading", { name: "消息与单次调用", exact: true, level: 1 }).waitFor();
  await page.locator(".code-surface .monaco-editor").waitFor();
  await button(page, "运行测试").click();
  const drawer = page.locator(".code-test-drawer");
  await drawer.waitFor();
  await drawer.getByText(/未通过 · 0 \/ 2/).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  // 2. Creator lightweight Markdown card: no python_code / multi-action AI review UI; open card (blank answer) previews & publishes cleanly.
  await button(page, "课程与内容").click();
  await creatorAction(page, "新建阅读课", true);
  await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
  await button(page, "课程设置").click();
  const settings = page.getByRole("complementary", { name: "课程设置" });
  await settings.getByLabel(/课程名称/).fill("P40 轻量题卡实战课");
  await button(settings, "关闭设置").click();

  await page.getByLabel("章节名称").fill("空列表与边界走查");
  await page.getByLabel("本章正文").fill("## 边界意识\n\n处理集合聚合前必须先检查空输入，否则会触发除零异常。");

  const questionSection = page.getByRole("region", { name: "编辑本章自测" });
  assert.equal(await button(questionSection, "添加 Python 代码题").count(), 0);
  assert.equal(await button(questionSection, "按本章目标拟题").count(), 0);
  assert.equal(await button(questionSection, "双向试跑校验").count(), 0);

  await button(questionSection, "添加自测题卡").click();
  const promptText = [
    "指出下方函数在传入空列表 `[]` 时会发生什么，并给出一种稳妥改法：",
    "",
    "```python",
    "def avg(xs):",
    "    return sum(xs) / len(xs)",
    "```",
  ].join("\n");
  await questionSection.getByLabel(/题目（Markdown）/).fill(promptText);
  // Leave reference answer blank (open-ended thinking card).
  await page.screenshot({ path: join(shots, "p40-author-card-1440.png") });

  await button(questionSection, "预览效果").click();
  const previewCard = questionSection.locator(".author-question-preview .self-test");
  await previewCard.locator(".self-test-prompt pre code").getByText(/def avg\(xs\):/).waitFor();
  assert.equal(await previewCard.locator(".monaco-editor").count(), 0);
  assert.equal(await button(previewCard, "查看参考答案").count(), 0);
  await page.screenshot({ path: join(shots, "p40-author-preview-1440.png") });
  await button(questionSection, "编辑题卡").click();

  // Author chat panel receives live unsaved chapter context by default, tracks selection & answer-only cards, and preserves opt-out across trial.
  const chatRequests = [];
  const onChatReq = (req) => {
    if (req.method() === "POST" && /\/api\/author\/drafts\/[^/]+\/tasks$/.test(req.url())) {
      const payload = req.postDataJSON();
      if (payload?.kind === "chat") chatRequests.push(payload);
    }
  };
  page.on("request", onChatReq);
  const bodyInput = page.getByLabel("本章正文");
  const selectBodyText = async (needle) => {
    await bodyInput.focus();
    await bodyInput.evaluate((el, target) => {
      const idx = el.value.indexOf(target);
      if (idx < 0) throw new Error(`missing target in chapter markdown: ${target}`);
      el.setSelectionRange(idx, idx + target.length);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }, needle);
    await page.locator(".author-selection-pill").getByText(`已选 ${needle.length} 字`).waitFor();
  };
  const selA = "检查空输入";
  const selB = "除零异常。";
  assert.equal(selA.length, 5);
  assert.equal(selB.length, 5);
  await selectBodyText(selA);

  await button(page, "问 Agent").click();
  const chatAside = page.getByRole("complementary", { name: "问 Agent" });
  const ctxToggle = chatAside.getByRole("checkbox", { name: "附带当前编辑章节" });
  assert.equal(await ctxToggle.isChecked(), true);
  await chatAside.locator(".author-chat-context-meta").getByText(/第 1 章 · 空列表与边界走查.*含选区 5 字.*含题卡.*实时草稿/).waitFor();
  await chatAside.getByLabel("编课问题").fill("帮我草拟一道关于空列表边界的轻量思考题");
  await button(chatAside, "发送编课问题").click();
  await chatAside.getByText(/已附带当前编辑的第 1 章「空列表与边界走查」.*选中片段 5 字.*当前自测题卡/).waitFor();
  await button(chatAside, "复制回答").waitFor();
  assert.equal(chatRequests.length, 1);
  assert.equal(chatRequests[0].context?.chapterTitle, "空列表与边界走查");
  assert.match(chatRequests[0].context?.chapterMarkdown ?? "", /处理集合聚合前必须先检查空输入/);
  assert.equal(chatRequests[0].context?.selectionExcerpt, selA);
  assert.match(chatRequests[0].context?.exercisePrompt ?? "", /def avg\(xs\):/);
  await page.screenshot({ path: join(shots, "p40-author-chat-context-1440.png") });

  // Same-length re-selection (5-char A -> 5-char B) must update sent selectionExcerpt.
  await selectBodyText(selB);
  await chatAside.locator(".author-chat-context-meta").getByText(/含选区 5 字/).waitFor();
  await chatAside.getByLabel("编课问题").fill("换选另一处等长片段再核对");
  await button(chatAside, "发送编课问题").click();
  await chatAside.locator(".author-chat-turn").nth(1).waitFor();
  assert.equal(chatRequests.length, 2);
  assert.equal(chatRequests[1].context?.selectionExcerpt, selB);

  // Answer-only exercise card (blank prompt) must still disclose 含题卡 & 当前自测题卡 with paragraph separation.
  await questionSection.getByLabel(/题目（Markdown）/).fill("");
  await questionSection.getByLabel(/参考答案或判分要点/).fill("先判空再计算平均值，避免 ZeroDivisionError。");
  await chatAside.locator(".author-chat-context-meta").getByText(/含题卡/).waitFor();
  await chatAside.getByLabel("编课问题").fill("仅填参考答案时帮我反推题干");
  await button(chatAside, "发送编课问题").click();
  const answerOnlyTurn = chatAside.locator(".author-chat-turn").nth(2);
  await answerOnlyTurn.waitFor();
  await answerOnlyTurn.getByText(/当前自测题卡/).waitFor();
  assert.ok((await answerOnlyTurn.locator(".author-answer p").count()) >= 2);
  assert.equal(chatRequests.length, 3);
  assert.equal(chatRequests[2].context?.exercisePrompt, "");
  assert.match(chatRequests[2].context?.exerciseAnswer ?? "", /ZeroDivisionError/);

  // Restore open-ended card (prompt filled, answer blank) for downstream publish/learning assertions.
  await questionSection.getByLabel(/题目（Markdown）/).fill(promptText);
  await questionSection.getByLabel(/参考答案或判分要点/).fill("");

  // Uncheck privacy toggle, enter trial -> return to edit: toggle remains unchecked, ghost selection cleared, context === undefined.
  await selectBodyText(selA);
  await ctxToggle.uncheck();
  await chatAside.locator(".author-chat-context-meta").getByText(/不附带草稿内容/).waitFor();
  await button(page, "试学本章").click();
  await page.locator(".author-trial").waitFor();
  assert.equal(await page.locator(".author-chat").count(), 0);
  await button(page, "返回编辑").click();
  await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
  assert.equal(await page.locator(".author-selection-pill").count(), 0);
  await button(page, "问 Agent").click();
  assert.equal(await ctxToggle.isChecked(), false);
  await chatAside.locator(".author-chat-context-meta").getByText(/不附带草稿内容/).waitFor();
  await chatAside.getByLabel("编课问题").fill("不附带草稿时只问一个通用概念");
  await button(chatAside, "发送编课问题").click();
  await chatAside.locator(".author-chat-turn").nth(3).waitFor();
  assert.equal(chatRequests.length, 4);
  assert.equal(chatRequests[3].context, undefined);
  await ctxToggle.check();
  const metaAfterRecheck = await chatAside.locator(".author-chat-context-meta").textContent();
  assert.doesNotMatch(metaAfterRecheck ?? "", /含选区/);
  page.off("request", onChatReq);
  await button(chatAside, "返回正文").click();

  await button(page, "保存草稿").click();
  await waitDraftSaved(page);
  await button(page, "发布到本机").click();
  await page.locator('.author-publish-card[data-state="ready"]').waitFor();
  await button(page, "确认发布").click();
  await page.getByText("课程已发布到本机。", { exact: true }).waitFor();
  await button(page, "开始学习").click();

  // 3. Learner view: shared Markdown code card (distinct background, NO Monaco), monospace Tab toggle, open-ended static review with honesty boundary.
  await page.getByRole("heading", { name: "空列表与边界走查", exact: true, level: 1 }).waitFor();
  const selfTest = page.locator(".self-test");
  await selfTest.locator(".self-test-prompt pre code").getByText(/def avg\(xs\):/).waitFor();
  assert.equal(await page.locator(".monaco-editor").count(), 0);
  assert.equal(await button(page, "运行测试").count(), 0);
  assert.equal(await button(selfTest, "查看参考答案").count(), 0);
  const codeCardBg = await selfTest.locator(".self-test-prompt pre").evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.equal(codeCardBg, "rgb(241, 239, 233)");

  const modeBtn = selfTest.locator(".self-test-mode-btn");
  assert.equal(await modeBtn.getAttribute("aria-pressed"), "true");
  await selfTest.locator(".self-test-count").getByText("0 / 3,000 字", { exact: true }).waitFor();
  const answerInput = selfTest.getByLabel("我的作答");
  await answerInput.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.type("if not xs: return 0.0 # 空列表直接返回默认值避免 ZeroDivisionError");
  assert.match(await answerInput.inputValue(), /^    if not xs:/);

  await button(selfTest, "请导师点评").click();
  const tutor = page.locator(".mentor");
  await tutor.getByText(/静态点评不等于代码实际运行验证/).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(shots, "p40-learner-open-card-1440.png") });

  // P42-0 R3: 2,000-char answer sends intact without truncation; 3,100-char answer keeps full input, alerts & disables submit.
  const longAnswer2000 = "边界排查说明：" + "答".repeat(1993);
  assert.equal(longAnswer2000.length, 2000);
  await answerInput.fill(longAnswer2000);
  await selfTest.locator(".self-test-count").getByText("2,000 / 3,000 字", { exact: true }).waitFor();
  let capturedSelfTestRun = null;
  const onSelfTestRun = (req) => {
    if (req.url().endsWith("/api/runs") && req.method() === "POST") {
      capturedSelfTestRun = req.postDataJSON();
    }
  };
  page.on("request", onSelfTestRun);
  await button(selfTest, "请导师点评").click();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText(/已完成/).waitFor();
  page.off("request", onSelfTestRun);
  assert.equal(capturedSelfTestRun?.coachAction, "self_test_review");
  assert.equal(capturedSelfTestRun?.question?.length, 2000);

  const overAnswer3100 = "超".repeat(3100);
  await answerInput.fill(overAnswer3100);
  assert.equal((await answerInput.inputValue()).length, 3100);
  await selfTest.locator(".self-test-count.is-over").getByText("3,100 / 3,000 字", { exact: true }).waitFor();
  await selfTest.getByRole("alert").getByText("当前作答已超过 3,000 字上限，请精简后再请导师点评（已保留你的完整输入）。", { exact: true }).waitFor();
  assert.equal(await button(selfTest, "请导师点评").isDisabled(), true);

  await page.setViewportSize({ width: 1280, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(shots, "p40-learner-open-card-1280.png") });
  await page.setViewportSize({ width: 1440, height: 900 });

  // 4. Add Markdown reference answer, re-publish, verify collapsible reference renders Markdown cleanly.
  await button(page, "课程与内容").click();
  const draftRow = (await openContentTask(page, "编课草稿")).locator(".course-row").filter({ hasText: "P40 轻量题卡实战课" });
  await button(draftRow, "继续编课").click();
  await page.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
  await page.getByLabel(/参考答案或判分要点/).fill("1. 传入 `[]` 会触发 `ZeroDivisionError`。\n2. 可先判空并返回默认值或抛出明确的 `ValueError`。");
  await button(page, "保存草稿").click();
  await waitDraftSaved(page);
  await button(page, "更新已发布课程").click();
  await button(page, "确认更新发布").click();
  await button(page, "开始学习").click();
  await page.getByRole("heading", { name: "空列表与边界走查", exact: true, level: 1 }).waitFor();
  const refBtn = button(page.locator(".self-test"), "查看参考答案");
  assert.equal(await refBtn.getAttribute("aria-expanded"), "false");
  await refBtn.click();
  const refRegion = page.getByRole("region", { name: "参考答案与判分要点" });
  await refRegion.locator("code").filter({ hasText: "ZeroDivisionError" }).waitFor();

  // 5. Legacy v1.3.0 .devlearn-zone.zip with python_code/starterCode/testCode/rationale/hasPythonExercise imports with zero errors & renders downgraded Markdown card.
  const tmpZipDir = await mkdtemp(join(tmpdir(), "devlearn-p40-legacy-"));
  const legacyZipPath = join(tmpZipDir, "legacy-v130.devlearn-zone.zip");
  try {
    const pyScript = [
      "import hashlib, json, sys, zipfile",
      "out = sys.argv[1]",
      "files = {",
      "  'zone/graph.json': json.dumps({'title':'旧包兼容专区','version':'1.0.0','summary':'v1.3.0 格式兼容验证','nodes':[{'id':'n1','title':'安全求和','type':'concept','summary':'空列表防护'}],'edges':[],'sources':{}}, ensure_ascii=False),",
      "  'courses/legacy-py/manifest.json': json.dumps({'id':'legacy-py','title':'旧版 Python 题降级课','version':'1.0.0','source':'历史导出','rights':'MIT','knowledgePack':'legacy-p40-zone','knowledgeVersion':'1.0.0','starter':'starter/reading.txt','question':'哪里会出错？','lessons':[{'id':'safe-sum','title':'安全求和降级章','objective':'处理空列表','document':'lessons/safe-sum.md','knowledgeIds':['n1'],'feedback':'检查空列表','exercise':{'kind':'python_code','prompt':'实现 `safe_sum(nums)` 返回元素之和。','starterCode':'def safe_sum(nums):\\n    raise NotImplementedError\\n','testCode':'def test_empty():\\n    assert safe_sum([]) == 0\\n','answer':'```python\\ndef safe_sum(nums):\\n    return sum(nums) if nums else 0\\n```','rationale':'先判空再求和。','transferPrompt':'若含 None 呢？','transferPoints':'校验类型'}}]}, ensure_ascii=False),",
      "  'courses/legacy-py/starter/reading.txt': 'legacy starter',",
      "  'courses/legacy-py/lessons/safe-sum.md': '## 旧课正文\\n\\n旧包兼容测试正文。',",
      "}",
      "checksums = {k: hashlib.sha256(v.encode('utf-8')).hexdigest() for k, v in files.items()}",
      "bundle = {'schemaVersion':1,'bundleId':'legacy-p40-bundle','zoneId':'legacy-p40-zone','title':'旧包兼容专区','version':'1.0.0','summary':'v1.3.0 格式兼容验证','author':'tester','license':'MIT','exportedAt':'2026-12-20T00:00:00Z','tags':['legacy'],'courses':[{'id':'legacy-py','title':'旧版 Python 题降级课','version':'1.0.0','lessonCount':1,'hasPythonExercise':True}],'filesSha256':checksums}",
      "with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zf:",
      "  zf.writestr('bundle.json', json.dumps(bundle, ensure_ascii=False))",
      "  for k, v in files.items(): zf.writestr(k, v.encode('utf-8'))",
    ].join("\n");
    const pyBin = resolve("backend", ".venv", "Scripts", "python.exe");
    execFileSync(pyBin, ["-c", pyScript, legacyZipPath], { stdio: "pipe" });

    await button(page, "课程与内容").click();
    await creatorAction(page, "导入已有内容");
    const importPanel = page.getByRole("region", { name: "导入专区包" });
    await importPanel.waitFor();
    await importPanel.locator('input[type="file"]').setInputFiles(legacyZipPath);
    const previewBox = importPanel.locator(".bundle-import-preview");
    await previewBox.waitFor();
    await previewBox.getByText("旧包兼容专区", { exact: true }).waitFor();
    assert.equal(await previewBox.getByText(/Python 代码自测题/).count(), 0);
    await button(previewBox, "确认导入专区").click();
    await importPanel.getByText(/专区已导入：旧包兼容专区/).waitFor();
    await button(importPanel, "立即进入图谱").click();
    await page.getByRole("button", { name: "学习", exact: true }).click();
    await page.getByRole("heading", { name: "安全求和降级章", exact: true, level: 1 }).waitFor();
    const legacyCard = page.locator(".self-test");
    await legacyCard.locator(".self-test-prompt pre code").getByText(/def safe_sum\(nums\):/).waitFor();
    assert.equal(await page.locator(".monaco-editor").count(), 0);
    await button(legacyCard, "查看参考答案").click();
    const legacyRef = page.getByRole("region", { name: "参考答案与判分要点" });
    await legacyRef.getByText(/先判空再求和/).waitFor();
    await page.screenshot({ path: join(shots, "p40-legacy-downgrade-1440.png") });
  } finally {
    await rm(tmpZipDir, { recursive: true, force: true });
  }

  // 6. Native 125% zoom & zero horizontal overflow check on lightweight Markdown card and author chat panel.
  const zoomCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25 });
  try {
    await zoomCtx.addCookies(await page.context().cookies());
    const zPage = await zoomCtx.newPage();
    await zPage.goto(service.base + "/#/zone/legacy-p40-zone/course/legacy-py/safe-sum");
    await zPage.getByRole("heading", { name: "安全求和降级章", exact: true, level: 1 }).waitFor();
    await zPage.locator(".self-test-prompt pre code").getByText(/def safe_sum\(nums\):/).waitFor();
    assert.ok(await zPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await zPage.screenshot({ path: join(shots, "p40-learner-125pct.png") });

    // Open author editor & "问 Agent" under 125% zoom; verify context toggle and send button remain visible, clickable & unclipped.
    await zPage.goto(service.base + "/#/zone/agent-development");
    await button(zPage, "课程与内容").click();
    const zDraftRow = (await openContentTask(zPage, "编课草稿")).locator(".course-row").filter({ hasText: "P40 轻量题卡实战课" });
    await button(zDraftRow, "继续编课").click();
    await zPage.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
    await button(zPage, "问 Agent").click();
    const zChat = zPage.getByRole("complementary", { name: "问 Agent" });
    const zToggle = zChat.getByRole("checkbox", { name: "附带当前编辑章节" });
    const zInput = zChat.getByLabel("编课问题");
    const zSend = button(zChat, "发送编课问题");
    await zToggle.waitFor();
    assert.ok(await zToggle.isVisible());
    assert.ok(await zSend.isVisible());
    // Stress textarea height resize against max-height: 180px protection.
    await zInput.evaluate((el) => { el.style.height = "320px"; });
    const zMetrics = await zPage.evaluate(() => {
      const aside = document.querySelector(".author-chat");
      const toggle = aside?.querySelector(".author-chat-context-toggle input")?.getBoundingClientRect();
      const textarea = aside?.querySelector(".author-chat-composer textarea")?.getBoundingClientRect();
      const send = Array.from(aside?.querySelectorAll("button") ?? []).find((b) => b.textContent?.includes("发送编课问题"))?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        innerWidth,
        innerHeight,
        textareaHeight: textarea?.height ?? 0,
        toggleInView: Boolean(toggle && toggle.top >= 0 && toggle.left >= 0 && toggle.bottom <= innerHeight && toggle.right <= innerWidth),
        sendInView: Boolean(send && send.top >= 0 && send.left >= 0 && send.bottom <= innerHeight && send.right <= innerWidth),
      };
    });
    assert.equal(zMetrics.overflow, false, JSON.stringify(zMetrics));
    assert.ok(zMetrics.textareaHeight <= 181, `expected textarea clamped to <= 180px, got ${JSON.stringify(zMetrics)}`);
    assert.equal(zMetrics.toggleInView, true, JSON.stringify(zMetrics));
    assert.equal(zMetrics.sendInView, true, JSON.stringify(zMetrics));
    await zInput.fill("125% 缩放下验证发送按钮可点击");
    await zSend.click();
    await zChat.locator(".author-chat-turn").first().waitFor();
    await zPage.screenshot({ path: join(shots, "p40-author-chat-125pct.png") });
  } finally {
    await zoomCtx.close();
  }

  await page.context().close();
  console.log("P40 lightweight Markdown exercise card, open-answer publish, static review honesty, legacy v1.3.0 ZIP downgrade, built-in mini-agent & 125% zoom passed");
}

async function verifyP41(service) {
  const shots = resolve("test-results", "p41-visual");
  await mkdir(shots, { recursive: true });
  const stubKey = "p41-e2e-local-stub-key";
  const seenStubBodies = [];

  const stubServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.headers.authorization !== `Bearer ${stubKey}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "stub-p41" }] }));
        return;
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404);
        res.end();
        return;
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      seenStubBodies.push(parsed);
      const sysText = (parsed.messages ?? [])
        .filter((m) => m.role === "system" || m.role === "developer")
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
      let content = "已收到你的提问。记住先明确本次不做边界，再列出可重复验证的检查项。";
      if (sysText.includes("个人知识库 Wiki 整理助手")) {
        content = JSON.stringify({
          kind: "wiki",
          markdown: [
            "## 核心直觉",
            "",
            "先锁定任务边界与验收标准，再交给编码代理执行。",
            "",
            "## 我踩过的坑",
            "",
            "曾经漏写验收条件导致 AI 顺手改动无关模块。",
            "",
            "## 与前置概念的区别",
            "",
            "编码代理负责执行循环，而规格文档负责约束边界与验收口径。",
            "",
            "## 实战备忘",
            "",
            "每次派工前核对：目标、本次不做、可观察检查命令。",
          ].join("\n"),
          summary: "已整合当前知识点的记忆卡片，整理为 4 段结构化个人 Wiki。",
          gaps: ["后续可补充真实项目中的一次返工复盘"],
        });
      } else if (sysText.includes("context summarization assistant")) {
        content = [
          "## 已理解的概念",
          "- 已理解规格说明需要明确「本次不做」与「可观察验收条件」。",
          "## 误解与卡点（附章节）",
          "- 第 1 章曾遗漏可观察验收条件，易导致验证含糊。",
          "## 提示进度",
          "- 已完成自测点评与二次追问。",
          "## 学习者表述过的思路或假设",
          "- 认为写清非目标能防止 AI 改无关文件。",
          "## 引用过的源码或知识点",
          "- coding-agent、spec-driven。",
          "## 下一步待验证",
          "- 尝试为下一章写出一条可自动执行的检查命令。",
        ].join("\n");
      } else if (sysText.includes("本章自测题卡")) {
        content = "你准确抓住了「本次不做」能防止 AI 越界改动。还遗漏了关键一点：必须写清可观察验收条件，才能把完成标准转化为可重复验证的检查项。";
      }
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
      res.write(`data: ${JSON.stringify({ id: "cmpl-p41", object: "chat.completion.chunk", created: 1700000000, model: "stub-p41", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: "cmpl-p41", object: "chat.completion.chunk", created: 1700000000, model: "stub-p41", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 140, completion_tokens: 68, total_tokens: 208 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((resolveListen) => stubServer.listen(0, "127.0.0.1", resolveListen));
  const stubPort = stubServer.address().port;
  const page = await pair(service, false);
  page.setDefaultTimeout(15000);

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Configure local 127.0.0.1 OpenAI-compatible stub in Tutor Settings.
    const cfgStatus = await page.evaluate(async ({ port, key }) => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const r = await fetch("/api/settings/tutor", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({
          provider: "custom",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          modelId: "stub-p41",
          apiKey: key,
        }),
      });
      return r.status;
    }, { port: stubPort, key: stubKey });
    assert.equal(cfgStatus, 200);

    // 1. Open Vibe Coding starter chapter 1 (has lightweight self-test card & links vibe-coding -> uses -> coding-agent).
    await page.goto(service.base + "/#/zone/vibe-coding/course/vibe-coding-starter/spec-first");
    await page.getByRole("heading", { name: "用清晰规格启动 AI 协作", exact: true, level: 1 }).waitFor();
    const tutor = page.locator(".tutor");
    await tutor.getByLabel("调用方式").selectOption("real");

    const selfTest = page.locator(".self-test");
    await selfTest.locator("textarea").fill("写清楚本次不做可以防止 AI 乱改无关文件。");
    await button(selfTest, "请导师点评").click();
    const latestTurn = tutor.locator('.tutor-turn[data-latest="true"]');
    await latestTurn.getByText(/已完成/).waitFor();
    await latestTurn.getByText(/可观察验收条件/).waitFor();

    // Save misconception card from self_test_review reply, binding to coding-agent (1-hop prereq of vibe-coding!).
    await button(latestTurn, "存为误区卡片").click();
    let dialog = page.getByRole("dialog", { name: "保存为记忆卡片" });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("button", { name: "误区纠偏" }).getAttribute("aria-pressed"), "true");
    await dialog.locator('input[type="text"]').fill("规格遗漏验收条件");
    await dialog.getByRole("button", { name: "保存卡片" }).click();
    await dialog.waitFor({ state: "detached" });
    await tutor.locator(".tutor-memory-toast").getByText(/已保存误区纠偏卡片/).waitFor();

    // 2. Select snippet inside real tutor reply -> floating popover "存为记忆卡片" (bind to coding-agent via API or select).
    const responseBox = latestTurn.locator(".tutor-response");
    await responseBox.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const idx = node.textContent?.indexOf("可观察验收条件") ?? -1;
        if (idx >= 0) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + "可观察验收条件".length);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          break;
        }
      }
    });
    const floatBar = tutor.locator(".tutor-save-selection-popover");
    await floatBar.waitFor();
    await button(floatBar, "存为记忆卡片").click();
    dialog = page.getByRole("dialog", { name: "保存为记忆卡片" });
    await dialog.waitFor();
    await dialog.locator('input[type="text"]').fill("划词摘记：先写验收口径");
    await dialog.getByRole("button", { name: "保存卡片" }).click();
    await dialog.waitFor({ state: "detached" });

    // Seed a direct misconception card on coding-agent (1-hop prereq of vibe-coding) to exercise 1-hop graph RAG clearly.
    await page.evaluate(async () => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const r = await fetch("/api/memory/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({
          kind: "misconception",
          packId: "vibe-coding",
          nodeId: "coding-agent",
          title: "代理前置误区：未锁边界",
          content: "直接把模糊需求丢给编码代理，容易导致顺手重构无关文件。",
          source: "manual",
        }),
      });
      if (!r.ok) throw new Error("seed coding-agent card failed: " + r.status);
    });

    // Offline reply MUST disable saving to memory cards!
    await tutor.getByLabel("调用方式").selectOption("simulated");
    await tutor.getByLabel("导师问题").fill("离线模式测试禁存卡片");
    await button(tutor, "发送提问").click();
    await tutor.locator('.tutor-turn[data-latest="true"]').getByText("离线示例 · 已完成", { exact: true }).waitFor();
    assert.equal(await button(tutor.locator('.tutor-turn[data-latest="true"]'), "存为记忆卡片").isDisabled(), true);
    await tutor.getByLabel("调用方式").selectOption("real");

    // 3. Open "我的知识库" from left rail -> verify URL, cards, 2-char Chinese FTS5 search, filters, and create global preference card.
    await button(page, "我的知识库").click();
    await page.waitForFunction(() => window.location.hash === "#/zone/vibe-coding/memory");
    const vault = page.getByRole("region", { name: "我的知识库" });
    await vault.getByText("规格遗漏验收条件").waitFor();
    await vault.getByText("划词摘记：先写验收口径").waitFor();
    await vault.getByText("代理前置误区：未锁边界").waitFor();

    const searchInput = vault.getByLabel("搜索记忆卡片与个人 Wiki");
    await searchInput.fill("验收");
    await vault.getByText("代理前置误区：未锁边界").waitFor({ state: "detached" });
    await vault.getByText("规格遗漏验收条件").waitFor();
    await vault.getByLabel("清空搜索").click();
    await vault.getByText("代理前置误区：未锁边界").waitFor();

    await button(vault, "活跃误区").click();
    await vault.getByText("划词摘记：先写验收口径").waitFor({ state: "detached" });
    await vault.getByText("规格遗漏验收条件").waitFor();
    await vault.locator(".mem-filter-pill").first().click();
    await vault.getByText("划词摘记：先写验收口径").waitFor();

    await button(vault, "+ 新建记忆卡片").click();
    dialog = page.getByRole("dialog", { name: "保存为记忆卡片" });
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "学习约束" }).click();
    await dialog.getByText(/学习约束全局生效/).waitFor();
    await dialog.locator('input[type="text"]').fill("偏好先给最小反例");
    await dialog.locator("textarea").fill("讲解边界条件时先给 1 个最小反例。");
    await dialog.getByRole("button", { name: "保存卡片" }).click();
    await dialog.waitFor({ state: "detached" });
    await vault.getByText("偏好先给最小反例").waitFor();

    // P42-0 R5: Verify kind-specific status labels and action semantics across misconception / insight / preference cards.
    const miscCard = vault.locator(".mem-card").filter({ hasText: "规格遗漏验收条件" });
    await miscCard.locator(".mem-status-badge").getByText("待纠偏", { exact: true }).waitFor();
    assert.equal(await miscCard.getByRole("button", { name: "标为已掌握", exact: true }).count(), 1);

    const insightCard = vault.locator(".mem-card").filter({ hasText: "划词摘记：先写验收口径" });
    await insightCard.locator(".mem-status-badge").getByText("生效中", { exact: true }).waitFor();
    assert.equal(await insightCard.getByRole("button", { name: "标为已掌握", exact: true }).count(), 0);
    assert.equal(await insightCard.getByRole("button", { name: "归档", exact: true }).count(), 1);

    const prefCard = vault.locator(".mem-card").filter({ hasText: "偏好先给最小反例" });
    await prefCard.locator(".mem-status-badge").getByText("生效中", { exact: true }).waitFor();
    assert.equal(await prefCard.getByRole("button", { name: "标为已掌握", exact: true }).count(), 0);
    assert.equal(await prefCard.getByRole("button", { name: "归档", exact: true }).count(), 0);
    await prefCard.getByRole("button", { name: "停用", exact: true }).click();
    await prefCard.locator(".mem-status-badge").getByText("已停用", { exact: true }).waitFor();
    await prefCard.getByRole("button", { name: "启用", exact: true }).click();
    await prefCard.locator(".mem-status-badge").getByText("生效中", { exact: true }).waitFor();
    await page.screenshot({ path: join(shots, "p41-memory-vault-1440.png") });

    // 4. Jump from coding-agent card node chip into NodeStudy "我的笔记" -> AI synthesize Wiki -> verify Diff & R1 live staleness -> resynthesize -> confirm write!
    const codingAgentCard = vault.locator(".mem-card").filter({ hasText: "代理前置误区：未锁边界" });
    await codingAgentCard.locator(".mem-node-chip").click();
    await page.getByRole("tab", { name: /我的笔记/, selected: true }).waitFor();
    await page.getByText("关联记忆卡片（1）").waitFor();
    await page.locator(".wiki-mini-card .mem-status-badge").getByText("待纠偏", { exact: true }).waitFor();
    const beforeNodeState = await page.evaluate(async () =>
      (await fetch("/api/knowledge/nodes/vibe-coding/coding-agent")).json());

    await page.locator(".wiki-mode-select").selectOption("real");
    await button(page, "AI 整理为个人 Wiki").click();
    const diffPanel = page.getByRole("region", { name: "个人 Wiki 整理预览" });
    await diffPanel.waitFor();
    await diffPanel.getByText(/## 核心直觉/).waitFor();
    await diffPanel.locator(".wiki-diff-line.is-add").first().waitFor();

    // Before clicking confirm, DB personal note & material MUST remain untouched!
    const midNodeState = await page.evaluate(async () =>
      (await fetch("/api/knowledge/nodes/vibe-coding/coding-agent")).json());
    assert.equal(midNodeState.personal.markdown, beforeNodeState.personal.markdown);
    assert.equal(midNodeState.markdown, beforeNodeState.markdown);
    await diffPanel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, "p41-wiki-diff-1440.png") });

    // P42-0 R1: Append a tutor note while Wiki diff preview is open -> preview MUST become stale, alert & disable overwrite!
    await tutor.getByLabel("调用方式").selectOption("real");
    await tutor.getByLabel("导师问题").fill("给 coding-agent 补一条边界摘记");
    await button(tutor, "发送提问").click();
    const nodeTurn = tutor.locator('.tutor-turn[data-latest="true"]');
    await nodeTurn.getByText(/已完成/).waitFor();
    await button(nodeTurn, "存为笔记").click();
    await nodeTurn.getByText(/已存笔记/).waitFor();
    await diffPanel.getByRole("alert").getByText("整理期间你的笔记已更新，请重新整理，以保留最新内容。", { exact: true }).waitFor();
    assert.equal(await button(diffPanel, "确认写入我的笔记").isDisabled(), true);

    // Click "重新整理" to obtain a fresh revision bound to the updated note, then confirm write!
    await button(diffPanel, "重新整理").click();
    await diffPanel.getByRole("alert").waitFor({ state: "detached" });
    assert.equal(await button(diffPanel, "确认写入我的笔记").isDisabled(), false);

    await button(diffPanel, "确认写入我的笔记").click();
    await diffPanel.waitFor({ state: "detached" });
    await page.getByText(/已将整理后的个人 Wiki 写入「我的笔记」/).waitFor();
    await page.reload();
    await page.getByRole("tab", { name: /我的笔记/ }).click();
    await page.locator(".node-study-personal").getByText(/先锁定任务边界与验收标准/).waitFor();
    const afterNodeState = await page.evaluate(async () =>
      (await fetch("/api/knowledge/nodes/vibe-coding/coding-agent")).json());
    assert.equal(afterNodeState.markdown, beforeNodeState.markdown);
    assert.match(afterNodeState.personal.markdown, /## 实战备忘/);

    // 5. Return to vibe-coding-starter chapter 1 -> verify collapsed attachments summary -> ask real question -> verify R4/R5 citations bar!
    await page.goto(service.base + "/#/zone/vibe-coding/course/vibe-coding-starter/spec-first");
    await page.getByRole("heading", { name: "用清晰规格启动 AI 协作", exact: true, level: 1 }).waitFor();
    await tutor.getByLabel("调用方式").selectOption("real");
    // P42-0 R5: Collapsed "本轮附带" summary must explicitly mention "个人知识库" when toggle is on.
    const attachmentsSummary = tutor.locator(".tutor-attachments summary");
    assert.match((await attachmentsSummary.textContent()) ?? "", /本轮附带 · .*个人知识库/);

    await tutor.getByLabel("导师问题").fill("给编码代理写规格前最容易漏掉什么？");
    await button(tutor, "发送提问").click();
    const ragTurn = tutor.locator('.tutor-turn[data-latest="true"]');
    await ragTurn.getByText(/已完成/).waitFor();
    const hitsBar = ragTurn.locator(".tutor-memory-hits");
    await hitsBar.waitFor();
    // P42-0 R4: Citation button uses "本轮已附带 N 条个人知识".
    const hitsToggle = hitsBar.locator(".tutor-memory-hits-toggle");
    assert.match((await hitsToggle.textContent()) ?? "", /本轮已附带 \d+ 条个人知识/);
    await hitsToggle.click();
    await hitsBar.getByText("学习约束").waitFor();
    await hitsBar.getByText(/前置误区|本节误区/).first().waitFor();
    // P42-0 R5: In TutorKnowledgeHitsBar, preference shows "停用" (never "标为已掌握"); insight shows no "标为已掌握".
    const prefHit = hitsBar.locator(".tutor-memory-hit-item").filter({ hasText: "偏好先给最小反例" });
    assert.equal(await prefHit.getByRole("button", { name: "停用", exact: true }).count(), 1);
    assert.equal(await prefHit.getByRole("button", { name: "标为已掌握", exact: true }).count(), 0);
    const insightHit = hitsBar.locator(".tutor-memory-hit-item").filter({ hasText: "划词摘记：先写验收口径" });
    if (await insightHit.count()) {
      assert.equal(await insightHit.getByRole("button", { name: "标为已掌握", exact: true }).count(), 0);
    }
    await hitsBar.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, "p41-tutor-rag-1440.png") });

    // Mark first active misconception hit card resolved inline.
    const resolveBtn = hitsBar.getByRole("button", { name: "标为已掌握", exact: true }).first();
    await resolveBtn.click();
    await hitsBar.getByText("已掌握").first().waitFor();

    // Uncheck "结合我的知识库" -> verify collapsed summary drops "个人知识库", usePersonalKnowledge === false & zero citations bar.
    const pkCheckbox = tutor.getByRole("checkbox", { name: "结合我的知识库" });
    if (!(await pkCheckbox.isVisible())) {
      await attachmentsSummary.click();
    }
    await pkCheckbox.uncheck();
    assert.doesNotMatch((await attachmentsSummary.textContent()) ?? "", /个人知识库/);
    let capturedBody = null;
    const reqHandler = (req) => {
      if (req.url().endsWith("/api/runs") && req.method() === "POST") {
        capturedBody = req.postDataJSON();
      }
    };
    page.on("request", reqHandler);
    await tutor.getByLabel("导师问题").fill("关闭知识库后直接解释规格要点");
    await button(tutor, "发送提问").click();
    const noRagTurn = tutor.locator('.tutor-turn[data-latest="true"]');
    await noRagTurn.getByText(/已完成/).waitFor();
    page.off("request", reqHandler);
    assert.equal(capturedBody?.usePersonalKnowledge, false);
    assert.equal(await noRagTurn.locator(".tutor-memory-hits").count(), 0);
    await pkCheckbox.check();
    assert.match((await attachmentsSummary.textContent()) ?? "", /个人知识库/);

    // 6. Click "整理一下" -> real compaction via 127.0.0.1 stub -> Working Memory Card renders, expands 6 sections, and opens capture dialog!
    await button(tutor, "整理一下").click();
    const wmCard = tutor.getByRole("region", { name: "工作记忆卡" });
    await wmCard.waitFor();
    await wmCard.locator(".tutor-wm-toggle").click();
    await wmCard.getByText(/已理解的概念/).waitFor();
    await wmCard.getByText(/下一步待验证/).waitFor();
    await button(wmCard, "沉淀为记忆卡片").click();
    dialog = page.getByRole("dialog", { name: "保存为记忆卡片" });
    await dialog.waitFor();
    assert.match(await dialog.locator("textarea").inputValue(), /已理解的概念/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    // 7. 125% zoom check on MemoryVault & Tutor rail (zero horizontal overflow, visible clickable controls).
    const zoomCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25 });
    try {
      await zoomCtx.addCookies(await page.context().cookies());
      const zPage = await zoomCtx.newPage();
      await zPage.goto(service.base + "/#/zone/vibe-coding/memory");
      const zVault = zPage.getByRole("region", { name: "我的知识库" });
      await zVault.waitFor();
      await zVault.getByText("规格遗漏验收条件").waitFor();
      await button(zVault, "全部专区").click();
      await zVault.getByText("偏好先给最小反例").waitFor();
      const vaultOverflow = await zPage.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      assert.equal(vaultOverflow, false, "MemoryVault overflowed horizontally at 125% zoom");
      await zPage.screenshot({ path: join(shots, "p41-memory-125pct.png") });

      await zPage.goto(service.base + "/#/zone/vibe-coding/course/vibe-coding-starter/spec-first");
      await zPage.getByRole("heading", { name: "用清晰规格启动 AI 协作", exact: true, level: 1 }).waitFor();
      const zTutor = zPage.locator(".tutor");
      const zCompactBtn = button(zTutor, "整理一下");
      await zCompactBtn.waitFor();
      const zMetrics = await zPage.evaluate(() => {
        const compactBtn = Array.from(document.querySelectorAll(".tutor button"))
          .find((b) => b.textContent?.includes("整理一下"))?.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          compactVisible: Boolean(compactBtn && compactBtn.top >= 0 && compactBtn.left >= 0 && compactBtn.right <= innerWidth && compactBtn.bottom <= innerHeight),
        };
      });
      assert.equal(zMetrics.overflow, false, JSON.stringify(zMetrics));
      assert.equal(zMetrics.compactVisible, true, JSON.stringify(zMetrics));
    } finally {
      await zoomCtx.close();
    }

    assert.ok(seenStubBodies.length >= 4, `expected local stub to serve real calls, got ${seenStubBodies.length}`);
  } finally {
    await page.context().close();
    stubServer.closeAllConnections?.();
    await new Promise((resolveClose) => stubServer.close(resolveClose));
  }
  console.log("P41 personal knowledge vault, card capture, FTS5 search, personal wiki diff, hybrid RAG citations, manual compaction working memory & 125% zoom passed");
}

async function verifyP42B(service) {
  const shots = resolve("test-results", "p42-visual");
  await mkdir(shots, { recursive: true });
  const stubKey = "p42b-e2e-local-stub-key";
  let stubRequests = 0;
  let scenario = "429_then_200";
  let scenarioAttempt = 0;
  let releaseGated = null;
  const seenPrompts = [];

  const sendSseChunk = (res, content, finishReason = null, usage = null) => {
    const chunk = {
      id: "cmpl-p42b",
      object: "chat.completion.chunk",
      created: 1700000000,
      model: "stub-p42b",
      choices: [{ index: 0, delta: finishReason ? {} : { role: "assistant", content }, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    };
    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  };

  const stubServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.headers.authorization !== `Bearer ${stubKey}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "401 Unauthorized" } }));
        return;
      }
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "stub-p42b" }] }));
        return;
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404);
        res.end();
        return;
      }
      stubRequests += 1;
      scenarioAttempt += 1;
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const userMsgs = (parsed.messages ?? []).filter((m) => m.role === "user");
      const lastUser = userMsgs.length ? String(userMsgs[userMsgs.length - 1].content ?? "") : "";
      seenPrompts.push(lastUser);

      if (scenario === "429_then_200") {
        if (scenarioAttempt === 1) {
          res.writeHead(429, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "429 rate limit exceeded" } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
        sendSseChunk(res, "429 重试后恢复完整回答。");
        sendSseChunk(res, "", "stop", { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 });
        res.end("data: [DONE]\n\n");
        return;
      }
      if (scenario === "401") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "401 Unauthorized: invalid api key" } }));
        return;
      }
      if (scenario === "drop_then_ok") {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
        if (scenarioAttempt === 1) {
          sendSseChunk(res, "这是断流前已经输出的前半段内容。");
          setTimeout(() => res.destroy(new Error("simulated drop")), 80);
          return;
        }
        sendSseChunk(res, "点击重试后完整生成的新回复。");
        sendSseChunk(res, "", "stop", { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 });
        res.end("data: [DONE]\n\n");
        return;
      }
      if (scenario === "slow_then_interrupt") {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
        if (scenarioAttempt === 1) {
          sendSseChunk(res, "慢速流式前半句…");
          const timer = setTimeout(() => {
            if (!res.destroyed) {
              sendSseChunk(res, "不应该自然结束");
              sendSseChunk(res, "", "stop");
              res.end("data: [DONE]\n\n");
            }
          }, 15_000);
          res.on("close", () => clearTimeout(timer));
          return;
        }
        sendSseChunk(res, "打断改问成功收到的回复。");
        sendSseChunk(res, "", "stop", { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 });
        res.end("data: [DONE]\n\n");
        return;
      }
      if (scenario === "gated_slow") {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
        if (scenarioAttempt === 1) {
          sendSseChunk(res, "第一问进行中…");
          const finishSlow = () => {
            if (res.destroyed || res.writableEnded) return;
            sendSseChunk(res, "第一问已完成。");
            sendSseChunk(res, "", "stop", { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 });
            res.end("data: [DONE]\n\n");
          };
          releaseGated = finishSlow;
          res.on("close", () => { if (releaseGated === finishSlow) releaseGated = null; });
          return;
        }
        sendSseChunk(res, "排队后的第二问已自动发送并完成。");
        sendSseChunk(res, "", "stop", { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 });
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
      sendSseChunk(res, "默认回复。");
      sendSseChunk(res, "", "stop");
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((resolveListen) => stubServer.listen(0, "127.0.0.1", resolveListen));
  const stubPort = stubServer.address().port;
  const page = await pair(service, false);
  page.setDefaultTimeout(15000);
  const runConflicts = [];
  page.on("response", (resp) => {
    if (resp.url().includes("/api/runs") && resp.status() === 409) {
      runConflicts.push(resp.url());
    }
  });

  const checkNoOverflow = async (label) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `${label}: horizontal overflow detected`);
  };

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const cfgStatus = await page.evaluate(async ({ port, key }) => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const r = await fetch("/api/settings/tutor", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({
          provider: "custom",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          modelId: "stub-p42b",
          apiKey: key,
        }),
      });
      return r.status;
    }, { port: stubPort, key: stubKey });
    assert.equal(cfgStatus, 200);

    await page.goto(service.base + "/#/zone/agent-development/course/mini-agent/messages");
    await page.getByRole("heading", { name: "消息与单次调用", exact: true, level: 1 }).waitFor();
    const tutor = page.locator(".tutor");
    await tutor.getByLabel("调用方式").selectOption("real");
    const textarea = tutor.getByLabel("导师问题");
    const latestTurn = tutor.locator('.tutor-turn[data-latest="true"]');

    // 1. 429 -> 200 shows retry banner and recovers in exactly 2 HTTP requests.
    scenario = "429_then_200";
    scenarioAttempt = 0;
    const reqBefore429 = stubRequests;
    await textarea.fill("请解释消息列表为什么需要保留历史？");
    await button(tutor, "发送提问").click();
    await tutor.locator(".tutor-retry-banner").filter({ hasText: /正在自动重试（1\/2）/ }).waitFor();
    await latestTurn.getByText(/429 重试后恢复完整回答/).waitFor();
    await latestTurn.getByText(/已完成/).waitFor();
    assert.equal(await tutor.locator(".tutor-retry-banner").count(), 0);
    assert.equal(stubRequests - reqBefore429, 2);

    // 2. 401 shows prioritized recovery card with 0 retries (1 HTTP request).
    scenario = "401";
    scenarioAttempt = 0;
    const reqBefore401 = stubRequests;
    await textarea.fill("验证 401 凭据错误恢复卡片");
    await button(tutor, "发送提问").click();
    const authCard = latestTurn.locator('.tutor-recovery-card[data-reason="provider_auth"]');
    await authCard.waitFor();
    await button(authCard, "打开导师设置").waitFor();
    await button(authCard, "切回离线演示").waitFor();
    await button(authCard, "重试").waitFor();
    assert.equal(stubRequests - reqBefore401, 1);
    await checkNoOverflow("p42b-recovery-401");
    await page.screenshot({ path: join(shots, "p42b-recovery-401-1440.png") });

    // 3. Mid-stream drop preserves partial text + 0 auto-retries; clicking 重试 recovers cleanly.
    scenario = "drop_then_ok";
    scenarioAttempt = 0;
    const reqBeforeDrop = stubRequests;
    await textarea.fill("验证流式半途断流保护");
    await button(tutor, "发送提问").click();
    const dropCard = latestTurn.locator(".tutor-recovery-card");
    await dropCard.waitFor();
    await latestTurn.getByText(/这是断流前已经输出的前半段内容/).waitFor();
    await dropCard.locator(".tutor-recovery-partial").getByText(/回答生成中途断开，以上为已接收部分内容/).waitFor();
    assert.equal(stubRequests - reqBeforeDrop, 1);
    await checkNoOverflow("p42b-partial-drop");
    await page.screenshot({ path: join(shots, "p42b-partial-drop-1440.png") });
    await button(dropCard, "重试").click();
    await latestTurn.getByText(/点击重试后完整生成的新回复/).waitFor();
    await latestTurn.getByText(/已完成/).waitFor();
    assert.equal(stubRequests - reqBeforeDrop, 2);

    // 4. Slow-stream 打断改问: textarea stays editable, zero 409, auto-sends after cancel settles.
    scenario = "slow_then_interrupt";
    scenarioAttempt = 0;
    await textarea.fill("一个很慢的问题");
    await button(tutor, "发送提问").click();
    await latestTurn.getByText(/慢速流式前半句/).waitFor();
    assert.equal(await textarea.isDisabled(), false);
    await textarea.fill("改成直接问退出条件");
    await button(tutor, "排队下一问").waitFor();
    await button(tutor, "打断改问").click();
    await latestTurn.getByText(/打断改问成功收到的回复/).waitFor();
    await latestTurn.getByText(/改成直接问退出条件/).waitFor();
    await latestTurn.getByText(/已完成/).waitFor();

    // 5. Slow-stream 排队下一问: edit, cancel, then re-queue & auto-send on complete.
    scenario = "gated_slow";
    scenarioAttempt = 0;
    releaseGated = null;
    await textarea.fill("先问第一题");
    await button(tutor, "发送提问").click();
    await latestTurn.getByText(/第一问进行中/).waitFor();

    await textarea.fill("临时排队草稿");
    await button(tutor, "排队下一问").click();
    const queueBar = tutor.locator(".tutor-queue-bar");
    await queueBar.filter({ hasText: /已排队下一问/ }).waitFor();
    await queueBar.getByText("临时排队草稿").waitFor();
    assert.equal(await textarea.inputValue(), "");
    await checkNoOverflow("p42b-queue-bar");
    await page.screenshot({ path: join(shots, "p42b-queue-bar-1440.png") });

    // Edit restores to textarea; cancel clears.
    await button(queueBar, "修改").click();
    assert.equal(await textarea.inputValue(), "临时排队草稿");
    assert.equal(await queueBar.count(), 0);
    await textarea.fill("会被取消的排队");
    await button(tutor, "排队下一问").click();
    await button(queueBar, "取消排队").click();
    assert.equal(await queueBar.count(), 0);

    // Re-queue and release slow run -> auto-sends 2nd question cleanly.
    await textarea.fill("真正要自动发送的第二问");
    await button(tutor, "排队下一问").click();
    await queueBar.getByText("真正要自动发送的第二问").waitFor();
    assert.ok(releaseGated, "expected slow run gate");
    releaseGated();
    await latestTurn.getByText(/排队后的第二问已自动发送并完成/).waitFor();
    await latestTurn.getByText(/真正要自动发送的第二问/).waitFor();
    await latestTurn.getByText(/已完成/).waitFor();

    // 6. Chapter switch while queued pauses auto-send and never mis-sends to next chapter.
    scenario = "gated_slow";
    scenarioAttempt = 0;
    releaseGated = null;
    await textarea.fill("切换章节前的慢问题");
    await button(tutor, "发送提问").click();
    await latestTurn.getByText(/第一问进行中/).waitFor();
    await textarea.fill("绝不能误发到下一章的问题");
    await button(tutor, "排队下一问").click();
    await queueBar.getByText("绝不能误发到下一章的问题").waitFor();

    const promptsBeforeSwitch = seenPrompts.length;
    await button(page, "02　Agent Loop").click();
    await page.getByRole("heading", { name: "Agent Loop", exact: true, level: 1 }).waitFor();
    await tutor.locator('.tutor-queue-bar[data-status="paused_context"]').getByText(/课程或模型已切换，已暂停自动发送/).waitFor();
    assert.ok(releaseGated, "expected slow run gate before chapter switch");
    releaseGated();
    await page.waitForTimeout(600);
    assert.equal(
      seenPrompts.slice(promptsBeforeSwitch).some((text) => text.includes("绝不能误发到下一章的问题")),
      false,
      "queued question must never auto-send after chapter switch",
    );
    await checkNoOverflow("p42b-queue-paused");
    await page.screenshot({ path: join(shots, "p42b-queue-paused-1440.png") });
    await button(queueBar, "恢复到输入框").click();
    assert.equal(await textarea.inputValue(), "绝不能误发到下一章的问题");

    assert.deepEqual(runConflicts, [], `unexpected 409 conflicts: ${JSON.stringify(runConflicts)}`);

    // 7. 125% zoom layout check on tutor resilience composer.
    const zoomCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25 });
    try {
      await zoomCtx.addCookies(await page.context().cookies());
      const zPage = await zoomCtx.newPage();
      await zPage.goto(service.base + "/#/zone/agent-development/course/mini-agent/messages");
      await zPage.getByRole("heading", { name: "消息与单次调用", exact: true, level: 1 }).waitFor();
      const overflow125 = await zPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(overflow125, false, "125% zoom overflowed");
      await zPage.screenshot({ path: join(shots, "p42b-zoom-125pct.png") });
    } finally {
      await zoomCtx.close();
    }
  } finally {
    releaseGated?.();
    await page.context().close();
    stubServer.closeAllConnections?.();
    await new Promise((resolveClose) => stubServer.close(resolveClose));
  }
  console.log("P42-B retry banner, 401 recovery card, mid-stream drop recovery, interrupt-and-ask, queue-next & chapter-switch guard passed");
}

async function verifyP42C() {
  const shots = resolve("test-results", "p42-visual");
  await mkdir(shots, { recursive: true });
  const stubKey = "p42c-e2e-local-stub-key";
  let ollamaProbeHits = 0;
  let chatCalls = 0;

  const stubServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/api/tags") {
        ollamaProbeHits += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "qwen2.5:7b" }, { name: "llama3.1:8b" }] }));
        return;
      }
      if (req.headers.authorization !== `Bearer ${stubKey}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "401 Unauthorized" } }));
        return;
      }
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "stub-p42c" }] }));
        return;
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404);
        res.end();
        return;
      }
      chatCalls += 1;
      if (chatCalls === 1) {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "429 rate limit exceeded" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
      res.write(`data: ${JSON.stringify({
        id: "cmpl-p42c", object: "chat.completion.chunk", created: 1700000000, model: "stub-p42c",
        choices: [{ index: 0, delta: { role: "assistant", content: "消息列表按 user 与 assistant 交替记录上下文。" }, finish_reason: null }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        id: "cmpl-p42c", object: "chat.completion.chunk", created: 1700000000, model: "stub-p42c",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
      })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((resolveListen) => stubServer.listen(0, "127.0.0.1", resolveListen));
  const stubPort = stubServer.address().port;
  const svc = await launch({ DEVLEARN_BROWSER_OLLAMA_STUB_PORT: String(stubPort) });
  const page = await pair(svc, false);
  page.setDefaultTimeout(15000);
  const probeUrls = [];
  page.on("request", (req) => {
    if (req.url().includes("/ollama-probe")) probeUrls.push(req.url());
  });
  const checkNoOverflow = async (label) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `${label}: horizontal overflow detected`);
  };

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(svc.base + "/#/zone/agent-development/course/mini-agent/messages");
    await page.getByRole("heading", { name: "消息与单次调用", exact: true, level: 1 }).waitFor();

    // 1. Offline welcome guide visible, zero auto-probe on page load or opening settings.
    const tutor = page.locator(".tutor");
    const offlineGuide = tutor.locator(".tutor-offline-guide");
    await offlineGuide.waitFor();
    await offlineGuide.getByText(/当前为离线演示模式/).waitFor();
    assert.equal(probeUrls.length, 0);
    assert.equal(ollamaProbeHits, 0);
    await checkNoOverflow("p42c-offline-welcome");
    await page.screenshot({ path: join(shots, "p42c-offline-welcome-1440.png") });

    await button(offlineGuide, "配置本机 Ollama 或 API Key").click();
    const dialog = page.getByRole("dialog", { name: "导师设置" });
    await dialog.waitFor();
    await page.waitForTimeout(300);
    assert.equal(probeUrls.length, 0, "opening settings dialog must NEVER auto-probe Ollama");
    assert.equal(ollamaProbeHits, 0);

    // 2. Explicit click on 探测本机 Ollama discovers chips, 1-click fills Ollama, configure pricing.
    await button(dialog, "探测本机 Ollama").click();
    await dialog.locator(".settings-ollama-probe .settings-test-result.is-ok").getByText(/发现 2 个模型/).waitFor();
    assert.equal(ollamaProbeHits, 1);
    const ollamaChips = dialog.getByRole("group", { name: "已发现的本机 Ollama 模型" });
    await button(ollamaChips, "qwen2.5:7b").click();
    await dialog.getByText(/已填入本机 Ollama 模型「qwen2\.5:7b」/).waitFor();
    assert.equal(await dialog.getByLabel("Base URL").inputValue(), "http://127.0.0.1:11434/v1");
    assert.equal(await dialog.getByLabel("模型名称").inputValue(), "qwen2.5:7b");

    const pricingDetails = dialog.locator(".settings-pricing-details");
    await pricingDetails.locator("summary").click();
    await dialog.getByLabel("费用币种").selectOption("CNY");
    await dialog.getByLabel("输入单价（每百万 Token）").fill("2");
    assert.equal(await pricingDetails.locator(".settings-pricing-tag").count(), 0);
    await dialog.getByLabel("输出单价（每百万 Token）").fill("6");
    await pricingDetails.getByText("已配置", { exact: true }).waitFor();
    await checkNoOverflow("p42c-settings-ollama-pricing");
    await page.screenshot({ path: join(shots, "p42c-settings-ollama-pricing-1440.png") });

    // Switch to local OpenAI stub endpoint with pricing saved so we can run a real turn offline.
    await dialog.getByLabel("模型服务商").selectOption("custom");
    await dialog.getByLabel("Base URL").fill(`http://127.0.0.1:${stubPort}/v1`);
    await dialog.getByLabel("模型名称").fill("stub-p42c");
    await dialog.getByLabel("API Key").fill(stubKey);
    await button(dialog, "保存导师设置").click();
    await dialog.getByText("导师设置已保存。", { exact: true }).waitFor();
    await button(dialog, "关闭设置").click();
    await dialog.waitFor({ state: "detached" });

    // Seed 1 active memory card on messages so RAG retrieves 1 -> 1.
    const cardStatus = await page.evaluate(async () => {
      const csrf = sessionStorage.getItem("devlearn.csrf") || "";
      const r = await fetch("/api/memory/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({
          kind: "misconception",
          packId: "agent-development",
          nodeId: "messages",
          title: "消息角色顺序",
          content: "历史消息中 user 与 assistant 顺序不能颠倒。",
        }),
      });
      return r.status;
    });
    assert.equal(cardStatus, 200);

    // 3. Switch to real mode -> offline guide disappears; send question (429 -> 200) -> expand 调用详情.
    await tutor.getByLabel("调用方式").selectOption("real");
    assert.equal(await tutor.locator(".tutor-offline-guide").count(), 0);
    await tutor.getByLabel("导师问题").fill("请结合消息列表解释角色顺序");
    await button(tutor, "发送提问").click();
    const latestTurn = tutor.locator('.tutor-turn[data-latest="true"]');
    await latestTurn.getByText(/消息列表按 user 与 assistant 交替记录/).waitFor();
    await latestTurn.getByText(/已完成/).waitFor();

    const details = latestTurn.locator("details.run-details");
    await details.waitFor();
    assert.equal(await details.evaluate((el) => el.open), false, "调用详情 must be collapsed by default");
    await details.locator("summary").click();
    await details.getByText("本次总耗时").waitFor();
    await details.getByText("上下文准备").waitFor();
    await details.getByText("知识库检索").waitFor();
    await details.getByText("等待首字").waitFor();
    await details.getByText("回答生成").waitFor();
    await details.getByText("1 条 → 1 条").waitFor();
    await details.getByText("1 次").waitFor();
    await details.getByText(/输入 1,000 · 输出 500/).waitFor();
    assert.equal((await details.getByTestId("run-details-cost").textContent())?.trim(), "¥0.0050");
    await checkNoOverflow("p42c-call-details");
    await page.screenshot({ path: join(shots, "p42c-call-details-1440.png") });

    // 4. A partial price is not a complete estimate.
    await tutor.locator(".tutor-status-pill").click();
    await dialog.waitFor();
    await dialog.locator(".settings-pricing-details summary").click();
    await dialog.getByLabel("输入单价（每百万 Token）").fill("");
    assert.equal(await dialog.getByLabel("输出单价（每百万 Token）").inputValue(), "6");
    assert.equal(await pricingDetails.locator(".settings-pricing-tag").count(), 0);
    await button(dialog, "保存导师设置").click();
    await dialog.getByText("导师设置已保存。", { exact: true }).waitFor();
    await button(dialog, "关闭设置").click();
    await dialog.waitFor({ state: "detached" });

    await tutor.getByLabel("导师问题").fill("只填输出单价后再问一次");
    await button(tutor, "发送提问").click();
    await latestTurn.getByText(/只填输出单价后再问一次/).waitFor();
    await latestTurn.getByText(/已完成/).waitFor();
    const details2 = latestTurn.locator("details.run-details");
    await details2.locator("summary").click();
    assert.equal((await details2.getByTestId("run-details-cost").textContent())?.trim(), "—");

    await verifyNativeZoom(page, svc);
    assert.equal(ollamaProbeHits, 1, "opening settings at 125% must not probe again");
  } finally {
    await page.context().close();
    await svc.stop();
    stubServer.closeAllConnections?.();
    await new Promise((resolveClose) => stubServer.close(resolveClose));
  }
  console.log("P42-C offline welcome guide, on-demand Ollama probe, optional pricing & collapsible call details passed");
}

let service;
try {
  if (process.argv.includes("--p42-c")) {
    await verifyP42C();
  } else {
  service = await launch();
  if (process.argv.includes("--p42-b")) await verifyP42B(service);
  else if (process.argv.includes("--p41")) await verifyP41(service);
  else if (process.argv.includes("--p40")) await verifyP40(service);
  else if (process.argv.includes("--p38")) await verifyP38(service);
  else if (process.argv.includes("--p37-c")) await verifyP37_C(service);
  else if (process.argv.includes("--p37-b")) await verifyP37_B(service);
  else if (process.argv.includes("--p37-a")) await verifyP37_A(service);
  else if (process.argv.includes("--p37-0")) await verifyP37_0(service);
  else if (process.argv.includes("--p34-b")) await verifyP34B(service);
  else if (process.argv.includes("--p34-a")) await verifyP34A(service);
  else if (process.argv.includes("--p33-supplement")) await verifyP33Supplement(service);
  else if (process.argv.includes("--p33") || process.argv.includes("--p33-before")) await verifyP33(service);
  else if (process.argv.includes("--p30")) await verifyP30(service);
  else if (process.argv.includes("--p28-assets")) await captureP28Assets(service);
  else if (process.argv.includes("--p28")) await verifyP28(service);
  else if (process.argv.includes("--p27") || process.argv.includes("--p31") || process.argv.includes("--p32")) await verifyP27(service);
  else if (process.argv.includes("--p26")) await verifyP26Notes(service);
  else if (process.argv.includes("--p23")) await verifyProjectReading(service);
  else if (process.argv.includes("--p22")) await verifyCoaching(service);
  else if (process.argv.includes("--p21-c")) await verifySelectionLimit(service);
  else if (process.argv.includes("--p21-d")) await verifyGraphVisibility(service);
  else if (process.argv.includes("--p19-d")) {
    await verifyCourseEvidence(service);
    await service.stop();
    service = await launch();
    await verifyCourseEvidence(service, true);
  }
  else if (process.argv.includes("--p19-a")) await verifyEditing(service);
  else if (workbenchBaseline || workbenchVisual) {
    await verifyWorkbench(service);
    if (workbenchVisual) {
      await service.stop();
      service = await launch();
      await verifyAutoPair(service);
    }
  }
  else if (visual) await verifyVisual(service);
  else {
  const page = await pair(service);
  // Controlled chapter & draft deletion flow before main authoring checks
  await creatorAction(page, "新建阅读课", true);
  const tempOutline = page.getByRole("navigation", { name: "编课章节" });
  await button(page, "添加章节").press("Enter");
  assert.equal(await tempOutline.locator("ol > li").count(), 2);
  await button(page, "删除本章").press("Enter");
  assert.equal(await tempOutline.locator("ol > li").count(), 1);
  await button(page, "添加章节").press("Enter");
  await page.getByLabel("章节名称").fill("待删章节");
  await button(page, "删除本章").press("Enter");
  await page.getByRole("group", { name: "确认删除本章" }).waitFor();
  await button(page, "确认删除本章").press("Enter");
  await page.getByText("已删除章节，保存草稿后生效。", { exact: true }).waitFor();
  assert.equal(await tempOutline.locator("ol > li").count(), 1);
  await page.locator('.author-status[data-dirty="true"]').waitFor();
  // Adding a chapter schedules focus on the title. Settle that frame before moving focus to Back.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const backToContent = button(page, "返回课程与内容");
  await backToContent.focus();
  await backToContent.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  const leaveDraft = page.getByRole("dialog", { name: "处理未保存编辑" });
  await leaveDraft.waitFor();
  await button(leaveDraft, "放弃修改").press("Enter");
  const draftSection = await openContentTask(page, "编课草稿");
  const tempDraftRow = draftSection.locator(".course-row").filter({ hasText: "未命名阅读课" });
  await moreActions(tempDraftRow).press("Enter");
  await button(tempDraftRow, "删除草稿").press("Enter");
  await button(tempDraftRow, "取消删除").press("Enter");
  assert.equal(await tempDraftRow.count(), 1);
  await moreActions(tempDraftRow).press("Enter");
  await button(tempDraftRow, "删除草稿").press("Enter");
  await button(tempDraftRow, "确认删除草稿").press("Enter");
  await page.getByText("草稿已删除。", { exact: true }).waitFor();
  await draftSection.getByText(/暂无草稿/).waitFor();
  assert.equal(await tempDraftRow.count(), 0);

  await creatorAction(page, "新建阅读课", true);
  await button(page, "课程设置").press("Enter");
  const settingsDrawer = page.getByRole("complementary", { name: "课程设置" });
  await settingsDrawer.getByLabel("课程名称").fill("工具调用阅读课");
  await settingsDrawer.getByLabel("课程目标").fill("根据调用 ID 匹配请求和返回");
  await page.keyboard.press("Escape");
  assert.equal(await settingsDrawer.count(), 0);
  assert.ok(await button(page, "课程设置").evaluate((node) => node === document.activeElement));
  const chapterName = page.getByLabel("章节名称");
  const body = page.getByLabel("本章正文");
  await chapterName.fill("找到请求");
  await body.fill("请求 A、B 依次发出。");
  await body.focus();
  await body.press("Home");
  for (let i = 0; i < 6; i++) await body.press("Shift+ArrowRight");
  const selectionPill = page.locator(".author-selection-pill").filter({ hasText: "已选 6 字 · 可按选区拟题" });
  await selectionPill.waitFor();
  assert.equal(await selectionPill.textContent(), "已选 6 字 · 可按选区拟题");
  await button(page, "提示").click();
  assert.match(await body.inputValue(), /> 提示：/);
  await body.fill("请求 A、B 依次发出。");
  await button(page, "编辑关联").press("Enter");
  const picker = page.getByRole("complementary", { name: "选择知识点" });
  await picker.getByRole("checkbox", { name: "工具调用", exact: true }).check();
  await picker.getByRole("checkbox", { name: "工具结果", exact: true }).check();
  await button(page, "应用到本章（2）").press("Enter");
  await button(page, "添加章节").press("Enter");
  assert.ok(await chapterName.evaluate((node) => node === document.activeElement));
  await chapterName.fill("核对返回");
  await body.fill("返回 B、A 依次到达。");
  await button(page, "上移").press("Enter");
  await page.getByRole("heading", { name: "第 1 章 · 核对返回" }).waitFor();
  await button(page, "添加章节").press("Enter");
  await chapterName.fill("解释失败");
  await body.fill("检查停止条件。");
  const outline = page.getByRole("navigation", { name: "编课章节" });
  const rows = outline.locator("ol > li");
  await page.evaluate(() => window.scrollTo(0, 0));
  await rows.nth(2).locator(".author-handle").dragTo(rows.first(), { targetPosition: { x: 25, y: 5 } });
  await page.getByRole("heading", { name: "第 1 章 · 解释失败" }).waitFor();
  await button(page, "下移").press("Enter");
  await button(page, "下移").press("Enter");
  await button(page, "02　找到请求").press("Enter");
  await button(page, "编辑关联").press("Enter");
  await picker.getByLabel("搜索知识点").fill("工具结果");
  await picker.getByRole("checkbox", { name: "工具调用", exact: true }).press("Space");
  await button(page, "取消关联编辑").press("Enter");
  const chapterKnowledge = page.getByRole("region", { name: "本章知识点" });
  await chapterKnowledge.getByText("工具调用", { exact: true }).waitFor();
  await chapterKnowledge.getByText("工具结果", { exact: true }).waitFor();
  await button(page, "编辑关联").press("Enter");
  await picker.getByRole("checkbox", { name: "工具调用", exact: true }).uncheck();
  await button(page, "应用到本章（1）").press("Enter");
  await button(page, "保存草稿").press("Enter");
  await waitDraftSaved(page);
  await page.screenshot({ path: join(screenshots, "draft-1280.png") });

  const other = await page.context().newPage();
  await other.goto(service.base);
  await button(other, "课程与内容").press("Enter");
  await openContentTask(other, "编课草稿");
  await button(other, "继续编课").press("Enter");
  await other.getByLabel("本章正文").fill("另一窗口的正文");
  await button(other, "保存草稿").press("Enter");
  await waitDraftSaved(other);
  await body.fill("当前窗口的正文");
  await button(page, "保存草稿").press("Enter");
  await page.getByRole("alert").getByText(/草稿已在别处更新/).waitFor();
  assert.equal(await body.inputValue(), "当前窗口的正文");
  await button(page, "查看最新修订").press("Enter");
  await button(page, "保留我的编辑以重新保存").press("Enter");
  await button(page, "保存草稿").press("Enter");
  await waitDraftSaved(page);
  await service.stop();
  service = await launch();
  const reopened = await pair(service);
  await openContentTask(reopened, "编课草稿");
  await button(reopened, "继续编课").press("Enter");
  await button(reopened, "02　找到请求").press("Enter");
  assert.equal(await reopened.getByLabel("本章正文").inputValue(), "当前窗口的正文");
  await reopened.getByRole("region", { name: "本章知识点" }).getByText("工具结果", { exact: true }).waitFor();
  await reopened.setViewportSize({ width: 430, height: 820 });
  await button(reopened, "章节目录").press("Enter");
  await button(reopened, "01　核对返回").press("Enter");
  assert.ok(await reopened.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await reopened.screenshot({ path: join(screenshots, "draft-narrow.png") });
  console.log("P8 author draft and restart passed", service.base, browser.version());

  await reopened.setViewportSize({ width: 1280, height: 720 });
  const chapterObjective = reopened.getByLabel("本章目标", { exact: true });
  await button(reopened, "课程设置").press("Enter");
  const sourceField = reopened.getByLabel("内容来源");
  await sourceField.waitFor();
  await sourceField.fill("自编的合成调用轨迹");
  await reopened.getByLabel("使用说明").fill("供本机学习使用");
  await button(reopened, "关闭设置").press("Enter");
  for (const label of ["01　核对返回", "02　找到请求", "03　解释失败"]) {
    await button(reopened, label).press("Enter");
    await chapterObjective.fill("跟踪调用 ID 并比较返回顺序");
    if (label.startsWith("02")) continue;
    await button(reopened, "编辑关联").press("Enter");
    await reopened.getByRole("checkbox", { name: "工具调用", exact: true }).check();
    await button(reopened, "应用到本章（1）").press("Enter");
  }
  await button(reopened, "01　核对返回").press("Enter");
  await button(reopened, "添加自测题卡").press("Enter");
  await reopened.getByLabel(/题目（Markdown）/).fill("哪一项属于第二次请求？");
  await reopened.getByLabel(/参考答案或判分要点/).fill("返回 B\n\n用调用 ID 匹配两条记录。");
  await button(reopened, "试学本章").press("Enter");
  assert.equal(await reopened.getByRole("heading", { name: "参考答案 / 判分要点", exact: true }).count(), 0);
  await reopened.getByLabel("我的作答").fill("我认为是 B。");
  await reopened.screenshot({ path: join(screenshots, "trial-before-answer.png") });
  await button(reopened, "查看参考答案").press("Enter");
  await reopened.getByRole("region", { name: "参考答案与判分要点" }).getByText("返回 B", { exact: true }).waitFor();
  await button(reopened, "返回编辑").press("Enter");
  await reopened.getByLabel(/参考答案或判分要点/).fill("返回 B 属于第二次请求");
  await button(reopened, "试学本章").press("Enter");
  await button(reopened, "查看参考答案").press("Enter");
  await reopened.getByText("返回 B 属于第二次请求", { exact: true }).waitFor();
  await button(reopened, "返回编辑").press("Enter");
  await button(reopened, "保存草稿").press("Enter");
  await waitDraftSaved(reopened);
  await button(reopened, "发布到本机").press("Enter");
  await button(reopened, "确认发布").press("Enter");
  await reopened.getByText("课程已发布到本机。", { exact: true }).waitFor();
  await button(reopened, "开始学习").press("Enter");
  await reopened.getByRole("heading", { name: "核对返回", exact: true }).waitFor();
  assert.equal(await reopened.getByText("返回 B 属于第二次请求", { exact: true }).count(), 0);
  await button(reopened, "知识：工具调用").press("Enter");
  const reopenedQuickCard = reopened.getByRole("dialog", { name: "知识点速览：工具调用" });
  await reopenedQuickCard.waitFor();
  await button(reopenedQuickCard, "在图谱中定位").press("Enter");
  await button(reopened, "工具调用阅读课／学习：核对返回").press("Enter");
  await button(reopened, "查看参考答案").press("Enter");
  await reopened.getByText("返回 B 属于第二次请求", { exact: true }).waitFor();
  await button(reopened, "标记完成").press("Enter");
  await reopened.locator(".lesson-completed:visible").waitFor();
  // P11-A: in-place edit and re-publish an already-published reading course while preserving chapter progress.
  await button(reopened, "课程与内容").press("Enter");
  const publishedDraftRow = (await openContentTask(reopened, "编课草稿")).locator(".course-row").filter({ hasText: "工具调用阅读课" });
  await moreActions(publishedDraftRow).press("Enter");
  assert.ok(await button(publishedDraftRow, "另存为新课").isVisible());
  await reopened.keyboard.press("Escape");
  await button(publishedDraftRow, "继续编课").press("Enter");
  await reopened.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
  await reopened.getByLabel("本章正文").fill("返回 B、A 依次到达（原地修订版）。");
  await button(reopened, "保存草稿").press("Enter");
  await waitDraftSaved(reopened);
  await button(reopened, "更新已发布课程").press("Enter");
  await reopened.getByText(/版本 1\.0\.1/).waitFor();
  await button(reopened, "确认更新发布").press("Enter");
  await reopened.getByText("已发布课程已更新。", { exact: true }).waitFor();
  await button(reopened, "开始学习").press("Enter");
  await reopened.getByRole("heading", { name: "核对返回", exact: true }).waitFor();
  await reopened.getByText(/原地修订版/).waitFor();
  await reopened.locator(".lesson-completed:visible").waitFor();
  await service.stop();
  service = await launch();
  const learner = await pair(service);
  const published = (await openContentTask(learner, "我的课程")).locator(".course-row").filter({ hasText: "工具调用阅读课" });
  await learningAction(published).press("Enter");
  await learner.getByRole("heading", { name: "核对返回", exact: true }).waitFor();
  await learner.locator(".lesson-completed:visible").waitFor();
  assert.equal(await learner.getByText("返回 B 属于第二次请求", { exact: true }).count(), 0);
  await learner.screenshot({ path: join(screenshots, "published-after-restart.png") });
  console.log("P8 trial, publication, graph and progress restart passed", service.base);

  // Remove the published reading course while actively studying it, verify safe fallback to Mini Agent & restart persistence
  await button(learner, "课程与内容").press("Enter");
  const publishedRow = (await openContentTask(learner, "我的课程")).locator(".course-row").filter({ hasText: "工具调用阅读课" });
  await moreActions(publishedRow).press("Enter");
  await button(publishedRow, "移除课程").press("Enter");
  await button(publishedRow, "取消移除").press("Enter");
  assert.equal(await publishedRow.count(), 1);
  await moreActions(publishedRow).press("Enter");
  await button(publishedRow, "移除课程").press("Enter");
  await button(publishedRow, "确认移除课程").press("Enter");
  await learner.getByText("已移除课程「工具调用阅读课」。", { exact: true }).waitFor();
  assert.equal(await publishedRow.count(), 0);
  await button(learner, "返回学习位置").press("Enter");
  await learner.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  await service.stop();
  service = await launch();
  const afterRemove = await pair(service);
  assert.equal(await (await openContentTask(afterRemove, "我的课程")).locator(".course-row").filter({ hasText: "工具调用阅读课" }).count(), 0);
  console.log("P8 controlled draft, chapter and course removal passed", service.base);

  // Minimal-required publish, compact publish-issues alert, 3-layer save feedback, and graceful empty rendering.
  await afterRemove.setViewportSize({ width: 1440, height: 900 });
  await creatorAction(afterRemove, "新建阅读课");
  await afterRemove.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
  await afterRemove.locator(".author-status").getByText("尚未修改", { exact: true }).waitFor();
  await button(afterRemove, "发布到本机").click();
  const publishCard = afterRemove.locator('.author-publish-card[data-state="issues"]');
  await publishCard.waitFor();
  assert.equal(await publishCard.locator(".author-publish-count").textContent(), "3");
  assert.equal(await publishCard.locator(".author-publish-issue").count(), 3);
  assert.ok(await afterRemove.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await afterRemove.screenshot({ path: join(screenshots, "author-publish-issues-1440.png") });
  await afterRemove.setViewportSize({ width: 390, height: 844 });
  assert.ok(await afterRemove.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await afterRemove.screenshot({ path: join(screenshots, "author-publish-issues-390.png") });
  await afterRemove.setViewportSize({ width: 1440, height: 900 });

  await button(publishCard, "填写课程名称").click();
  const minTitleField = afterRemove.getByRole("complementary", { name: "课程设置" }).getByLabel("课程名称");
  await minTitleField.waitFor();
  const minTitleEl = await minTitleField.elementHandle();
  await afterRemove.waitForFunction((el) => el === document.activeElement, minTitleEl);
  await minTitleField.fill("极简纯阅读课");
  await afterRemove.keyboard.press("Escape");
  await button(afterRemove, "发布到本机").click();
  await afterRemove.locator(".author-status").filter({ hasText: /请先保存草稿/ }).waitFor();
  await afterRemove.getByLabel("章节名称").fill("第一章：极简起步");
  const minBody = afterRemove.getByLabel("本章正文");
  await minBody.fill("只需课程名、章节名和正文即可直接发布。");
  await minBody.focus();
  await afterRemove.keyboard.press("Control+s");
  await waitDraftSaved(afterRemove);
  const saveToast = afterRemove.locator(".author-save-toast");
  await saveToast.filter({ hasText: /草稿已保存（修订 #2 · \d{2}:\d{2}）/ }).waitFor();
  await afterRemove.locator(".author-save-btn.is-saved").getByText("✓ 已保存", { exact: true }).waitFor();
  const minBodyEl = await minBody.elementHandle();
  await afterRemove.waitForFunction((el) => el === document.activeElement, minBodyEl);
  assert.ok(await afterRemove.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await afterRemove.screenshot({ path: join(screenshots, "author-save-toast-1440.png") });

  await afterRemove.setViewportSize({ width: 390, height: 844 });
  await minBody.fill("只需课程名、章节名和正文即可直接发布（移动端保存反馈）。");
  await afterRemove.keyboard.press("Control+s");
  await saveToast.filter({ hasText: /草稿已保存（修订 #3 · \d{2}:\d{2}）/ }).waitFor();
  assert.ok(await afterRemove.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await afterRemove.screenshot({ path: join(screenshots, "author-save-toast-390.png") });
  await afterRemove.setViewportSize({ width: 1440, height: 900 });

  await button(afterRemove, "试学本章").click();
  assert.equal(await afterRemove.locator(".author-trial-objective").count(), 0);
  await button(afterRemove, "返回编辑").click();
  await button(afterRemove, "发布到本机").click();
  await afterRemove.locator('.author-publish-card[data-state="ready"]').waitFor();
  await button(afterRemove, "确认发布").click();
  await afterRemove.getByText("课程已发布到本机。", { exact: true }).waitFor();
  await button(afterRemove, "开始学习").click();
  await afterRemove.getByRole("heading", { name: "第一章：极简起步", exact: true }).waitFor();
  assert.equal(await afterRemove.locator(".chapter-objective").count(), 0);
  assert.equal(await afterRemove.locator(".knowledge-links").count(), 0);
  const minFooterText = (await afterRemove.locator(".lesson-footer-meta").textContent()) ?? "";
  assert.match(minFooterText, /来源：本机自编课程/);
  assert.match(minFooterText, /版本 1\.0\.0/);
  assert.equal(minFooterText.includes("。。"), false);

  // Add short-answer exercise WITHOUT rationale -> update publish -> verify 判断依据 is omitted when viewing answer.
  await button(afterRemove, "课程与内容").click();
  const minDraftRow = (await openContentTask(afterRemove, "编课草稿")).locator(".course-row").filter({ hasText: "极简纯阅读课" });
  await button(minDraftRow, "继续编课").click();
  await afterRemove.getByRole("region", { name: "编辑本章", exact: true }).waitFor();
  await button(afterRemove, "添加自测题卡").click();
  await afterRemove.getByLabel(/题目（Markdown）/).fill("最小发布需要填几项核心必填？");
  await afterRemove.getByLabel(/参考答案或判分要点/).fill("课程名称、章节名称与章节正文 3 项。");
  await afterRemove.keyboard.press("Control+s");
  await waitDraftSaved(afterRemove);
  await button(afterRemove, "更新已发布课程").click();
  await button(afterRemove, "确认更新发布").click();
  await afterRemove.getByText("已发布课程已更新。", { exact: true }).waitFor();
  await button(afterRemove, "开始学习").click();
  await afterRemove.getByRole("heading", { name: "第一章：极简起步", exact: true }).waitFor();
  await button(afterRemove, "查看参考答案").click();
  const answerRegion = afterRemove.getByRole("region", { name: "参考答案与判分要点" });
  await answerRegion.getByRole("heading", { name: "参考答案 / 判分要点", exact: true }).waitFor();
  await answerRegion.getByText("课程名称、章节名称与章节正文 3 项。", { exact: true }).waitFor();
  console.log("Author minimal publish, save feedback and empty optional rendering passed", service.base);

  await button(afterRemove, "课程与内容").click();
  const minCourseRow = (await openContentTask(afterRemove, "我的课程")).locator(".course-row").filter({ hasText: "极简纯阅读课" });
  await moreActions(minCourseRow).click();
  await button(minCourseRow, "移除课程").click();
  await button(minCourseRow, "确认移除课程").click();
  await afterRemove.getByText("已移除课程「极简纯阅读课」。", { exact: true }).waitFor();

  if (withAssistant) {
    await verifyAssistant(afterRemove, service);
  }
  if (formal) await verifyNativeZoom(afterRemove, service);
  }
  }
} finally {
  await browser.close();
  await service?.stop();
}
