import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

const base = "http://127.0.0.1:8765";
const miniAgent = process.argv.includes("--mini-agent");
const data = await mkdtemp(join(tmpdir(), "devlearn-formal-"));
const pack = join(data, "课堂样包");
const artifacts = resolve(miniAgent ? "test-results/p5-formal" : "test-results/p4-formal");
if (!miniAgent) await cp(resolve("test/fixtures/p4-course"), pack, { recursive: true });
await mkdir(artifacts, { recursive: true });

async function formalLaunch() {
  const id = randomUUID();
  const logPath = join(data, id + ".log");
  const stopPath = join(data, id + ".stop");
  const child = spawn(resolve("backend/.venv/Scripts/python.exe"),
    ["test/launcher_console.py", "browser", logPath, stopPath], {
    env: { ...process.env, DEVLEARN_DATA_DIR: join(data, "profile"), PYTHONUTF8: "1", PI_OFFLINE: "1" },
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let log = "";
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
  const exited = new Promise((finish) => child.once("close", finish));
  function diagnostics() {
    return (log + errors).replace(/有效） \S+/g, "有效） [已隐去]").slice(-1000);
  }
  async function stop() {
    if (child.exitCode === null) await writeFile(stopPath, "");
    const status = await Promise.race([exited, sleep(20000, "timeout", { ref: false })]);
    if (status === "timeout") {
      child.kill();
      await exited;
    }
    assert.equal(status, 0, diagnostics());
  }
  try {
    for (let retry = 0; retry < 150; retry++) {
      log = await readFile(logPath, "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      if (child.exitCode !== null) throw new Error(diagnostics());
      const code = log.match(/有效） (\S+)/)?.[1];
      const pid = Number(log.match(/Started server process[^\d]*(\d+)/)?.[1]);
      if (code && pid) return { code, pid, stop };
      await sleep(75);
    }
    throw new Error("正式启动器未就绪 " + diagnostics());
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
}

async function open(browser, code) {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(base)).ok) { ready = true; break; }
    } catch {
      // The console may print its code while the Worker is still starting.
    }
    await sleep(60);
  }
  assert.ok(ready, "正式生产端口未就绪");
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route("https://example.invalid/**", (route) => route.abort());
  await page.goto(base);
  await page.getByLabel("一次性配对码").fill(code);
  await page.getByRole("button", { name: "连接", exact: true }).click();
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  return page;
}

async function readApi(page, path) {
  const result = await page.request.get(base + path);
  assert.equal(result.status(), 200, path);
  return result.json();
}

function getHistory(page, project, workspace = "practice-a") {
  return readApi(page, `/api/history?workspace=${workspace}&step=tools&project=${project}`);
}

function button(page, name) {
  return page.getByRole("button", { name, exact: true });
}

function screenshot(page, name) {
  return page.screenshot({
    path: join(artifacts, name + ".png"),
    mask: [page.getByLabel("当前练习目录")],
    maskColor: "#242a36",
  });
}

function mutation(page, path) {
  return page.waitForResponse((item) =>
    item.request().method() === "POST" && new URL(item.url()).pathname.endsWith(path));
}

async function runCheck(page, expected) {
  await button(page, "测试").click();
  await button(page, "预览本步测试").click();
  const response = mutation(page, "/api/runs");
  await button(page, "确认运行测试").click();
  assert.equal((await response).status(), 200);
  await page.getByText(expected, { exact: true }).waitFor();
}

