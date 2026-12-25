import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractAutoPairCode,
  formatHashRoute,
  parseHashRoute,
  sameHashRoute,
  VALID_LESSON_TABS,
} from "../frontend/src/hashRoute.ts";

test("parseHashRoute and formatHashRoute round-trip all 5 route kinds", () => {
  const cases = [
    {
      route: { kind: "course", zoneId: "agent-development", project: "mini-agent", step: "messages", tab: "指导" },
      hash: "#/zone/agent-development/course/mini-agent/messages",
      parsed: { kind: "course", zoneId: "agent-development", project: "mini-agent", step: "messages", tab: undefined },
    },
    {
      route: { kind: "course", zoneId: "agent-development", project: "mini-agent", step: "tools", tab: "编辑" },
      hash: "#/zone/agent-development/course/mini-agent/tools?tab=%E7%BC%96%E8%BE%91",
      parsed: { kind: "course", zoneId: "agent-development", project: "mini-agent", step: "tools", tab: "编辑" },
    },
    {
      route: { kind: "course", zoneId: "agent-development", project: "mini-agent", step: "tools", tab: "Diff" },
      hash: "#/zone/agent-development/course/mini-agent/tools?tab=Diff",
      parsed: { kind: "course", zoneId: "agent-development", project: "mini-agent", step: "tools", tab: "Diff" },
    },
    {
      route: { kind: "course", zoneId: "agent-development", project: "mini-agent", step: "tools", tab: "测试" },
      hash: "#/zone/agent-development/course/mini-agent/tools?tab=%E6%B5%8B%E8%AF%95",
      parsed: { kind: "course", zoneId: "agent-development", project: "mini-agent", step: "tools", tab: "测试" },
    },
    {
      route: { kind: "course", zoneId: "empty-zone", project: "", step: "" },
      hash: "#/zone/empty-zone/course",
      parsed: { kind: "course", zoneId: "empty-zone", project: "", step: "" },
    },
    {
      route: { kind: "graph", zoneId: "agent-development" },
      hash: "#/zone/agent-development/graph",
      parsed: { kind: "graph", zoneId: "agent-development", nodeId: undefined },
    },
    {
      route: { kind: "graph", zoneId: "vibe-coding", nodeId: "spec-first" },
      hash: "#/zone/vibe-coding/graph?node=spec-first",
      parsed: { kind: "graph", zoneId: "vibe-coding", nodeId: "spec-first" },
    },
    {
      route: { kind: "node", zoneId: "agent-development", packId: "agent-development", nodeId: "tool-calling" },
      hash: "#/zone/agent-development/node/agent-development/tool-calling",
      parsed: { kind: "node", zoneId: "agent-development", packId: "agent-development", nodeId: "tool-calling" },
    },
    {
      route: { kind: "content", zoneId: "vibe-coding" },
      hash: "#/zone/vibe-coding/content",
      parsed: { kind: "content", zoneId: "vibe-coding" },
    },
    {
      route: { kind: "memory", zoneId: "agent-development" },
      hash: "#/zone/agent-development/memory",
      parsed: { kind: "memory", zoneId: "agent-development" },
    },
    {
      route: { kind: "author", draftId: "draft-2026-01" },
      hash: "#/author/draft-2026-01",
      parsed: { kind: "author", draftId: "draft-2026-01" },
    },
  ];

  assert.deepEqual([...VALID_LESSON_TABS], ["指导", "编辑", "Diff", "测试"]);

  for (const item of cases) {
    const formatted = formatHashRoute(item.route);
    assert.equal(formatted, item.hash, `formatHashRoute mismatch for ${JSON.stringify(item.route)}`);
    const parsed = parseHashRoute(formatted);
    assert.deepEqual(parsed, item.parsed, `parseHashRoute mismatch for ${formatted}`);
    assert.equal(sameHashRoute(item.route, parsed), true, `sameHashRoute should match round-trip for ${formatted}`);
  }
});

