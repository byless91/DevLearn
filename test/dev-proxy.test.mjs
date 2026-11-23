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