async function commitFile(page, label) {
  const response = mutation(page, "/commit");
  await button(page, label).click();
  const result = await response;
  assert.equal(result.status(), 200);
  return result.json();
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function prepareDiskExercise(page) {
  await button(page, "知识关系图谱").click();
  await page.getByLabel("搜索知识").fill("工具调用");
  await button(page, "工具调用").click();
  await page.getByRole("region", { name: "图谱详情" })
    .getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  await button(page, "局部探索").click();
  await page.locator("summary").filter({ hasText: /^直接关系/ }).click();
  await button(page, "Mini Agent · 教授 → 工具调用").click();
  await page.getByRole("region", { name: "关系依据" }).getByRole("link", { name: /第 3 章/ }).waitFor();
  await screenshot(page, "graph");
  await button(page, "学习：实现工具调用").click();
  await page.getByRole("heading", { name: "实现工具调用", exact: true }).waitFor();

  const practice = join(data, "Mini Agent 练习");
  const path = join(practice, "loop.py");
  await mkdir(practice);
  await page.locator("summary").filter({ hasText: /^练习目录$/ }).click();
  await button(page, "绑定本机目录").click();
  await page.getByLabel("本机绝对路径").fill(practice);
  await page.getByLabel("绑定方式").selectOption("initialize");
  await button(page, "预览绑定").click();
  await button(page, "确认绑定").waitFor();
  await assert.rejects(readFile(path), { code: "ENOENT" });
  await button(page, "确认绑定").click();
  await page.getByText(/^磁盘版本 [a-f0-9]{12} · 已保存$/).waitFor();
  const workspace = await page.getByLabel("当前练习目录").inputValue();
  assert.match(workspace, /^[a-f0-9]{32}$/);
  return { workspace, path, original: await readFile(path) };
}

async function learnTools(page, workspace, path, original) {
  const checkUrl = `/api/workspaces/${workspace}/tests/tools`;
  await runCheck(page, "检查未通过");
  const failed = await readApi(page, checkUrl);
  assert.equal(failed.status, "completed");
  assert.equal(failed.checkResult.passed, false);
  assert.equal(failed.checkResult.revision, digest(original));
  await screenshot(page, "check-failed");

  await button(page, "指导").click();
  await button(page, "打开 loop.py").click();
  const targetLine = original.toString("utf8").split("\n").findIndex((line) => line.includes("练习 03"));
  assert.ok(targetLine > 0);
  await page.locator(".monaco-editor:visible .view-lines").getByText(/NotImplementedError/).first().waitFor();
  await page.locator(".monaco-editor:visible").first().click();
  await page.keyboard.press("Control+Home");
  for (let line = 0; line < targetLine; line++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");

  const tutor = page.locator(".tutor");
  const guidedResponse = mutation(page, "/api/runs");
  await button(page, "发送提问").click();
  const guided = await guidedResponse;
  assert.equal(guided.status(), 200);
  const request = guided.request().postDataJSON();
  assert.equal(request.disk.tutorMode, "guided");
  assert.match(request.selection, /NotImplementedError/);
  await tutor.getByText(/等待异步结果/).waitFor();
  await tutor.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await screenshot(page, "guided");

  await page.getByLabel("教学模式").selectOption("assist");
  await button(page, "发送提问").click();
  await button(page, "查看修改提案").click();
  await page.locator(".monaco-diff-editor:visible").waitFor();
  await screenshot(page, "assist-diff");
  assert.deepEqual(await readFile(path), original);
  const applied = await commitFile(page, "应用修改");
  const updated = await readFile(path);
  assert.match(updated.toString("utf8"), /return await tool\(argument\)/);
  assert.notEqual(digest(updated), digest(original));
  assert.equal(applied.revision, digest(updated));

  await runCheck(page, "检查通过");
  const passed = await readApi(page, checkUrl);
  assert.equal(passed.status, "completed");
  assert.equal(passed.checkResult.passed, true);
  assert.equal(passed.checkResult.revision, digest(updated));
  assert.notEqual(passed.runId, failed.runId);
  await screenshot(page, "check-passed");
  await button(page, "指导").click();
  await button(page, "标记完成").click();
  await button(page, "已完成").waitFor();
  const history = await getHistory(page, "mini-agent", workspace);
  assert.equal(history.progress, "completed");
  const { last } = history;
  assert.equal(last.mode, "simulated");
  assert.equal(last.status, "completed");
  assert.equal(last.context.project, "mini-agent");
  assert.equal(last.context.workspace, workspace);
  assert.equal(last.context.step, "tools");
  assert.equal(last.context.disk.tutorMode, "assist");
  assert.equal(last.context.disk.revision, digest(original));
  assert.equal(passed.context.workspace, workspace);
  assert.equal(passed.context.project, "mini-agent");
  assert.equal(passed.context.step, "tools");
  assert.deepEqual(await getHistory(page, "mini-agent"), { progress: "new", last: null });
  return { failed, passed, last, updated, checkUrl };
}

async function recoverDiskExercise(page, workspace, path, original, saved) {
  await page.locator("summary").filter({ hasText: /^练习目录$/ }).click();
  await page.getByLabel("当前练习目录").selectOption(workspace);
  await button(page, "03　实现工具调用").click();
  await button(page, "已完成").waitFor();
  await page.locator(".tutor").getByText("模拟 · 已完成", { exact: true }).waitFor();
  const history = await getHistory(page, "mini-agent", workspace);
  assert.equal(history.progress, "completed");
  assert.equal(history.last.runId, saved.last.runId);
  assert.equal(history.last.text, saved.last.text);
  assert.deepEqual(history.last.context, saved.last.context);
  assert.deepEqual(await readFile(path), saved.updated);
  await button(page, "测试").click();
  await page.getByText("检查通过", { exact: true }).waitFor();
  const check = await readApi(page, saved.checkUrl);
  assert.equal(check.runId, saved.passed.runId);
  assert.deepEqual(check.checkResult, saved.passed.checkResult);
  assert.equal(await page.getByText(/旧版本结果/).count(), 0);
  await screenshot(page, "after-restart");

  await button(page, "编辑").click();
  await button(page, "预览撤销").click();
  const undo = await commitFile(page, "确认撤销");
  const restored = await readFile(path);
  assert.deepEqual(restored, original);
  assert.equal(undo.revision, digest(restored));
  await button(page, "测试").click();
  await page.getByText(/旧版本结果/).waitFor();
  await screenshot(page, "after-undo");
  await button(page, "指导").click();
  await button(page, "已完成").waitFor();
  return restored;
}

async function stopServer(service) {
  await service.stop();
  assert.throws(() => process.kill(service.pid, 0), { code: "ESRCH" });
}

async function runMiniAgent(browser) {
  let service = await formalLaunch();
  try {
    const firstPid = service.pid;
    const page = await open(browser, service.code);
    const { workspace, path, original } = await prepareDiskExercise(page);
    const saved = await learnTools(page, workspace, path, original);
    await stopServer(service);

    service = await formalLaunch();
    const secondPid = service.pid;
    assert.notEqual(firstPid, secondPid);
    const reopened = await open(browser, service.code);
    const restored = await recoverDiskExercise(reopened, workspace, path, original, saved);
    await stopServer(service);

    const proof = {
      commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      entry: base, edge: browser.version(), project: "mini-agent", step: "tools", workspace,
      file: "loop.py", revisions: { starter: digest(original), applied: digest(saved.updated), restored: digest(restored) },
      checks: { initialFailure: saved.failed.runId, appliedPass: saved.passed.runId,
        afterRestart: saved.passed.runId, afterUndo: "old_revision" },
      tutor: { mode: "simulated", restoredAssistRun: saved.last.runId },
      manualProgress: { afterRestart: "completed", afterUndo: "completed" },
      shutdown: { event: "Windows CTRL_C_EVENT", firstPid, secondPid, exitCode: 0 },
    };
    await writeFile(join(artifacts, "proof.json"), JSON.stringify(proof, null, 2) + "\n", "utf8");
    console.log("Formal Edge Mini Agent exercise passed", JSON.stringify(proof));
  } finally {
    await service.stop();
  }
}

async function runImportedProject(browser) {
  let service = await formalLaunch();
  try {
    const firstPid = service.pid;
    const page = await open(browser, service.code);
    await page.getByRole("button", { name: "课程与内容" }).click();
    await page.locator("summary").filter({ hasText: /^导入本机目录$/ }).click();
    await page.getByLabel("内容包绝对路径").fill(pack);
    await page.getByRole("button", { name: "预览导入" }).click();
    await page.getByRole("button", { name: "确认导入" }).click();
    await page.getByText("已安装 响应轨迹练习", { exact: true }).waitFor();
    await page.getByRole("button", { name: "返回学习位置" }).click();
    await page.getByRole("button", { name: "知识关系图谱", exact: true }).click();
    await page.getByLabel("搜索知识").fill("工具调用");
    await page.getByRole("button", { name: "工具调用", exact: true }).click();
    await page.getByRole("button", { name: "学习：追踪工具结果" }).click();
    await page.getByRole("heading", { name: "工具轨迹阅读" }).waitFor();
    await page.getByRole("button", { name: "打开 trace.txt" }).click();
    await page.locator(".monaco-editor .view-lines").getByText(/call=1/).first().waitFor();
    await page.getByRole("button", { name: "指导", exact: true }).click();
    await page.getByRole("button", { name: "发送提问" }).click();
    await page.getByText(/先找 tool_request/).waitFor();
    await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
    await page.getByRole("button", { name: "标记完成" }).click();
    await page.getByRole("button", { name: "已完成", exact: true }).waitFor();
    const before = await getHistory(page, "trace-basics");
    assert.equal(before.progress, "completed");
    assert.equal(before.last.context.project, "trace-basics");
    assert.deepEqual(await getHistory(page, "mini-agent"), { progress: "new", last: null });
    await page.screenshot({ path: join(artifacts, "before-restart.png") });
    await stopServer(service);

    service = await formalLaunch();
    const secondPid = service.pid;
    assert.notEqual(firstPid, secondPid);
    const reopened = await open(browser, service.code);
    await reopened.getByLabel("当前项目").selectOption("trace-basics");
    await reopened.getByRole("button", { name: /追踪工具结果/ }).click();
    await reopened.getByRole("button", { name: "已完成", exact: true }).waitFor();
    await reopened.getByText(/先找 tool_request/).waitFor();
    const after = await getHistory(reopened, "trace-basics");
    assert.equal(after.last.runId, before.last.runId);
    assert.equal(after.progress, "completed");
    assert.deepEqual(await getHistory(reopened, "mini-agent"), { progress: "new", last: null });
    await reopened.screenshot({ path: join(artifacts, "after-restart.png") });
    const record = JSON.parse((await readFile(join(data, "profile/runs.jsonl"), "utf8")).trim());
    assert.equal(record.runId, after.last.runId);
    assert.equal(record.mode, "simulated");
    assert.equal(record.cost, null);
    assert.equal(record.usage, null);
    assert.ok(record.firstTokenMs > 0 && record.totalMs >= record.firstTokenMs);
    assert.ok(!JSON.stringify(record).includes("tool_request"));
    await writeFile(join(artifacts, "metrics-sample.json"), JSON.stringify(record, null, 2) + "\n", "utf8");
    await stopServer(service);
    const proof = { entry: base, firstPid, secondPid, project: "trace-basics", step: "tools",
      workspace: "practice-a", restoredRun: after.last.runId, restoredProgress: after.progress,
      defaultProjectProgress: "new", shutdown: "Windows CTRL_C_EVENT", mode: "simulated",
      firstTokenMs: record.firstTokenMs, totalMs: record.totalMs };
    await writeFile(join(artifacts, "proof.json"), JSON.stringify(proof, null, 2) + "\n", "utf8");
    console.log("Formal Edge launch, shutdown and restart passed", JSON.stringify(proof));
  } finally {
    await service.stop();
  }
}

const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-background-networking"] });
try {
  await (miniAgent ? runMiniAgent(browser) : runImportedProject(browser));
} finally {
  await browser.close();
}
