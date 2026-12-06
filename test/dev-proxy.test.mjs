import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer as createHttpServer, request } from "node:http";
import { resolve } from "node:path";
import { test } from "node:test";
import { createServer as createViteServer } from "../frontend/node_modules/vite/dist/node/index.js";

function submit(hosts) {
  return new Promise((resolve, reject) => {
    const headers = hosts.flatMap((host) => ["Host", host]);
    const req = request(
      "http://127.0.0.1:5173/api/runs",
      {
        method: "POST",
        headers,
        setHost: false,
        signal: AbortSignal.timeout(5000),
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("the real Vite port rejects an invalid original Host before forwarding", async () => {
  let forwarded = 0;
  const upstream = createHttpServer((req, res) => {
    forwarded++;
    const expected = `127.0.0.1:${upstream.address().port}`;
    res.writeHead(req.headers.host === expected ? 201 : 500);
    res.end();
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  let vite;
  try {
    vite = await createViteServer({
      root: resolve("frontend"),
      server: { proxy: { "/api": `http://127.0.0.1:${upstream.address().port}` } },
    });
    await vite.listen();
    for (const hosts of [
      ["127.0.0.1:9000"],
      ["127.0.0.1:8765"],
      ["127.0.0.1"],
      ["demo.invalid:5173"],
      ["127.0.0.1:5173", "127.0.0.1:9000"],
    ]) {
      assert.equal(await submit(hosts), 403, JSON.stringify(hosts));
    }
    assert.equal(await submit([]), 400, "HTTP parser rejects a missing Host");
    assert.equal(forwarded, 0);
    assert.equal(await submit(["127.0.0.1:5173"]), 201);
    assert.equal(forwarded, 1);
  } finally {
    try {
      await vite?.close();
    } finally {
      await new Promise((done) => upstream.close(done));
    }
  }
});

test("frontend api() handles non-JSON HTML, timeouts, JSON 422, network failures, and errorMessage()", async () => {
  const { api, ApiError, errorMessage } = await import("../frontend/src/api.ts");
  assert.equal(errorMessage(new ApiError("请求参数无效", 422)), "请求参数无效");
  assert.equal(errorMessage(new Error("Error: 嵌套前缀")), "嵌套前缀");
  assert.equal(errorMessage("Error: 字符串前缀"), "字符串前缀");
  assert.equal(errorMessage(null, "兜底提示"), "兜底提示");

  const timers = new Set();
  const server = createHttpServer((req, res) => {
    if (req.url === "/api/html-502") {
      res.writeHead(502, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><body><h1>502 Bad Gateway</h1></body></html>");
      return;
    }
    if (req.url === "/api/slow") {
      const t = setTimeout(() => {
        timers.delete(t);
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        }
      }, 2000);
      timers.add(t);
      res.on("close", () => {
        clearTimeout(t);
        timers.delete(t);
      });
      return;
    }
    if (req.url === "/api/json-422") {
      res.writeHead(422, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "字段格式不正确" }));
      return;
    }
    if (req.url === "/api/ok") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ hello: "world" }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "未找到" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const target = typeof input === "string" && input.startsWith("/") ? baseUrl + input : input;
    return originalFetch(target, init);
  };
  try {
    // 1. Valid JSON 200
    assert.deepEqual(await api("/ok"), { hello: "world" });

    // 2. Non-JSON 502 HTML -> clean Chinese ApiError, never SyntaxError: Unexpected token <
    await assert.rejects(
      () => api("/html-502"),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 502);
        assert.match(err.message, /本地服务返回了异常响应（HTTP 502）/);
        assert.doesNotMatch(err.message, /Unexpected token/i);
        assert.doesNotMatch(errorMessage(err), /^Error:/);
        return true;
      },
    );

    // 3. Timeout via AbortController -> 408 Chinese ApiError
    await assert.rejects(
      () => api("/slow", undefined, "POST", { timeoutMs: 80 }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 408);
        assert.match(err.message, /请求超时/);
        return true;
      },
    );

    // 4. JSON 422 -> detail preserved without Error: prefix
    await assert.rejects(
      () => api("/json-422", { bad: true }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 422);
        assert.equal(err.message, "字段格式不正确");
        assert.equal(errorMessage(err), "字段格式不正确");
        return true;
      },
    );

    // 5. Network failure -> status 0 Chinese ApiError
    globalThis.fetch = () => Promise.reject(new TypeError("fetch failed"));
    await assert.rejects(
      () => api("/ok"),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 0);
        assert.match(err.message, /无法连接本地服务/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const t of timers) clearTimeout(t);
    await new Promise((done) => server.close(done));
  }
});

test("frontend apiBlob() returns binary blob with parsed Content-Disposition filename and clean ApiErrors", async () => {
  const { apiBlob, ApiError } = await import("../frontend/src/api.ts");
  const zipPayload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  const timers = new Set();
  const server = createHttpServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/api/zones/demo/bundle/export") {
        assert.equal(req.method, "POST");
        assert.equal(req.headers["content-type"], "application/json");
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        assert.equal(body.author, "测试作者");
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Disposition": 'attachment; filename="demo-v1.0.0.devlearn-zone.zip"',
        });
        res.end(zipPayload);
        return;
      }
      if (req.url === "/api/zones/demo/bundle/export-fallback") {
        res.writeHead(200, { "Content-Type": "application/zip" });
        res.end(zipPayload);
        return;
      }
      if (req.url === "/api/zones/demo/bundle/export-422") {
        res.writeHead(422, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "课程不存在或不属于当前专区" }));
        return;
      }
      if (req.url === "/api/zones/demo/bundle/export-502") {
        res.writeHead(502, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html><body>502 Bad Gateway</body></html>");
        return;
      }
      if (req.url === "/api/zones/demo/bundle/export-slow") {
        const t = setTimeout(() => {
          timers.delete(t);
          if (!res.writableEnded) {
            res.writeHead(200, { "Content-Type": "application/zip" });
            res.end(zipPayload);
          }
        }, 2000);
        timers.add(t);
        res.on("close", () => {
          clearTimeout(t);
          timers.delete(t);
        });
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "专区不存在" }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const target = typeof input === "string" && input.startsWith("/") ? baseUrl + input : input;
    return originalFetch(target, init);
  };
  try {
    // 1. Happy path binary + Content-Disposition filename
    const ok = await apiBlob("/zones/demo/bundle/export", { author: "测试作者" });
    assert.equal(ok.filename, "demo-v1.0.0.devlearn-zone.zip");
    assert.deepEqual(Buffer.from(await ok.blob.arrayBuffer()), zipPayload);

    // 2. Fallback filename when Content-Disposition is absent
    const fallback = await apiBlob("/zones/demo/bundle/export-fallback", {});
    assert.equal(fallback.filename, "zone-bundle.devlearn-zone.zip");

    // 3. JSON 422 error detail preserved
    await assert.rejects(
      () => apiBlob("/zones/demo/bundle/export-422", {}),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 422);
        assert.equal(err.message, "课程不存在或不属于当前专区");
        return true;
      },
    );

    // 4. Non-JSON 502 HTML fallback
    await assert.rejects(
      () => apiBlob("/zones/demo/bundle/export-502", {}),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 502);
        assert.match(err.message, /本地服务返回了异常响应（HTTP 502）/);
        return true;
      },
    );

    // 5. Timeout -> 408 Chinese ApiError
    await assert.rejects(
      () => apiBlob("/zones/demo/bundle/export-slow", {}, { timeoutMs: 80 }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 408);
        assert.match(err.message, /请求超时/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const t of timers) clearTimeout(t);
    await new Promise((done) => server.close(done));
  }
});

