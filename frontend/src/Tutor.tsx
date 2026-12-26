import { useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type Ref } from "react";
import { formatTestSummary } from "./LessonPane";
import type { CheckCase, CheckResult } from "./ExercisePanel";
import { api, ApiError, errorMessage } from "./api";
import { MemoryCardPopover } from "./MemoryCardPopover";
import type { GraphMentorContext } from "./Graph";
import type { NodeMentorContext } from "./NodeStudy";
import { formatDisplaySourceRef, type ProjectDigest } from "./ResourceLinks";
import type { components } from "./schema";
import { buildMemoryCaptureDraft, TutorMemoryContextToggle, useTutorMemory } from "./TutorMemoryStrip";
import { TUTOR_FAILURE_MESSAGES, TutorQueueBar, useTutorResilience } from "./TutorResilience";
import {
  clearAllExitedSelfCheck,
  clearExitedSelfCheckForScope,
  deriveRecoverableSelfCheck,
  markSelfCheckQuestionExited,
  selfCheckReplyProviderKey,
  type SelfCheckScopeState,
} from "./selfCheck";
import {
  referenceOptionKey,
  TutorBadgeIcon,
  TutorContextBar,
  TutorThread,
  type SaveNoteTarget,
  type TutorReferenceOption,
  type TutorReply,
  type TutorTurn,
} from "./TutorThread";

export interface TutorProps {
  ref?: Ref<TutorControls>;
  showingGraph: boolean;
  graphPackId?: string;
  graphContext?: GraphMentorContext;
  nodeContext?: NodeMentorContext;
  nodeMaterialDigest?: string;
  nodeSelfCheckReady?: boolean;
  onEditNodeMaterial?: () => void;
  onBusy: (busy: boolean) => void;
  workspace: string;
  project: string;
  offlineOnly: boolean;
  projectDigest?: ProjectDigest | null;
  includeFullProjectDigest?: boolean;
  onUseProjectIndex: () => void;
  onDigestRefresh: (digest: ProjectDigest | null) => void;
  referenceOptions?: TutorReferenceOption[];
  saveNoteTargets?: SaveNoteTarget[];
  onSaveToNote?: (target: SaveNoteTarget, markdown: string) => Promise<void>;
  onOpenNoteTarget?: (target: SaveNoteTarget) => void;
  step: string;
  lessons?: { id: string; title: string }[];
  file?: string;
  plainReading?: boolean;
  hasLessonContent?: boolean;
  hasPagePractice?: boolean;
  chapterNumber?: number;
  chapterObjective?: string;
  selection: string;
  selectionSource?: "editor" | "reading";
  autoCodeContext?: string;
  autoCodePath?: string;
  check?: CheckResult;
  practiceState?: {
    attempts: number;
    helpCount: number;
    streak: number;
    failedLabel?: string;
  };
  onClearSelection?: () => void;
  version: number;
  title?: string;
  packVersion?: string;
  courseQuestion?: string;
  disk?: { revision?: string; writable: boolean; dirty: boolean };
  settingsVersion?: number;
  sessionsClearedTick?: number;
  onOpenSettings?: () => void;
  onProposal: (id: string) => void;
  onPracticeHelp: (result: CheckResult) => void;
  onCompleted: (context: TutorReply["context"]) => void;
  onReplyArrived?: (runId: string) => void;
  onCloseGraphTutor?: () => void;
}

type RelationRef = components["schemas"]["RelationRef"];
type HistoryView = components["schemas"]["HistoryView"];
type SessionResetResponse = components["schemas"]["SessionResetResponse"];

export type ProjectFileAttachResult = "added" | "exists" | "full" | "self_check" | "unavailable";

export interface TutorControls {
  explain: (relation: RelationRef) => void;
  transfer: () => void;
  ask: (result: CheckResult, item: CheckCase) => void;
  reviewSelfTest: (attempt: string) => void;
  startNodeSelfCheck: () => void;
  isSelfCheckActive: () => boolean;
  notifySelfCheckNotice: (message: string) => void;
  focusInput: () => void;
  attachProjectFile: (filePath: string) => ProjectFileAttachResult;
}

