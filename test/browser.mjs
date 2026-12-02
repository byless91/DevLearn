import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { Agent } from "node:http";
import { createConnection } from "node:net";
import { createHash } from "node:crypto";
import { createServer as createViteServer } from "../frontend/node_modules/vite/dist/node/index.js";

const dev = process.argv.includes("--dev");
const live = process.argv.includes("--real");
let base = dev ? "http://127.0.0.1:5173" : "http://127.0.0.1:8765";
const dataDir = await mkdtemp(join(tmpdir(), "devlearn-browser-"));
const dir = resolve(process.env.DEVLEARN_BROWSER_RESULT_DIR ?? join("test-results", dev ? "dev" : "production"));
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
      ...(live ? {} : { DOCODE_API_KEY: "P4_BROWSER_SECRET_MARKER" }),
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
  if (!dev && process.env.DEVLEARN_BROWSER_STATIC_DIR) {
    base = "http://127.0.0.1:" + ready[2];
  }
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
  await page.getByRole("heading", { name: "DevLearn 本机配对" }).waitFor();
  await page.screenshot({ path: join(dir, "p6-pairing.png") });
  await page.getByLabel("一次性配对码").fill(code);
  await page.getByRole("button", { name: "连接", exact: true }).click();
  const messages = page.getByRole("button", { name: "01　消息与单次调用" });
  const loop = page.getByRole("button", { name: "02　Agent Loop" });
  const tools = page.getByRole("button", { name: "03　实现工具调用" });
  const send = page.getByRole("button", { name: "发送提问" });
  const ask = async (question = "请说明当前步骤的关键点") => {
    await page.getByLabel("导师问题").fill(question);
    await send.click();
  };
  const complete = page.getByRole("button", { name: "标记完成" });
  const lesson = page.getByRole("main");
  await page.getByRole("heading", { name: "消息与单次调用" }).waitFor();
  await messages.waitFor();
  await page.getByRole("heading", { name: "分级提示" }).waitFor();
  await page.screenshot({ path: join(dir, "p1-messages.png") });
  assert.equal(await page.getByRole("slider").count(), 0);
  const railSplitter = page.getByRole("separator", { name: "调整导航栏宽度" });
  const resetLayoutBtn = page.getByRole("button", { name: "重置布局", exact: true });
  const originalWidth = Number(await railSplitter.getAttribute("aria-valuenow"));
  assert.equal(await resetLayoutBtn.count(), 0);
  await railSplitter.focus();
  await railSplitter.press("ArrowRight");
  assert.ok(Number(await railSplitter.getAttribute("aria-valuenow")) > originalWidth);
  await resetLayoutBtn.waitFor();
  assert.equal(await resetLayoutBtn.isEnabled(), true);
  await resetLayoutBtn.press("Enter");
  assert.equal(Number(await railSplitter.getAttribute("aria-valuenow")), originalWidth);
  assert.equal(await resetLayoutBtn.count(), 0);

  const submissions = [];
  const record = (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/runs")) {
      submissions.push(request.postDataJSON());
    }
  };
  page.on("request", record);
  await ask("请说明当前步骤的关键点");
  await page.getByText(/明白模型本身不记事，把 user 和 assistant 两条消息按顺序记进列表/).waitFor();
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await loop.click();
  await ask("请说明当前步骤的关键点");
  await page.getByText(/把一问一答变成循环，分清最终回答、响应耗尽和轮次上限三种结束方式/).waitFor();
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
  await ask("完成后的追问");
  await page.locator('.tutor-turn[data-latest="true"]').getByText("模拟 · 已完成", { exact: true }).waitFor();
  await page.reload();
  await loop.click();
  await lesson.getByRole("button", { name: "已完成" }).waitFor();
  assert.equal(await page.getByLabel("当前练习目录").count(), 0);
  const isolatedB = await page.evaluate(async () =>
    (await fetch("/api/projects/mini-agent?workspace=practice-b")).json(),
  );
  assert.equal(isolatedB.progress.loop, "new");

  const graphButton = page.getByRole("button", { name: "知识关系图谱" });
  const graphHeading = page.getByRole("heading", { name: "知识关系图谱" });
  const search = page.getByLabel("搜索知识");
  const graphDetails = page.getByRole("region", { name: "图谱详情" });
  const tagsButton = page.getByRole("button", { name: "我的标签", exact: true });
  const tagsPanel = page.getByRole("complementary", { name: "我的标签" });
  const tagGroup = (name) => tagsPanel.locator("summary").filter({ hasText: new RegExp("^" + name) });
  const tagNode = (packTitle) => tagsPanel.getByRole("button", { name: "工具调用 " + packTitle });
  const graphRoute = "**/api/knowledge/graph";
  await page.route(graphRoute, async (route) => {
    await sleep(700);
    await route.fulfill({ status: 503, json: { detail: "知识图谱暂不可用" } });
  }, { times: 1 });
  await page.route("**/api/knowledge/tags", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.reload();
  await graphButton.click();
  await page.getByText("正在加载知识图谱…", { exact: true }).waitFor();
  await page.getByRole("alert").getByText("知识图谱暂不可用").waitFor();
  await page.screenshot({ path: join(dir, "p2-graph-error.png") });
  await page.getByRole("button", { name: "返回课程" }).click();
  await page.getByRole("heading", { name: "消息与单次调用" }).waitFor();
  await graphButton.click();
  assert.ok(await graphHeading.evaluate((el) => el === document.activeElement));
  await page.getByRole("button", { name: "重新加载图谱" }).click();
  await page.locator(".graph canvas").first().waitFor();
  await tagsButton.press("Enter");
  await tagsPanel.getByRole("alert").getByText("暂时无法读取标签，请重试。").waitFor();
  await tagsPanel.getByRole("button", { name: "重新加载标签" }).press("Enter");
  await tagsPanel.getByText("选中一个知识点，即可添加标签。").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await tagsButton.evaluate((el) => el === document.activeElement));
  const canvas = page.locator(".graph");
  const placement = () => canvas.evaluate((element) => Object.fromEntries(
    element._cyreg.cy.nodes().map((node) => [node.id(), { ...node.position() }]),
  ));
  const pointOnGraph = (id) => canvas.evaluate((element, id) => {
    const { x, y } = element._cyreg.cy.getElementById(id).renderedPosition();
    const rect = element.getBoundingClientRect();
    return { x: rect.left + x, y: rect.top + y };
  }, id);
  const drag = async (start, end) => {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 12 });
    await page.mouse.up();
  };
  const resetLayout = page.getByRole("button", { name: "恢复默认布局" });
  const layoutKey = "devlearn.graph.positions.agent-development.1.0.0";
  await canvas.scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "适应视图" }).click();
  assert.equal(await resetLayout.isEnabled(), false);
  const initialPlacement = await placement();
  const first = await pointOnGraph("tools");
  const second = await pointOnGraph("mini");
  const overlap = { x: second.x + (first.x < second.x ? -8 : 8), y: second.y };
  await page.mouse.move(first.x, first.y);
  assert.equal(await canvas.evaluate((element) => getComputedStyle(element).cursor), "grab");
  await drag(first, overlap);
  const movedToOverlap = await pointOnGraph("tools");
  assert.ok(Math.hypot(movedToOverlap.x - second.x, movedToOverlap.y - second.y) < 11);
  await page.screenshot({ path: join(dir, "p7-layout-overlap.png") });
  await drag(movedToOverlap, first);
  const finalPointer = { x: first.x + 24, y: first.y + 20 };
  await drag(await pointOnGraph("tools"), finalPointer);
  const movedPlacement = await placement();
  assert.deepEqual(Object.keys(movedPlacement).filter((id) =>
    movedPlacement[id].x !== initialPlacement[id].x || movedPlacement[id].y !== initialPlacement[id].y,
  ), ["tools"]);
  assert.deepEqual(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), layoutKey), {
    tools: movedPlacement.tools,
  });
  assert.deepEqual(await canvas.evaluate((element) => {
    const edge = element._cyreg.cy.getElementById("mini.teaches.tools");
    return [edge.source().id(), edge.target().id(), { ...edge.target().position() }];
  }), ["mini", "tools", movedPlacement.tools]);
  await graphDetails.getByRole("heading", { name: "Agent 开发", exact: true }).waitFor();
  const draggedPoint = await pointOnGraph("tools");
  await page.mouse.click(draggedPoint.x, draggedPoint.y);
  await graphDetails.getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  await page.screenshot({ path: join(dir, "p7-layout-arranged.png") });
  await page.getByRole("button", { name: "返回课程" }).click();
  await graphButton.click();
  assert.deepEqual(await placement(), movedPlacement);
  await page.reload();
  await graphButton.click();
  await canvas.locator("canvas").first().waitFor();
  assert.deepEqual(await placement(), movedPlacement);
  await resetLayout.press("Enter");
  await page.getByText("已恢复默认布局。").waitFor();
  assert.deepEqual(await placement(), initialPlacement);
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), layoutKey), null);
  await page.evaluate((key) => localStorage.setItem(key, "损坏坐标"), layoutKey);
  await page.reload();
  await graphButton.click();
  await canvas.locator("canvas").first().waitFor();
  assert.deepEqual(await placement(), initialPlacement);
  assert.equal(await resetLayout.isEnabled(), false);
  await canvas.scrollIntoViewIfNeeded();
  const blank = await canvas.boundingBox();
  const startingCamera = await canvas.evaluate((element) => {
    const cy = element._cyreg.cy;
    return { pan: { ...cy.pan() }, zoom: cy.zoom() };
  });
  await drag({ x: blank.x + 8, y: blank.y + 8 }, { x: blank.x + 30, y: blank.y + 22 });
  assert.notDeepEqual(await canvas.evaluate((element) => element._cyreg.cy.pan()), startingCamera.pan);
  await page.mouse.wheel(0, -120);
  await page.waitForFunction((zoom) => document.querySelector(".graph")._cyreg.cy.zoom() > zoom,
    startingCamera.zoom);
  assert.deepEqual(await placement(), initialPlacement);
  await search.fill("不存在的节点");
  await page.getByText("无匹配知识点，请调整筛选。").waitFor();
  assert.equal(await graphDetails.getByRole("heading").count(), 0);
  assert.equal(await graphDetails.getByRole("button").count(), 0);
  assert.equal(await page.locator(".graph").evaluate((element) =>
    element._cyreg.cy.elements(":visible").length), 0);
  await page.screenshot({ path: join(dir, "p2-graph-empty.png") });
  await search.fill("工具调用");
  await page.locator(".graph-legend-chip").filter({ hasText: "概念" }).click();
  await page.getByRole("button", { name: "适应视图" }).click();
  const nodePoint = await canvas.evaluate((element) => {
    const { x, y } = element._cyreg.cy.getElementById("tools").renderedPosition();
    const rect = element.getBoundingClientRect();
    return { x: rect.left + x, y: rect.top + y };
  });
  await page.mouse.click(nodePoint.x, nodePoint.y);
  await graphDetails.getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  const tagRequests = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/knowledge/tags")) {
      tagRequests.push(request.postDataJSON());
    }
  });
  const beforeTags = submissions.length;
  const tagEditor = graphDetails.getByRole("group", { name: "知识点标签" });
  const tagInput = tagEditor.getByLabel("标签名称");
  const longTag = "这是一条在窄屏侧栏也应当完整显示的中文学习标签";
  const addTag = async (name) => {
    await tagInput.fill(name);
    await tagInput.press("Enter");
  };
  await tagEditor.getByRole("button", { name: "添加标签" }).press("Enter");
  assert.ok(await tagInput.evaluate((el) => el === document.activeElement));
  await addTag("");
  await tagEditor.getByRole("alert").getByText("请输入标签名。").waitFor();
  await addTag("长".repeat(25));
  await tagEditor.getByRole("alert").getByText("标签名最多 24 个字符。").waitFor();
  assert.equal(tagRequests.length, 0);
  await page.route("**/api/knowledge/tags", (route) => route.fulfill({
    status: 503, json: { detail: "暂时无法保存标签，请重试" },
  }), { times: 1 });
  await addTag("　待复习  ");
  await tagEditor.getByRole("alert").getByText("暂时无法保存标签，请重试").waitFor();
  assert.equal(await tagInput.inputValue(), "　待复习  ");
  assert.equal(await tagEditor.getByRole("button", { name: "移除标签 待复习" }).count(), 0);
  await page.screenshot({ path: join(dir, "p7-tag-save-error.png") });
  await tagInput.press("Enter");
  await tagEditor.getByRole("button", { name: "移除标签 待复习" }).waitFor();
  assert.equal(await tagInput.inputValue(), "");
  await addTag("待复习");
  await tagEditor.getByRole("alert").getByText("这个知识点已有该标签。").waitFor();
  assert.equal(tagRequests.length, 2);
  assert.deepEqual(tagRequests[1], {
    packId: "agent-development", packVersion: "1.0.0", nodeId: "tools", name: "待复习", action: "add",
  });
  await addTag("项目会用");
  await tagEditor.getByRole("button", { name: "移除标签 项目会用" }).waitFor();
  await addTag(longTag);
  await tagEditor.getByRole("button", { name: "移除标签 " + longTag }).waitFor();
  assert.equal(submissions.length, beforeTags);
  await tagEditor.getByRole("button", { name: "收起标签输入" }).press("Enter");
  const local = page.getByRole("button", { name: "局部探索" });
  await local.click();
  const directRelations = page.locator("summary").filter({ hasText: /^直接关系/ });
  await directRelations.press("Enter");
  const relation = page.getByRole("button", { name: "Mini Agent · 教授 → 工具调用", exact: true });
  await relation.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("region", { name: "关系依据" })
    .getByRole("link", { name: /第 3 章/ }).waitFor();
  await page.screenshot({ path: join(dir, "p2-graph-desktop.png") });
  const explain = page.getByRole("button", { name: "解释这条关系" });
  const tutor = page.locator(".tutor");
  const explanation = tutor.getByRole("heading", { name: "Mini Agent · 教授 → 工具调用" });
  const explainRequest = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"));
  await explain.click();
  const explainData = (await explainRequest).postDataJSON();
  assert.deepEqual(explainData.relation, { id: "mini.teaches.tools", graphVersion: "1.0.0" });
  assert.ok(!("selection" in explainData) && !("exercise" in explainData) && !("question" in explainData));
  await explanation.waitFor();
  await tutor.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await tutor.getByText(/第三章练习等待已登记工具并回填结果/).waitFor();
  await tutor.getByRole("link", { name: /第 3 章/ }).waitFor();
  await page.screenshot({ path: join(dir, "p2-relation.png") });

  const secondRelation = page.getByRole("button", { name: "Agent Loop · 使用 → 工具调用", exact: true });
  await secondRelation.click();
  await page.route("**/api/runs", (route) => {
    const payload = route.request().postDataJSON();
    return route.continue({
      postData: { ...payload, relation: { ...payload.relation, graphVersion: "0.0.1" } },
    });
  }, { times: 1 });
  await explain.click();
  await tutor.getByRole("alert").getByText(/知识包版本已更新/).waitFor();
  assert.ok(await explanation.isVisible());
  await page.screenshot({ path: join(dir, "p2-relation-error.png") });
  let releaseEvents;
  const eventGate = new Promise((resolve) => { releaseEvents = resolve; });
  const eventPath = "**/api/runs/*/events?*";
  await page.route(eventPath, async (route) => { await eventGate; await route.continue(); }, { times: 1 });
  const eventRequested = page.waitForRequest((request) => request.url().includes("/events?after="));
  try {
    await explain.click();
    await eventRequested;
    await page.getByRole("button", { name: "取消执行" }).waitFor();
    assert.ok(await explain.isDisabled());
    await relation.click();
    assert.equal(await relation.getAttribute("aria-pressed"), "true");
    assert.ok(await tutor.getByRole("heading", { name: "Agent Loop · 使用 → 工具调用" }).isVisible());
    await messages.click();
    await page.getByRole("heading", { name: "消息与单次调用" }).waitFor();
    assert.equal(await tutor.getByRole("heading", { name: "Agent Loop · 使用 → 工具调用" }).count(), 0);
  } finally {
    releaseEvents();
  }
  await graphButton.click();
  assert.equal(await page.locator(".shell").getAttribute("data-view"), "graph-wide");
  await page.getByRole("button", { name: "打开图谱导师" }).click();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("模拟 · 已完成", { exact: true }).waitFor();
  await tutor.getByText(/Agent Loop · 使用 → 工具调用。/).waitFor();
  function viewport() {
    return canvas.evaluate((element) => {
      const cy = element._cyreg.cy;
      return { zoom: cy.zoom(), pan: cy.pan(), point: cy.getElementById("tools").position() };
    });
  }
  await canvas.evaluate((element) => {
    const cy = element._cyreg.cy;
    cy.zoom(0.85);
    cy.pan({ x: 180, y: 140 });
    cy.getElementById("tools").shift({ x: 14, y: 18 });
  });
  const graphViewport = await viewport();
  await page.getByRole("button", { name: "学习：实现工具调用" }).click();
  await page.getByRole("button", { name: "打开 loop.py" }).click();
  const codeStatus = page.locator(".code-surface-status");
  await codeStatus.waitFor();
  assert.equal(await codeStatus.getAttribute("title"), "代码修改自动暂存在当前浏览器，刷新后会保留，可随时重置。");
  const editor = page.locator(".monaco-editor").first();
  await editor.waitFor();
  await editor.click();
  await page.keyboard.press("Control+a");
  const posted = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/api/runs"),
  );
  await ask("请解释选中的工具调用代码");
  assert.match((await posted).postDataJSON().selection, /execute_tool/);
  await page.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("# 内存练习\n");
  await editor.locator(".view-lines").getByText(/内存练习/).waitFor();
  await graphButton.click();
  await graphDetails.getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  assert.equal(await search.inputValue(), "工具调用");
  assert.equal(await page.locator(".graph-legend-chip").filter({ hasText: "概念" }).getAttribute("aria-pressed"), "true");
  assert.equal(await local.getAttribute("aria-pressed"), "true");
  assert.equal(await relation.getAttribute("aria-pressed"), "true");
  assert.deepEqual(await viewport(), graphViewport);
  await page.getByRole("button", { name: "返回课程" }).click();
  const knowledgeTag = page.getByRole("button", { name: "知识：异步等待" });
  await knowledgeTag.click();
  const quickCard = page.getByRole("dialog", { name: "知识点速览：异步等待" });
  await quickCard.waitFor();
  await quickCard.getByRole("button", { name: "在图谱中定位", exact: true }).click();
  await graphDetails.getByRole("heading", { name: "异步等待", exact: true }).waitFor();
  await page.getByRole("button", { name: "返回课程" }).click();
  assert.ok(await knowledgeTag.evaluate((el) => el === document.activeElement));
  assert.equal(await page.getByRole("button", { name: "编辑", exact: true }).getAttribute("aria-pressed"), "true");
  await editor.locator(".view-lines").getByText(/内存练习/).waitFor();
  await page.screenshot({ path: join(dir, "p2-course-return.png") });
  await page.getByRole("button", { name: "修改对比", exact: true }).click();
  await page.locator(".monaco-diff-editor").waitFor();
  await page
    .locator(
      ".monaco-diff-editor .line-insert, .monaco-diff-editor .char-insert",
    )
    .first()
    .waitFor({ state: "attached" });
  await page.getByLabel("获取本步反馈").check();
  const approvalResponse = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/api/runs"));
  await ask("请给我本步练习反馈");
  const submittedApproval = await approvalResponse;
  assert.equal(submittedApproval.request().postDataJSON().exercise, true);
  assert.equal(submittedApproval.status(), 200, await submittedApproval.text());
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
  await practiceDirectory.press("Enter");
  await page.getByRole("button", { name: "允许一次" }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("devlearn.last")), beforeReload);
  assert.equal(resubmitted, 0);
  page.off("request", countSubmissions);
  const latestTurn = page.locator('.tutor-turn[data-latest="true"]');
  await page.getByRole("button", { name: "允许一次" }).click();
  await latestTurn.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await latestTurn.getByText("工具 · exercise_feedback · 已结束", { exact: true }).waitFor();
  const exercise = page.getByLabel("获取本步反馈");
  const approve = page.getByRole("button", { name: "允许一次" });
  const interrupted = latestTurn.getByText("工具 · exercise_feedback · 已中断", { exact: true });
  await exercise.check();
  await ask("测试取消执行");
  await approve.waitFor();
  await page.getByRole("button", { name: "取消执行" }).click();
  await latestTurn.getByText("模拟 · 已取消", { exact: true }).waitFor();
  await interrupted.waitFor();
  await page.screenshot({ path: join(dir, "tool-cancelled.png") });

  await ask("测试中断恢复");
  await approve.waitFor();
  process.kill(workerPid);
  await latestTurn.getByText("模拟 · 失败", { exact: true }).waitFor();
  await interrupted.waitFor();
  await page.screenshot({ path: join(dir, "tool-interrupted.png") });

  await ask("测试重新执行");
  await approve.waitFor();
  await approve.click();
  await latestTurn.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await latestTurn.getByText("工具 · exercise_feedback · 已结束", { exact: true }).waitFor();
  await page.screenshot({ path: join(dir, "tool-recovered.png") });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.locator(".monaco-editor").first().waitFor();
  await page.screenshot({ path: join(dir, "workspace.png") });
  if (live) {
    await page.getByLabel("获取本步反馈").uncheck();
    await page.getByLabel("调用方式").selectOption("real");
    await ask("请说明工具调用这一步需要注意什么？");
    await page
      .getByText("DoCode · 已完成", { exact: true })
      .waitFor({ timeout: 150000 });
    const last = await page.evaluate(async () =>
      (await fetch("/api/history?workspace=practice-a&step=tools")).json(),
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
  const readOnly = join(dataDir, "已有练习");
  await mkdir(readOnly);
  await writeFile(join(readOnly, "loop.py"), "# 已有只读练习\n", "utf8");
  const diskPicker = page.getByLabel("当前练习目录");
  const bindButton = page.getByRole("button", { name: "绑定本机目录", exact: true });
  const confirmBinding = page.getByRole("button", { name: "确认绑定", exact: true });
  await bindButton.click();
  await page.getByLabel("本机绝对路径").fill(readOnly);
  await page.getByRole("button", { name: "预览绑定", exact: true }).click();
  await confirmBinding.click();
  await page.locator(".monaco-editor .view-lines").getByText(/已有只读练习/).waitFor();
  await bindButton.click();
  await page.getByText("loop.py · 只读", { exact: true }).waitFor();
  await page.getByRole("button", { name: "解除绑定", exact: true }).click();
  assert.equal(await readFile(join(readOnly, "loop.py"), "utf8"), "# 已有只读练习\n");
  const practice = join(dataDir, "磁盘练习");
  const practiceFile = join(practice, "loop.py");
  await mkdir(practice);
  await bindButton.click();
  const folderInput = page.getByLabel("本机绝对路径");
  const selectFolder = page.getByRole("button", { name: "选择文件夹", exact: true });
  const folderEndpoint = "**/api/workspaces/folder-picker";
  const folderResponses = [
    { status: 503, json: { detail: "无法打开 Windows 文件夹选择窗口，请手动输入绝对路径。" } },
    { status: 200, json: { path: null } },
    { status: 200, json: { path: practice } },
  ];
  const folderFixture = (route) => route.fulfill(folderResponses.shift());
  await page.route(folderEndpoint, folderFixture, { times: 3 });
  await folderInput.fill(readOnly);
  await selectFolder.click();
  await page.getByRole("alert").getByText(/手动输入绝对路径/).waitFor();
  assert.equal(await folderInput.inputValue(), readOnly);
  let folderResponse = page.waitForResponse((item) => item.url().endsWith("/folder-picker"));
  await selectFolder.click();
  assert.equal((await folderResponse).status(), 200);
  await selectFolder.waitFor();
  assert.equal(await folderInput.inputValue(), readOnly);
  folderResponse = page.waitForResponse((item) => item.url().endsWith("/folder-picker"));
  await selectFolder.click();
  assert.equal((await folderResponse).status(), 200);
  await page.waitForFunction((path) => document.querySelector(".binding-form input")?.value === path, practice);
  await assert.rejects(readFile(practiceFile), { code: "ENOENT" });
  await page.getByLabel("绑定方式").selectOption("initialize");
  await page.getByRole("button", { name: "预览绑定", exact: true }).click();
  await confirmBinding.waitFor();
  await assert.rejects(readFile(practiceFile), { code: "ENOENT" });
  await confirmBinding.click();
  await page.getByText(/^已保存 · [a-f0-9]{8}$/).waitFor();
  const originalBytes = await readFile(practiceFile);
  async function applyDisk(label) {
    const response = page.waitForResponse((item) =>
      item.request().method() === "POST" && item.url().endsWith("/commit"));
    await page.getByRole("button", { name: label, exact: true }).click();
    assert.equal((await response).status(), 200);
    await page.getByText(/^已保存 · [a-f0-9]{8}$/).waitFor();
  }
  await tools.click();
  async function runDiskCheck(expected) {
    await page.getByRole("button", { name: "测试", exact: true }).click();
    const response = page.waitForResponse((item) =>
      item.request().method() === "POST" && item.url().endsWith("/api/runs"));
    await page.getByRole("button", { name: "预览本步测试" }).click();
    await page.getByRole("button", { name: "确认运行测试" }).click();
    assert.equal((await response).status(), 200);
    await page.getByText(expected, { exact: true }).waitFor();
  }
  await runDiskCheck("检查未通过");
  await page.screenshot({ path: join(dir, "p3-check-failed.png") });
  await page.getByRole("button", { name: "指导", exact: true }).click();
  await page.getByRole("button", { name: "打开 loop.py" }).click();
  const diskEditor = page.locator(".monaco-editor:visible").first();
  const targetLine = originalBytes.toString("utf8").split("\n").findIndex((line) => line.includes("练习 03"));
  assert.ok(targetLine > 0);
  await diskEditor.click();
  await page.keyboard.press("Control+Home");
  for (let line = 0; line < targetLine; line++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  const scopeRequest = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/runs"));
  await ask("请提示我如何完成这行代码");
  const scoped = (await scopeRequest).postDataJSON();
  assert.equal(scoped.disk.tutorMode, "guided");
  assert.match(scoped.selection, /NotImplementedError/);
  await tutor.getByText(/await 拿到结果/).waitFor();
  await page.getByLabel("教学模式").selectOption("assist");
  await ask("请给我修改建议");
  await page.route("**/api/workspaces/*/changes/*", (route) => route.abort(), { times: 1 });
  await page.getByRole("button", { name: "查看修改提案" }).press("Enter");
  await page.getByRole("alert").getByText(/修改提案暂时无法读取.*连接暂时中断/).waitFor();
  await page.getByRole("button", { name: "重试读取提案" }).press("Enter");
  await page.locator(".monaco-diff-editor:visible").waitFor();
  await page.screenshot({ path: join(dir, "p3-proposal.png") });
  assert.deepEqual(await readFile(practiceFile), originalBytes);
  await applyDisk("应用修改");
  const changedBytes = await readFile(practiceFile);
  assert.match(changedBytes.toString("utf8"), /return await tool\(argument\)/);
  const appliedNotice = page.getByRole("status").filter({ hasText: "已将修改应用到 loop.py。" });
  await appliedNotice.waitFor();
  assert.ok(await appliedNotice.evaluate((element) => element === document.activeElement));
  await page.getByRole("button", { name: "查看修改提案" }).press("Enter");
  await page.getByText(/已应用 · 只读查看这次修改/).waitFor();
  const reviewedDiff = page.locator(".monaco-diff-editor:visible");
  async function expectToolDiff() {
    await reviewedDiff.locator(".view-line").filter({ hasText: /return\s+await\s+tool/ }).first().waitFor();
    await reviewedDiff.locator(".line-insert, .char-insert").first().waitFor();
  }
  await expectToolDiff();
  assert.equal(await page.getByRole("button", { name: "应用修改", exact: true }).count(), 0);
  assert.deepEqual(await readFile(practiceFile), changedBytes);
  await page.screenshot({ path: join(dir, "p5-assist-reviewed.png"), mask: [diskPicker], maskColor: "#242a36" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "关闭差异" }).press("Enter");
  await page.getByRole("button", { name: "查看修改提案" }).press("Enter");
  await expectToolDiff();
  await page.waitForFunction(() => [...document.querySelectorAll(".pane")].every((element) =>
    element.scrollWidth <= element.clientWidth + 1));
  const changedLine = reviewedDiff.locator(".view-line").filter({ hasText: /return\s+await\s+tool/ }).first();
  const position = await changedLine.boundingBox();
  assert.ok(position && position.y >= 0 && position.y + position.height <= 720, JSON.stringify(position));
  await lesson.locator(".chapter-objective").filter({ hasText: /本章目标.*等待已登记的异步工具返回/ }).waitFor();
  assert.equal(await lesson.locator(".primary:visible").count(), 1);
  assert.equal(await send.evaluate((button) => getComputedStyle(button).backgroundColor), "rgb(15, 118, 110)");
  assert.equal(await appliedNotice.getByRole("button", { name: "打开本步测试" }).evaluate((button) => getComputedStyle(button).backgroundColor), "rgb(15, 118, 110)");
  await page.screenshot({ path: join(dir, "p6-workbench-1280.png"), mask: [diskPicker], maskColor: "#242a36" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const zoomProfile = join(dataDir, "edge-zoom");
  const zoomPreferences = join(zoomProfile, "Default");
  await mkdir(zoomPreferences, { recursive: true });
  // Edge reads the Chromium page-zoom preference for the default partition.
  await writeFile(join(zoomPreferences, "Preferences"), JSON.stringify({
    partition: { default_zoom_level: { x: Math.log(1.25) / Math.log(1.2) } },
  }));
  const zoomContext = await chromium.launchPersistentContext(zoomProfile, {
    channel: "msedge", headless: true, viewport: null,
    args: ["--window-size=1280,720", "--force-device-scale-factor=1", "--disable-background-networking"],
  });
  try {
    await zoomContext.addCookies(await page.context().cookies());
    const zoomPage = zoomContext.pages()[0];
    await zoomPage.goto(base);
    await zoomPage.getByRole("button", { name: "03　实现工具调用" }).press("Enter");
    await zoomPage.getByRole("button", { name: "打开 loop.py" }).press("Enter");
    await zoomPage.locator(".monaco-editor:visible").waitFor();
    assert.ok(await zoomPage.getByLabel("调用方式").evaluate((select) => {
      const rect = select.getBoundingClientRect();
      return rect.width > 0 && rect.height <= 36;
    }));
    assert.deepEqual(await zoomPage.evaluate(() => ({
      zoom: devicePixelRatio, css: getComputedStyle(document.body).zoom,
      fits: document.documentElement.scrollWidth <= innerWidth,
      promptVisible: document.querySelector(".tutor textarea").getBoundingClientRect().bottom <= innerHeight,
    })), { zoom: 1.25, css: "1", fits: true, promptVisible: true });
    const capture = await zoomContext.newCDPSession(zoomPage);
    const { data } = await capture.send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(dir, "p6-edge-native-125.png"), Buffer.from(data, "base64"));
    await zoomPage.getByRole("button", { name: "知识关系图谱" }).press("Enter");
    const zoomTags = zoomPage.getByRole("button", { name: "我的标签", exact: true });
    await zoomTags.press("Enter");
    const zoomPanel = zoomPage.getByRole("complementary", { name: "我的标签" });
    await zoomPanel.evaluate((panel) => Promise.all(panel.getAnimations().map((animation) => animation.finished)));
    await zoomPanel.locator("summary").filter({ hasText: longTag }).press("Enter");
    await zoomPanel.evaluate((panel) => panel.scrollIntoView({ block: "center" }));
    await zoomPage.waitForFunction(() => {
      const panel = document.querySelector(".graph-tag-panel");
      const frame = panel.parentElement.getBoundingClientRect();
      const view = panel.getBoundingClientRect();
      return Math.abs(view.right - frame.right) < 1 && view.top >= 0 && view.bottom <= innerHeight;
    });
    assert.ok(await zoomPanel.evaluate((panel) => panel.scrollWidth <= panel.clientWidth + 1));
    assert.equal(await zoomPage.evaluate(() => devicePixelRatio), 1.25);
    const nativeTags = await capture.send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(dir, "p7-tags-edge-native-125.png"), Buffer.from(nativeTags.data, "base64"));
    await zoomPage.keyboard.press("Escape");
    assert.ok(await zoomTags.evaluate((el) => el === document.activeElement));
  } finally {
    await zoomContext.close();
  }
  await appliedNotice.getByRole("button", { name: "打开本步测试" }).press("Enter");
  await page.getByRole("heading", { name: "本步检查" }).waitFor();
  await runDiskCheck("检查通过");
  await page.screenshot({ path: join(dir, "p3-check-passed.png") });
  await page.setViewportSize({ width: 430, height: 840 });
  await page.evaluate(() => { document.body.style.zoom = "1.25"; });
  const nextCheck = page.getByRole("button", { name: "预览本步测试" });
  await nextCheck.focus();
  assert.ok(await nextCheck.evaluate((element) => element === document.activeElement));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(dir, "p3-check-narrow-125.png") });
  await page.evaluate(() => { document.body.style.zoom = ""; });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("button", { name: "预览撤销" }).click();
  await applyDisk("确认撤销");
  const restoredBytes = await readFile(practiceFile);
  assert.deepEqual(restoredBytes, originalBytes);
  await page.getByRole("button", { name: "测试", exact: true }).click();
  await page.getByText(/旧版本结果/).waitFor();
  await page.screenshot({ path: join(dir, "p3-check-stale.png") });
  await page.getByRole("button", { name: "查看修改提案" }).click();
  await page.getByText(/已撤销 · 只读查看撤销前的差异/).waitFor();
  await expectToolDiff();
  assert.equal(await page.getByRole("button", { name: "应用修改", exact: true }).count(), 0);
  assert.equal(await appliedNotice.count(), 0);
  await page.getByRole("button", { name: "关闭差异" }).click();
  const originalBinding = await diskPicker.inputValue();
  const oldProposal = page.getByRole("button", { name: "查看修改提案", exact: true });
  await oldProposal.waitFor();
  await page.getByRole("button", { name: "课程与内容", exact: true }).click();
  await page.getByRole("button", { name: "预览轨迹课", exact: true }).click();
  await page.getByRole("button", { name: "确认导入", exact: true }).click();
  await page.getByRole("heading", { name: "找到首次响应", exact: true }).waitFor();
  assert.equal(await oldProposal.count(), 0);
  assert.equal(await page.getByRole("button", { name: "应用修改", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "测试", exact: true }).count(), 0);
  const rereadOnReturn = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/workspaces/" + originalBinding + "/file");
  await page.getByLabel("当前项目").selectOption("mini-agent");
  assert.equal((await rereadOnReturn).status(), 200);
  await oldProposal.waitFor();
  assert.equal(await diskPicker.inputValue(), originalBinding);
  assert.deepEqual(await readFile(practiceFile), restoredBytes);
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const proof = {
    entry: base, step: "tools",
    before: digest(originalBytes), approved: digest(changedBytes), restored: digest(restoredBytes),
    checks: { before: "assertion_failed", approved: "passed", restored: "old_revision" },
  };
  await writeFile(join(dir, "p3-disk-proof.json"), JSON.stringify(proof, null, 2) + "\n", "utf8");
  console.log("P3 disk proof", JSON.stringify(proof));
  await page.getByRole("button", { name: "编辑", exact: true }).click();

  await diskEditor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("# 浏览器草稿\n");
  await diskEditor.locator(".view-lines").getByText(/浏览器草稿/).waitFor();
  await page.getByText(/有未保存草稿/).waitFor();
  await graphButton.click();
  await page.getByRole("button", { name: "返回课程" }).click();
  await diskEditor.locator(".view-lines").getByText(/浏览器草稿/).waitFor();
  await writeFile(practiceFile, Buffer.concat([originalBytes, Buffer.from("# external\n")]));
  await page.getByRole("button", { name: "预览保存" }).click();
  await page.getByRole("alert").getByText(/磁盘版本已改变/).waitFor();
  await page.getByRole("button", { name: "重新读取文件" }).click();
  await page.getByText(/磁盘已更新。草稿仍保留/).waitFor();
  await diskEditor.locator(".view-lines").getByText(/浏览器草稿/).waitFor();
  await page.screenshot({ path: join(dir, "p3-conflict.png") });
  await page.getByRole("button", { name: "与最新文件比较草稿" }).click();
  await page.locator(".monaco-diff-editor:visible").waitFor();
  await applyDisk("确认保存");
  assert.match(await readFile(practiceFile, "utf8"), /浏览器草稿/);
  await diskPicker.selectOption("practice-a");
  await page.setViewportSize({ width: 430, height: 840 });
  await page.getByRole("button", { name: "章节", exact: true }).click();
  await graphButton.click();
  await page.getByRole("button", { name: "清除筛选与选择" }).click();
  await search.fill("工具调用");
  await page.getByRole("button", { name: "工具调用", exact: true }).click();
  await graphDetails.getByRole("heading", { name: "工具调用", exact: true }).waitFor();
  await page.getByRole("button", { name: "适应视图" }).click();
  await page.evaluate(() => { document.body.style.zoom = "1.25"; });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(dir, "p2-graph-narrow-125.png") });
  await page.evaluate(() => { document.body.style.zoom = ""; });
  await page.getByRole("button", { name: "返回课程" }).click();
  await page.getByRole("button", { name: "导师", exact: true }).click();
  assert.ok(await page.getByRole("button", { name: "发送提问" }).isVisible());
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({ path: join(dir, "narrow.png") });
  await page.setViewportSize({ width: 1440, height: 900 });
  await diskPicker.selectOption("practice-a");
  await tools.click();
  const contentButton = page.getByRole("button", { name: "课程与内容", exact: true });
  const localContent = page.getByRole("region", { name: "课程与内容" });
  const packPath = page.getByLabel("内容包绝对路径");
  let externalAssets = 0;
  await page.route("https://example.invalid/**", (route) => { externalAssets++; return route.abort(); });
  await contentButton.click();
  await page.screenshot({ path: join(dir, "p6-content.png") });
  await localContent.getByRole("button", { name: "导入本机目录", exact: true }).press("Enter");
  await packPath.fill(join(dataDir, "未找到的内容"));
  await page.getByRole("button", { name: "预览导入", exact: true }).click();
  await localContent.getByRole("alert").waitFor();
  await page.screenshot({ path: join(dir, "p4-import-error.png") });
  const testPack = join(dataDir, "响应实践包");
  const testGraph = join(dataDir, "响应知识包");
  await cp(resolve("test/fixtures/p4-course"), testPack, { recursive: true });
  await cp(resolve("test/fixtures/p4-knowledge"), testGraph, { recursive: true });
  async function installPack(path, kind, title) {
    await page.getByLabel("内容类型").selectOption(kind);
    await packPath.fill(path);
    await page.getByRole("button", { name: "预览导入", exact: true }).click();
    await page.getByRole("button", { name: "确认导入", exact: true }).waitFor();
    await page.getByRole("button", { name: "确认导入", exact: true }).click();
    await localContent.getByText("已安装 " + title, { exact: true }).waitFor();
  }
  await installPack(testPack, "project", "响应轨迹练习");
  await installPack(testGraph, "knowledge", "响应轨迹图");
  await page.screenshot({ path: join(dir, "p4-local-packs.png") });
  await page.getByRole("button", { name: "返回学习位置" }).click();
  await graphButton.click();
  await page.getByRole("button", { name: "清除筛选与选择" }).click();
  await search.fill("工具调用");
  await page.getByRole("button", { name: "工具调用", exact: true }).click();
  await page.getByRole("button", { name: "学习：追踪工具结果" }).click();
  await page.getByRole("heading", { name: "追踪工具结果" }).waitFor();
  assert.equal(await diskPicker.count(), 0);
  assert.equal(await page.getByLabel("当前项目").inputValue(), "trace-basics");
  await page.getByRole("heading", { name: "工具轨迹阅读" }).waitFor();
  await ask("如何定位工具调用？");
  await tutor.getByText(/先找 tool_request/).waitFor();
  await tutor.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await complete.click();
  await page.getByRole("button", { name: "已完成", exact: true }).waitFor();
  await page.screenshot({ path: join(dir, "p4-imported-course.png") });
  await page.getByRole("button", { name: /初读响应轨迹/ }).click();
  await ask("这一步先看哪条记录？");
  await tutor.getByText(/先标出第一条 user 记录/).waitFor();
  await tutor.getByText("模拟 · 已完成", { exact: true }).waitFor();
  await graphButton.click();
  await page.getByRole("button", { name: "学习：实现工具调用" }).click();
  await page.getByRole("heading", { name: "实现工具调用", exact: true }).waitFor();
  assert.equal(await page.getByLabel("当前项目").inputValue(), "mini-agent");
  assert.equal(await tutor.getByText(/先找 tool_request/).count(), 0);
  await contentButton.click();
  await localContent.locator(".pack-list li").filter({ hasText: "响应轨迹图" })
    .getByRole("button", { name: "打开知识包" }).click();
  await directRelations.press("Enter");
  await page.getByRole("button", { name: "轨迹阅读 · 包含 → 调用匹配" }).click();
  await page.getByRole("region", { name: "关系依据" }).getByText("轨迹阅读包括匹配调用与返回。").waitFor();
  await page.screenshot({ path: join(dir, "p4-imported-graph.png") });
  const beforeTagNavigation = submissions.length;
  await page.locator(".graph-results summary").press("Enter");
  await page.getByRole("button", { name: "工具调用", exact: true }).press("Enter");
  await tagEditor.getByRole("button", { name: "添加标签" }).press("Enter");
  assert.equal(await tagInput.evaluate((input) => input.list.querySelector("option[value='待复习']")?.value), "待复习");
  await addTag("待复习");
  await tagEditor.getByRole("button", { name: "移除标签 待复习" }).waitFor();
  const beforePanel = await viewport();
  await tagsButton.press("Enter");
  await tagGroup("待复习").press("Enter");
  assert.equal(await tagGroup("待复习").textContent(), "待复习2 个知识点");
  assert.equal(await tagGroup("项目会用").textContent(), "项目会用1 个知识点");
  await page.keyboard.press("Escape");
  assert.ok(await tagsButton.evaluate((el) => el === document.activeElement));
  assert.deepEqual(await viewport(), beforePanel);

  await page.getByRole("button", { name: "轨迹阅读", exact: true }).press("Enter");
  await local.press("Enter");
  await page.locator(".graph-legend-chip").filter({ hasText: "领域" }).click();
  await search.fill("没有匹配的知识点");
  await page.getByText("无匹配知识点，请调整筛选。").waitFor();
  await tagsButton.press("Enter");
  await tagNode("响应轨迹图").press("Enter");
  await page.getByText("已清除挡住该知识点的筛选。").waitFor();
  const toolHeading = graphDetails.getByRole("heading", { name: "工具调用", exact: true });
  await page.waitForFunction(() => document.activeElement?.textContent === "工具调用");
  assert.ok(await toolHeading.evaluate((el) => el === document.activeElement));
  assert.equal(await search.inputValue(), "");
  assert.equal(await page.locator(".graph-legend-chip").filter({ hasText: "领域" }).getAttribute("aria-pressed"), "false");
  assert.equal(await local.getAttribute("aria-pressed"), "false");
  await tagsButton.press("Enter");
  await tagNode("Agent 开发").press("Enter");
  await page.locator(".graph-heading").getByText("Agent 开发 · 1.0.0").waitFor();
  await page.waitForFunction(() => document.activeElement?.matches(".graph-detail h2") &&
    document.activeElement.textContent === "工具调用");
  assert.equal(await canvas.evaluate((el) => el._cyreg.cy.$("node.focus").id()), "tools");
  await tagEditor.getByRole("button", { name: "移除标签 项目会用" }).waitFor();
  await page.screenshot({ path: join(dir, "p7-tag-located.png") });

  await tagsButton.press("Enter");
  await tagGroup("待复习").press("Enter");
  await tagGroup(longTag).press("Enter");
  await page.setViewportSize({ width: 1280, height: 720 });
  await tagsPanel.scrollIntoViewIfNeeded();
  assert.ok(await tagsPanel.evaluate((panel) => panel.scrollWidth <= panel.clientWidth + 1));
  await page.screenshot({ path: join(dir, "p7-tags-desktop-1280.png") });
  await page.setViewportSize({ width: 430, height: 840 });
  await tagsPanel.scrollIntoViewIfNeeded();
  assert.ok(await tagsPanel.evaluate((panel) => Math.abs(panel.clientWidth - panel.parentElement.clientWidth) <= 2 &&
    panel.scrollWidth <= panel.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(dir, "p7-tags-narrow.png") });
  await tagsPanel.getByRole("button", { name: "关闭标签" }).press("Enter");
  assert.ok(await tagsButton.evaluate((el) => el === document.activeElement));
  assert.ok(await canvas.isVisible());
  await page.getByRole("button", { name: "导师", exact: true }).press("Enter");
  assert.ok(await tutor.getByRole("heading", { name: "AI 学习导师" }).isVisible());
  assert.ok(await tutor.getByText("图谱提问 · 离线模拟").isVisible());
  await page.getByRole("button", { name: "学习", exact: true }).press("Enter");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "适应视图" }).click();
  await canvas.scrollIntoViewIfNeeded();
  const taggedPosition = await pointOnGraph("tools");
  await drag(taggedPosition, { x: taggedPosition.x + 36, y: taggedPosition.y - 28 });
  await resetLayout.press("Enter");
  await tagEditor.getByRole("button", { name: "移除标签 项目会用" }).waitFor();
  await tagEditor.getByRole("button", { name: "移除标签 待复习" }).press("Enter");
  await tagEditor.getByText("已移除「待复习」。").waitFor();
  await tagsButton.press("Enter");
  assert.equal(await tagGroup("待复习").textContent(), "待复习1 个知识点");
  const reviewGroup = tagsPanel.locator("details").filter({
    has: page.locator("summary").filter({ hasText: /^待复习/ }),
  });
  assert.equal(await reviewGroup.getByRole("button", { name: "工具调用 Agent 开发" }).count(), 0);
  await reviewGroup.getByRole("button", { name: "工具调用 响应轨迹图" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "返回课程" }).press("Enter");
  assert.equal(submissions.length, beforeTagNavigation);
  await page.reload();
  await page.getByLabel("当前项目").selectOption("trace-basics");
  await page.getByRole("button", { name: /追踪工具结果/ }).click();
  await page.getByRole("button", { name: "已完成", exact: true }).waitFor();
  await tutor.getByText(/先找 tool_request/).waitFor();
  assert.equal(externalAssets, 0);
  const settingsButton = page.getByRole("button", { name: "导师设置", exact: true });
  await settingsButton.click();
  const settingsPanel = page.getByRole("dialog", { name: "导师设置" });
  const modelSetting = settingsPanel.getByLabel("DoCode 模型");
  const skillToggle = settingsPanel.getByLabel("启用分级提示 Skill");
  await settingsPanel.getByText("deepseek-v4.1-flash · 网关未实测", { exact: true }).waitFor();
  await settingsPanel.getByText("glm-5.3-flashx · 网关未实测", { exact: true }).waitFor();
  assert.equal(await settingsPanel.getByText("P4_BROWSER_SECRET_MARKER", { exact: false }).count(), 0);
  await modelSetting.selectOption("glm-5.3-flashx");
  await skillToggle.check();
  await settingsPanel.getByRole("button", { name: "保存导师设置" }).click();
  await settingsPanel.getByText("导师设置已保存。").waitFor();
  await page.screenshot({ path: join(dir, "p4-tutor-settings.png") });
  await page.keyboard.press("Escape");
  await settingsPanel.waitFor({ state: "hidden" });
  await ask("启用分级提示后的问题");
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText(/先验证一个可观察结果/).waitFor();
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("模拟 · 已完成", { exact: true }).waitFor();
  await page.reload();
  await settingsButton.click();
  assert.equal(await modelSetting.inputValue(), "glm-5.3-flashx");
  assert.ok(await skillToggle.isChecked());
  await skillToggle.uncheck();
  await settingsPanel.getByRole("button", { name: "保存导师设置" }).click();
  await settingsPanel.getByText("导师设置已保存。").waitFor();
  await page.keyboard.press("Escape");
  await settingsPanel.waitFor({ state: "hidden" });
  await page.getByLabel("当前项目").selectOption("trace-basics");
  await page.getByRole("button", { name: /追踪工具结果/ }).click();
  const finished = page.waitForResponse((response) =>
    response.request().method() === "GET" && /\/api\/runs\/[0-9a-f]{32}$/.test(response.url()));
  await ask("关闭分级提示后的问题");
  assert.equal((await finished).status(), 200);
  await tutor.locator('.tutor-turn[data-latest="true"]').getByText("模拟 · 已完成", { exact: true }).waitFor();
  assert.equal(await tutor.locator('.tutor-turn[data-latest="true"]').getByText(/先验证一个可观察结果/).count(), 0);
  assert.ok(!(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).includes(
    "P4_BROWSER_SECRET_MARKER",
  ));
  const metricsLog = await readFile(join(dataDir, "runs.jsonl"), "utf8");
  assert.ok(!metricsLog.includes("P4_BROWSER_SECRET_MARKER"));
  await page.setViewportSize({ width: 430, height: 840 });
  await page.getByRole("button", { name: "章节", exact: true }).click();
  await contentButton.click();
  await page.evaluate(() => { document.body.style.zoom = "1.25"; });
  await modelSetting.focus();
  assert.ok(await modelSetting.evaluate((element) => element === document.activeElement));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(dir, "p4-settings-narrow-125.png") });
  await page.evaluate(() => { document.body.style.zoom = ""; });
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
