import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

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
let vite, browser;
try {
  for (let i = 0; i < 200 && !log.includes("READY "); i++) {
    if (server.exitCode !== null) throw new Error(errors.slice(-500));
    await sleep(80);
  }
  const code = log.match(/有效） (\S+)/)?.[1];
  assert.ok(code && log.includes("READY "));
  if (dev) {
    vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js"], {
      cwd: resolve("frontend"),
      windowsHide: true,
      stdio: "ignore",
    });
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(base)).ok) break;
      } catch {}
      await sleep(150);
    }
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
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("# 内存练习");
  await page.getByRole("button", { name: "Diff", exact: true }).click();
  await page.locator(".monaco-diff-editor").waitFor();
  await page
    .locator(
      ".monaco-diff-editor .line-insert, .monaco-diff-editor .char-insert",
    )
    .first()
    .waitFor({ state: "attached" });
  await page.getByLabel("验证工具授权").check();
  await page.getByRole("button", { name: "发送提问" }).click();
  await page.getByRole("button", { name: "允许一次" }).waitFor();
  await page.getByRole("button", { name: "01　Agent Loop" }).click();
  assert.equal(await page.getByRole("button", { name: "允许一次" }).count(), 0);
  await page.getByRole("button", { name: "02　实现工具调用" }).click();
  const beforeReload = await page.evaluate(() => sessionStorage.getItem("devlearn.last"));
  let resubmitted = 0;
  const countSubmissions = (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/runs")) resubmitted++;
  };
  page.on("request", countSubmissions);
  await page.reload();
  await page.getByRole("button", { name: "允许一次" }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("devlearn.last")), beforeReload);
  assert.equal(resubmitted, 0);
  page.off("request", countSubmissions);
  await page.getByRole("button", { name: "允许一次" }).click();
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.locator(".monaco-editor").first().waitFor();
  await page.screenshot({ path: join(dir, "workspace.png") });
  await page.getByLabel("当前练习目录").selectOption("practice-b");
  assert.equal(
    await page.getByText("模拟 · 已完成", { exact: true }).count(),
    0,
  );
  if (live) {
    await page.getByLabel("验证工具授权").uncheck();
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
  await browser?.close();
  vite?.kill();
  server.stdin.end("\n");
  const result = await Promise.race([
    exited,
    sleep(12000, null, { ref: false }),
  ]);
  if (result !== 0 && server.exitCode === null) server.kill();
  assert.ok(
    log.includes("WORKER_REAPED"),
    "Worker was not reaped: " + errors.slice(-500),
  );
}
