import { test } from "node:test";
import assert from "node:assert/strict";
import { feedback, decide } from "../agent/dist/tools.js";

test("expired approval cannot execute or be reused", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [];
  const pending = feedback(
    "run",
    new AbortController().signal,
    async (type, data) => events.push({ type, data }),
    "需批准的课程反馈",
  );
  t.mock.timers.tick(60001);
  const result = await pending;
  assert.match(result, /未获得/);
  decide("run", events[0].data.callId, true);
  assert.deepEqual(
    events.map((e) => e.type),
    ["approval", "rejected"],
  );
});