test("parseHashRoute handles URL encoding, Chinese query tabs, and unknown query tabs", () => {
  const unencodedChinese = parseHashRoute("#/zone/agent-development/course/mini-agent/tools?tab=编辑");
  assert.deepEqual(unencodedChinese, {
    kind: "course",
    zoneId: "agent-development",
    project: "mini-agent",
    step: "tools",
    tab: "编辑",
  });

  const explicitGuide = parseHashRoute("#/zone/agent-development/course/mini-agent/tools?tab=指导");
  assert.deepEqual(explicitGuide, {
    kind: "course",
    zoneId: "agent-development",
    project: "mini-agent",
    step: "tools",
    tab: "指导",
  });
  assert.equal(formatHashRoute(explicitGuide), "#/zone/agent-development/course/mini-agent/tools");

  const unknownTab = parseHashRoute("#/zone/agent-development/course/mini-agent/tools?tab=unknown");
  assert.deepEqual(unknownTab, {
    kind: "course",
    zoneId: "agent-development",
    project: "mini-agent",
    step: "tools",
    tab: undefined,
  });

  const encodedNode = formatHashRoute({
    kind: "graph",
    zoneId: "zone a/b",
    nodeId: "node 1+2",
  });
  assert.deepEqual(parseHashRoute(encodedNode), {
    kind: "graph",
    zoneId: "zone a/b",
    nodeId: "node 1+2",
  });
});

test("parseHashRoute returns null for empty, malformed, unknown, and #pair= hashes", () => {
  const invalidHashes = [
    "",
    "#",
    "#not-a-route",
    "#/unknown/path",
    "#/author",
    "#/author/a/b",
    "#/zone/only-one",
    "#/zone/agent-development/unknown",
    "#/zone/agent-development/content/extra",
    "#/zone/agent-development/memory/extra",
    "#/zone/agent-development/graph/extra",
    "#/zone/agent-development/node/only-pack",
    "#/zone/agent-development/course/missing-step",
    "#/zone/%E0%A4%A/content",
    "#pair=AbCdEfGhIjKlMnOp",
  ];
  for (const raw of invalidHashes) {
    assert.equal(parseHashRoute(raw), null, `Expected null for ${JSON.stringify(raw)}`);
  }
});

test("extractAutoPairCode matches strict 16-char URL-safe #pair= tokens only", () => {
  assert.equal(extractAutoPairCode("#pair=AbCdEfGhIjKlMnOp"), "AbCdEfGhIjKlMnOp");
  assert.equal(extractAutoPairCode("#pair=A1b2_C3d4-E5f6G7"), "A1b2_C3d4-E5f6G7");
  assert.equal(parseHashRoute("#pair=A1b2_C3d4-E5f6G7"), null);

  for (const rejected of [
    "",
    "#",
    "pair=AbCdEfGhIjKlMnOp",
    "#pair=short",
    "#pair=AbCdEfGhIjKlMnOpQ",
    "#pair=AbCdEfGhIjKlMnO!",
    "#pair=AbCdEfGhIjKlMnOp&next=/",
    "#/zone/agent-development/course/mini-agent/messages",
  ]) {
    assert.equal(extractAutoPairCode(rejected), null, `Expected null for ${JSON.stringify(rejected)}`);
  }
});

test("sameHashRoute compares all route kinds accurately including default tab equivalence", () => {
  assert.equal(sameHashRoute(null, null), true);
  assert.equal(sameHashRoute(null, { kind: "content", zoneId: "z" }), false);
  assert.equal(sameHashRoute({ kind: "memory", zoneId: "z" }, { kind: "memory", zoneId: "z" }), true);
  assert.equal(sameHashRoute({ kind: "memory", zoneId: "z" }, { kind: "memory", zoneId: "y" }), false);
  assert.equal(sameHashRoute({ kind: "memory", zoneId: "z" }, { kind: "content", zoneId: "z" }), false);
  assert.equal(
    sameHashRoute(
      { kind: "course", zoneId: "z", project: "p", step: "s" },
      { kind: "course", zoneId: "z", project: "p", step: "s", tab: "指导" },
    ),
    true,
  );
  assert.equal(
    sameHashRoute(
      { kind: "course", zoneId: "z", project: "p", step: "s", tab: "编辑" },
      { kind: "course", zoneId: "z", project: "p", step: "s", tab: "Diff" },
    ),
    false,
  );
  assert.equal(
    sameHashRoute(
      { kind: "graph", zoneId: "z" },
      { kind: "graph", zoneId: "z", nodeId: undefined },
    ),
    true,
  );
  assert.equal(
    sameHashRoute(
      { kind: "graph", zoneId: "z", nodeId: "a" },
      { kind: "graph", zoneId: "z", nodeId: "b" },
    ),
    false,
  );
  assert.equal(
    sameHashRoute(
      { kind: "node", zoneId: "z", packId: "p", nodeId: "n1" },
      { kind: "node", zoneId: "z", packId: "p", nodeId: "n1" },
    ),
    true,
  );
  assert.equal(
    sameHashRoute(
      { kind: "author", draftId: "d1" },
      { kind: "author", draftId: "d2" },
    ),
    false,
  );
});
