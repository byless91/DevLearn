import type { TutorTurn } from "./TutorThread";

export type SelfCheckScopeState =
  | { phase: "idle" }
  | { phase: "prep" }
  | { phase: "answering"; questionRunId: string; materialDigest: string }
  | { phase: "feedback"; questionRunId: string; materialDigest: string }
  | { phase: "explained"; questionRunId: string; materialDigest: string }
  | { phase: "expired"; questionRunId: string; materialDigest: string };

const EXITED_STORAGE_KEY = "devlearn.selfCheckExited";
const MAX_EXITED_ENTRIES = 60;

function readExitedMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(EXITED_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key === "string" && typeof value === "string" && key && value) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeExitedMap(map: Record<string, string>) {
  try {
    const entries = Object.entries(map).slice(-MAX_EXITED_ENTRIES);
    if (entries.length === 0) {
      localStorage.removeItem(EXITED_STORAGE_KEY);
      return;
    }
    localStorage.setItem(EXITED_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

function exitKey(scope: string, epoch: number): string {
  return `${scope}#${epoch}`;
}

export function isExitedSelfCheckQuestion(scope: string, epoch: number, questionRunId: string): boolean {
  const map = readExitedMap();
  return map[exitKey(scope, epoch)] === questionRunId;
}

export function markSelfCheckQuestionExited(scope: string, epoch: number, questionRunId: string): void {
  const map = readExitedMap();
  const key = exitKey(scope, epoch);
  delete map[key];
  map[key] = questionRunId;
  writeExitedMap(map);
}

export function clearExitedSelfCheckForScope(scope: string): void {
  const map = readExitedMap();
  const prefix = `${scope}#`;
  let changed = false;
  for (const key of Object.keys(map)) {
    if (key.startsWith(prefix)) {
      delete map[key];
      changed = true;
    }
  }
  if (changed) writeExitedMap(map);
}

export function clearAllExitedSelfCheck(): void {
  try {
    localStorage.removeItem(EXITED_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function deriveRecoverableSelfCheck(
  turns: TutorTurn[],
  scope: string,
  epoch: number,
  currentMaterialDigest: string | undefined,
): Exclude<SelfCheckScopeState, { phase: "idle" | "prep" | "explained" }> | null {
  let latestAskIndex = -1;
  let questionRunId = "";
  let materialDigest = "";

  for (let idx = turns.length - 1; idx >= 0; idx -= 1) {
    const reply = turns[idx].reply;
    const sc = reply.selfCheck;
    if (
      reply.status === "completed"
      && reply.text.trim()
      && sc?.action === "ask"
      && sc.questionRunId
    ) {
      latestAskIndex = idx;
      questionRunId = sc.questionRunId;
      materialDigest = sc.materialDigest;
      break;
    }
  }

  if (latestAskIndex < 0 || !questionRunId) return null;
  if (isExitedSelfCheckQuestion(scope, epoch, questionRunId)) return null;

  let hasAnswer = false;
  for (let idx = latestAskIndex + 1; idx < turns.length; idx += 1) {
    const reply = turns[idx].reply;
    const sc = reply.selfCheck;
    if (reply.status !== "completed" || !reply.text.trim() || !sc || sc.questionRunId !== questionRunId) {
      continue;
    }
    if (sc.action === "explain") {
      return null;
    }
    if (sc.action === "answer") {
      hasAnswer = true;
    }
  }

  if (currentMaterialDigest && materialDigest !== currentMaterialDigest) {
    return { phase: "expired", questionRunId, materialDigest };
  }
  return {
    phase: hasAnswer ? "feedback" : "answering",
    questionRunId,
    materialDigest,
  };
}
