import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { Agent } from "node:http";
import { createConnection } from "node:net";
import { createServer as createViteServer } from "../frontend/node_modules/vite/dist/node/index.js";

const dev = process.argv.includes("--dev");
const live = process.argv.includes("--real");
const base = dev ? "http://127.0.0.1:5173" : "http://127.0.0.1:8765";
const dataDir = await mkdtemp(join(tmpdir(), "devlearn-browser-"));
const dir = resolve("test-results", dev ? "dev" : "production");
await mkdir(dir, { recursive: true });
const server = spawn(
  resolve("backend/.venv/Scripts/python.exe"),
  ["test/browser_server.py"],
  {
    env: {
      ...process.env,
      PYTHONUTF8: "1",
      DEVLEARN_DEV_PROXY: dev ? "1" : "0",
      DEVLEARN_DATA_DIR: dataDir,
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  },
);
let log = "",
  errors = "";
server.stdout.setEncoding("utf8").on("data", (s) => (log += s));
server.stderr.on("data", (s) => (errors += s));
const exited = new Promise((r) => server.once("exit", r));
let vite, agent, browser;
try {
  for (let i = 0; i < 200 && !log.includes("READY "); i++) {
    if (server.exitCode !== null) throw new Error(errors.slice(-500));
    await sleep(80);
  }
  const code = log.match(/有效） (\S+)/)?.[1];
  const ready = log.match(/READY (\d+) (\d+)/);
  assert.ok(code && ready);
  const workerPid = Number(ready[1]);
  if (dev) {
    // Preserve the configured Vite proxy target and its Host rewriting.
    // Only connect the proxy's TCP socket to the isolated test server.
    agent = new Agent();
    agent.createConnection = (options) =>
      createConnection({ ...options, host: "127.0.0.1", port: Number(ready[2]) });
    vite = await createViteServer({
      root: resolve("frontend"),
      server: {
        proxy: {
          "/api": { target: "http://127.0.0.1:8765", changeOrigin: true, agent },
        },
      },
    });
    await vite.listen();
  }
  browser = await chromium.launch({
    channel: "msedge",
    headless: true,
    args: ["--disable-background-networking"],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const pageErrors = [];
  const workers = [];
  page.on("worker", (w) => workers.push(w.url()));
  page.on("pageerror", (e) => pageErrors.push(e.stack || String(e)));
  await page.goto(base);
  await page.getByLabel("一次性配对码").fill(code);
  await page.getByRole("button", { name: "连接", exact: true }).click();
  const messages = page.getByRole("button", { name: "01　消息与单次调用" });
  const loop = page.getByRole("button", { name: "02　Agent Loop" });
  const tools = page.getByRole("button", { name: "03　实现工具调用" });
  const send = page.getByRole("button", { name: "发送提问" });
  const complete = page.getByRole("button", { name: "标记完成" });
  const lesson = page.getByRole("main");
  await page.getByRole("heading", { name: "消息与单次调用" }).waitFor();
  await messages.waitFor();
  await page.getByRole("heading", { name: "分级提示" }).waitFor();
  await page.screenshot({ path: join(dir, "p1-messages.png") });

  const submissions = [];
  const record = (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/runs")) {
      submissions.push(request.postDataJSON());
    }
  };
  page.on("request", record);
  await send.click();
  await page.getByText(/区分用户消息与助手回复，检查单次调用的消息顺序。/).waitFor();
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await loop.click();
  await send.click();
  await page.getByText(/区分最终回答、工具请求与轮次上限。/).waitFor();
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  page.off("request", record);
  assert.deepEqual(submissions.map((request) => request.step), ["messages", "loop"]);
  assert.equal(submissions[0].question, submissions[1].question);
  assert.equal(submissions[0].packVersion, "1.0.0");

  const progressPath = "**/api/progress";
  const unavailable = (route) => route.fulfill({ status: 503, json: { detail: "进度保存失败，请重试" } });
  await page.route(progressPath, unavailable);
  await complete.click();
  await lesson.getByRole("alert").getByText(/进度保存失败/).waitFor();
  assert.equal(await lesson.getByRole("button", { name: "已完成" }).count(), 0);
  await page.screenshot({ path: join(dir, "p1-progress-error.png") });
  await page.unroute(progressPath, unavailable);
  await complete.click();
  await lesson.getByRole("button", { name: "已完成" }).waitFor();
  await send.click();
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await page.reload();
  await loop.click();
  await lesson.getByRole("button", { name: "已完成" }).waitFor();
  await page.getByLabel("当前练习目录").selectOption("practice-b");
  await complete.waitFor();
  await page.getByLabel("当前练习目录").selectOption("practice-a");
  await lesson.getByRole("button", { name: "已完成" }).waitFor();

  await page.getByRole("button", { name: "知识关系图谱" }).click();
  await page.locator(".graph canvas").first().waitFor();
  const graph = await page.locator(".graph").boundingBox();
  await page.mouse.click(
    graph.x + 0.75 * graph.width,
    graph.y + 0.17 * graph.height,
  );
  await page.getByText("概念 · 工具调用", { exact: true }).waitFor();
  await page.getByRole("button", { name: "工具调用", exact: true }).click();
  await page.screenshot({ path: join(dir, "graph.png") });
  await page.getByRole("button", { name: "进入关联步骤" }).click();
  await page.getByRole("button", { name: "打开 loop.py" }).click();
  await page.getByText("代码编辑仅保留在当前页面，刷新会清除。学习进度会保存。", { exact: true }).waitFor();
  const editor = page.locator(".monaco-editor").first();
  await editor.waitFor();
  await editor.click();
  await page.keyboard.press("Control+a");
  const posted = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/api/runs"),
  );
  await page.getByRole("button", { name: "发送提问" }).click();
  assert.match((await posted).postDataJSON().selection, /execute_tool/);
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("# 内存练习\n");
  await editor.locator(".view-lines").getByText(/内存练习/).waitFor();
  await page.getByRole("button", { name: "Diff", exact: true }).click();
  await page.locator(".monaco-diff-editor").waitFor();
  await page
    .locator(
      ".monaco-diff-editor .line-insert, .monaco-diff-editor .char-insert",
    )
    .first()
    .waitFor({ state: "attached" });
  await page.getByLabel("获取本步反馈").check();
  await page.getByRole("button", { name: "发送提问" }).click();
  await page.getByRole("button", { name: "允许一次" }).waitFor();
  await loop.click();
  assert.equal(await page.getByRole("button", { name: "允许一次" }).count(), 0);
  await tools.click();
  const beforeReload = await page.evaluate(() => sessionStorage.getItem("devlearn.last"));
  let resubmitted = 0;
  const countSubmissions = (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/runs")) resubmitted++;
  };
  page.on("request", countSubmissions);
  await page.reload();
  await tools.click();
  await page.getByRole("button", { name: "允许一次" }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("devlearn.last")), beforeReload);
  assert.equal(resubmitted, 0);
  page.off("request", countSubmissions);
  await page.getByRole("button", { name: "允许一次" }).click();
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await page.getByText("工具 · exercise_feedback · 已结束", { exact: true }).waitFor();
  const exercise = page.getByLabel("获取本步反馈");
  const approve = page.getByRole("button", { name: "允许一次" });
  const interrupted = page.getByText("工具 · exercise_feedback · 已中断", { exact: true });
  await exercise.check();
  await send.click();
  await approve.waitFor();
  await page.getByRole("button", { name: "取消执行" }).click();
  await page.getByText("模拟 · 已取消", { exact: true }).waitFor();
  await interrupted.waitFor();
  await page.screenshot({ path: join(dir, "tool-cancelled.png") });

  await send.click();
  await approve.waitFor();
  process.kill(workerPid);
  await page.getByText("模拟 · 失败", { exact: true }).waitFor();
  await interrupted.waitFor();
  await page.screenshot({ path: join(dir, "tool-interrupted.png") });

  await send.click();
  await approve.waitFor();
  await approve.click();
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await page.getByText("工具 · exercise_feedback · 已结束", { exact: true }).waitFor();
  await page.screenshot({ path: join(dir, "tool-recovered.png") });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.locator(".monaco-editor").first().waitFor();
  await page.screenshot({ path: join(dir, "workspace.png") });
  await page.getByLabel("当前练习目录").selectOption("practice-b");
  assert.equal(
    await page.getByText("模拟 · 已完成", { exact: true }).count(),
    0,
  );
  if (live) {
    await page.getByLabel("获取本步反馈").uncheck();
    await page.getByLabel("调用方式").selectOption("real");
    await page.getByRole("button", { name: "发送提问" }).click();
    await page
      .getByText("DoCode · 已完成", { exact: true })
      .waitFor({ timeout: 150000 });
    const last = await page.evaluate(async () =>
      (await fetch("/api/history?workspace=practice-b&step=tools")).json(),
    );
    console.log(
      "browser live",
      JSON.stringify({
        runId: last.last.runId,
        metrics: last.last.metrics,
        step: last.last.context.step,
      }),
    );
    console.log("synthetic tutor reply", last.last.text);
  }
  await page.setViewportSize({ width: 430, height: 840 });
  await page.getByRole("button", { name: "导师", exact: true }).click();
  assert.ok(await page.getByRole("button", { name: "发送提问" }).isVisible());
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({ path: join(dir, "narrow.png") });
  assert.deepEqual(pageErrors, []);
  assert.ok(workers.length > 0, "Monaco must start an editor worker");
  console.log(
    "Browser passed:",
    dev ? "Vite development proxy" : "FastAPI static build",
  );
} finally {
  try {
    try {
      await browser?.close();
    } finally {
      agent?.destroy();
      await vite?.close();
    }
  } finally {
    server.stdin.end("\n");
    const result = await Promise.race([exited, sleep(12000, null, { ref: false })]);
    if (result !== 0 && server.exitCode === null) {
      server.kill();
      await exited;
    }
    assert.ok(
      log.includes("WORKER_REAPED"),
      "Worker was not reaped: " + errors.slice(-500),
    );
    const reaped = [...log.matchAll(/WORKER_REAPED (\d+)/g)].map((match) => Number(match[1]));
    for (const pid of reaped) {
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    }
    console.log("Worker PIDs reaped:", reaped.join(", "));
  }
}
