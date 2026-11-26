import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

assert.ok(process.argv[2], "Pass the isolated production bundle.");
const data = await mkdtemp(join(tmpdir(), "devlearn-author-"));
const screenshots = resolve(process.env.DEVLEARN_BROWSER_RESULT_DIR ?? "test-results/p8/author");
await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-background-networking"] });

async function launch() {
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

let service;
try {
  service = await launch();
  const page = await pair(service);
  await button(page, "新建阅读课").press("Enter");
  await page.getByLabel("课程名称").fill("工具调用阅读课");
  await page.getByLabel("课程目标").fill("根据调用 ID 匹配请求和返回");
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
} finally {
  await browser.close();
  await service?.stop();
}