type CoachAction = NonNullable<components["schemas"]["Start"]["coachAction"]>;
type Diagnosis = { result: CheckResult; item: CheckCase; level: number };
const steps = [
  ["diagnose", "问导师排查"], ["locate", "再给一点提示"], ["example", "看个小例子"], ["suggest", "看局部建议"],
] as const;
const MAX_MEMORY_TURNS = 40;
const MAX_QUESTION_CHARS = 1500;
const MAX_SELF_TEST_ANSWER_CHARS = 3000;
const MAX_SELECTION_CHARS = 2048;
const MAX_REFERENCES = 3;
const REF_GROUP_ORDER = ["chapter", "node", "project_file"] as const;
const REF_GROUP_LABELS: Record<TutorReferenceOption["kind"], string> = {
  chapter: "章节",
  node: "知识点",
  project_file: "项目文件",
};
const terminal = (s: string) => ["completed", "failed", "cancelled"].includes(s);
const labels: Record<TutorReply["status"], string> = {
  starting: "正在启动",
  running: "执行中",
  cancelling: "正在取消",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

const TUTOR_MODE_STORAGE_KEY = "devlearn.tutorMode";

function shortModelName(modelId: string | null, providerLabel?: string | null): string {
  if (modelId === "deepseek-v4.1-flash") return "DeepSeek Flash";
  if (modelId === "glm-5.3-flashx") return "GLM FlashX";
  if (modelId) return modelId.length > 22 ? modelId.slice(0, 21) + "…" : modelId;
  return providerLabel || "真实模型";
}

function readStoredTutorMode(): "simulated" | "real" {
  try {
    return localStorage.getItem(TUTOR_MODE_STORAGE_KEY) === "real" ? "real" : "simulated";
  } catch {
    return "simulated";
  }
}

function writeStoredTutorMode(next: "simulated" | "real") {
  try {
    localStorage.setItem(TUTOR_MODE_STORAGE_KEY, next);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

function scopeForRun(run: TutorReply): string {
  if (run.scope) return run.scope;
  const { workspace, relation, node, graph, project, packVersion } = run.context;
  if (node) return `node:${node.packId}:${node.nodeId}`;
  if (graph) return `graph:${graph.packId}`;
  if (relation) return `graph:${relation.graphId || "agent-development"}`;
  return `course:${project}:${packVersion || "1.0.0"}:${workspace}`;
}

export function Tutor(props: TutorProps) {
  const [reply, show] = useState<TutorReply>();
  const [threads, setThreads] = useState<Record<string, TutorTurn[]>>({});
  const [compactionByScope, setCompactionByScope] = useState<Record<string, "compacting" | "compacted">>({});
  const [mode, setMode] = useState<"simulated" | "real">(() => readStoredTutorMode());
  const [credentialConfigured, setCredentialConfigured] = useState<boolean | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [configuredModel, setConfiguredModel] = useState<string | null>(null);
  const [configuredProviderLabel, setConfiguredProviderLabel] = useState<string>("DoCode");
  const [configuredProviderIdentity, setConfiguredProviderIdentity] = useState<string>("");
  const [teachingStyle, setTeachingStyle] = useState<"guided" | "direct">("guided");
  const [teaching, setTeaching] = useState<"guided" | "assist">("guided");
  const tutorMode = props.disk?.writable ? teaching : "guided";
  const [drafts, setDrafts] = useState<Partial<Record<string, string>>>({});
  const [selfCheckByScope, setSelfCheckByScope] = useState<Record<string, SelfCheckScopeState>>({});
  const [selfCheckDrafts, setSelfCheckDrafts] = useState<Partial<Record<string, string>>>({});
  const [confirmingNewQuestion, setConfirmingNewQuestion] = useState(false);
  const [selfCheckNotice, setSelfCheckNotice] = useState<{ scope: string; message: string }>();
  const [selectedRefsByScope, setSelectedRefsByScope] = useState<Record<string, TutorReferenceOption[]>>({});
  const [refPicker, setRefPicker] = useState<
    | null
    | { mode: "mention"; start: number; end: number; query: string }
    | { mode: "button"; query: string }
  >(null);
  const [refActiveIndex, setRefActiveIndex] = useState(0);
  const [dismissedAutoCode, setDismissedAutoCode] = useState<Record<string, boolean>>({});
  const [prediction, setPrediction] = useState<CheckResult>();
  const [target, setTarget] = useState<Diagnosis>();
  const [includeTest, setIncludeTest] = useState(true);
  const [includeLessonContext, setIncludeLessonContext] = useState(true);
  const [failure, setFailure] = useState<{ scope: string; message: string }>();
  const [busy, setBusy] = useState(false);
  const [cancellingRunId, setCancellingRunId] = useState<string>();
  const [resetting, setResetting] = useState(false);
  const tutorMemory = useTutorMemory();
  const selfTestRunIds = useRef(new Set<string>());
  const stream = useRef<EventSource | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const selfCheckActionBtnRef = useRef<HTMLButtonElement>(null);
  const composerBoxRef = useRef<HTMLDivElement>(null);
  const refSearchInputRef = useRef<HTMLInputElement>(null);
  const notifiedRuns = useRef(new Set<string>());
  const scopeEpochs = useRef<Record<string, number>>({});
  const selfCheckInFlightRef = useRef(false);
  const lastSkillEnabledRef = useRef<boolean | null>(null);
  const isNode = Boolean(props.nodeContext);
  const graphPackId = props.graphPackId || "agent-development";
  const canonicalScope = props.showingGraph
    ? `graph:${graphPackId}`
    : props.nodeContext
      ? `node:${props.nodeContext.packId}:${props.nodeContext.nodeId}`
      : props.packVersion
        ? `course:${props.project}:${props.packVersion}:${props.workspace}`
        : `course:${props.project}:pending:${props.workspace}`;
  const canonicalScopeRef = useRef(canonicalScope);
  canonicalScopeRef.current = canonicalScope;
  const nodeDigestRef = useRef(props.nodeMaterialDigest);
  nodeDigestRef.current = props.nodeMaterialDigest;
  const selfCheckState: SelfCheckScopeState = isNode
    ? (selfCheckByScope[canonicalScope] ?? { phase: "idle" })
    : { phase: "idle" };
  const selfCheckActive = isNode && selfCheckState.phase !== "idle";
  const selfCheckAnswerPhase = selfCheckState.phase === "answering" || selfCheckState.phase === "feedback";
  const selfCheckDraft = selfCheckDrafts[canonicalScope] ?? "";
  const nodeSelfCheckReady = props.nodeSelfCheckReady ?? true;
  const lessonContextKey = `${canonicalScope}/${props.step}`;
  const realAllowed = credentialConfigured === true;
  const realBlocked = credentialConfigured === false;
  const boundLocal = Boolean(props.disk && !isNode && !props.showingGraph);
  const diskAssist = Boolean(boundLocal && tutorMode === "assist");
  const actualMode: "simulated" | "real" = diskAssist
    ? "simulated"
    : mode === "real" && realAllowed
      ? "real"
      : "simulated";
  const currentProviderKey: string | null = !settingsLoaded
    ? null
    : actualMode === "simulated"
      ? "simulated"
      : (configuredProviderIdentity || null);
  const currentProviderKeyRef = useRef(currentProviderKey);
  currentProviderKeyRef.current = currentProviderKey;
  const resilienceContextKey = props.showingGraph
    ? `${canonicalScope}:${props.graphContext?.nodeId ?? ""}`
    : isNode ? canonicalScope : `${canonicalScope}:${props.step}`;
  const resilience = useTutorResilience({
    busy,
    context: {
      contextKey: resilienceContextKey,
      scope: canonicalScope,
      mode: actualMode,
      providerKey: currentProviderKey ?? (actualMode === "simulated" ? "simulated" : configuredProviderIdentity),
    },
    onDispatch: (text) => { void send(undefined, text); },
  });
  const prompt = drafts[canonicalScope] ?? "";
  const error = failure?.scope === canonicalScope ? failure.message : "";
  const activeSelfCheckNotice = selfCheckNotice?.scope === canonicalScope ? selfCheckNotice.message : "";
  const trimmedSelection = props.showingGraph ? "" : props.selection.trim();
  const selectionChars = trimmedSelection ? [...props.selection].length : 0;
  const selectionLines = trimmedSelection ? props.selection.split(/\r?\n/).length : 0;
  const selectionIsReading = props.selectionSource === "reading" || isNode;
  const selectionPreview = trimmedSelection.replace(/\s+/g, " ");
  const selectionTitle = trimmedSelection.length > 400
    ? trimmedSelection.slice(0, 400) + "…"
    : trimmedSelection;
  const selectionLabel = selectionIsReading
    ? `已引用正文 · ${selectionChars} 字`
    : `${props.file || "当前文件"} · 已选 ${selectionLines} 行（${selectionChars} 字）`;
  const clearSelectionLabel = selectionIsReading ? "清除引用选区" : "清除代码选区";
  const handleClearSelection = props.showingGraph || !props.onClearSelection
    ? undefined
    : () => {
        if (!isNode) dismissAutoCode();
        props.onClearSelection?.();
      };
  const selectionTooLong = !props.showingGraph && props.selection.length > MAX_SELECTION_CHARS
    && [...props.selection].length > MAX_SELECTION_CHARS;
  const canSend = props.showingGraph
    ? Boolean(graphPackId)
    : isNode
      ? true
      : Boolean(props.packVersion && !(props.disk && (!props.disk.revision || (props.disk.dirty && tutorMode === "assist"))));
  const canReset = props.showingGraph
    ? Boolean(graphPackId)
    : isNode
      ? true
      : Boolean(props.packVersion);
  function dismissAutoCode() {
    setDismissedAutoCode((previous) => ({ ...previous, [lessonContextKey]: true }));
  }
  const autoCodeActive = Boolean(
    !isNode && !props.showingGraph && !props.selection.trim()
    && props.autoCodeContext?.trim() && !dismissedAutoCode[lessonContextKey],
  );
  useEffect(() => {
    setTarget(undefined);
    setPrediction(undefined);
    setIncludeTest(true);
  }, [lessonContextKey, props.check, props.disk?.revision, props.disk?.dirty, props.sessionsClearedTick]);
  const validCheck = props.disk
    ? !props.disk.dirty && target?.result.revision === props.disk.revision ? target?.result : undefined
    : props.check;
  const focused = target?.result === validCheck ? target?.item : undefined;
  const testSummary = !isNode && !props.showingGraph && includeTest && validCheck
    ? formatTestSummary(validCheck, focused) : undefined;
  const practice = Boolean(
    !props.disk && !isNode && !props.showingGraph && (props.hasPagePractice ?? props.project === "mini-agent"),
  );
  const awaitingTransferAnswer = Boolean(practice && validCheck?.passed && prediction && prediction === validCheck);
  const activeStep = practice && focused && testSummary && teachingStyle === "guided" ? target : undefined;
  const attachLesson = Boolean(!isNode && !props.showingGraph && props.hasLessonContent && includeLessonContext);
  const validProjectFilePaths = new Set((props.projectDigest?.files ?? []).map((item) => item.path));
  const activeRefs = (selectedRefsByScope[canonicalScope] ?? []).filter((item) =>
    item.kind !== "project_file" || (!props.showingGraph && item.digestVersion === props.projectDigest?.fetchedAt && validProjectFilePaths.has(item.id)),
  );
  const activeRefKeys = new Set(activeRefs.map(referenceOptionKey));
  const referenceOptions = props.referenceOptions ?? [];
  const filteredRefGroups = (() => {
    const q = (refPicker?.query ?? "").trim().toLowerCase();
    const groups: { kind: TutorReferenceOption["kind"]; label: string; items: TutorReferenceOption[] }[] = [];
    for (const kind of REF_GROUP_ORDER) {
      const items = referenceOptions.filter((option) => {
        if (option.kind !== kind) return false;
        if (activeRefKeys.has(referenceOptionKey(option))) return false;
        if (!q) return true;
        return (
          option.label.toLowerCase().includes(q)
          || option.id.toLowerCase().includes(q)
          || (option.sublabel ?? "").toLowerCase().includes(q)
        );
      });
      if (items.length > 0) {
        groups.push({ kind, label: REF_GROUP_LABELS[kind], items });
      }
    }
    return groups;
  })();
  const flatFilteredRefs = filteredRefGroups.flatMap((group) => group.items);
  const safeRefActiveIndex = flatFilteredRefs.length > 0
    ? Math.min(refActiveIndex, flatFilteredRefs.length - 1)
    : 0;

  useEffect(() => {
    let active = true;
    void api("/settings/tutor")
      .then((loaded: components["schemas"]["TutorSettings"]) => {
        if (!active) return;
        setCredentialConfigured(loaded.credentialConfigured);
        setConfiguredModel(loaded.preferences.modelId);
        setConfiguredProviderLabel(loaded.providerLabel || loaded.provider);
        setConfiguredProviderIdentity(loaded.providerIdentity || "");
        setSettingsLoaded(true);
        const nextSkillEnabled = loaded.preferences.skillEnabled;
        if (lastSkillEnabledRef.current === null || lastSkillEnabledRef.current !== nextSkillEnabled) {
          lastSkillEnabledRef.current = nextSkillEnabled;
          setTeachingStyle(nextSkillEnabled ? "guided" : "direct");
        }
      })
      .catch(() => {
        if (active) {
          setCredentialConfigured(null);
          setSettingsLoaded(true);
        }
      });
    return () => { active = false; };
  }, [props.settingsVersion]);

  function fail(message: string, targetScope = canonicalScope) {
    setFailure(message ? { scope: targetScope, message } : undefined);
  }

  const { onBusy } = props;
  useEffect(() => onBusy(busy), [busy, onBusy]);

  useEffect(() => {
    setIncludeLessonContext(true);
    setRefPicker(null);
  }, [lessonContextKey]);

  useEffect(() => {
    if (!refPicker) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && composerBoxRef.current?.contains(event.target)) return;
      setRefPicker(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [refPicker]);

  useEffect(() => {
    setConfirmingNewQuestion(false);
    setSelfCheckNotice(undefined);
  }, [canonicalScope, selfCheckState.phase]);

  useEffect(() => {
    if (!isNode || !props.nodeMaterialDigest) return;
    setSelfCheckByScope((previous) => {
      const current = previous[canonicalScope];
      if (!current) return previous;
      if (
        current.phase === "insufficient"
        && current.materialDigest !== props.nodeMaterialDigest
      ) {
        return {
          ...previous,
          [canonicalScope]: { phase: "prep" },
        };
      }
      if (
        (current.phase === "answering" || current.phase === "feedback")
        && current.materialDigest !== props.nodeMaterialDigest
      ) {
        return {
          ...previous,
          [canonicalScope]: {
            phase: "expired",
            reason: "material",
            questionRunId: current.questionRunId,
            materialDigest: current.materialDigest,
          },
        };
      }
      return previous;
    });
  }, [isNode, canonicalScope, props.nodeMaterialDigest]);

  useEffect(() => {
    if (!isNode || !currentProviderKey) return;
    setSelfCheckByScope((previous) => {
      const current = previous[canonicalScope];
      if (!current || (current.phase !== "answering" && current.phase !== "feedback")) {
        return previous;
      }
      if (current.providerKey === currentProviderKey) {
        return previous;
      }
      return {
        ...previous,
        [canonicalScope]: {
          phase: "expired",
          reason: "mode",
          questionRunId: current.questionRunId,
          materialDigest: current.materialDigest,
        },
      };
    });
  }, [isNode, canonicalScope, currentProviderKey]);

  useEffect(() => {
    if (!props.sessionsClearedTick) return;
    stream.current?.close();
    scopeEpochs.current = {};
    setThreads({});
    setDrafts({});
    setSelfCheckByScope({});
    setSelfCheckDrafts({});
    setConfirmingNewQuestion(false);
    setSelfCheckNotice(undefined);
    clearAllExitedSelfCheck();
    setSelectedRefsByScope({});
    setRefPicker(null);
    setCompactionByScope({});
    resilience.resetAll();
    setFailure(undefined);
    show(undefined);
    sessionStorage.removeItem("devlearn.last");
  }, [props.sessionsClearedTick]);

  useEffect(() => {
    if (!props.showingGraph && !isNode && !props.packVersion) return;
    let current = true;
    const query = props.showingGraph
      ? `/history?kind=graph&packId=${encodeURIComponent(graphPackId)}`
      : props.nodeContext
        ? `/history?kind=node&packId=${encodeURIComponent(props.nodeContext.packId)}&nodeId=${encodeURIComponent(props.nodeContext.nodeId)}`
        : `/history?workspace=${encodeURIComponent(props.workspace)}&step=${encodeURIComponent(props.step)}`
          + (props.project === "mini-agent" ? "" : `&project=${encodeURIComponent(props.project)}`);

    void api(query)
      .then((loaded: HistoryView) => {
        if (!current) return;
        const resolvedScope = loaded.scope || canonicalScope;
        const epoch = loaded.sessionEpoch ?? 0;
        scopeEpochs.current[resolvedScope] = epoch;
        const serverTurns: TutorTurn[] = (loaded.turns ?? []).map((item) => ({
          runId: item.runId,
          question: item.question ?? undefined,
          reply: item,
        }));
        setThreads((previous) => {
          const existing = previous[resolvedScope] ?? [];
          const byId = new Map<string, TutorTurn>();
          for (const entry of serverTurns) {
            byId.set(entry.runId, entry);
          }
          for (const entry of existing) {
            const entryEpoch = entry.reply.sessionEpoch ?? 0;
            if (entryEpoch !== epoch) continue;
            if (!byId.has(entry.runId) || !terminal(entry.reply.status)) {
              byId.set(entry.runId, entry);
            }
          }
          const merged = Array.from(byId.values()).slice(-MAX_MEMORY_TURNS);
          return { ...previous, [resolvedScope]: merged };
        });
        if (props.nodeContext && resolvedScope === canonicalScope) {
          setSelfCheckByScope((previous) => {
            if (previous[resolvedScope] !== undefined) return previous;
            const recovered = deriveRecoverableSelfCheck(
              serverTurns,
              resolvedScope,
              epoch,
              nodeDigestRef.current,
              currentProviderKeyRef.current,
            );
            if (!recovered) return previous;
            return { ...previous, [resolvedScope]: recovered };
          });
        }
      })
      .catch((e) => {
        if (current) fail(errorMessage(e), canonicalScope);
      });
    return () => {
      current = false;
    };
  }, [
    props.showingGraph,
    graphPackId,
    isNode,
    props.nodeContext?.packId,
    props.nodeContext?.nodeId,
    props.workspace,
    props.step,
    props.project,
    props.packVersion,
    canonicalScope,
    props.sessionsClearedTick,
  ]);

  function remember(run: TutorReply, question?: string) {
    show(run);
    const key = scopeForRun(run);
    const runEpoch = run.sessionEpoch ?? 0;
    const currentEpoch = scopeEpochs.current[key];
    if (currentEpoch !== undefined && runEpoch < currentEpoch) {
      return;
    }
    setThreads((previous) => {
      const list = previous[key] ?? [];
      const idx = list.findIndex((entry) => entry.runId === run.runId);
      const resolvedQuestion = question || run.question || undefined;
      const isSelfTest = selfTestRunIds.current.has(run.runId);
      if (idx >= 0) {
        const next = [...list];
        next[idx] = {
          ...next[idx],
          reply: run,
          ...(isSelfTest ? { isSelfTestReview: true } : {}),
          ...(resolvedQuestion && !next[idx].question ? { question: resolvedQuestion } : {}),
        };
        return { ...previous, [key]: next.slice(-MAX_MEMORY_TURNS) };
      }
      return {
        ...previous,
        [key]: [
          ...list,
          { runId: run.runId, question: resolvedQuestion, reply: run, ...(isSelfTest ? { isSelfTestReview: true } : {}) },
        ].slice(-MAX_MEMORY_TURNS),
      };
    });
    if (!run.context.relation && !run.context.node && !run.context.graph && run.status === "completed") {
      props.onCompleted(run.context);
    }
  }

  async function attach(
    run: TutorReply,
    live = false,
    question?: string,
    completed?: (finalRun: TutorReply) => void,
    onIncomplete?: () => void,
  ) {
    const notifyArrival = (finalRun: TutorReply) => {
      if (!live || !terminal(finalRun.status) || notifiedRuns.current.has(finalRun.runId)) return;
      notifiedRuns.current.add(finalRun.runId);
      const { suppressDraftRestore } = resilience.onRunSettled(
        finalRun.status as "completed" | "failed" | "cancelled",
      );
      if (finalRun.status === "completed" && (finalRun.text.trim() || finalRun.selfCheck?.status === "insufficient")) completed?.(finalRun);
      else if (!suppressDraftRestore) onIncomplete?.();
      props.onReplyArrived?.(finalRun.runId);
    };
    remember(run, question);
    sessionStorage.setItem("devlearn.last", run.runId);
    if (terminal(run.status)) {
      notifyArrival(run);
      setBusy(false);
      return;
    }
    setBusy(true);
    const base = "/runs/" + run.runId;
    let seq = run.seq;
    let current = { ...run };
    stream.current?.close();
    const source = new EventSource("/api" + base + "/events?after=" + seq);
    stream.current = source;
    const finish = async () => {
      source.close();
      try {
        const latest: TutorReply = await api(base);
        remember(latest, question);
        notifyArrival(latest);
      } catch (e) {
        if (live && current.status !== "completed" && !notifiedRuns.current.has(run.runId)) {
          notifiedRuns.current.add(run.runId);
          const { suppressDraftRestore } = resilience.onRunSettled("failed");
          if (!suppressDraftRestore) onIncomplete?.();
        } else resilience.clearRetry(run.runId);
        fail(errorMessage(e));
      }
      setBusy(false);
    };
    source.addEventListener("reset", (e) => {
      current = JSON.parse(e.data);
      seq = current.seq;
      remember(current, question);
      if (terminal(current.status)) void finish();
    });
    source.addEventListener("update", (e) => {
      let event: components["schemas"]["RunEvent"];
      try {
        event = JSON.parse(e.data);
        if (!event || typeof event.payload !== "object" || !event.payload ||
            (event.type === "delta" && typeof event.payload.text !== "string") ||
            (event.type === "approval" && typeof event.payload.callId !== "string") ||
            event.seq > seq + 1) throw new Error("事件需要重新同步");
      } catch {
        source.close();
        void api(base).then((r) => attach(r, live, question, completed, onIncomplete)).catch((err) => {
          if (live && current.status !== "completed" && !notifiedRuns.current.has(run.runId)) {
            notifiedRuns.current.add(run.runId);
            const { suppressDraftRestore } = resilience.onRunSettled("failed");
            if (!suppressDraftRestore) onIncomplete?.();
          } else resilience.clearRetry(run.runId);
          fail(errorMessage(err));
          setBusy(false);
        });
        return;
      }
      if (event.runId !== run.runId || !Number.isInteger(event.seq) || event.seq <= seq) return;
      seq = event.seq;
      current = { ...current, seq, status: "running" };
      if (event.type === "delta") {
        current.text += event.payload.text;
        if (event.payload.text) resilience.clearRetry(run.runId);
      }
      if (event.type === "retry") resilience.onRetryEvent(run.runId, event.payload);
      if (event.type === "tool") current.tool = event.payload;
      if (event.type === "approval") current.pending = event.payload.callId;
      if (event.type === "proposal") current.proposal = event.payload.id;
      if (event.type === "usage") {
        if (event.payload.contextUsage) current.contextUsage = event.payload.contextUsage;
        current.metrics = {
          ...current.metrics,
          usage: event.payload.usage,
          cost: event.payload.cost ?? null,
          usageSource: event.payload.usageSource,
          ...(event.payload.priceCurrency ? { priceCurrency: event.payload.priceCurrency } : {}),
        };
      }
      if (event.type === "compaction") {
        const targetScope = scopeForRun(current);
        if (event.payload.stage === "start") {
          setCompactionByScope((prev) => ({ ...prev, [targetScope]: "compacting" }));
        } else if (event.payload.stage === "end") {
          if (typeof event.payload.summary === "string" && event.payload.summary.trim()) {
            current.compactionSummary = event.payload.summary;
          }
          if (event.payload.compacted) {
            current.compacted = true;
            setCompactionByScope((prev) => ({ ...prev, [targetScope]: "compacted" }));
          } else {
            setCompactionByScope((prev) => {
              if (!(targetScope in prev)) return prev;
              const next = { ...prev };
              delete next[targetScope];
              return next;
            });
          }
        }
      }
      if (["approved", "rejected"].includes(event.type)) current.pending = null;
      if (event.type === "completed" || event.type === "failed" || event.type === "cancelled") {
        resilience.clearRetry(run.runId);
        current.status = event.type;
        current.reason = event.payload.reason ?? null;
        current.pending = null;
        remember(current, question);
        void finish();
        return;
      }
      remember(current, question);
    });
    source.onerror = () => {
      fail("事件流断开，正在重连");
      void api(base)
        .then((latest) => {
          if (stream.current === source && terminal(latest.status)) {
            source.close();
            remember(latest, question);
            notifyArrival(latest);
            setBusy(false);
            fail("");
          }
        })
        .catch(() => {});
    };
    source.onopen = () => fail("");
  }

  useEffect(() => {
    let mounted = true;
    const last = sessionStorage.getItem("devlearn.last");
    if (last) {
      void api("/runs/" + last)
        .then((r: TutorReply) => {
          if (!mounted) return;
          if (!terminal(r.status)) {
            void attach(r);
          }
        })
        .catch(() => {
          sessionStorage.removeItem("devlearn.last");
        });
    }
    return () => {
      mounted = false;
      stream.current?.close();
    };
  }, []);

  async function compactCurrentSession() {
    if (busy || resetting || tutorMemory.compacting || selfCheckActive || turns.length === 0) return;
    tutorMemory.setCompacting(true);
    setBusy(true);
    fail("");
    try {
      const body = props.showingGraph
        ? { mode: actualMode, teachingStyle, graph: { packId: graphPackId, ...(props.graphContext?.nodeId ? { nodeId: props.graphContext.nodeId } : {}) } }
        : props.nodeContext
          ? { mode: actualMode, teachingStyle, node: { packId: props.nodeContext.packId, nodeId: props.nodeContext.nodeId } }
          : {
              mode: actualMode, teachingStyle, workspace: props.workspace, step: props.step,
              ...(props.project === "mini-agent" ? {} : { project: props.project }),
              ...(props.packVersion ? { packVersion: props.packVersion } : {}),
            };
      const created: TutorReply = await api("/sessions/compact", body);
      await attach(created, true);
    } catch (e) {
      fail(errorMessage(e));
      setBusy(false);
    } finally {
      tutorMemory.setCompacting(false);
    }
  }

  async function resetCurrentSession() {
    if (busy || resetting || !canReset) return;
    setResetting(true);
    fail("");
    try {
      const body = props.showingGraph
        ? { kind: "graph", packId: graphPackId }
        : props.nodeContext
          ? { kind: "node", packId: props.nodeContext.packId, nodeId: props.nodeContext.nodeId }
          : {
              kind: "course",
              workspace: props.workspace,
              ...(props.project === "mini-agent" ? {} : { project: props.project }),
            };
      const result: SessionResetResponse = await api("/sessions/reset", body);
      setTarget(undefined);
      setPrediction(undefined);
      scopeEpochs.current[result.scope] = result.sessionEpoch;
      setThreads((previous) => ({ ...previous, [result.scope]: [] }));
      setDrafts((previous) => ({ ...previous, [result.scope]: "" }));
      setSelfCheckByScope((previous) => ({ ...previous, [result.scope]: { phase: "idle" } }));
      setSelfCheckDrafts((previous) => ({ ...previous, [result.scope]: "" }));
      setConfirmingNewQuestion(false);
      clearExitedSelfCheckForScope(result.scope);
      setSelectedRefsByScope((previous) => {
        if (!(result.scope in previous)) return previous;
        const next = { ...previous };
        delete next[result.scope];
        return next;
      });
      setRefPicker(null);
      setCompactionByScope((previous) => {
        if (!(result.scope in previous)) return previous;
        const next = { ...previous };
        delete next[result.scope];
        return next;
      });
      resilience.resetAll();
      if (reply && scopeForRun(reply) === result.scope) {
        show(undefined);
        sessionStorage.removeItem("devlearn.last");
      }
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      setResetting(false);
    }
  }

  function pickReference(item: TutorReferenceOption) {
    if (activeRefs.length >= MAX_REFERENCES) {
      setRefPicker(null);
      return;
    }
    const itemKey = referenceOptionKey(item);
    setSelectedRefsByScope((previous) => {
      const list = activeRefs;
      if (list.some((existing) => referenceOptionKey(existing) === itemKey) || list.length >= MAX_REFERENCES) {
        return previous;
      }
      return { ...previous, [canonicalScope]: [...list, item] };
    });
    if (refPicker?.mode === "mention") {
      const before = prompt.slice(0, refPicker.start);
      const after = prompt.slice(refPicker.end);
      const nextText = (before.endsWith(" ") && after.startsWith(" "))
        ? before + after.slice(1)
        : before + after;
      setDrafts((previous) => ({ ...previous, [canonicalScope]: nextText }));
      const nextCaret = before.length;
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCaret, nextCaret);
        }
      });
    } else {
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
    setRefPicker(null);
    setRefActiveIndex(0);
  }

  function removeReference(key: string) {
    setSelectedRefsByScope((previous) => {
      const list = previous[canonicalScope] ?? [];
      const next = list.filter((item) => referenceOptionKey(item) !== key);
      if (next.length === list.length) return previous;
      return { ...previous, [canonicalScope]: next };
    });
  }

  function handleReferenceKeyNavigation(event: ReactKeyboardEvent): boolean {
    if (!refPicker) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      setRefPicker(null);
      requestAnimationFrame(() => textareaRef.current?.focus());
      return true;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setRefActiveIndex((idx) => (flatFilteredRefs.length > 0 ? (idx + 1) % flatFilteredRefs.length : 0));
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setRefActiveIndex((idx) => (flatFilteredRefs.length > 0 ? (idx - 1 + flatFilteredRefs.length) % flatFilteredRefs.length : 0));
      return true;
    }
    if ((event.key === "Enter" && !event.ctrlKey && !event.metaKey) || (event.key === "Tab" && refPicker.mode === "mention")) {
      if (flatFilteredRefs.length > 0 && activeRefs.length < MAX_REFERENCES) {
        event.preventDefault();
        pickReference(flatFilteredRefs[safeRefActiveIndex]);
        return true;
      }
    }
    return false;
  }

  async function send(
    relation?: RelationRef,
    overrideQuestion?: string,
    diagnostic?: Diagnosis,
    transfer?: "transfer" | "explain",
    selfTestReview?: string,
  ) {
    const isSelfTestReview = selfTestReview !== undefined;
    const summary = isSelfTestReview
      ? undefined
      : diagnostic && includeTest ? formatTestSummary(diagnostic.result, diagnostic.item) : testSummary;
    const step = !isSelfTestReview && diagnostic && practice && summary ? steps[diagnostic.level] : undefined;
    const fromInput = !relation && !transfer && !diagnostic && !isSelfTestReview && overrideQuestion === undefined;
    const transferAnswer = fromInput && awaitingTransferAnswer;
    const coachAction: CoachAction | undefined = isSelfTestReview
      ? "self_test_review"
      : (transfer ?? (transferAnswer ? "transfer_answer" : step?.[0]));
    if (transfer && (!practice || !validCheck?.passed || (transfer === "explain" && prediction !== validCheck))) return;
    const submittedDraft = prompt;
    const submittedScope = canonicalScope;
    const rawSelfTest = isSelfTestReview ? selfTestReview.trim() : "";
    if (isSelfTestReview && rawSelfTest.length > MAX_SELF_TEST_ANSWER_CHARS) {
      fail("当前作答已超过 3,000 字上限，请精简后再请导师点评（已保留你的完整输入）。");
      return;
    }
    const rawQuestion = (overrideQuestion ?? prompt).trim();
    if (!relation && !transfer && !diagnostic && !isSelfTestReview && rawQuestion.length > MAX_QUESTION_CHARS) {
      fail("提问内容不能超过 1,500 字，请精简后再发送。");
      return;
    }
    const outgoing = isSelfTestReview ? rawSelfTest
      : transfer === "transfer" ? "换个情境试试，先只出题。"
      : transfer === "explain" ? "查看这道情境题的解释。"
      : step && diagnostic?.level ? step[1] : diagnostic
      ? summary ? `请帮我排查用例「${Array.from(diagnostic.item.name).slice(0, 150).join("")}」，先核对结果差异。`
        : "本轮没有附带测试结果。请告诉我排查还需要哪些信息。"
      : rawQuestion;
    if (!relation && selectionTooLong) return;
    const outgoingSelection = props.selection;
    if (busy || (!isNode && !props.showingGraph && !props.packVersion) || (!relation && !outgoing)) return;
    if (!isNode && !props.showingGraph && !relation && props.disk && (!props.disk.revision || (props.disk.dirty && tutorMode === "assist"))) return;
    if (coachAction && !fromInput && !isSelfTestReview && actualMode === "real") {
      const attached = textareaRef.current?.closest("form")?.querySelector("summary")?.title;
      if (!attached || !window.confirm(`将向 ${configuredProviderLabel} 发送「${outgoing}」\n本轮附带 · ${attached}\n是否发送？`)) return;
    }
    if (diagnostic) {
      if (props.disk ? props.disk.dirty || props.disk.revision !== diagnostic.result.revision
        : diagnostic.result !== props.check) return;
      setTarget(diagnostic);
    }
    setBusy(true);
    setRefPicker(null);
    fail("");
    setCompactionByScope((previous) => {
      if (!(canonicalScope in previous)) return previous;
      const next = { ...previous };
      delete next[canonicalScope];
      return next;
    });
    try {
      const attachAutoCode = Boolean(
        !relation && !isNode && !props.showingGraph && !outgoingSelection.trim() && autoCodeActive && props.autoCodeContext?.trim(),
      );
      const outgoingRefs = !relation && activeRefs.length > 0
        ? activeRefs.map((item) => ({
            kind: item.kind,
            id: item.id,
            ...(item.kind === "node" && item.packId ? { packId: item.packId } : {}),
          }))
        : undefined;
      const includeFullDigest = Boolean(
        !relation && !props.showingGraph && props.projectDigest && props.includeFullProjectDigest,
      );
      const outgoingPracticeState: components["schemas"]["PracticeState"] | undefined = (() => {
        if (isSelfTestReview || relation || isNode || props.showingGraph || props.disk || !validCheck || !includeTest) return undefined;
        const attempts = Math.min(999, Math.max(0, props.practiceState?.attempts ?? 0));
        const helpCount = Math.min(999, Math.max(0, props.practiceState?.helpCount ?? 0));
        const rawStreak = Math.min(999, Math.max(0, props.practiceState?.streak ?? 0));
        const hintLevel = Math.min(
          4,
          Math.max(0, diagnostic ? diagnostic.level : (target?.result === validCheck ? target.level : 0)),
        );
        const rawLabel = props.practiceState?.failedLabel?.trim();
        const selectedCase = diagnostic?.item ?? focused;
        const streakMatchesSelected = rawStreak > 0 && (!selectedCase || Boolean(rawLabel && selectedCase.name === rawLabel));
        const streak = streakMatchesSelected ? rawStreak : 0;
        const failedLabel = streakMatchesSelected && rawLabel ? rawLabel.slice(0, 120) : undefined;
        if (!attempts && !helpCount && !streak && !hintLevel) return undefined;
        return {
          attempts,
          helpCount,
          streak,
          hintLevel,
          ...(failedLabel ? { failedLabel } : {}),
        };
      })();
      const payload = relation
        ? {
          key: crypto.randomUUID(),
          mode: actualMode,
          relation,
        }
        : props.showingGraph
          ? {
            key: crypto.randomUUID(), mode: actualMode, question: outgoing, teachingStyle,
            usePersonalKnowledge: tutorMemory.usePersonalKnowledge,
            ...(outgoingRefs ? { references: outgoingRefs } : {}),
            graph: { packId: graphPackId, ...(props.graphContext?.nodeId ? { nodeId: props.graphContext.nodeId } : {}) },
          }
          : props.nodeContext
            ? {
              key: crypto.randomUUID(), mode: actualMode, question: outgoing, teachingStyle,
              usePersonalKnowledge: tutorMemory.usePersonalKnowledge,
              ...(outgoingSelection.trim() ? { selection: outgoingSelection } : {}),
              ...(outgoingRefs ? { references: outgoingRefs } : {}),
              projectDigestVersion: props.projectDigest?.fetchedAt ?? null,
              ...(includeFullDigest ? { includeFullProjectDigest: true } : {}),
              node: { packId: props.nodeContext.packId, nodeId: props.nodeContext.nodeId },
            }
            : {
              workspace: props.workspace, step: props.step,
              ...(props.project === "mini-agent" ? {} : { project: props.project }),
              packVersion: props.packVersion, key: crypto.randomUUID(),
              selection: outgoingSelection, version: props.version, mode: actualMode, exercise: false,
              includeLessonContext: attachLesson, usePersonalKnowledge: tutorMemory.usePersonalKnowledge,
              ...(outgoingRefs ? { references: outgoingRefs } : {}),
              projectDigestVersion: props.projectDigest?.fetchedAt ?? null,
              ...(includeFullDigest ? { includeFullProjectDigest: true } : {}),
              question: outgoing,
              ...(props.disk
                ? { disk: { revision: props.disk.revision, dirty: props.disk.dirty, tutorMode }, ...(tutorMode === "guided" ? { teachingStyle } : {}) }
                : { teachingStyle }),
              ...(attachAutoCode ? { codeContext: props.autoCodeContext!.slice(0, 2048), ...(props.autoCodePath ? { codeContextPath: props.autoCodePath } : {}) } : {}),
              ...(summary ? { testSummary: summary } : {}),
              ...(outgoingPracticeState ? { practiceState: outgoingPracticeState } : {}),
              ...(coachAction ? { coachAction } : {}),
            };
      const created: TutorReply = await api("/runs", payload);
      if (isSelfTestReview) selfTestRunIds.current.add(created.runId);
      if (fromInput) {
        setDrafts((previous) => ({ ...previous, [canonicalScope]: "" }));
      }
      if (outgoingRefs) {
        setSelectedRefsByScope((previous) => ({ ...previous, [canonicalScope]: [] }));
      }
      await attach(
        created,
        true,
        relation ? undefined : outgoing,
        transfer ? () => setPrediction(transfer === "transfer" ? validCheck : undefined)
        : diagnostic && step ? () => {
          props.onPracticeHelp(diagnostic.result);
          if (teachingStyle === "guided") setTarget(prev => prev === diagnostic ? { ...prev, level: prev.level + 1 } : prev);
        } : undefined,
        fromInput
          ? () => setDrafts((previous) =>
              !(previous[submittedScope] ?? "").trim()
                ? { ...previous, [submittedScope]: submittedDraft }
                : previous,
            )
          : undefined,
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.message.startsWith("项目缓存已变更")) {
        const base = props.nodeContext
          ? `/knowledge/nodes/${props.nodeContext.packId}/${props.nodeContext.nodeId}`
          : `/projects/${props.project}`;
        try {
          const latest: ProjectDigest | null = await api(base + "/digest");
          props.onDigestRefresh(latest);
          const state = latest ? "已更新为 " + formatDisplaySourceRef(latest.sourceType, latest.sourceRef) + " 的索引" : "已移除项目附带";
          fail("项目缓存已变更，" + state + "。问题未发送，请核对附带内容后重发。");
        } catch {
          fail("项目缓存已变更，更新失败。请先复制问题再刷新，核对附带内容后重发。");
        }
      } else fail(errorMessage(e));
      setBusy(false);
    }
  }

  function startNodeSelfCheck() {
    if (!props.nodeContext) return;
    setRefPicker(null);
    setConfirmingNewQuestion(false);
    setSelfCheckNotice(undefined);
    fail("");
    const existing = selfCheckByScope[canonicalScope];
    const stayAnswering = existing?.phase === "answering" || existing?.phase === "feedback";
    if (!stayAnswering) {
      setSelfCheckByScope((previous) => {
        const current = previous[canonicalScope];
        if (current?.phase === "answering" || current?.phase === "feedback") return previous;
        return { ...previous, [canonicalScope]: { phase: "prep" } };
      });
    }
    requestAnimationFrame(() => {
      if (stayAnswering) textareaRef.current?.focus();
      else selfCheckActionBtnRef.current?.focus();
    });
  }

  function exitNodeSelfCheck() {
    if (!isNode) return;
    const current = selfCheckByScope[canonicalScope];
    if (current && "questionRunId" in current) {
      markSelfCheckQuestionExited(
        canonicalScope,
        scopeEpochs.current[canonicalScope] ?? 0,
        current.questionRunId,
      );
    }
    setSelfCheckByScope((previous) => ({ ...previous, [canonicalScope]: { phase: "idle" } }));
    setConfirmingNewQuestion(false);
    setSelfCheckNotice(undefined);
    setRefPicker(null);
    fail("");
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function requestNewSelfCheckQuestion() {
    if (busy || !nodeSelfCheckReady) return;
    if (selfCheckDraft.trim()) {
      setConfirmingNewQuestion(true);
      return;
    }
    setConfirmingNewQuestion(false);
    void sendSelfCheck("node_check_ask");
  }

  async function sendSelfCheck(action: "node_check_ask" | "node_check_answer" | "node_check_explain") {
    if (busy || selfCheckInFlightRef.current || !props.nodeContext) return;
    if (action === "node_check_ask" && !nodeSelfCheckReady) return;
    const submittedScope = canonicalScope;
    const submittedEpoch = scopeEpochs.current[submittedScope] ?? 0;
    const submittedNode = props.nodeContext;
    const currentState = selfCheckState;
    let questionRunId: string | undefined;
    let outgoingAnswer: string | undefined;
    const rawDraft = selfCheckDraft;
    if (action === "node_check_answer" || action === "node_check_explain") {
      if (currentState.phase !== "answering" && currentState.phase !== "feedback") return;
      questionRunId = currentState.questionRunId;
      if (action === "node_check_answer") {
        outgoingAnswer = rawDraft.trim();
        if (!outgoingAnswer) return;
        if (outgoingAnswer.length > MAX_QUESTION_CHARS) { fail("自检作答不能超过 1,500 字，请精简后再提交。", submittedScope); return; }
      }
    }
    selfCheckInFlightRef.current = true;
    setConfirmingNewQuestion(false);
    setSelfCheckNotice(undefined);
    setBusy(true);
    setRefPicker(null);
    fail("", submittedScope);
    try {
      const payload = {
        key: crypto.randomUUID(),
        mode: actualMode,
        coachAction: action,
        node: { packId: submittedNode.packId, nodeId: submittedNode.nodeId },
        ...(outgoingAnswer ? { question: outgoingAnswer } : {}),
        ...(questionRunId ? { selfCheckQuestionRunId: questionRunId } : {}),
      };
      const created: TutorReply = await api("/runs", payload);
      if (action === "node_check_answer") {
        setSelfCheckDrafts((previous) =>
          (previous[submittedScope] ?? "") === rawDraft
            ? { ...previous, [submittedScope]: "" }
            : previous,
        );
      }
      await attach(
        created,
        true,
        outgoingAnswer,
        (finalRun) => {
          if ((scopeEpochs.current[submittedScope] ?? 0) !== submittedEpoch) return;
          const meta = finalRun.selfCheck;
          if (!meta) return;
          const replyProviderKey = selfCheckReplyProviderKey(finalRun);
          const currentDigest = canonicalScopeRef.current === submittedScope ? nodeDigestRef.current : undefined;
          const materialDrifted = Boolean(
            currentDigest && meta.materialDigest && currentDigest !== meta.materialDigest,
          );
          const modeDrifted = Boolean(
            currentProviderKeyRef.current && currentProviderKeyRef.current !== replyProviderKey,
          );
          if (action === "node_check_ask" && meta.action === "ask") {
            if (meta.status === "insufficient" || !finalRun.text.trim()) {
              setSelfCheckByScope((previous) => ({
                ...previous,
                [submittedScope]: materialDrifted
                  ? { phase: "prep" }
                  : {
                      phase: "insufficient",
                      questionRunId: meta.questionRunId,
                      materialDigest: meta.materialDigest,
                    },
              }));
              return;
            }
            if (materialDrifted || modeDrifted) {
              setSelfCheckByScope((previous) => ({
                ...previous,
                [submittedScope]: {
                  phase: "expired",
                  reason: materialDrifted ? "material" : "mode",
                  questionRunId: meta.questionRunId,
                  materialDigest: meta.materialDigest,
                },
              }));
              return;
            }
            setSelfCheckByScope((previous) => ({
              ...previous,
              [submittedScope]: {
                phase: "answering",
                questionRunId: meta.questionRunId,
                materialDigest: meta.materialDigest,
                mode: finalRun.mode,
                providerKey: replyProviderKey,
              },
            }));
            setSelfCheckDrafts((previous) => ({ ...previous, [submittedScope]: "" }));
            if (canonicalScopeRef.current === submittedScope) {
              requestAnimationFrame(() => textareaRef.current?.focus());
            }
          } else if (action === "node_check_answer" && meta.action === "answer") {
            if (materialDrifted || modeDrifted) {
              setSelfCheckByScope((previous) => ({
                ...previous,
                [submittedScope]: {
                  phase: "expired",
                  reason: materialDrifted ? "material" : "mode",
                  questionRunId: meta.questionRunId,
                  materialDigest: meta.materialDigest,
                },
              }));
              return;
            }
            setSelfCheckByScope((previous) => ({
              ...previous,
              [submittedScope]: {
                phase: "feedback",
                questionRunId: meta.questionRunId,
                materialDigest: meta.materialDigest,
                mode: finalRun.mode,
                providerKey: replyProviderKey,
              },
            }));
            if (canonicalScopeRef.current === submittedScope) {
              requestAnimationFrame(() => textareaRef.current?.focus());
            }
          } else if (action === "node_check_explain" && meta.action === "explain") {
            setSelfCheckByScope((previous) => ({
              ...previous,
              [submittedScope]: {
                phase: "explained",
                questionRunId: meta.questionRunId,
                materialDigest: meta.materialDigest,
              },
            }));
          }
        },
        action === "node_check_answer"
          ? () => setSelfCheckDrafts((previous) =>
              !(previous[submittedScope] ?? "").trim()
                ? { ...previous, [submittedScope]: rawDraft }
                : previous,
            )
          : undefined,
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && "questionRunId" in currentState) {
        if (e.message.includes("已过期")) {
          setSelfCheckByScope((previous) => ({
            ...previous,
            [submittedScope]: {
              phase: "expired",
              reason: "material",
              questionRunId: currentState.questionRunId,
              materialDigest: currentState.materialDigest,
            },
          }));
        } else if (e.message.includes("已变更") || e.message.includes("不跨模式")) {
          setSelfCheckByScope((previous) => ({
            ...previous,
            [submittedScope]: {
              phase: "expired",
              reason: "mode",
              questionRunId: currentState.questionRunId,
              materialDigest: currentState.materialDigest,
            },
          }));
        }
      }
      fail(errorMessage(e), submittedScope);
      setBusy(false);
    } finally {
      selfCheckInFlightRef.current = false;
    }
  }

  function attachProjectFile(filePath: string): ProjectFileAttachResult {
    if (selfCheckActive) {
      return "self_check";
    }
    const matchedFile = props.projectDigest?.files.find((item) => item.path === filePath);
    if (props.showingGraph || diskAssist || !props.projectDigest || !matchedFile || !validProjectFilePaths.has(filePath)) {
      return "unavailable";
    }
    const option: TutorReferenceOption =
      referenceOptions.find((item) => item.kind === "project_file" && item.id === filePath)
      ?? {
        kind: "project_file",
        id: filePath,
        label: filePath,
        sublabel: matchedFile.reason,
        digestVersion: props.projectDigest.fetchedAt,
      };
    const key = referenceOptionKey(option);
    if (activeRefKeys.has(key)) {
      setRefPicker(null);
      textareaRef.current?.focus();
      requestAnimationFrame(() => textareaRef.current?.focus());
      return "exists";
    }
    if (activeRefs.length >= MAX_REFERENCES) {
      setRefPicker(null);
      textareaRef.current?.focus();
      requestAnimationFrame(() => textareaRef.current?.focus());
      return "full";
    }
    if (refPicker?.mode === "mention") {
      setSelectedRefsByScope((previous) => {
        const list = activeRefs;
        if (list.some((existing) => referenceOptionKey(existing) === key) || list.length >= MAX_REFERENCES) {
          return previous;
        }
        return { ...previous, [canonicalScope]: [...list, option] };
      });
      setRefPicker(null);
      setRefActiveIndex(0);
      textareaRef.current?.focus();
      requestAnimationFrame(() => textareaRef.current?.focus());
    } else {
      pickReference(option);
      textareaRef.current?.focus();
    }
    return "added";
  }

  useImperativeHandle(props.ref, () => ({
    explain: (relation) => { void send(relation); },
    transfer: () => { void send(undefined, undefined, undefined, "transfer"); },
    ask: (result, item) => { void send(undefined, undefined, { result, item, level: 0 }); },
    reviewSelfTest: (attempt) => {
      const cleaned = attempt.trim();
      if (cleaned) void send(undefined, undefined, undefined, undefined, cleaned);
    },
    startNodeSelfCheck,
    isSelfCheckActive: () => selfCheckActive,
    notifySelfCheckNotice: (message: string) => {
      if (!selfCheckActive) return;
      setSelfCheckNotice({ scope: canonicalScope, message });
    },
    focusInput: () => { textareaRef.current?.focus(); },
    attachProjectFile,
  }));

  const turns = threads[canonicalScope] ?? [];
  const latestContextUsage = (() => {
    for (let idx = turns.length - 1; idx >= 0; idx -= 1) {
      const candidate = turns[idx].reply.contextUsage;
      if (candidate) return candidate;
    }
    return undefined;
  })();
  const latestCompactionSummary = turns.reduceRight<string | undefined>(
    (found, turn) => found ?? (turn.reply.compactionSummary?.trim() ? turn.reply.compactionSummary : undefined),
    undefined,
  );
  const compactionBannerState: "compacting" | "compacted" | null =
    compactionByScope[canonicalScope]
    ?? (turns.length > 0 && turns[turns.length - 1].reply.compacted ? "compacted" : null);
  const liveModelActive = actualMode === "real" && realAllowed;
  const showModelMode = realAllowed && !diskAssist;
  const providerSummary = configuredModel
    ? `${configuredProviderLabel} · ${configuredModel}`
    : configuredProviderLabel;
  const statusPillLabel = liveModelActive
    ? "真实 · " + shortModelName(configuredModel, configuredProviderLabel)
    : "离线演示";
  const statusPillTitle = liveModelActive
    ? `当前使用 ${providerSummary} · 点击打开导师设置`
    : realBlocked
      ? `未配置 ${configuredProviderLabel} 密钥 · 点击打开导师设置`
      : "离线演示使用本地模板 · 点击打开导师设置";

  function cancelRun(runId: string) {
    setCancellingRunId(runId);
    void api("/runs/" + runId + "/cancel", {}).catch((error) => {
      setCancellingRunId(undefined);
      fail(errorMessage(error));
    });
  }
  function retryFailedTurn(turn: TutorTurn) {
    if (busy || !canSend) return;
    const rel = turn.reply.context.relation;
    if (rel) { void send({ id: rel.id, graphVersion: rel.graphVersion, ...(rel.graphId ? { graphId: rel.graphId } : {}) }); return; }
    const q = (turn.question || turn.reply.question || "").trim();
    if (q) { if (turn.isSelfTestReview) void send(undefined, undefined, undefined, undefined, q); else void send(undefined, q); }
    else if (turn.reply.compacted === false) void compactCurrentSession();
  }
  function switchOfflineMode() { setMode("simulated"); writeStoredTutorMode("simulated"); }
  const activeCancelRunId = reply && !terminal(reply.status) ? reply.runId : undefined;
  const canFollowup = Boolean(busy && !selfCheckActive && !tutorMemory.compacting && !diskAssist && canSend && !selectionTooLong && prompt.trim());
  function submitFollowup(modeKind: "queue" | "interrupt") {
    const text = prompt.trim();
    if (!text || selectionTooLong) return;
    if (text.length > MAX_QUESTION_CHARS) { fail("提问内容不能超过 1,500 字，请精简后再发送。"); return; }
    const ok = modeKind === "interrupt"
      ? Boolean(activeCancelRunId) && resilience.interruptAndAsk(text, () => cancelRun(activeCancelRunId!))
      : resilience.queueNext(text);
    if (ok) { setDrafts((previous) => ({ ...previous, [canonicalScope]: "" })); setRefPicker(null); }
  }
  return (
    <aside className="tutor">
      <header className="tutor-header">
        <div className="tutor-header-main">
          <span className="tutor-brand-badge" aria-hidden="true">
            <TutorBadgeIcon size={14} />
          </span>
          <div className="tutor-header-copy">
            <h2>AI 学习导师</h2>
            <small>
              {props.showingGraph
                ? (props.graphContext ? "图谱问答 · " + props.graphContext.nodeTitle : "图谱问答 · 自由提问")
                : props.nodeContext
                  ? "已关联 · 知识点：" + props.nodeContext.title
                  : props.title
                    ? "已关联 · " + props.title
                    : "正在等待课程"}
            </small>
          </div>
        </div>
        <div className="tutor-header-actions">
          {showModelMode && (
            <select className="tutor-mode-select tutor-call-mode" data-live={liveModelActive} aria-label="调用方式"
              title={liveModelActive ? providerSummary : "离线演示使用本地模板"} disabled={busy} value={actualMode}
              onChange={(event) => { const next = event.target.value === "real" ? "real" : "simulated"; setMode(next); writeStoredTutorMode(next); }}>
              <option value="simulated">离线演示</option>
              <option value="real">真实模型</option>
            </select>
          )}
          {props.onOpenSettings ? (
            <button type="button" className="tutor-status-pill" data-live={liveModelActive ? "true" : "false"}
              title={statusPillTitle} aria-label={`导师状态：${statusPillLabel}，打开导师设置`} onClick={props.onOpenSettings}>
              <span className="tutor-status-dot" aria-hidden="true" />
              <span>{showModelMode ? "设置" : statusPillLabel}</span>
            </button>
          ) : (
            <span className="tutor-status-pill" data-live={liveModelActive ? "true" : "false"} title={statusPillTitle}>
              <span className="tutor-status-dot" aria-hidden="true" />
              <span>{statusPillLabel}</span>
            </span>
          )}
          {latestContextUsage && latestContextUsage.percent !== null && (
            <span className="tutor-context-pill" data-warn={latestContextUsage.percent >= 70 ? "true" : undefined}
              title={`已用 ${(latestContextUsage.tokens ?? 0).toLocaleString()} / ${latestContextUsage.contextWindow.toLocaleString()} tokens · 超过 75% 后将在回答结束后自动压缩`}
              aria-label={`上下文占用 ${Math.round(latestContextUsage.percent)}%`}>
              {Math.round(latestContextUsage.percent)}%
            </span>
          )}
          {!selfCheckActive && (
            <button type="button" className="tutor-compact-btn"
              disabled={busy || resetting || tutorMemory.compacting || turns.length === 0}
              title="压缩并整理当前会话上下文为工作记忆卡" onClick={() => void compactCurrentSession()}>
              {tutorMemory.compacting ? "整理中…" : "整理一下"}
            </button>
          )}
          <button type="button" className="tutor-reset-btn" disabled={busy || resetting || !canReset}
            title="开启当前场景的新对话（不影响其他课程或知识点）" onClick={() => void resetCurrentSession()}>
            <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor"><path d="M8 3H2v11h11V8M6 8l7-7 2 2-7 7-3 1z"/></svg>
            {resetting ? "重置中…" : "新对话"}
          </button>
          {props.onCloseGraphTutor && (
            <button type="button" className="tutor-header-close" onClick={props.onCloseGraphTutor}>收起导师</button>
          )}
        </div>
      </header>
      <TutorThread
        threadKey={canonicalScope} turns={turns} cancellingRunId={cancellingRunId}
        compactionState={compactionBannerState} compactionSummary={latestCompactionSummary}
        captureToast={tutorMemory.captureToast}
        onCaptureMemory={(params) => tutorMemory.openCapture(buildMemoryCaptureDraft({
          source: params.source, text: params.text, question: params.question,
          titleHint: props.nodeContext?.title ?? props.graphContext?.nodeTitle ?? props.title,
          target: props.saveNoteTargets?.[0],
          courseId: !props.nodeContext && !props.showingGraph ? props.project : undefined,
          stepId: !props.nodeContext && !props.showingGraph ? props.step : undefined,
        }))}
        showingGraph={props.showingGraph} graphContext={props.graphContext} nodeContext={props.nodeContext}
        offlineOnly={isNode || props.offlineOnly}
        projectDigest={props.projectDigest}
        courseQuestion={props.nodeContext ? undefined : props.courseQuestion}
        chapterObjective={props.nodeContext ? undefined : props.chapterObjective}
        title={props.nodeContext ? undefined : props.title}
        currentStep={props.nodeContext || props.showingGraph ? undefined : props.step}
        lessons={props.nodeContext || props.showingGraph ? undefined : props.lessons}
        busy={busy}
        canSend={canSend}
        selfCheckActive={selfCheckActive}
        teachingStyle={teachingStyle}
        labels={labels}
        failures={TUTOR_FAILURE_MESSAGES}
        retryState={resilience.retryState}
        liveModelActive={liveModelActive}
        onRetryTurn={retryFailedTurn}
        onOpenSettings={props.onOpenSettings}
        onSwitchOffline={!diskAssist ? switchOfflineMode : undefined}
        coaching={awaitingTransferAnswer
          ? <button type="button" className="tutor-followup-chip"
              onClick={() => void send(undefined, undefined, undefined, "explain")}>查看解释</button>
          : activeStep && (steps[activeStep.level]
          ? <button type="button" className="tutor-followup-chip"
              onClick={() => void send(undefined, undefined, activeStep)}>{steps[activeStep.level][1]}</button>
          : <small>可以返回编辑区重测，或继续提问。</small>)}
        onQuickAsk={(question) => void send(undefined, question)}
        onExplainRelation={(relation) => void send(relation)}
        onApprove={(runId, callId, allow) => {
          void api("/runs/" + runId + "/approval", { callId, allow }).catch((e) => fail(errorMessage(e)));
        }}
        onProposal={props.onProposal}
        saveNoteTargets={props.saveNoteTargets}
        onSaveToNote={props.onSaveToNote}
        onOpenNoteTarget={props.onOpenNoteTarget}
      />
      <form
        className="tutor-composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (selfCheckActive) { if (selfCheckAnswerPhase) void sendSelfCheck("node_check_answer"); return; }
          if (busy) { if (!tutorMemory.compacting && !diskAssist) submitFollowup("queue"); return; }
          void send();
        }}
      >
        {selfCheckActive && props.nodeContext ? (
          <div className="tutor-selfcheck-area" data-phase={selfCheckState.phase}>
            {activeSelfCheckNotice && (
              <div className="tutor-selfcheck-notice" role="status">
                <span>{activeSelfCheckNotice}</span>
                <button
                  type="button"
                  className="tutor-selfcheck-notice-close"
                  aria-label="关闭自检提示"
                  onClick={() => setSelfCheckNotice(undefined)}
                >
                  ×
                </button>
              </div>
            )}
            {selfCheckState.phase === "prep" && (
              <section className="tutor-selfcheck-card" aria-label="知识点自检准备">
                <div className="tutor-selfcheck-card-head">
                  <span className="tutor-selfcheck-badge">知识点自检</span>
                  <strong className="tutor-selfcheck-title">{props.nodeContext.title}</strong>
                </div>
                <p className="tutor-selfcheck-scope">
                  仅基于当前已保存教材，不含私人笔记与项目源码。
                </p>
                <div className="tutor-selfcheck-model">
                  <span>
                    当前模型：{liveModelActive ? providerSummary : "离线演示（固定模板，不含个性化点评）"}
                  </span>
                  {!liveModelActive && props.onOpenSettings && (
                    <button
                      type="button"
                      className="tutor-selfcheck-inline-link"
                      disabled={busy}
                      onClick={props.onOpenSettings}
                    >
                      配置模型
                    </button>
                  )}
                </div>
                {!nodeSelfCheckReady && (
                  <p className="tutor-selfcheck-warn" role="status">
                    当前知识点缺少有效已保存教材，请先补充教材后再出题。
                  </p>
                )}
                <div className="tutor-selfcheck-actions">
                  {!nodeSelfCheckReady && props.onEditNodeMaterial && (
                    <button
                      ref={selfCheckActionBtnRef}
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={props.onEditNodeMaterial}
                    >
                      补充教材
                    </button>
                  )}
                  <button
                    ref={nodeSelfCheckReady ? selfCheckActionBtnRef : undefined}
                    type="button"
                    className={nodeSelfCheckReady ? "primary" : undefined}
                    disabled={busy || !nodeSelfCheckReady}
                    onClick={() => void sendSelfCheck("node_check_ask")}
                  >
                    出一道题
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={exitNodeSelfCheck}
                  >
                    返回提问
                  </button>
                </div>
              </section>
            )}
            {selfCheckState.phase === "insufficient" && (
              <section className="tutor-selfcheck-card is-expired" aria-label="教材依据不足">
                <div className="tutor-selfcheck-card-head">
                  <span className="tutor-selfcheck-badge is-warn">教材依据不足</span>
                  <strong className="tutor-selfcheck-title">{props.nodeContext.title}</strong>
                </div>
                <p className="tutor-selfcheck-warn" role="status">
                  当前已保存教材缺少支撑该机制题的依据，补充后再试。
                </p>
                <div className="tutor-selfcheck-actions">
                  {props.onEditNodeMaterial && (
                    <button
                      ref={selfCheckActionBtnRef}
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={props.onEditNodeMaterial}>补充教材</button>
                  )}
                  <button ref={!props.onEditNodeMaterial ? selfCheckActionBtnRef : undefined}
                    type="button" disabled={busy} onClick={exitNodeSelfCheck}>返回提问</button>
                </div>
              </section>
            )}
            {selfCheckState.phase === "expired" && (
              <section className="tutor-selfcheck-card is-expired"
                aria-label={selfCheckState.reason === "mode" ? "调用模式已变更" : "自检题已过期"}>
                <div className="tutor-selfcheck-card-head">
                  <span className="tutor-selfcheck-badge is-warn">
                    {selfCheckState.reason === "mode" ? "调用模式已变更" : "自检题已过期"}
                  </span>
                  <strong className="tutor-selfcheck-title">{props.nodeContext.title}</strong>
                </div>
                <p className="tutor-selfcheck-warn" role="status">
                  {selfCheckState.reason === "mode"
                    ? "调用方式或模型服务商已变更，原自检题与作答不跨模式发送给新模型。未提交的草稿已保留。"
                    : `教材已更新，原自检题已过期。${nodeSelfCheckReady ? "可基于最新已保存教材重新出题。" : "当前已保存教材内容不足，请先补充教材。"}`}
                </p>
                {selfCheckDraft.trim() && (
                  <p className="tutor-selfcheck-draft-preview" title={selfCheckDraft}>
                    已保留草稿：{selfCheckDraft.trim().slice(0, 80)}{selfCheckDraft.trim().length > 80 ? "…" : ""}
                  </p>
                )}
                <div className="tutor-selfcheck-actions">
                  {!nodeSelfCheckReady && props.onEditNodeMaterial ? (
                    <button ref={selfCheckActionBtnRef} type="button" className="primary" disabled={busy}
                      onClick={props.onEditNodeMaterial}>补充教材</button>
                  ) : (
                    <button ref={selfCheckActionBtnRef} type="button" className="primary"
                      disabled={busy || !nodeSelfCheckReady} onClick={requestNewSelfCheckQuestion}>重新出题</button>
                  )}
                  <button type="button" disabled={busy} onClick={exitNodeSelfCheck}>
                    {selfCheckState.reason === "mode" ? "退出自检" : "返回提问"}
                  </button>
                </div>
              </section>
            )}
            {selfCheckState.phase === "explained" && (
              <section className="tutor-selfcheck-card" aria-label="自检讲解完成">
                <div className="tutor-selfcheck-card-head">
                  <span className="tutor-selfcheck-badge">自检已讲解</span>
                  <strong className="tutor-selfcheck-title">{props.nodeContext.title}</strong>
                </div>
                <p className="tutor-selfcheck-scope">查看讲解不会自动标记「已学」，需要时可在页面顶部手动标记。</p>
                <div className="tutor-selfcheck-actions">
                  <button type="button" className="primary" disabled={busy || !nodeSelfCheckReady}
                    onClick={() => void sendSelfCheck("node_check_ask")}>再出一道</button>
                  <button type="button" disabled={busy} onClick={exitNodeSelfCheck}>退出自检</button>
                </div>
              </section>
            )}
            {confirmingNewQuestion && (
              <div className="tutor-selfcheck-confirm" role="alertdialog" aria-label="确认换题">
                <span>当前作答尚未提交，确定换题吗？</span>
                <div className="tutor-selfcheck-confirm-actions">
                  <button type="button" className="primary" disabled={busy}
                    onClick={() => { setConfirmingNewQuestion(false); void sendSelfCheck("node_check_ask"); }}>
                    确认换题
                  </button>
                  <button type="button" disabled={busy}
                    onClick={() => {
                      setConfirmingNewQuestion(false);
                      if (selfCheckAnswerPhase) requestAnimationFrame(() => textareaRef.current?.focus());
                    }}>
                    {selfCheckAnswerPhase ? "继续编辑" : "暂不换题"}
                  </button>
                </div>
              </div>
            )}
            {selfCheckAnswerPhase && (
              <>
                <div className="tutor-selfcheck-strip" role="region" aria-label="自检作答控制">
                  <span className="tutor-selfcheck-strip-info">
                    <span className="tutor-selfcheck-badge">知识点自检</span>
                    <small>仅基于已保存教材</small>
                  </span>
                  <div className="tutor-selfcheck-strip-actions">
                    <button type="button" className="tutor-selfcheck-chip" disabled={busy}
                      onClick={() => void sendSelfCheck("node_check_explain")}>看讲解</button>
                    {selfCheckState.phase === "feedback" && (
                      <button type="button" className="tutor-selfcheck-chip" disabled={busy || !nodeSelfCheckReady}
                        onClick={requestNewSelfCheckQuestion}>再出一道</button>
                    )}
                  </div>
                </div>
                <div className="tutor-input-surface">
                  <div className="tutor-composer-box">
                    <textarea ref={textareaRef} aria-label="自检作答" disabled={busy}
                      maxLength={MAX_QUESTION_CHARS} value={selfCheckDraft}
                      placeholder={
                        selfCheckState.phase === "feedback"
                          ? "修正或补充思路再答一次（Ctrl+Enter 提交作答）"
                          : "输入你的判断和理由（Ctrl+Enter 提交作答），或点上方「看讲解」"
                      }
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                          e.preventDefault();
                          void sendSelfCheck("node_check_answer");
                        }
                      }}
                      onChange={(e) => {
                        const text = e.target.value;
                        setSelfCheckDrafts((previous) => ({ ...previous, [canonicalScope]: text }));
                      }}
                    />
                    <div className="tutor-composer-foot">
                      <div className="tutor-composer-controls">
                        <button
                          type="button"
                          className="tutor-selfcheck-exit"
                          disabled={busy}
                          onClick={exitNodeSelfCheck}
                        >
                          退出自检
                        </button>
                      </div>
                      <button
                        type="submit"
                        className="tutor-send"
                        disabled={busy || !selfCheckDraft.trim()}
                      >
                        提交作答
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : (
        <>
        {selectionTooLong && !trimmedSelection && (
          <p role="alert">选区超过 {MAX_SELECTION_CHARS} 字。请缩小选区，或清除选区后发送。</p>
        )}
        <div className="tutor-input-surface">
        <TutorContextBar
          showingGraph={props.showingGraph} graphContext={props.graphContext} file={props.file}
          plainReading={props.plainReading} chapterNumber={props.chapterNumber} title={props.title}
          selection={props.showingGraph ? "" : props.selection} autoCodePath={props.autoCodePath}
          autoCodeActive={autoCodeActive} onDismissAutoCode={dismissAutoCode}
          hasLessonContent={!isNode && !props.showingGraph && Boolean(props.hasLessonContent)}
          includeLessonContext={attachLesson} onToggleLessonContext={setIncludeLessonContext}
          usePersonalKnowledge={tutorMemory.usePersonalKnowledge} testSummary={testSummary}
          onUseProjectIndex={props.onUseProjectIndex} onDismissTest={() => setIncludeTest(false)}
          testPassed={isNode || props.showingGraph ? undefined : validCheck?.passed}
          nodeContext={props.nodeContext} projectDigest={props.showingGraph ? null : props.projectDigest}
          includeFullProjectDigest={props.includeFullProjectDigest} references={activeRefs}
          onRemoveReference={removeReference} boundLocal={boundLocal} actualMode={actualMode}
          providerLabel={configuredProviderLabel}
        >
          <TutorMemoryContextToggle
            checked={tutorMemory.usePersonalKnowledge}
            disabled={busy}
            onChange={tutorMemory.setUsePersonalKnowledge}
          />
          {!boundLocal && (
            <div className="tutor-style-toggle" role="group" aria-label="教学风格">
              <button type="button" className="tutor-style-btn" aria-pressed={teachingStyle === "guided"}
                onClick={() => setTeachingStyle("guided")}>分级引导</button>
              <button type="button" className="tutor-style-btn" aria-pressed={teachingStyle === "direct"}
                onClick={() => setTeachingStyle("direct")}>直接讲解</button>
            </div>
          )}
        </TutorContextBar>
        <div className="tutor-composer-wrap" ref={composerBoxRef}>
          {refPicker && (
            <div className="tutor-ref-popover" role="listbox" aria-label="选择引用资料">
              {refPicker.mode === "button" ? (
                <div className="tutor-ref-head">
                  <input
                    ref={refSearchInputRef}
                    type="search"
                    className="tutor-ref-search"
                    aria-label="筛选引用资料"
                    placeholder="搜索章节、知识点或项目文件…"
                    value={refPicker.query}
                    onChange={(event) => {
                      setRefPicker({ mode: "button", query: event.target.value });
                      setRefActiveIndex(0);
                    }}
                    onKeyDown={(event) => {
                      handleReferenceKeyNavigation(event);
                    }}
                  />
                </div>
              ) : (
                <div className="tutor-ref-head is-mention">
                  <span>引用资料{refPicker.query ? `：@${refPicker.query}` : ""}</span>
                  <small>↑↓ 选择 · Enter 确认</small>
                </div>
              )}
              {activeRefs.length >= MAX_REFERENCES ? (
                <p className="tutor-ref-empty">本轮已达到最多 {MAX_REFERENCES} 项引用上限，请先移除已有标签。</p>
              ) : filteredRefGroups.length === 0 ? (
                <p className="tutor-ref-empty">无匹配的章节、知识点或已读项目文件。</p>
              ) : (
                <div className="tutor-ref-list">
                  {filteredRefGroups.map((group) => (
                    <div key={group.kind} className="tutor-ref-group">
                      <small className="tutor-ref-group-label">{group.label}</small>
                      {group.items.map((item) => {
                        const flatIdx = flatFilteredRefs.indexOf(item);
                        const isActive = flatIdx === safeRefActiveIndex;
                        return (
                          <button key={referenceOptionKey(item)} type="button" role="option" aria-selected={isActive}
                            className={"tutor-ref-option" + (isActive ? " is-active" : "")}
                            onMouseEnter={() => setRefActiveIndex(flatIdx)}
                            onMouseDown={(event) => { event.preventDefault(); pickReference(item); }}>
                            <span className="tutor-ref-option-label">{item.label}</span>
                            {item.sublabel && <small className="tutor-ref-option-sub">{item.sublabel}</small>}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        {resilience.pending && (
          <TutorQueueBar
            pending={resilience.pending} busy={busy}
            onEdit={() => resilience.restoreToInput((text) => {
              setDrafts((previous) => ({ ...previous, [canonicalScope]: text }));
              requestAnimationFrame(() => textareaRef.current?.focus());
            })}
            onClear={resilience.clearPending}
            onSendNow={resilience.sendPausedNow}
          />
        )}
        <div className="tutor-composer-box">
          {trimmedSelection && (
            <div key={`${selectionIsReading ? "reading" : "editor"}:${selectionChars}:${trimmedSelection.slice(0, 48)}`}
              className={"tutor-selection-quote" + (selectionTooLong ? " is-over-limit" : "")}
              role="region" aria-label={selectionIsReading ? "已引用的正文片段" : "已选中的代码片段"}>
              <div className="tutor-selection-quote-head">
                <span className="tutor-selection-quote-label">{selectionLabel}</span>
                {handleClearSelection && (
                  <button type="button" className="tutor-selection-quote-clear"
                    aria-label={clearSelectionLabel} title={clearSelectionLabel} onClick={handleClearSelection}>×</button>
                )}
              </div>
              <p className="tutor-selection-quote-excerpt" title={selectionTitle}>{selectionPreview}</p>
              {selectionTooLong && (
                <p className="tutor-selection-quote-alert" role="alert">
                  选区超过 {MAX_SELECTION_CHARS} 字，请缩小选区或点击右上角 × 清除后再发送。
                </p>
              )}
            </div>
          )}
          <textarea
            ref={textareaRef} aria-label="导师问题" maxLength={MAX_QUESTION_CHARS} value={prompt}
            placeholder={
              props.showingGraph
                ? (props.graphContext
                  ? `围绕「${props.graphContext.nodeTitle}」或当前图谱自由提问（输入 @ 引用，Ctrl+Enter 发送）`
                  : "针对当前知识图谱自由提问（输入 @ 引用，Ctrl+Enter 发送）")
                : awaitingTransferAnswer ? "直接输入你的预测和理由，回车发送；或点上方「查看解释」"
                : trimmedSelection
                  ? (selectionIsReading ? "针对这段引用提问，例如「为什么这里要这样做？」" : "针对这段选中代码提问，或让导师帮你排查逻辑")
                  : props.nodeContext ? `向导师提问关于「${props.nodeContext.title}」的任何问题（输入 @ 引用，Ctrl+Enter 发送）`
                  : "问问本章内容，或用 @ 引用资料"
            }
            onKeyDown={(e) => {
              if (refPicker?.mode === "mention" && handleReferenceKeyNavigation(e)) return;
              if (
                ((e.ctrlKey || e.metaKey) && e.key === "Enter")
                || (!busy && awaitingTransferAnswer && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229)
              ) {
                e.preventDefault();
                if (busy) { if (!tutorMemory.compacting && !diskAssist) submitFollowup("queue"); }
                else void send();
              }
            }}
            onChange={(e) => {
              const text = e.target.value;
              setDrafts((previous) => ({ ...previous, [canonicalScope]: text }));
              if (!diskAssist && referenceOptions.length > 0) {
                const caret = e.target.selectionStart ?? text.length;
                const before = text.slice(0, caret);
                const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
                if (match) {
                  const query = match[1];
                  setRefPicker({ mode: "mention", start: caret - query.length - 1, end: caret, query });
                  setRefActiveIndex(0);
                  return;
                }
              }
              if (refPicker?.mode === "mention") setRefPicker(null);
            }}
          />
          <div className="tutor-composer-foot">
            <div className="tutor-composer-controls">
              {!diskAssist && referenceOptions.length > 0 && (
                <button type="button" className="tutor-ref-trigger"
                  aria-label={"+ 引用" + (activeRefs.length ? " (" + activeRefs.length + "/3)" : "")}
                  aria-haspopup="listbox" aria-expanded={Boolean(refPicker)}
                  disabled={busy || activeRefs.length >= MAX_REFERENCES}
                  title={activeRefs.length >= MAX_REFERENCES ? "单轮最多挂载 3 项引用" : "按 @ 或点击挂载章节、知识点或项目文件"}
                  onClick={() => {
                    if (refPicker) setRefPicker(null);
                    else { setRefPicker({ mode: "button", query: "" }); setRefActiveIndex(0); requestAnimationFrame(() => refSearchInputRef.current?.focus()); }
                  }}>
                  <svg aria-hidden="true" viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M9 12l6-6a2 2 0 0 1 3 3l-8 8a5 5 0 0 1-7-7l9-9M8 5l-3 3"/></svg>
                  <span className="ref-plus">+ </span>引用{activeRefs.length > 0 ? ` (${activeRefs.length}/3)` : ""}
                </button>
              )}
              {boundLocal && (
                <select className="tutor-mode-select" aria-label="教学模式" value={tutorMode}
                  onChange={(event) => setTeaching(event.target.value === "assist" ? "assist" : "guided")}>
                  <option value="guided">Guided · 分级提示</option>
                  <option value="assist" disabled={!props.disk?.writable}>Assist · 修改提案</option>
                </select>
              )}
            </div>
            {busy && !tutorMemory.compacting && !diskAssist ? (
              <div className="tutor-busy-actions">
                <button type="button" className="tutor-queue-btn"
                  disabled={!canFollowup || resilience.hasActiveQueue}
                  title={resilience.hasActiveQueue ? "已有 1 条排队提问，可点击上方修改或取消" : "当前回答完成后自动发送下一问"}
                  onClick={() => submitFollowup("queue")}>排队下一问</button>
                <button type="button" className="tutor-interrupt-btn"
                  disabled={!canFollowup || !activeCancelRunId}
                  title="停止当前回答并在结束后立即发送新问题"
                  onClick={() => submitFollowup("interrupt")}>打断改问</button>
              </div>
            ) : (
              <button className="tutor-send" disabled={busy || !canSend || selectionTooLong || !prompt.trim()}>
                发送提问
              </button>
            )}
          </div>
        </div>
        </div>
        </div>
        </>
        )}
        {diskAssist && <small className="tutor-tool-note">Assist 修改提案仅走本机离线 Diff 预览与显式确认。</small>}
        {boundLocal && props.disk?.dirty && tutorMode === "assist" && (
          <small className="tutor-tool-note">保存或处理草稿后可请求修改提案。</small>
        )}
        {busy && reply && <button type="button" onClick={() => cancelRun(reply.runId)}>取消执行</button>}
        {error && <p role="alert">{error}</p>}
      </form>
      <MemoryCardPopover
        draft={tutorMemory.captureDraft}
        nodeOptions={props.saveNoteTargets}
        onSaved={tutorMemory.notifyCardSaved}
        onClose={tutorMemory.closeCapture}
      />
    </aside>
  );
}
