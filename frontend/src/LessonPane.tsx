import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { useDesktop } from "./ActionMenu";
import { api, ApiError } from "./api";
import { CheckResultCard, ExercisePanel, PythonTrustPanel, usePythonInspection, type CheckCase, type CheckResult } from "./ExercisePanel";
import { extractProgressiveHints, LessonReading, ReadingSelectionPopover, useReadingSelectionAsk } from "./LessonReading";
import type { NodeStudyData } from "./NodeStudy";
import { ProjectResourcesPanel, type CourseResource, type ProjectDigest } from "./ResourceLinks";
import type { Knowledge } from "./Graph";
import type { components } from "./schema";

const Editor = lazy(() => import("./Editor").then((m) => ({ default: m.Editor })));
const SCRATCH_PREFIX = "devlearn.scratch.";

export function readScratch(scope: string): string | null {
  try {
    return localStorage.getItem(SCRATCH_PREFIX + scope);
  } catch {
    return null;
  }
}

export function writeScratch(scope: string, text: string, starter: string): void {
  try {
    if (text === starter) {
      localStorage.removeItem(SCRATCH_PREFIX + scope);
    } else {
      localStorage.setItem(SCRATCH_PREFIX + scope, text);
    }
  } catch {
    // Ignore QuotaExceededError or restricted browser storage.
  }
}

export function clearScratch(scope: string): void {
  try {
    localStorage.removeItem(SCRATCH_PREFIX + scope);
  } catch {
    // Ignore restricted browser storage.
  }
}

export function ensureScratchBuffer(
  buffers: Map<string, BufferDraft>,
  scope: string,
  starter: string,
): BufferDraft {
  const existing = buffers.get(scope);
  if (existing) return existing;
  const saved = readScratch(scope);
  const initial: BufferDraft = { text: saved !== null ? saved : starter, version: 1 };
  buffers.set(scope, initial);
  return initial;
}

export type Course = components["schemas"]["CourseView"];
export type { CourseResource, ProjectDigest };
export type Step = Course["lessons"][number]["id"];
export type Progress = NonNullable<Course["progress"][Step]>;
export type Binding = components["schemas"]["Binding"];
export type DiskFile = components["schemas"]["FileView"];
export type Change = components["schemas"]["ChangeView"];
export type BufferDraft = { text: string; version: number; baseRevision?: string; baseText?: string };
export type ChangeError = { text: string; retryProposal?: string; reload?: boolean };

export const tabLabels = { 指导: "指导", 编辑: "编辑", Diff: "修改对比", 测试: "测试" } as const;
export type LessonTab = keyof typeof tabLabels;

export function isPlainReadingCourse(course: Course): boolean {
  if (course.builtIn) return false;
  if (course.file !== "reading.txt") return false;
  const normalized = course.starter.replaceAll("\r\n", "\n").trim();
  const title = course.title.trim();
  const chapterBlock = course.lessons
    .map((lesson, idx) =>
      lesson.objective.trim()
        ? `${idx + 1}. ${lesson.title.trim()}\n${lesson.objective.trim()}`
        : `${idx + 1}. ${lesson.title.trim()}`,
    )
    .join("\n");
  if (!chapterBlock) return false;
  if (normalized === `${title}\n\n${chapterBlock}`) return true;
  const prefix = `${title}\n`;
  const suffix = `\n\n${chapterBlock}`;
  if (normalized.startsWith(prefix) && normalized.endsWith(suffix)) {
    const middle = normalized.slice(prefix.length, normalized.length - suffix.length).trim();
    return middle.length > 0 && middle.length <= 500;
  }
  return false;
}

const reviewLabels: Record<NonNullable<Change["reviewStatus"]>, string> = {
  applied: "已应用 · 只读查看这次修改",
  undone: "已撤销 · 只读查看撤销前的差异",
  outdated: "当前文件版本已变化 · 只读查看这次修改",
};

const knowledgeTypeColors: Record<Knowledge["nodes"][number]["type"], string> = {
  domain: "#0f766e",
  concept: "#6d28d9",
  framework: "#2563eb",
  library: "#2563eb",
  architecture: "#0284c7",
  pattern: "#0284c7",
  tool: "#475569",
  project: "#c2410c",
};

const knowledgeTypeLabels: Record<Knowledge["nodes"][number]["type"], string> = {
  domain: "领域",
  concept: "概念",
  framework: "框架",
  library: "库",
  architecture: "架构",
  pattern: "模式",
  tool: "工具与语言",
  project: "项目",
};

const trimPeriod = (value: string) => value.trim().replace(/[。.]+$/u, "");

