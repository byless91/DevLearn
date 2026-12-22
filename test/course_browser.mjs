import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

assert.ok(process.argv[2], "Pass a separately built static frontend.");
const bundle = resolve(process.argv[2]);
await access(join(bundle, "index.html"));
const data = await mkdtemp(join(tmpdir(), "devlearn-courses-"));
const artifacts = resolve(process.env.DEVLEARN_BROWSER_RESULT_DIR ?? "test-results/p6/courses");
await mkdir(artifacts, { recursive: true });
const traceTitle = "读懂一次 Agent 调用轨迹";
const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-background-networking"] });

async function launch() {
  const server = spawn(resolve("backend/.venv/Scripts/python.exe"), ["test/browser_server.py"], {
    env: {
      ...process.env,
      DEVLEARN_BROWSER_STATIC_DIR: bundle, DEVLEARN_DEV_PROXY: "0",
      DEVLEARN_DATA_DIR: data, DOCODE_API_KEY: "P6_COURSES_OFFLINE_FIXTURE", PYTHONUTF8: "1",
    },
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  });
  let output = "";
  server.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  const exited = once(server, "close").then(([status]) => status);
  async function stop() {
    if (server.exitCode === null) server.stdin.end("\n");
    const status = await Promise.race([exited, sleep(12000, "timeout", { ref: false })]);
    if (status === "timeout") {
      server.kill();
      await exited;
    }
    assert.equal(status, 0, "Temporary service did not exit normally.");
    const reaped = output.match(/WORKER_REAPED (\d+)/);
    assert.ok(reaped, "Temporary Worker was not reaped.");
    assert.throws(() => process.kill(Number(reaped[1]), 0), { code: "ESRCH" });
  }
  for (let i = 0; i < 150 && server.exitCode === null; i++) {
    const ready = output.match(/READY \d+ (\d+)/);
    const code = output.match(/有效） (\S+)/)?.[1];
    if (ready && code) {
      const port = Number(ready[1]);
      assert.ok(port > 0 && port !== 8765);
      return { base: "http://127.0.0.1:" + port, port, code, stop };
    }
    await sleep(80);
  }
  await stop();
  throw new Error("Temporary course server was not ready.");
}

function button(page, name) {
  return page.getByRole("button", { name, exact: true });
}

async function pair(service) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(service.base);
  await page.getByLabel("一次性配对码").fill(service.code);
  await button(page, "连接").click();
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  return page;
}

async function history(page, service, project) {
  const response = await page.request.get(service.base + "/api/history?workspace=practice-a&step=tools&project=" + project);
  assert.equal(response.status(), 200);
  return response.json();
}

async function addToolTag(page, name) {
  await page.getByLabel("搜索知识").fill("工具调用");
  await button(page, "工具调用").press("Enter");
  const editor = page.getByRole("group", { name: "知识点标签" });
  await button(page, "添加标签").press("Enter");
  await editor.getByLabel("标签名称").fill(name);
  await editor.getByLabel("标签名称").press("Enter");
  await button(page, "移除标签 " + name).waitFor();
  await button(page, "收起标签输入").press("Enter");
}

