import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

assert.ok(process.argv[2], "Pass the isolated production bundle.");
const formal = process.argv.includes("--formal");
const withAssistant = process.argv.includes("--assistant");
const data = await mkdtemp(join(tmpdir(), "devlearn-author-"));
const screenshots = resolve(process.env.DEVLEARN_BROWSER_RESULT_DIR ?? "test-results/p8/author");
await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-background-networking"] });

async function launch() {
  if (formal) return launchFormal();
  const child = spawn(resolve("backend/.venv/Scripts/python.exe"), ["test/browser_server.py"], {
    env: { ...process.env, DEVLEARN_DATA_DIR: data, DEVLEARN_BROWSER_STATIC_DIR: resolve(process.argv[2]),
      DEVLEARN_DEV_PROXY: "0", DOCODE_API_KEY: "P8_OFFLINE_FIXTURE", PYTHONUTF8: "1" },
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
async function pair(service) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.goto(service.base);
  await page.getByLabel("一次性配对码").fill(service.code);
  await button(page, "连接").press("Enter");
  await button(page, "课程与内容").press("Enter");
  return page;
}

async function verifyAssistant(page, service) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: service.base });
  await button(page, "新建阅读课").press("Enter");
  await button(page, "问 Agent").press("Enter");
  const chat = page.getByRole("complementary", { name: "问 Agent" });
  const prompt = chat.getByLabel("编课问题");
  const answer = chat.locator(".author-answer");
  await prompt.fill("什么是 Python？");
  await button(chat, "发送编课问题").press("Enter");
  await chat.getByRole("button", { name: "复制回答" }).first().waitFor();
  await prompt.fill("用两句话讲给从没写过程序的人听，再举个例子");
  const outgoing = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/tasks"));
  await button(chat, "发送编课问题").press("Enter");
  const followup = (await outgoing).postDataJSON();
  assert.deepEqual(Object.keys(followup).sort(), ["history", "kind", "question"]);
  assert.equal(followup.history[0].question, "什么是 Python？");
  await chat.getByRole("button", { name: "复制回答" }).nth(1).waitFor();

  const sentence = "Python 是一种通用编程语言。";
  await answer.first().evaluate((element, sentence) => {
    const range = new Range();
    range.setStart(element.firstChild, 0);
    range.setEnd(element.firstChild, sentence.length);
    const selection = window.getSelection();
    selection.removeAllRanges(); selection.addRange(range);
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
  await button(page, "舍弃未保存编辑").press("Enter");
  await button(page, "新建阅读课").press("Enter");
  await button(page, "问 Agent").press("Enter");
  assert.equal(await prompt.inputValue(), "");
  assert.equal(await answer.count(), 0);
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
  await body.fill(trace.split(/\r?\n/).slice(5, 7).join("\n"));
  const save = async () => {
    await button(page, "保存草稿").press("Enter");
    await page.getByText("草稿已保存。", { exact: true }).waitFor();
  };
  const prepare = async (key = "按本章目标拟题") => {
    await button(page, key).press("Enter");
    await page.getByRole("region", { name: "本次发送的材料" }).waitFor();
    await button(page, "确认发送本章材料").press("Enter");
  };
  const suggestion = page.getByRole("region", { name: "本章建议" });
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
  console.log("P8 controlled author chat, clipboard, review and adoption passed", service.base);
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
    await zoom.goto(service.base);
    await button(zoom, "课程与内容").press("Enter");
    await button(zoom, "新建阅读课").press("Enter");
    await zoom.locator("summary").filter({ hasText: /^课程设置$/ }).press("Enter");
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

let service;
try {
  service = await launch();
  const page = await pair(service);
  await button(page, "新建阅读课").press("Enter");
  await page.getByLabel("课程名称").fill("工具调用阅读课");
  await page.getByLabel("课程目标").fill("根据调用 ID 匹配请求和返回");
  await page.locator("summary").filter({ hasText: /^课程设置$/ }).press("Enter");
  const chapterName = page.getByLabel("章节名称");
  const body = page.getByLabel("本章正文");
  await chapterName.fill("找到请求");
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
  const rows = outline.locator("li");
  await outline.scrollIntoViewIfNeeded();
  await rows.nth(2).locator(".author-handle").dragTo(rows.first(), { targetPosition: { x: 25, y: 5 } });
  await page.getByRole("heading", { name: "第 1 章 · 解释失败" }).waitFor();
  await button(page, "下移").press("Enter");
  await button(page, "下移").press("Enter");
  await button(page, "02　找到请求").press("Enter");
  await button(page, "编辑关联").press("Enter");
  await picker.getByLabel("搜索知识点").fill("工具结果");
  await picker.getByRole("checkbox", { name: "工具调用", exact: true }).press("Space");
  await button(page, "取消关联编辑").press("Enter");
  await page.getByText("工具调用、工具结果", { exact: true }).waitFor();
  await button(page, "编辑关联").press("Enter");
  await picker.getByRole("checkbox", { name: "工具调用", exact: true }).uncheck();
  await button(page, "应用到本章（1）").press("Enter");
  await button(page, "保存草稿").press("Enter");
  await page.getByText("草稿已保存。", { exact: true }).waitFor();
  await page.screenshot({ path: join(screenshots, "draft-1280.png") });

  const other = await page.context().newPage();
  await other.goto(service.base);
  await button(other, "课程与内容").press("Enter");
  await button(other, "继续编课").press("Enter");
  await other.getByLabel("本章正文").fill("另一窗口的正文");
  await button(other, "保存草稿").press("Enter");
  await other.getByText("草稿已保存。", { exact: true }).waitFor();
  await body.fill("当前窗口的正文");
  await button(page, "保存草稿").press("Enter");
  await page.getByRole("alert").getByText(/草稿已在别处更新/).waitFor();
  assert.equal(await body.inputValue(), "当前窗口的正文");
  await button(page, "查看最新修订").press("Enter");
  await button(page, "保留我的编辑以重新保存").press("Enter");
  await button(page, "保存草稿").press("Enter");
  await page.getByText("草稿已保存。", { exact: true }).waitFor();
  await service.stop();
  service = await launch();
  const reopened = await pair(service);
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
  await button(reopened, "发布到本机").press("Enter");
  await button(reopened, "第 1 章 · 填写学习目标").press("Enter");
  const chapterObjective = reopened.getByLabel("本章目标", { exact: true });
  assert.ok(await chapterObjective.evaluate((field) => field === document.activeElement));
  await reopened.locator("summary").filter({ hasText: /^课程设置$/ }).press("Enter");
  await reopened.getByLabel("内容来源").fill("自编的合成调用轨迹");
  await reopened.getByLabel("使用说明").fill("供本机学习使用");
  await reopened.locator("summary").filter({ hasText: /^课程设置$/ }).press("Enter");
  for (const label of ["01　核对返回", "02　找到请求", "03　解释失败"]) {
    await button(reopened, label).press("Enter");
    await chapterObjective.fill("跟踪调用 ID 并比较返回顺序");
    if (label.startsWith("02")) continue;
    await button(reopened, "编辑关联").press("Enter");
    await reopened.getByRole("checkbox", { name: "工具调用", exact: true }).check();
    await button(reopened, "应用到本章（1）").press("Enter");
  }
  await button(reopened, "01　核对返回").press("Enter");
  await button(reopened, "添加自测题").press("Enter");
  await reopened.getByLabel("题干").fill("哪一项属于第二次请求？");
  await reopened.getByLabel("参考答案").fill("返回 B");
  await reopened.getByLabel("判断依据").fill("用调用 ID 匹配两条记录。");
  await button(reopened, "试学本章").press("Enter");
  assert.equal(await reopened.getByRole("heading", { name: "参考答案", exact: true }).count(), 0);
  await reopened.getByLabel("我的作答").fill("我认为是 B。");
  await reopened.screenshot({ path: join(screenshots, "trial-before-answer.png") });
  await button(reopened, "查看参考答案").press("Enter");
  await reopened.getByRole("region", { name: "答案与依据" }).getByText("返回 B", { exact: true }).waitFor();
  await button(reopened, "返回编辑").press("Enter");
  await reopened.getByLabel("参考答案").fill("返回 B 属于第二次请求");
  await button(reopened, "试学本章").press("Enter");
  await button(reopened, "查看参考答案").press("Enter");
  await reopened.getByText("返回 B 属于第二次请求", { exact: true }).waitFor();
  await button(reopened, "返回编辑").press("Enter");
  await button(reopened, "保存草稿").press("Enter");
  await reopened.getByText("草稿已保存。", { exact: true }).waitFor();
  await button(reopened, "发布到本机").press("Enter");
  await button(reopened, "确认发布").press("Enter");
  await reopened.getByText("课程已发布到本机。", { exact: true }).waitFor();
  await button(reopened, "开始学习").press("Enter");
  await reopened.getByRole("heading", { name: "核对返回", exact: true }).waitFor();
  assert.equal(await reopened.getByText("返回 B 属于第二次请求", { exact: true }).count(), 0);
  await button(reopened, "知识：工具调用").press("Enter");
  await button(reopened, "工具调用阅读课／学习：核对返回").press("Enter");
  await button(reopened, "查看参考答案").press("Enter");
  await reopened.getByText("返回 B 属于第二次请求", { exact: true }).waitFor();
  await button(reopened, "标记完成").press("Enter");
  await button(reopened, "已完成").waitFor();
  await service.stop();
  service = await launch();
  const learner = await pair(service);
  const published = learner.locator(".course-row").filter({ hasText: "工具调用阅读课" }).filter({ has: button(learner, "继续学习") });
  await published.getByRole("button", { name: "继续学习" }).press("Enter");
  await learner.getByRole("heading", { name: "核对返回", exact: true }).waitFor();
  await button(learner, "已完成").waitFor();
  assert.equal(await learner.getByText("返回 B 属于第二次请求", { exact: true }).count(), 0);
  await learner.screenshot({ path: join(screenshots, "published-after-restart.png") });
  console.log("P8 trial, publication, graph and progress restart passed", service.base);
  if (withAssistant) {
    await button(learner, "课程与内容").press("Enter");
    await verifyAssistant(learner, service);
  }
  if (formal) await verifyNativeZoom(learner, service);
} finally {
  await browser.close();
  await service?.stop();
}
