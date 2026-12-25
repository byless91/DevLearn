export type LessonTab = "指导" | "编辑" | "Diff" | "测试";

export const VALID_LESSON_TABS: readonly LessonTab[] = ["指导", "编辑", "Diff", "测试"];

export type HashRoute =
  | { kind: "course"; zoneId: string; project: string; step: string; tab?: LessonTab }
  | { kind: "graph"; zoneId: string; nodeId?: string }
  | { kind: "node"; zoneId: string; packId: string; nodeId: string }
  | { kind: "memory"; zoneId: string }
  | { kind: "content"; zoneId: string }
  | { kind: "author"; draftId: string };

const AUTO_PAIR_HASH = /^#pair=([A-Za-z0-9_-]{16})$/;

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function extractAutoPairCode(rawHash: string): string | null {
  const match = AUTO_PAIR_HASH.exec(rawHash);
  return match ? match[1] : null;
}

export function parseHashRoute(rawHash: string): HashRoute | null {
  const body = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (!body.startsWith("/")) return null;
  const queryIdx = body.indexOf("?");
  const pathPart = queryIdx >= 0 ? body.slice(0, queryIdx) : body;
  const queryPart = queryIdx >= 0 ? body.slice(queryIdx + 1) : "";
  const rawSegments = pathPart.split("/").filter(Boolean);
  const segments: string[] = [];
  for (const seg of rawSegments) {
    const decoded = safeDecodeSegment(seg);
    if (!decoded) return null;
    segments.push(decoded);
  }
  const params = new URLSearchParams(queryPart);
  if (segments[0] === "author" && segments.length === 2) {
    return { kind: "author", draftId: segments[1] };
  }
  if (segments[0] !== "zone" || segments.length < 3) return null;
  const zoneId = segments[1];
  const viewKind = segments[2];
  if (viewKind === "content" && segments.length === 3) {
    return { kind: "content", zoneId };
  }
  if (viewKind === "memory" && segments.length === 3) {
    return { kind: "memory", zoneId };
  }
  if (viewKind === "graph" && segments.length === 3) {
    const nodeId = params.get("node") || undefined;
    return { kind: "graph", zoneId, nodeId };
  }
  if (viewKind === "node" && segments.length === 5) {
    return { kind: "node", zoneId, packId: segments[3], nodeId: segments[4] };
  }
  if (viewKind === "course" && segments.length === 3) {
    return { kind: "course", zoneId, project: "", step: "" };
  }
  if (viewKind === "course" && segments.length === 5) {
    const rawTab = params.get("tab");
    const tab = rawTab && (VALID_LESSON_TABS as readonly string[]).includes(rawTab)
      ? (rawTab as LessonTab)
      : undefined;
    return { kind: "course", zoneId, project: segments[3], step: segments[4], tab };
  }
  return null;
}

export function formatHashRoute(route: HashRoute): string {
  const enc = encodeURIComponent;
  if (route.kind === "author") {
    return `#/author/${enc(route.draftId)}`;
  }
  if (route.kind === "content") {
    return `#/zone/${enc(route.zoneId)}/content`;
  }
  if (route.kind === "memory") {
    return `#/zone/${enc(route.zoneId)}/memory`;
  }
  if (route.kind === "graph") {
    return `#/zone/${enc(route.zoneId)}/graph` + (route.nodeId ? `?node=${enc(route.nodeId)}` : "");
  }
  if (route.kind === "node") {
    return `#/zone/${enc(route.zoneId)}/node/${enc(route.packId)}/${enc(route.nodeId)}`;
  }
  if (!route.project || !route.step) {
    return `#/zone/${enc(route.zoneId)}/course`;
  }
  const tabSuffix = route.tab && route.tab !== "指导" ? `?tab=${enc(route.tab)}` : "";
  return `#/zone/${enc(route.zoneId)}/course/${enc(route.project)}/${enc(route.step)}${tabSuffix}`;
}

export function sameHashRoute(a: HashRoute | null, b: HashRoute | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case "author":
      return b.kind === "author" && a.draftId === b.draftId;
    case "content":
      return b.kind === "content" && a.zoneId === b.zoneId;
    case "memory":
      return b.kind === "memory" && a.zoneId === b.zoneId;
    case "graph":
      return b.kind === "graph"
        && a.zoneId === b.zoneId
        && (a.nodeId ?? "") === (b.nodeId ?? "");
    case "node":
      return b.kind === "node"
        && a.zoneId === b.zoneId
        && a.packId === b.packId
        && a.nodeId === b.nodeId;
    case "course":
      return b.kind === "course"
        && a.zoneId === b.zoneId
        && a.project === b.project
        && a.step === b.step
        && (a.tab ?? "指导") === (b.tab ?? "指导");
  }
}