let service;
try {
  service = await launch();
  const firstPort = service.port;
  const page = await pair(service);
  const tutor = page.locator(".tutor");
  const select = page.getByLabel("当前项目");
  const prompt = page.getByLabel("导师问题");
  const miniDraft = page.locator(".view-lines .view-line").filter({ hasText: /P6\s+草稿/ });
  await button(page, "03　实现工具调用").press("Enter");
  await button(page, "标记完成").press("Enter");
  await page.locator(".lesson-completed:visible").waitFor();
  await button(page, "打开 loop.py").press("Enter");
  await page.locator(".monaco-editor:visible").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("# P6 草稿\n");
  await miniDraft.waitFor();
  await promiseOfLateMiniReply();

  async function promiseOfLateMiniReply() {
    let resume;
    const gate = new Promise((resolve) => { resume = resolve; });
    const events = "**/api/runs/*/events?*";
    await page.route(events, async (route) => { await gate; await route.continue(); }, { times: 1 });
    const began = page.waitForRequest((request) => request.url().includes("/events?after="));
    try {
      await prompt.fill("Mini Agent 草稿问题");
      await button(page, "发送提问").press("Enter");
      await began;
      await button(page, "课程与内容").press("Enter");
      await page.getByText(traceTitle, { exact: true }).waitFor();
      await page.getByText("示例阅读课", { exact: true }).waitFor();
      assert.equal(await page.locator(".app-header").getByRole("button", { name: "+ 新建专区" }).count(), 0);
      await page.screenshot({ path: join(artifacts, "discover.png") });
      await button(page, "预览轨迹课").press("Enter");
      await page.getByText(/DevLearn 原创合成教学轨迹/).waitFor();
      assert.ok(await page.locator(".pack-preview").evaluate((element) => element === document.activeElement));
      await button(page, "确认导入").press("Enter");
      await page.getByRole("heading", { name: "找到首次响应", exact: true }).waitFor();
      assert.equal(await select.inputValue(), "agent-trace");
      assert.notEqual(await prompt.inputValue(), "Mini Agent 草稿问题");
    } finally {
      resume();
    }
    await button(page, "取消执行").waitFor({ state: "hidden" });
    assert.equal(await tutor.getByText("离线示例 · 已完成", { exact: true }).count(), 0);
  }

  await button(page, "打开 trace.txt").press("Enter");
  await page.getByText("只读原稿", { exact: true }).waitFor();
  await page.locator(".view-lines").getByText(/run.start/).first().waitFor();
  for (const label of ["测试", "编辑", "修改对比", "进阶：本机目录练习", "查看修改提案"]) {
    assert.equal(await button(page, label).count(), 0, label);
  }
  assert.equal(await page.getByLabel("教学模式").count(), 0);
  assert.equal(await page.getByLabel("调用方式").inputValue(), "simulated");
  await page.screenshot({ path: join(artifacts, "read-only.png") });

  await button(page, "02　定位工具结果").press("Enter");
  assert.equal(await prompt.inputValue(), "");
  await prompt.fill("为什么第二个请求的结果先返回？");
  await button(page, "发送提问").press("Enter");
  await tutor.locator(".tutor-response").getByText(/核对 c-18 与 c-17.*第二个请求的结果先返回/).waitFor();
  await tutor.getByText("离线示例 · 已完成", { exact: true }).waitFor();
  assert.equal(await tutor.locator(".tutor-offline-banner").count(), 0);
  assert.equal(await prompt.inputValue(), "");
  await button(page, "标记完成").press("Enter");
  await page.locator(".lesson-completed:visible").waitFor();
  const trace = await history(page, service, "agent-trace");
  const mini = await history(page, service, "mini-agent");
  assert.equal(mini.progress, "completed");
  assert.equal(trace.progress, "completed");
  assert.equal(mini.last.context.project, "mini-agent");
  assert.equal(trace.last.context.project, "agent-trace");
  assert.notEqual(trace.last.runId, mini.last.runId);

  await select.selectOption("mini-agent");
  await page.getByRole("heading", { name: "实现工具调用" }).waitFor();
  assert.equal(await button(page, "编辑").getAttribute("aria-pressed"), "true");
  await page.locator(".monaco-editor:visible").waitFor();
  await page.locator(".monaco-editor:visible").click();
  await page.keyboard.press("Control+Home");
  await miniDraft.waitFor();
  assert.equal(await prompt.inputValue(), "");
  await button(page, "知识关系图谱").press("Enter");
  assert.equal(await page.locator(".rail .chapter-list").count(), 0);
  await page.getByLabel("搜索知识").fill("工具调用");
  await button(page, "工具调用").press("Enter");
  const miniLink = "Mini Agent／学习：实现工具调用";
  const traceLink = traceTitle + "／学习：定位工具结果";
  await button(page, miniLink).waitFor();
  await button(page, traceLink).waitFor();
  await page.screenshot({ path: join(artifacts, "graph-links.png") });
  await button(page, traceLink).press("Enter");
  await page.locator(".lesson-completed:visible").waitFor();
  await tutor.locator(".tutor-response").getByText(/核对 c-18 与 c-17.*第二个请求的结果先返回/).waitFor();
  await button(page, "知识关系图谱").press("Enter");
  await button(page, miniLink).press("Enter");
  await page.getByRole("heading", { name: "实现工具调用" }).waitFor();
  await page.locator(".lesson-completed:visible").waitFor();

  await button(page, "知识关系图谱").press("Enter");
  await addToolTag(page, "待复习");
  await addToolTag(page, "项目会用");
  const tagGraph = join(data, "图谱标签重启夹具");
  await cp(resolve("test/fixtures/p4-knowledge"), tagGraph, { recursive: true });
  await button(page, "课程与内容").press("Enter");
  const content = page.getByRole("region", { name: "课程与内容" });
  await content.locator(".action-menu-labeled summary").press("Enter");
  await button(content, "导入已有内容").press("Enter");
  await button(content, "本机目录").press("Enter");
  await page.getByLabel("内容类型").selectOption("knowledge");
  await page.getByLabel("内容包绝对路径").fill(tagGraph);
  await button(page, "预览导入").press("Enter");
  await button(page, "确认导入").press("Enter");
  await content.getByText("已安装 响应轨迹图", { exact: true }).waitFor();
  await content.getByRole("tab", { name: "学习专区", exact: true }).press("Enter");
  await content.getByRole("tabpanel", { name: "学习专区" }).locator(".pack-list li").filter({ hasText: "响应轨迹图" })
    .getByRole("button", { name: "打开知识包" }).press("Enter");
  await addToolTag(page, "待复习");

  await service.stop();
  service = await launch();
  const reopened = await pair(service);
  await button(reopened, "03　实现工具调用").press("Enter");
  await reopened.locator(".lesson-completed:visible").waitFor();
  assert.deepEqual(await history(reopened, service, "mini-agent"), mini);
  await reopened.getByLabel("当前项目").selectOption("agent-trace");
  await button(reopened, "02　定位工具结果").press("Enter");
  await reopened.locator(".lesson-completed:visible").waitFor();
  await reopened.locator(".tutor .tutor-response").getByText(/核对 c-18 与 c-17.*第二个请求的结果先返回/).waitFor();
  assert.deepEqual(await history(reopened, service, "agent-trace"), trace);
  await reopened.screenshot({ path: join(artifacts, "after-restart.png") });
  await button(reopened, "知识关系图谱").press("Enter");
  await button(reopened, "我的标签").press("Enter");
  const sidebar = reopened.getByRole("complementary", { name: "我的标签" });
  const review = sidebar.locator("summary").filter({ hasText: /^待复习/ });
  const project = sidebar.locator("summary").filter({ hasText: /^项目会用/ });
  await review.press("Enter");
  assert.equal(await review.textContent(), "待复习2 个知识点");
  assert.equal(await project.textContent(), "项目会用1 个知识点");
  await sidebar.getByRole("button", { name: "工具调用 Agent 开发" }).waitFor();
  await sidebar.getByRole("button", { name: "工具调用 响应轨迹图" }).waitFor();
  await reopened.screenshot({ path: join(artifacts, "p7-tags-after-restart.png") });
  await sidebar.getByRole("button", { name: "工具调用 响应轨迹图" }).press("Enter");
  await reopened.locator(".graph-heading").getByText("响应轨迹图 · 1.0.0").waitFor();
  await button(reopened, "移除标签 待复习").waitFor();
  const proof = { firstPort, restartPort: service.port, edge: browser.version(),
    miniRun: mini.last.runId, traceRun: trace.last.runId, restoredProgress: "completed",
    guidedOnly: true, retainedDraftOnSwitch: true, lateReplyKeptOriginalScope: true,
    tagsAfterRestart: { 待复习: 2, 项目会用: 1 } };
  await service.stop();
  await writeFile(join(artifacts, "proof.json"), JSON.stringify(proof, null, 2) + "\n");
  console.log("Formal courses, isolated Edge and service restart passed", JSON.stringify(proof));
} finally {
  try {
    await browser.close();
  } finally {
    await service?.stop();
  }
}