test("frontend apiUploadBinary() sends binary payload with Content-Type and handles JSON, HTML, and timeout errors", async () => {
  const { apiUploadBinary, ApiError } = await import("../frontend/src/api.ts");
  const zipPayload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x08, 0x00]);
  const timers = new Set();
  const server = createHttpServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const received = Buffer.concat(chunks);
      if (req.url === "/api/zones/bundles/preview/zip") {
        assert.equal(req.method, "POST");
        assert.equal(req.headers["content-type"], "application/zip");
        assert.deepEqual(received, zipPayload);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "00000000-0000-0000-0000-000000000001", nodeCount: 3 }));
        return;
      }
      if (req.url === "/api/zones/bundles/preview/octet") {
        assert.equal(req.headers["content-type"], "application/octet-stream");
        assert.deepEqual(received, zipPayload);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/zones/bundles/preview/422") {
        res.writeHead(422, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "专区包解压总体积超过 4 MiB 安全上限" }));
        return;
      }
      if (req.url === "/api/zones/bundles/preview/502") {
        res.writeHead(502, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html><body>502 Bad Gateway</body></html>");
        return;
      }
      if (req.url === "/api/zones/bundles/preview/slow") {
        const t = setTimeout(() => {
          timers.delete(t);
          if (!res.writableEnded) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
          }
        }, 2000);
        timers.add(t);
        res.on("close", () => {
          clearTimeout(t);
          timers.delete(t);
        });
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "未找到" }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const target = typeof input === "string" && input.startsWith("/") ? baseUrl + input : input;
    return originalFetch(target, init);
  };
  try {
    // 1. Happy path Blob with default application/zip Content-Type
    const ok = await apiUploadBinary("/zones/bundles/preview/zip", new Blob([zipPayload]));
    assert.deepEqual(ok, { token: "00000000-0000-0000-0000-000000000001", nodeCount: 3 });

    // 2. ArrayBuffer with custom contentType
    const ab = zipPayload.buffer.slice(zipPayload.byteOffset, zipPayload.byteOffset + zipPayload.byteLength);
    assert.deepEqual(
      await apiUploadBinary("/zones/bundles/preview/octet", ab, { contentType: "application/octet-stream" }),
      { ok: true },
    );

    // 3. JSON 422 error detail preserved
    await assert.rejects(
      () => apiUploadBinary("/zones/bundles/preview/422", new Blob([zipPayload])),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 422);
        assert.equal(err.message, "专区包解压总体积超过 4 MiB 安全上限");
        return true;
      },
    );

    // 4. Non-JSON 502 HTML fallback
    await assert.rejects(
      () => apiUploadBinary("/zones/bundles/preview/502", new Blob([zipPayload])),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 502);
        assert.match(err.message, /本地服务返回了异常响应（HTTP 502）/);
        return true;
      },
    );

    // 5. Timeout -> 408 Chinese ApiError
    await assert.rejects(
      () => apiUploadBinary("/zones/bundles/preview/slow", new Blob([zipPayload]), { timeoutMs: 80 }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 408);
        assert.match(err.message, /请求超时/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const t of timers) clearTimeout(t);
    await new Promise((done) => server.close(done));
  }
});
