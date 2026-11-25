import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

const base = "http://127.0.0.1:8765";
const data = await mkdtemp(join(tmpdir(), "devlearn-formal-"));
const pack = join(data, "课堂样包");
const artifacts = resolve("test-results/p4-formal");
await cp(resolve("test/fixtures/p4-course"), pack, { recursive: true });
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

function getHistory(page, project) {
  return page.evaluate(async (owner) => {
    const result = await fetch("/api/history?workspace=practice-a&step=tools&project=" + owner);
    if (!result.ok) throw new Error("history " + result.status);
    return result.json();
  }, project);
}

let service;
let browser;
try {
  service = await formalLaunch();
  const firstPid = service.pid;
  browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-background-networking"] });
  const page = await open(browser, service.code);
  await page.getByRole("button", { name: "本地内容与设置" }).click();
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
  await service.stop();
  assert.throws(() => process.kill(firstPid, 0), { code: "ESRCH" });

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
  await service.stop();
  assert.throws(() => process.kill(secondPid, 0), { code: "ESRCH" });
  const proof = { entry: base, firstPid, secondPid, project: "trace-basics", step: "tools",
    workspace: "practice-a", restoredRun: after.last.runId, restoredProgress: after.progress,
    defaultProjectProgress: "new", shutdown: "Windows CTRL_C_EVENT", mode: "simulated",
    firstTokenMs: record.firstTokenMs, totalMs: record.totalMs };
  await writeFile(join(artifacts, "proof.json"), JSON.stringify(proof, null, 2) + "\n", "utf8");
  console.log("Formal Edge launch, shutdown and restart passed", JSON.stringify(proof));
} finally {
  try {
    await browser?.close();
  } finally {
    await service?.stop();
  }
}