function extractLeadParagraph(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  const collected: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (/^(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      if (collected.length > 0) break;
      continue;
    }
    if (inFence) continue;
    if (!line) {
      if (collected.length > 0) break;
      continue;
    }
    if (/^#{1,6}\s/.test(line) || /^---+$/.test(line)) {
      if (collected.length > 0) break;
      continue;
    }
    collected.push(line.replace(/^>\s?/, "").replace(/^[-*+]\s+/, ""));
  }
  const plain = collected
    .join(" ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 220 ? plain.slice(0, 219) + "…" : plain;
}

export function extractAutoCodeContext(code: string, focusPattern?: string, maxChars = 2048): string {
  const normalized = code.trim();
  if (!normalized) return "";
  if (focusPattern) {
    const lines = code.split(/\r?\n/);
    const hit = lines.findIndex((line) => line.includes(focusPattern));
    if (hit >= 0) {
      let start = Math.max(0, hit - 10);
      for (let i = hit; i >= Math.max(0, hit - 25); i--) {
        if (/^(?:async\s+)?def\s+/.test(lines[i])) {
          start = i;
          break;
        }
      }
      let end = Math.min(lines.length, hit + 25);
      for (let i = hit + 1; i < Math.min(lines.length, start + 45); i++) {
        if (/^(?:async\s+)?def\s+|^if\s+__name__\s*==/.test(lines[i])) {
          end = i;
          break;
        }
      }
      const snippet = lines.slice(start, end).join("\n").trim();
      if (snippet) return snippet.slice(0, maxChars);
    }
  }
  return normalized.slice(0, maxChars);
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export type PageCheck = {
  practice?: { attempts: number; helpCount: number; failedIndex: number; streak: number };
  running: boolean;
  error?: string;
  result?: CheckResult;
  snapshot?: { buffer: BufferDraft; version: number; left: boolean };
};

export function ranExerciseCases(result: CheckResult) {
  return result.cases.length > 0 && result.cases[0].name !== "加载练习与检查入口";
}

export function formatTestSummary(result: CheckResult, item = result.cases.find(c => !c.passed)) {
  const count = result.cases.filter(c => c.passed).length + "/" + result.cases.length;
  if (result.passed) return `本步测试全部通过（${count}）`;
  const parts = [`本步测试未通过（通过 ${count}）`];
  if (item) {
    const clip = (text: string, limit: number) => {
      const chars = Array.from(text);
      return chars.length > limit ? chars.slice(0, limit - 1).join("") + "…" : text;
    };
    parts.push(`失败用例「${clip(item.name, 150)}」`);
    if (item.detail) parts.push("原因：" + clip(item.detail, 180));
    if (item.expected != null) parts.push("期望：" + clip(item.expected, 400));
    if (item.actual != null) parts.push("实际：" + clip(item.actual, 400));
  }
  return parts.join("；");
}

export interface LessonPaneProps {
  activeChapter: string;
  course: Course;
  chapter: Course["lessons"][number];
  chapterNumber: number;
  lessonKey: string;
  workspace: string;
  step: Step;
  tab: LessonTab;
  lessonTabs: LessonTab[];
  progress: Progress;
  completionBusy: boolean;
  completionError?: string;
  knowledge?: Knowledge;
  bindings: Binding[];
  binding?: Binding;
  diskFile?: DiskFile;
  diskError: string;
  dirty: boolean;
  hasDraft: boolean;
  stale: boolean;
  tutorBusy: boolean;
  bufferKey: string;
  buffers: Map<string, BufferDraft>;
  previews: Map<string, BufferDraft>;
  scratchResetTick: number;
  pending?: { lesson: string; view: Change; version: number };
  appliedHere?: { id: string; lesson: string; file: string; revision: string };
  appliedStatusRef: RefObject<HTMLDivElement | null>;
  diffHeadingRef: RefObject<HTMLParagraphElement | null>;
  changeBusy: boolean;
  changeError?: ChangeError;
  projectDigest: ProjectDigest | null;
  includeFullProjectDigest?: boolean;
  onIncludeFullProjectDigestChange?: (include: boolean) => void;
  trustedTests: Map<string, string>;
  onProjectDigestChange: (digest: ProjectDigest | null) => void;
  onResetScratch: () => void;
  onSelectTab: (tab: LessonTab) => void;
  onShowGraph: (id?: string, pack?: string) => void;
  onOpenNodeStudy: (packId: string, nodeId: string) => void;
  onTransfer: () => void;
  onReviewSelfTest?: (attempt: string) => void;
  onAskTutor: (result: CheckResult, item: CheckCase) => void;
  onFocusTutor?: () => void;
  onReferenceProjectFile?: (filePath: string) => "added" | "exists" | "full" | "self_check" | "unavailable";
  onQuoteToTutor?: (snippet: string) => void;
  onChooseWorkspace: (id: string) => void;
  onOpenBindingDialog: () => void;
  onComplete: () => void;
  onUndoCompletion: () => void;
  onGoChapter: (id: Step) => void;
  onDiskChange: (operation: "save" | "undo" | "proposal" | "commit" | "recovery", proposal?: string) => void;
  onReloadFile: () => void;
  onCancelPending: () => void;
  onSelection: (selection: string, version: number) => void;
  onCodeChange?: () => void;
  currentPageCheck?: PageCheck;
  staleCheck: string;
  onPageCheckChange: (check: PageCheck) => void;
}

export function LessonPane({
  activeChapter,
  course,
  chapter,
  chapterNumber,
  lessonKey,
  workspace,
  step,
  tab,
  lessonTabs,
  progress,
  completionBusy,
  completionError,
  knowledge,
  bindings,
  binding,
  diskFile,
  diskError,
  dirty,
  hasDraft,
  stale,
  tutorBusy,
  bufferKey,
  buffers,
  previews,
  scratchResetTick,
  pending,
  appliedHere,
  appliedStatusRef,
  diffHeadingRef,
  changeBusy,
  changeError,
  projectDigest,
  includeFullProjectDigest,
  onIncludeFullProjectDigestChange,
  trustedTests,
  onProjectDigestChange,
  onResetScratch,
  onSelectTab,
  onShowGraph,
  onOpenNodeStudy,
  onAskTutor,
  onTransfer,
  onReviewSelfTest,
  onFocusTutor,
  onReferenceProjectFile,
  onQuoteToTutor,
  onChooseWorkspace,
  onOpenBindingDialog,
  onComplete,
  onUndoCompletion,
  onGoChapter,
  onDiskChange,
  onReloadFile,
  onCancelPending,
  onSelection,
  onCodeChange,
  currentPageCheck,
  staleCheck,
  onPageCheckChange,
}: LessonPaneProps) {
  const [isWide, setIsWide] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1280px)").matches : true,
  );
  const desktop = useDesktop();
  const [taskExpanded, setTaskExpanded] = useState(false);
  const [codeFullscreen, setCodeFullscreen] = useState(false);
  const [editorHeight, setEditorHeight] = useState<number | null>(null);
  const [resizingCode, setResizingCode] = useState(false);
  const visit = useRef(0);
  useLayoutEffect(() => () => { visit.current++; }, [lessonKey]);
  const [testDrawerOpenByLesson, setTestDrawerOpenByLesson] = useState<Record<string, boolean>>({});
  const [customResetTick, setCustomResetTick] = useState(0);
  const [revealedHintsByLesson, setRevealedHintsByLesson] = useState<Record<string, number>>({});
  const [quickConcept, setQuickConcept] = useState<{
    packId: string;
    nodeId: string;
    fallbackTitle: string;
    fallbackType?: Knowledge["nodes"][number]["type"];
    fallbackSummary?: string;
    loading: boolean;
    data?: NodeStudyData;
    error?: string;
  } | null>(null);
  const fullscreenButtonRef = useRef<HTMLButtonElement>(null);
  const focusEditor = useRef<(() => void) | null>(null);
  const testDrawerRef = useRef<HTMLElement | null>(null);
  const quickConceptSeqRef = useRef(0);
  const quickConceptTriggerRef = useRef<HTMLButtonElement | null>(null);
  const quickConceptCardRef = useRef<HTMLDivElement | null>(null);
  const guideRef = useRef<HTMLElement | null>(null);
  const focusHints = useRef(false);

  useLayoutEffect(() => {
    if (!taskExpanded || !focusHints.current) return;
    focusHints.current = false;
    const hints = guideRef.current?.querySelector<HTMLDetailsElement>(".progressive-hints");
    if (hints) {
      hints.open = true;
      hints.querySelector("summary")?.focus();
    }
  }, [taskExpanded]);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1280px)");
    const sync = () => setIsWide(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    setTaskExpanded(false);
    setQuickConcept(null);
  }, [lessonKey, tab]);

  useEffect(() => {
    if (!quickConcept) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !codeFullscreen) {
        event.preventDefault();
        setQuickConcept(null);
        requestAnimationFrame(() => quickConceptTriggerRef.current?.focus({ preventScroll: true }));
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (quickConceptCardRef.current?.contains(target)) return;
      if (quickConceptTriggerRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(".knowledge-links")) return;
      setQuickConcept(null);
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [quickConcept, codeFullscreen]);

  useEffect(() => {
    if (tab === "测试") setCodeFullscreen(false);
  }, [tab, course.id]);

  useEffect(() => {
    if (!codeFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setCodeFullscreen(false);
        requestAnimationFrame(() => fullscreenButtonRef.current?.focus({ preventScroll: true }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [codeFullscreen]);

  function startCodeResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (codeFullscreen) return;
    const surface = event.currentTarget.closest(".code-surface");
    const editorHost = surface?.querySelector(".code-editor");
    if (!editorHost) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = editorHost.getBoundingClientRect().height;
    setResizingCode(true);
    const onMove = (move: PointerEvent) => {
      const next = Math.max(260, Math.min(920, Math.round(startHeight + (move.clientY - startY))));
      setEditorHeight(next);
    };
    const onStop = () => {
      setResizingCode(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onStop);
      window.removeEventListener("pointercancel", onStop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onStop);
    window.addEventListener("pointercancel", onStop);
  }

  const sameScreen = Boolean(course.builtIn && isWide);
  const review = pending?.view.reviewStatus;
  const nextLesson = course.lessons[chapterNumber + 1];
  const canRunBuiltinPageTest = Boolean(course.builtIn && !binding);
  const isCustomPython = Boolean(!course.builtIn && chapter.exercise?.kind === "python_code");
  const customPythonKey = `custom-py/${course.id}/${course.version}/${chapter.id}`;
  const customStarter = chapter.exercise?.starterCode ?? "";
  const customTests = chapter.exercise?.testCode ?? "";
  const inspection = usePythonInspection<components["schemas"]["LessonPythonInspection"]>(
    JSON.stringify([customPythonKey, tab, customStarter, customTests]),
  );
  const pendingInspection = inspection.state;
  const customConfirmOpen = Boolean(pendingInspection);
  const customDraft = isCustomPython
    ? ensureScratchBuffer(buffers, customPythonKey, customStarter)
    : undefined;
  const customHasDraft = Boolean(customDraft && customDraft.text !== customStarter);
  const hasPageCheckActivity = Boolean(currentPageCheck?.running || currentPageCheck?.result || currentPageCheck?.error);
  const testDrawerOpen = testDrawerOpenByLesson[lessonKey] ?? hasPageCheckActivity;
  const codeSurface = course.builtIn || course.file.endsWith(".py") || tab === "Diff";
  const builtinFocusPattern = course.builtIn ? `TODO ${String(chapterNumber + 1).padStart(2, "0")}` : undefined;
  const parsedHints = extractProgressiveHints(chapter.markdown);
  const totalHints = parsedHints?.hints.length ?? 0;
  const revealedHints = Math.min(totalHints, revealedHintsByLesson[lessonKey] ?? 0);
  const updateRevealedHints = (next: number) => {
    setRevealedHintsByLesson((prev) => ({
      ...prev,
      [lessonKey]: Math.max(0, Math.min(totalHints, next)),
    }));
  };

  function openQuickConcept(
    nodeId: string,
    trigger: HTMLButtonElement,
    item?: Knowledge["nodes"][number],
  ) {
    const packId = course.knowledgePack;
    if (quickConcept && quickConcept.packId === packId && quickConcept.nodeId === nodeId) {
      setQuickConcept(null);
      return;
    }
    quickConceptTriggerRef.current = trigger;
    const seq = ++quickConceptSeqRef.current;
    setQuickConcept({
      packId,
      nodeId,
      fallbackTitle: item?.title ?? nodeId,
      fallbackType: item?.type,
      fallbackSummary: item?.summary,
      loading: true,
    });
    void api(`/knowledge/nodes/${packId}/${nodeId}`)
      .then((loaded: NodeStudyData) => {
        if (quickConceptSeqRef.current !== seq) return;
        setQuickConcept((prev) => (prev && prev.packId === packId && prev.nodeId === nodeId
          ? { ...prev, loading: false, data: loaded, error: undefined }
          : prev));
      })
      .catch((cause: Error) => {
        if (quickConceptSeqRef.current !== seq) return;
        setQuickConcept((prev) => (prev && prev.packId === packId && prev.nodeId === nodeId
          ? { ...prev, loading: false, error: cause.message || "暂时无法读取知识点详情" }
          : prev));
      });
  }

  async function runPageTest(confirmedDigest?: string) {
    if (currentPageCheck?.running || (!confirmedDigest && pendingInspection)) return;
    const scrollDrawerIntoView = () => {
      requestAnimationFrame(() => {
        testDrawerRef.current?.scrollIntoView({ block: "nearest", behavior: "auto" });
      });
    };
    const targetLessonKey = lessonKey;
    const started = visit.current;
    const testDigest = isCustomPython ? await sha256(customTests) : undefined;
    if (started !== visit.current) return;
    if (confirmedDigest && testDigest !== confirmedDigest) {
      inspection.clear();
      onPageCheckChange({ running: false, error: "测试脚本已变化，请重新预检。" });
      return;
    }
    if (testDigest && !confirmedDigest && trustedTests.get(customPythonKey) !== testDigest) {
      void inspection.start({ scope: "lesson", project: course.id, step: chapter.id, packVersion: course.version });
      setTestDrawerOpenByLesson((prev) => ({ ...prev, [targetLessonKey]: true }));
      scrollDrawerIntoView();
      return;
    }
    if (confirmedDigest) {
      trustedTests.set(customPythonKey, confirmedDigest);
      inspection.clear();
    }
    const buffer = canRunBuiltinPageTest
      ? ensureScratchBuffer(buffers, bufferKey, course.starter)
      : ensureScratchBuffer(buffers, customPythonKey, customStarter);
    const { text: code, version } = buffer;
    setTestDrawerOpenByLesson((prev) => ({ ...prev, [targetLessonKey]: true }));
    if (!code.trim()) {
      onPageCheckChange({ running: false, error: "当前代码为空，请先填写代码再运行测试。" });
      scrollDrawerIntoView();
      return;
    }
    onPageCheckChange({ running: true });
    try {
      const result: CheckResult = await api("/exercises/run", {
        project: course.id,
        packVersion: course.version,
        step: chapter.id,
        code,
        trustedCustomTest: Boolean(testDigest), testDigest,
      });
      const revision = await sha256(code);
      if (result.revision !== revision) throw new Error("测试版本与提交的代码不一致，请重新测试。");
      onPageCheckChange({ running: false, result, snapshot: { buffer, version, left: visit.current !== started } });
    } catch (cause) {
      if (testDigest && cause instanceof ApiError && cause.status === 409) trustedTests.delete(customPythonKey);
      onPageCheckChange({ running: false, error: cause instanceof Error ? cause.message : "测试运行失败，请重试。" });
    }
    if (visit.current === started) scrollDrawerIntoView();
  }

  function resetCustomCode() {
    clearScratch(customPythonKey);
    buffers.delete(customPythonKey);
    setCustomResetTick((value) => value + 1);
    onCodeChange?.();
  }
  const rev8 = diskFile?.revision.slice(0, 8) ?? "";
  const rev12 = diskFile?.revision.slice(0, 12) ?? "";
  const statusBadge = binding
    ? (!binding.writable ? `只读 · ${rev8}` : dirty ? `未保存 · ${rev8}` : `已保存 · ${rev8}`)
    : course.builtIn ? (hasDraft ? "页面暂存 · 已修改" : "页面暂存") : "只读原稿";
  const statusDetail = binding
    ? (binding.writable ? "磁盘版本 " : "只读 · 磁盘版本 ") + rev12 + (dirty ? " · 有未保存草稿" : " · 已保存")
    : course.builtIn ? "代码修改自动暂存在当前浏览器，刷新后会保留，可随时重置。" : "导入原稿 · 只读";

  const drawerVisible = (isCustomPython || (canRunBuiltinPageTest && (sameScreen || tab === "编辑"))) &&
    (hasPageCheckActivity || customConfirmOpen);
  const guideAction = tab === "指导" && !codeFullscreen && !isCustomPython && !drawerVisible && !appliedHere && !dirty;
  const openFile = (
    <div className="actions lesson-entry">
      <button className={guideAction && progress !== "completed" ? "primary" : undefined}
        onClick={() => onSelectTab("编辑")}>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/>
          </svg>打开 {course.file}
        </button>
    </div>
  );
  const runButton = (
    <button type="button" className={!guideAction && !drawerVisible ? "primary" : undefined}
      disabled={currentPageCheck?.running || customConfirmOpen} onClick={() => void runPageTest()}>
      {currentPageCheck?.running ? "运行中…" : "运行测试"}
    </button>
  );
  const completionActions = (
    <>
      <div className="actions lesson-complete-actions">
        {progress === "completed" && <span className="lesson-completed">✓ 已完成</span>}
        <button type="button" className={tab === "测试" && progress !== "completed" ? "primary" : undefined}
          disabled={completionBusy} onClick={progress === "completed" ? onUndoCompletion : onComplete}>
          {completionBusy ? "正在保存…" : progress === "completed" ? "取消完成" : "标记完成"}
        </button>
        {progress === "completed" && !drawerVisible && (nextLesson ? (
          <button className={guideAction || tab === "测试" ? "primary" : undefined} onClick={() => onGoChapter(nextLesson.id)}>
            进入第 {chapterNumber + 2} 章
          </button>
        ) : (
          <button onClick={() => onShowGraph(undefined, course.knowledgePack)}>查看知识关系图谱</button>
        ))}
      </div>
      {completionError && !drawerVisible && <p role="alert">{completionError}</p>}
    </>
  );

  const footerParts = [
    trimPeriod(course.source) ? `来源：${trimPeriod(course.source)}` : "",
    `版本 ${course.version}`,
    trimPeriod(course.rights),
  ].filter(Boolean);
  const footerMeta = (
    <footer className="lesson-footer-meta">
      {footerParts.flatMap((part, idx) =>
        idx === 0
          ? [<span key={`p-${idx}`}>{part}</span>]
          : [<span key={`s-${idx}`} aria-hidden="true">·</span>, <span key={`p-${idx}`}>{part}</span>],
      )}
    </footer>
  );

  const viewTabs = (compact: boolean) => (
    <div className={compact ? "code-surface-tabs" : "lesson-tabs"} role="group" aria-label="章节视图">
      {lessonTabs.map((t) => (
        <button key={t} type="button" aria-pressed={t === tab} onClick={() => onSelectTab(t)}
          className={t === "测试" && tab === "编辑" && diskFile && !dirty && !appliedHere && !pending ? "primary" : undefined}>
          {t === "编辑" && !course.builtIn ? "原稿" : tabLabels[t]}
        </button>
      ))}
    </div>
  );

  const workspaceControls = course.builtIn ? (
    <div className="code-surface-workspace">
      {bindings.length > 0 && (
        <select
          className="code-workspace-select"
          aria-label="当前练习目录"
          value={workspace}
          onChange={(event) => onChooseWorkspace(event.target.value)}
        >
          <option value="practice-a">页面暂存</option>
          {workspace === "practice-b" && <option value="practice-b">练习 B</option>}
          {bindings.map((item) => (
            <option key={item.id} value={item.id}>{item.root}</option>
          ))}
        </select>
      )}
      <button type="button" onClick={onOpenBindingDialog}>进阶：本机目录练习</button>
    </div>
  ) : null;

  const renderInlineTestDrawer = (mode: "builtin" | "custom") => {
    const showTrust = mode === "custom" && customConfirmOpen;
    if (!hasPageCheckActivity && !showTrust) return null;
    const result = currentPageCheck?.result;
    const practice = currentPageCheck?.practice;
    const running = Boolean(currentPageCheck?.running);
    const error = currentPageCheck?.error ?? "";
    const passedCount = result ? result.cases.filter((item) => item.passed).length : 0;
    const totalCount = result?.cases.length ?? 0;
    const drawerState = showTrust || staleCheck
      ? "pending"
      : running
        ? "active"
        : error
          ? "fail"
          : result?.passed
            ? "pass"
            : "fail";
    const summaryText = staleCheck || (showTrust
      ? "待确认运行自编测试"
      : running
        ? "正在运行测试…"
        : error
          ? "测试未能完成"
          : result?.passed
            ? `全部通过 · ${passedCount} / ${totalCount}`
            : `未通过 · ${passedCount} / ${totalCount}`);
    const expanded = testDrawerOpen || showTrust;
    return (
      <section
        ref={testDrawerRef}
        className="code-test-drawer"
        aria-label="本步测试"
        data-state={drawerState}
        data-open={expanded ? "true" : "false"}
      >
        <div className="code-test-drawer-bar">
          <div className="code-test-drawer-title">
            <span className="code-test-drawer-dot" aria-hidden="true" />
            <strong>{summaryText}</strong>
            {result && !running && !showTrust && (
              <small className="code-test-drawer-meta">
                {staleCheck && "上次结果 · "}{result.checkId === "custom-python" ? "自编 Python 测试" : `内置检查 ${result.checkId}`}
                {" · "}
                {result.revision.slice(0, 8)}
              </small>
            )}
          </div>
          <div className="code-test-drawer-actions">
            {!showTrust && !staleCheck && result && !result.passed && (
              <button type="button" className="primary" onClick={() => {
                setTestDrawerOpenByLesson(prev => ({ ...prev, [lessonKey]: false }));
                requestAnimationFrame(() => focusEditor.current?.());
              }}>返回编辑</button>
            )}
            {!showTrust && (
              <button
                className={staleCheck || error ? "primary" : undefined}
                type="button"
                disabled={running}
                title="快捷键 Ctrl+Enter"
                onClick={() => void runPageTest()}
              >
                重新运行
              </button>
            )}
            <button
              type="button"
              className={!expanded && result?.passed && !staleCheck ? "primary" : undefined}
              aria-expanded={expanded}
              onClick={() => {
                if (showTrust) {
                  inspection.clear();
                } else {
                  setTestDrawerOpenByLesson((prev) => ({ ...prev, [lessonKey]: !testDrawerOpen }));
                }
              }}
            >
              {expanded ? "收起测试" : "展开测试"}
            </button>
          </div>
        </div>
        {expanded && (
          <div className="code-test-drawer-body">
            {practice && <p className="practice-recap">
              {practice.attempts ? `本次已测试 ${practice.attempts} 次` : "本次尚无有效测试"}，{practice.helpCount ? `已获导师帮助 ${practice.helpCount} 次` : "尚无导师反馈"}。
              {practice.streak >= 3 && result && ranExerciseCases(result) && !staleCheck && "同一项连续未通过，可以请导师举个例子。"}
            </p>}
            {progress === "completed" && (!result?.passed || staleCheck) && <small>本章曾标记完成，当前测试单独记录。</small>}
            {completionError && <p role="alert">{completionError}</p>}
            {showTrust && pendingInspection ? (
              <PythonTrustPanel
                label="确认运行自编 Python 测试" confirmLabel="确认并运行"
                inspection={pendingInspection}
                description={<p>第 {chapterNumber + 1} 章 · {chapter.title}。预检查看课程提供的初始代码和测试脚本，运行时使用你的当前答案和测试脚本。刷新后需重新确认。</p>}
                sources={[{ source: "starter", code: customStarter }, { source: "tests", code: customTests }]}
                onConfirm={() => {
                  const digest = pendingInspection.report?.testDigest;
                  if (digest) void runPageTest(digest);
                }}
                onCancel={() => {
                  inspection.clear();
                  requestAnimationFrame(() => focusEditor.current?.());
                }}
                onRetry={() => void inspection.start(pendingInspection.body)}
              />
            ) : (
              <CheckResultCard
                variant="drawer"
                result={result}
                running={running}
                error={error}
                progress={progress}
                completionBusy={completionBusy}
                busyTutor={tutorBusy}
                nextChapterNumber={nextLesson ? chapterNumber + 2 : undefined}
                onComplete={staleCheck ? undefined : onComplete}
                onNextChapter={!staleCheck && nextLesson ? () => onGoChapter(nextLesson.id) : undefined}
                onTransfer={!staleCheck && (mode === "builtin" || mode === "custom") ? onTransfer : undefined}
                onAskTutor={staleCheck ? undefined : onAskTutor}
              />
            )}
          </div>
        )}
      </section>
    );
  };

  const renderCodeRegion = (includeCompactTabs: boolean) => {
    if (binding && (diskError || !diskFile)) {
      return (
        <>
          {(includeCompactTabs || workspaceControls) && (
            <div className="lesson-compact-bar">
              {workspaceControls}
              {includeCompactTabs && viewTabs(true)}
            </div>
          )}
          {diskError ? (
            <div role="alert">
              <p>{diskError}</p>
              <button onClick={onReloadFile}>重新读取文件</button>
            </div>
          ) : (
            <p role="status">正在读取练习文件…</p>
          )}
        </>
      );
    }

    const editorReadOnly = !course.builtIn || Boolean(pending || (binding && !binding.writable));
    const editorDiff = tab === "Diff";
    const persistBuiltinScratch = Boolean(course.builtIn && !binding && !editorReadOnly && !editorDiff && !pending);
    const focusPattern = course.builtIn && !pending && !editorDiff ? builtinFocusPattern : undefined;

    const editorNode = (
      <Suspense fallback={<p role="status">正在加载编辑器…</p>}>
        <Editor
          key={pending ? "preview/" + pending.view.id : `${bufferKey}/${scratchResetTick}`}
          scope={pending ? "preview/" + pending.view.id : bufferKey}
          file={course.file}
          starter={pending?.view.after ?? diskFile?.text ?? course.starter}
          fileRevision={diskFile?.revision}
          compareTo={pending?.view.before}
          readOnly={editorReadOnly}
          diff={editorDiff}
          revealChanges={Boolean(pending)}
          focusPattern={focusPattern}
          focusRef={focusEditor}
          buffers={pending ? previews : buffers}
          onTextChange={(text) => {
            if (persistBuiltinScratch) writeScratch(bufferKey, text, course.starter);
            onCodeChange?.();
          }}
          onRunShortcut={canRunBuiltinPageTest && !pending && !editorDiff ? () => void runPageTest() : undefined}
          onSelection={(selection, version) => {
            if (!pending) onSelection(selection, version);
          }}
        />
      </Suspense>
    );

    const bindingActions = binding && diskFile ? (
      <div className={codeSurface ? "code-surface-actions" : "actions"}>
        {pending ? (
          <>
            {!review && pending.view.kind !== "recovery" && (
              <button className="primary" disabled={changeBusy} onClick={() => onDiskChange("commit")}>
                {pending.view.kind === "undo" ? "确认撤销" : pending.view.kind === "save" ? "确认保存" : "应用修改"}
              </button>
            )}
            <button disabled={changeBusy} onClick={onCancelPending}>
              {review ? "关闭差异" : "取消预览"}
            </button>
          </>
        ) : (
          <>
            {binding.writable && (
              <>
                <button
                  className={dirty ? "primary" : undefined}
                  disabled={!dirty || changeBusy || changeError?.reload}
                  onClick={() => onDiskChange("save")}
                >
                  {stale ? "与最新文件比较草稿" : "预览保存"}
                </button>
                <button
                  disabled={!diskFile.canUndo || dirty || changeBusy || changeError?.reload}
                  onClick={() => onDiskChange("undo")}
                >
                  预览撤销
                </button>
                {diskFile.recoveryRequired && (
                  <button disabled={changeBusy} onClick={() => onDiskChange("recovery")}>
                    比较恢复记录
                  </button>
                )}
              </>
            )}
            {!changeError?.reload && <button disabled={changeBusy} onClick={onReloadFile}>重新读取文件</button>}
          </>
        )}
      </div>
    ) : null;

    return (
      <>
        {binding && diskFile && (
          <>
            {stale && <p role="status">磁盘已更新。草稿仍保留，可与最新版本比较后确认。</p>}
            {diskFile.recoveryRequired && <p role="status">检测到未确认的磁盘变更。请先比较内容。</p>}
            {pending && (
              <p tabIndex={-1} ref={diffHeadingRef}>
                目标 {pending.view.file} · 基准 {pending.view.revision.slice(0, 12)}
                {review && " · " + reviewLabels[review]}
              </p>
            )}
            {pending?.view.kind === "recovery" && <p>比较操作前的快照和当前磁盘内容。</p>}
          </>
        )}
        {codeSurface ? (
          <>
            {codeFullscreen && (
              <div
                className="code-fullscreen-backdrop"
                aria-hidden="true"
                onClick={() => {
                  setCodeFullscreen(false);
                  requestAnimationFrame(() => fullscreenButtonRef.current?.focus({ preventScroll: true }));
                }}
              />
            )}
            <div
              className={"code-surface" + (codeFullscreen ? " is-fullscreen" : "") + (resizingCode ? " is-resizing" : "")}
              style={!codeFullscreen && editorHeight !== null ? { ["--code-editor-height" as string]: `${editorHeight}px` } : undefined}
            >
              <div className="code-surface-bar">
                <div className="code-surface-info">
                  <span className="code-surface-file">{course.file}</span>
                  <span
                    className="code-surface-status"
                    data-dirty={dirty || (!binding && hasDraft) || undefined}
                    title={statusDetail}
                    aria-label={statusDetail}
                  >
                    {statusBadge}
                  </span>
                </div>
                <div className="code-surface-right">
                  {workspaceControls}
                  {includeCompactTabs && viewTabs(true)}
                  {bindingActions}
                  {canRunBuiltinPageTest && !pending && (
                    <>
                      {runButton}
                      {hasDraft && (
                        <button
                          type="button"
                          onClick={onResetScratch}
                        >
                          重置代码
                        </button>
                      )}
                    </>
                  )}
                  <button
                    ref={fullscreenButtonRef}
                    type="button"
                    className="code-fullscreen-btn"
                    aria-pressed={codeFullscreen}
                    onClick={() => setCodeFullscreen((value) => !value)}
                  >
                    {codeFullscreen ? "退出全屏" : "全屏编码"}
                  </button>
                </div>
              </div>
              {editorNode}
              {canRunBuiltinPageTest && !pending && !editorDiff && renderInlineTestDrawer("builtin")}
              {!codeFullscreen && (
                <div
                  className="code-resize-handle"
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="调整代码区高度"
                  aria-valuemin={260}
                  aria-valuemax={920}
                  aria-valuenow={editorHeight ?? undefined}
                  tabIndex={0}
                  title="上下拖拽调整代码区高度，双击恢复默认"
                  onPointerDown={startCodeResize}
                  onDoubleClick={() => setEditorHeight(null)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      const host = event.currentTarget.parentElement?.querySelector(".code-editor");
                      const current = editorHeight ?? (host ? Math.round(host.getBoundingClientRect().height) : 480);
                      const next = Math.max(260, Math.min(920, current + (event.key === "ArrowDown" ? 32 : -32)));
                      setEditorHeight(next);
                    } else if (event.key === "Home") {
                      event.preventDefault();
                      setEditorHeight(null);
                    }
                  }}
                />
              )}
            </div>
          </>
        ) : (
          <>
            <p className="muted" title={statusDetail}>{statusBadge}</p>
            {bindingActions}
            {editorNode}
          </>
        )}
      </>
    );
  };

  const renderCustomPythonExercise = () => {
    if (!isCustomPython || !chapter.exercise) return null;
    const hasReference = Boolean(chapter.exercise.answer?.trim() || chapter.exercise.rationale?.trim());
    return (
      <section className="python-exercise-section" aria-label="Python 代码练习">
        <div className="python-exercise-header">
          <h2>Python 代码练习</h2>
          <div className="self-test-text">{chapter.exercise.prompt}</div>
        </div>
        {codeFullscreen && (
          <div
            className="code-fullscreen-backdrop"
            aria-hidden="true"
            onClick={() => {
              setCodeFullscreen(false);
              requestAnimationFrame(() => fullscreenButtonRef.current?.focus({ preventScroll: true }));
            }}
          />
        )}
        <div
          className={"code-surface" + (codeFullscreen ? " is-fullscreen" : "") + (resizingCode ? " is-resizing" : "")}
          style={!codeFullscreen && editorHeight !== null ? { ["--code-editor-height" as string]: `${editorHeight}px` } : undefined}
        >
          <div className="code-surface-bar">
            <div className="code-surface-info">
              <span className="code-surface-file">solution.py</span>
              <span
                className="code-surface-status"
                data-dirty={customHasDraft || undefined}
                title="代码修改自动暂存在当前浏览器，刷新后会保留，可随时重置。"
              >
                {customHasDraft ? "页面暂存 · 已修改" : "页面暂存"}
              </span>
            </div>
            <div className="code-surface-right">
              {runButton}
              <button
                type="button"
                onClick={resetCustomCode}
              >
                重置代码
              </button>
              <button
                ref={fullscreenButtonRef}
                type="button"
                className="code-fullscreen-btn"
                aria-pressed={codeFullscreen}
                onClick={() => setCodeFullscreen((value) => !value)}
              >
                {codeFullscreen ? "退出全屏" : "全屏编码"}
              </button>
            </div>
          </div>
          <Suspense fallback={<p role="status">正在加载编辑器…</p>}>
            <Editor
              key={`${customPythonKey}/${customResetTick}`}
              scope={customPythonKey}
              focusRef={focusEditor}
              file="solution.py"
              starter={customStarter}
              diff={false}
              readOnly={false}
              buffers={buffers}
              onTextChange={(text) => {
                writeScratch(customPythonKey, text, customStarter);
                onCodeChange?.();
              }}
              onRunShortcut={() => void runPageTest()}
              onSelection={onSelection}
            />
          </Suspense>
          {renderInlineTestDrawer("custom")}
          {!codeFullscreen && (
            <div
              className="code-resize-handle"
              role="separator"
              aria-orientation="horizontal"
              aria-label="调整代码区高度"
              aria-valuemin={260}
              aria-valuemax={920}
              aria-valuenow={editorHeight ?? undefined}
              tabIndex={0}
              title="上下拖拽调整代码区高度，双击恢复默认"
              onPointerDown={startCodeResize}
              onDoubleClick={() => setEditorHeight(null)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const host = event.currentTarget.parentElement?.querySelector(".code-editor");
                  const current = editorHeight ?? (host ? Math.round(host.getBoundingClientRect().height) : 480);
                  const next = Math.max(260, Math.min(920, current + (event.key === "ArrowDown" ? 32 : -32)));
                  setEditorHeight(next);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  setEditorHeight(null);
                }
              }}
            />
          )}
        </div>
        {hasReference && (
          <details className="python-exercise-ref">
            <summary>查看参考实现与解题思路</summary>
            {chapter.exercise.answer?.trim() && (
              <div>
                <h3>参考实现</h3>
                <pre><code>{chapter.exercise.answer}</code></pre>
              </div>
            )}
            {chapter.exercise.rationale?.trim() && (
              <div>
                <h3>解题思路</h3>
                <div className="self-test-text">{chapter.exercise.rationale}</div>
              </div>
            )}
          </details>
        )}
      </section>
    );
  };

  const taskCollapsed = sameScreen && tab !== "指导" && !taskExpanded;
  const plainReading = lessonTabs.length <= 1;
  const readingAskEnabled = Boolean(onQuoteToTutor && (sameScreen ? !taskCollapsed : tab === "指导"));
  const readingAsk = useReadingSelectionAsk(
    guideRef,
    readingAskEnabled,
    `${lessonKey}/${tab}/${taskCollapsed}`,
  );
  const mergedResources = (() => {
    const seen = new Set<string>();
    const list: CourseResource[] = [];
    for (const item of [...(chapter.resources ?? []), ...(course.resources ?? [])]) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      list.push(item);
    }
    return list;
  })();

  return (
    <>
      <header className="chapter-heading">
        <small>第 {chapterNumber + 1} 章</small>
        <h1>{chapter.title}</h1>
        {chapter.objective.trim() && (
          <p className="chapter-objective"><strong>本章目标</strong>{chapter.objective}</p>
        )}
      </header>
      <ProjectResourcesPanel
        key={lessonKey + "/" + activeChapter}
        projectId={course.id}
        resources={mergedResources}
        fileAction={desktop && tab === "指导" && !plainReading && openFile}
        digest={projectDigest}
        includeFullDigest={includeFullProjectDigest}
        onIncludeFullDigestChange={onIncludeFullProjectDigestChange}
        onDigestChange={onProjectDigestChange}
        onFocusTutor={onFocusTutor}
        onReferenceProjectFile={onReferenceProjectFile}
        leading={
          chapter.knowledgeIds.length > 0 ? (
            <div className="knowledge-links" aria-label="本章知识">
              {chapter.knowledgeIds.map((id) => {
                const item = knowledge?.packId === course.knowledgePack
                  ? knowledge.nodes.find((entry) => entry.id === id)
                  : undefined;
                const dotColor = item ? knowledgeTypeColors[item.type] : "#0f766e";
                return (
                  <button
                    key={id}
                    type="button"
                    className="knowledge-pill"
                    aria-expanded={Boolean(
                      quickConcept && quickConcept.packId === course.knowledgePack && quickConcept.nodeId === id,
                    )}
                    onClick={(event) => openQuickConcept(id, event.currentTarget, item)}
                  >
                    <i className="knowledge-pill-dot" style={{ background: dotColor }} aria-hidden="true" />
                    知识：{item?.title ?? id}
                  </button>
                );
              })}
            </div>
          ) : undefined
        }
      />

      {quickConcept && (() => {
        const typeKey = quickConcept.data?.type ?? quickConcept.fallbackType;
        const dotColor = typeKey ? knowledgeTypeColors[typeKey] : "#0f766e";
        const typeLabel = typeKey ? knowledgeTypeLabels[typeKey] : "知识点";
        const title = quickConcept.data?.title ?? quickConcept.fallbackTitle;
        const summary = quickConcept.data?.summary ?? quickConcept.fallbackSummary ?? "";
        const excerpt = quickConcept.data?.markdown ? extractLeadParagraph(quickConcept.data.markdown) : "";
        return (
          <div
            ref={quickConceptCardRef}
            className="concept-quick-card"
            role="dialog"
            aria-label={`知识点速览：${title}`}
          >
            <div className="concept-quick-head">
              <span className="concept-quick-type">
                <i className="knowledge-pill-dot" style={{ background: dotColor }} aria-hidden="true" />
                <span>{typeLabel}</span>
              </span>
              <button
                type="button"
                className="btn-ghost concept-quick-close"
                aria-label="关闭速览"
                onClick={() => {
                  setQuickConcept(null);
                  requestAnimationFrame(() => quickConceptTriggerRef.current?.focus({ preventScroll: true }));
                }}
              >
                关闭
              </button>
            </div>
            <h3>{title}</h3>
            {summary && <p className="concept-quick-summary">{summary}</p>}
            {quickConcept.loading ? (
              <p className="concept-quick-status" role="status">正在加载知识点速览…</p>
            ) : quickConcept.error ? (
              <p className="concept-quick-status" role="alert">{quickConcept.error}</p>
            ) : excerpt && excerpt !== summary ? (
              <p className="concept-quick-excerpt">{excerpt}</p>
            ) : null}
            <div className="concept-quick-actions">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  const targetPack = quickConcept.packId;
                  const targetNode = quickConcept.nodeId;
                  setQuickConcept(null);
                  onOpenNodeStudy(targetPack, targetNode);
                }}
              >
                打开完整微课
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetPack = quickConcept.packId;
                  const targetNode = quickConcept.nodeId;
                  quickConceptTriggerRef.current?.focus({ preventScroll: true });
                  setQuickConcept(null);
                  onShowGraph(targetNode, targetPack);
                }}
              >
                在图谱中定位
              </button>
            </div>
          </div>
        );
      })()}

      {!sameScreen && !plainReading && viewTabs(false)}

      {appliedHere && (
        <div className="file-change-notice" ref={appliedStatusRef} tabIndex={-1} role="status">
          <strong>已将修改应用到 {appliedHere.file}。</strong>
          {tab !== "测试" && (!pending || review) && (
            <button className="primary" onClick={() => onSelectTab("测试")}>打开本步测试</button>
          )}
        </div>
      )}
      {changeError && (
        <div className="operation-alert" role="alert">
          <p>{changeError.text}</p>
          {changeError.retryProposal && (
            <button onClick={() => onDiskChange("proposal", changeError.retryProposal)}>重试读取提案</button>
          )}
          {changeError.reload && !diskError && <button onClick={onReloadFile}>重新读取文件</button>}
        </div>
      )}

      {sameScreen ? (
        <div className="lesson-split">
          <section
            className={"lesson-task-card" + (taskCollapsed ? " is-collapsed" : "")}
            aria-label="本步任务"
            data-collapsed={taskCollapsed}
          >
            {taskCollapsed ? (
              <div className="lesson-task-summary">
                <span className="lesson-task-pill">本步讲解与分级提示</span>
                <div className="lesson-task-summary-actions">
                  {totalHints > 0 && (
                    <button
                      type="button"
                      className="lesson-task-hint-btn"
                      onClick={() => {
                        focusHints.current = true;
                        setTaskExpanded(true);
                      }}
                    >
                      提示 ({revealedHints}/{totalHints})
                    </button>
                  )}
                  <button
                    type="button"
                    className="lesson-task-toggle"
                    aria-expanded={false}
                    onClick={() => setTaskExpanded(true)}
                  >
                    展开完整讲解
                  </button>
                </div>
              </div>
            ) : (
              <article className="lesson-guide" ref={guideRef}>
                <ReadingSelectionPopover
                  popover={readingAsk.popover}
                  onAsk={onQuoteToTutor}
                  onDismiss={readingAsk.dismiss}
                />
                <div className="lesson-task-bar">
                  {!desktop && tab === "指导" && openFile}
                  {tab !== "指导" && (
                    <button
                      type="button"
                      className="lesson-task-toggle"
                      aria-expanded={true}
                      onClick={() => setTaskExpanded(false)}
                    >
                      收起讲解
                    </button>
                  )}
                </div>
                <LessonReading
                  key={lessonKey}
                  exercise={chapter.exercise}
                  revealedHints={revealedHints}
                  onRevealedHintsChange={updateRevealedHints}
                  onReviewSelfTest={onReviewSelfTest}
                  tutorBusy={tutorBusy}
                >
                  {chapter.markdown}
                </LessonReading>
                {tab !== "测试" && completionActions}
                {footerMeta}
              </article>
            )}
          </section>

          {binding?.writable && (
            <ExercisePanel
              key={lessonKey}
              workspace={workspace}
              step={step}
              packVersion={course.version}
              file={course.file}
              revision={diskError ? undefined : diskFile?.revision}
              dirty={dirty}
              busyTutor={tutorBusy}
              hidden={tab !== "测试"}
              headerControls={
                <>
                  {workspaceControls}
                  {viewTabs(false)}
                </>
              }
              onEdit={() => onSelectTab("编辑")}
              completion={completionActions}
              onAskTutor={onAskTutor}
            />
          )}
          {tab !== "测试" && renderCodeRegion(true)}
        </div>
      ) : (
        <>
          {binding?.writable && (
            <ExercisePanel
              key={lessonKey}
              workspace={workspace}
              step={step}
              packVersion={course.version}
              file={course.file}
              revision={diskError ? undefined : diskFile?.revision}
              dirty={dirty}
              busyTutor={tutorBusy}
              hidden={tab !== "测试"}
              onEdit={() => onSelectTab("编辑")}
              completion={completionActions}
              onAskTutor={onAskTutor}
            />
          )}
          {tab === "测试" ? null : tab === "指导" ? (
            <>
              <article className="lesson-guide" ref={guideRef}>
                <ReadingSelectionPopover
                  popover={readingAsk.popover}
                  onAsk={onQuoteToTutor}
                  onDismiss={readingAsk.dismiss}
                />
                {!desktop && !plainReading && openFile}
                <LessonReading
                  key={lessonKey}
                  exercise={isCustomPython ? null : chapter.exercise}
                  revealedHints={revealedHints}
                  onRevealedHintsChange={updateRevealedHints}
                  onReviewSelfTest={onReviewSelfTest}
                  tutorBusy={tutorBusy}
                >
                  {chapter.markdown}
                </LessonReading>
                {!isCustomPython && completionActions}
                {!isCustomPython && footerMeta}
              </article>
              {isCustomPython && (
                <>
                  {renderCustomPythonExercise()}
                  {completionActions}
                  {footerMeta}
                </>
              )}
            </>
          ) : (
            renderCodeRegion(false)
          )}
        </>
      )}
    </>
  );
}
