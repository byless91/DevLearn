import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

assert.ok(process.argv[2], "Pass the path to an isolated production build.");
const staticDir = resolve(process.argv[2]);
assert.notEqual(staticDir.toLowerCase(), resolve("frontend/dist").toLowerCase());
await access(join(staticDir, "index.html"));
const data = await mkdtemp(join(tmpdir(), "devlearn-pair-test-"));
const server = spawn(resolve("backend/.venv/Scripts/python.exe"), ["test/browser_server.py"], {
  env: {
    ...process.env,
    DEVLEARN_BROWSER_STATIC_DIR: staticDir,
    DEVLEARN_DATA_DIR: data,
    DEVLEARN_DEV_PROXY: "0",
    DOCODE_API_KEY: "PAIRING_OFFLINE_FIXTURE",
    PYTHONUTF8: "1",
  },
  stdio: ["pipe", "pipe", "ignore"],
  windowsHide: true,
});
let output = "";
server.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
const exited = once(server, "close").then(([status]) => status);

let browser;
try {
  for (let i = 0; i < 150 && !output.includes("READY "); i++) {
    if (server.exitCode !== null) break;
    await sleep(80);
  }
  const ready = output.match(/READY (\d+) (\d+)/);
  assert.ok(ready, "Temporary FastAPI server did not become ready.");
  const port = Number(ready[2]);
  assert.ok(port > 0 && port !== 8765);
  const code = output.match(/有效） (\S+)/)?.[1];
  assert.ok(code && /^[A-Za-z0-9_-]{16}$/.test(code), "Expected a 16-character fixture code.");

  browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-background-networking"] });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const base = `http://127.0.0.1:${port}`;
  let requests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url() === base + "/api/pair") requests++;
  });
  const pairResponse = () => page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url() === base + "/api/pair");
  await page.goto(base);
  const input = page.getByRole("textbox", { name: "一次性配对码" });
  const help = page.getByText(/PowerShell 窗口复制.*完整 16 个字符/);
  const status = page.getByRole("status");
  await help.waitFor();
  await page.keyboard.press("Tab");
  assert.ok(await input.evaluate((field) => field === document.activeElement));
  for (const malformed of ["", "12345", "123456", "abcdefghijklmnopq", "!abcdefghijklmno", "12345"]) {
    await input.fill(malformed);
    await input.press("Enter");
    await status.getByText(/格式有误.*重新复制完整的 16 个字符/).waitFor();
    assert.equal(await input.getAttribute("aria-invalid"), "true");
  }
  assert.equal(requests, 0, "Malformed input must not submit to FastAPI.");

  const rejected = pairResponse();
  await input.fill((code.startsWith("A") ? "B" : "A") + code.slice(1));
  await input.press("Enter");
  assert.equal((await rejected).status(), 403);
  await status.getByText(/配对未成功.*重启 DevLearn 并复制新码/).waitFor();
  await help.waitFor();
  assert.equal(requests, 1);
  await page.evaluate(() => { document.body.style.zoom = "1.25"; });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.evaluate(() => { document.body.style.zoom = ""; });

  await input.fill(`  ${code}  `);
  assert.equal(await input.getAttribute("aria-invalid"), null);
  const accepted = pairResponse();
  await input.press("Enter");
  assert.equal((await accepted).status(), 200);
  await page.getByRole("heading", { name: "消息与单次调用", exact: true }).waitFor();
  assert.equal(requests, 2);
  console.log(`Pairing passed on temporary port ${port}: 6 invalid inputs, 0 POSTs; browser recovery 403 → 200.`);
} finally {
  try {
    await browser?.close();
  } finally {
    server.stdin.end("\n");
    const status = await Promise.race([exited, sleep(12000, "timeout", { ref: false })]);
    if (status === "timeout") {
      server.kill();
      await exited;
    }
    assert.equal(status, 0, "Temporary FastAPI server did not stop normally.");
    const reaped = output.match(/WORKER_REAPED (\d+)/);
    assert.ok(reaped, "Temporary Worker was not reaped.");
    assert.throws(() => process.kill(Number(reaped[1]), 0), { code: "ESRCH" });
    console.log("Temporary FastAPI server and Worker stopped.");
  }
}
