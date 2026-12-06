import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Knowledge } from "./Graph";
import type { Pack } from "./LocalContent";
import type { components } from "./schema";
import { LessonReading } from "./LessonReading";
import { CheckResultCard, type CheckResult } from "./ExercisePanel";
import { ResourceLinksEditor, resourceKindLabels } from "./ResourceLinks";
import {
  AuthorChatPanel, AuthorModeControl, formatAuthorMetrics, taskError, useAuthorTask,
  type AssistantMode, type AuthorReply, type AuthorTutorConfig, type ChatEntry, type ReviewInput, type ReviewRequest,
} from "./AuthorAssistant";
import { ReadingMaterial, useAuthorPanel, useChapterMarker } from "./AuthorPresentation";
import "./author.css";

export type Draft = components["schemas"]["DraftView"];
type Document = Draft["document"];
type Chapter = Document["chapters"][number];
type Question = NonNullable<Chapter["exercise"]>;
type Publication = components["schemas"]["PublicationPreview"];
type Issue = Publication["issues"][number];
type ReviewState = { request?: ReviewRequest; materials?: ReviewInput; reply?: AuthorReply; error?: string };
type PythonTestState = { running: boolean; result?: CheckResult; error: string };
const draftsPath = "/author/drafts";
const emptyQuestion: Question = { kind: "short_answer", prompt: "", answer: "", rationale: "", starterCode: "", testCode: "" };
const questionKind = (question?: Question | null): "short_answer" | "python_code" =>
  question?.kind === "python_code" ? "python_code" : "short_answer";
const isExerciseComplete = (question?: Question | null) => {
  if (!question) return false;
  if (questionKind(question) === "python_code") {
    return Boolean(question.prompt.trim() && (question.starterCode ?? "").trim() && (question.testCode ?? "").trim());
  }
  return Boolean(question.prompt.trim() && question.answer.trim());
};
function formatSavedTime(date = new Date()) {
  return date.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
}
const hasExerciseInput = (question?: Question | null) =>
  Boolean(question && [question.prompt, question.answer, question.rationale, question.starterCode ?? "", question.testCode ?? ""]
    .some((value) => value.trim()));

function handleCodeTabKey(
  event: React.KeyboardEvent<HTMLTextAreaElement>,
  value: string,
  maxLength: number,
  apply: (next: string) => void,
) {
  if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  const textarea = event.currentTarget;
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const indent = "    ";

  if (!event.shiftKey && start === end) {
    const next = value.slice(0, start) + indent + value.slice(end);
    if (next.length > maxLength) return;
    const caret = start + indent.length;
    textarea.value = next;
    textarea.setSelectionRange(caret, caret);
    apply(next);
    requestAnimationFrame(() => textarea.setSelectionRange(caret, caret));
    return;
  }

  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const blockEnd = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const nextNewline = value.indexOf("\n", blockEnd);
  const lineEnd = nextNewline === -1 ? value.length : nextNewline;
  const lines = value.slice(lineStart, lineEnd).split("\n");

  if (!event.shiftKey) {
    const updated = lines.map((line) => indent + line);
    const next = value.slice(0, lineStart) + updated.join("\n") + value.slice(lineEnd);
    if (next.length > maxLength) return;
    const nextStart = start + indent.length;
    const nextEnd = end + updated.length * indent.length;
    textarea.value = next;
    textarea.setSelectionRange(nextStart, nextEnd);
    apply(next);
    requestAnimationFrame(() => textarea.setSelectionRange(nextStart, nextEnd));
    return;
  }

  const removedCounts: number[] = [];
  const updated = lines.map((line) => {
    const match = line.match(/^(?: {1,4}|\t)/);
    const count = match ? match[0].length : 0;
    removedCounts.push(count);
    return count > 0 ? line.slice(count) : line;
  });
  const totalRemoved = removedCounts.reduce((sum, count) => sum + count, 0);
  if (totalRemoved === 0) return;
  const next = value.slice(0, lineStart) + updated.join("\n") + value.slice(lineEnd);
  const nextStart = Math.max(lineStart, start - removedCounts[0]);
  const nextEnd = Math.max(nextStart, end - totalRemoved);
  textarea.value = next;
  textarea.setSelectionRange(nextStart, nextEnd);
  apply(next);
  requestAnimationFrame(() => textarea.setSelectionRange(nextStart, nextEnd));
}

export function Author({ initial, packs, close, learn, settingsVersion = 0, onOpenSettings }: {
  initial: Draft;
  packs: Pack[];
  close: () => void;
  learn: (id: string) => Promise<void>;
  settingsVersion?: number;
  onOpenSettings?: () => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [document, setDocument] = useState(initial.document);
  const [active, setActive] = useState(document.chapters[0].id);
  const [knowledge, setKnowledge] = useState<Knowledge>();
  const [knowledgeError, setKnowledgeError] = useState("");
  const [knowledgeRetry, setKnowledgeRetry] = useState(0);
  const [picking, setPicking] = useState<string[]>();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  const [saveButtonReceipt, setSaveButtonReceipt] = useState(false);
  const [saveToast, setSaveToast] = useState<{ revision: number; time: string; id: number } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [latest, setLatest] = useState<Draft>();
  const [leaving, setLeaving] = useState(false);
  const [dragging, setDragging] = useState<string>();
  const [dropAt, setDropAt] = useState<number>();
  const [showOutline, setShowOutline] = useState(false);
  const [trial, setTrial] = useState(false);
  const [publication, setPublication] = useState<Publication>();
  const [chatOpen, setChatOpen] = useState(false);
  const [chatPrompt, setChatPrompt] = useState("");
  const [chatTurns, setChatTurns] = useState<ChatEntry[]>([]);
  const [chatPartial, setChatPartial] = useState("");
  const [chatError, setChatError] = useState("");
  const [assistantMode, setAssistantMode] = useState<AssistantMode>("simulated");
  const [tutorConfig, setTutorConfig] = useState<AuthorTutorConfig>({
    providerLabel: "DoCode",
    modelId: "deepseek-v4.1-flash",
    credentialConfigured: null,
  });
  const [reviewIntent, setReviewIntent] = useState<Record<string, string>>({});
  const [reviews, setReviews] = useState<Record<string, ReviewState>>({});
  const [reviewPending, setReviewPending] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [materialExpanded, setMaterialExpanded] = useState(() => Boolean(initial.document.material.trim()));
  const [selectionLen, setSelectionLen] = useState(0);
  const [confirmDeleteChapter, setConfirmDeleteChapter] = useState(false);
  const [confirmDeleteDraft, setConfirmDeleteDraft] = useState(false);
  const [pythonTests, setPythonTests] = useState<Record<string, PythonTestState>>({});
  const [pythonTestTrusted, setPythonTestTrusted] = useState(false);
  const [pythonConfirmOpen, setPythonConfirmOpen] = useState(false);
  const chatInput = useRef<HTMLTextAreaElement>(null);
  const chatPanel = useRef<HTMLDivElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const restoreCaret = useRef(false);
  const outline = useRef<HTMLOListElement>(null);
  const outlineButton = useRef<HTMLButtonElement>(null);
  const chatPresent = useAuthorPanel(chatOpen, chatPanel, !trial);
  useChapterMarker(outline, active, document.chapters.map((chapter) => chapter.id).join("/"));
  const chapterPane = useRef<HTMLElement>(null);
  const materialInput = useRef<HTMLTextAreaElement>(null);
  const carets = useRef<Record<string, [number, number]>>({});
  const assistant = useAuthorTask(initial.id);
  const trialBack = useRef<HTMLButtonElement>(null);
  const trialTrigger = useRef<HTMLButtonElement>(null);
  const editScroll = useRef({ pane: 0, win: 0 });
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsHeading = useRef<HTMLHeadingElement>(null);
  const fields = useRef<Record<string, HTMLElement | null>>({});
  const heading = useRef<HTMLSpanElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const saveShortcut = useRef<() => void>(() => {});
  const restoreFocusAfterSave = useRef<{
    element: HTMLElement;
    selection: readonly [number | null, number | null] | null;
  } | null>(null);
  const savedTimer = useRef<number | undefined>(undefined);
  const buttonTimer = useRef<number | undefined>(undefined);
  const toastTimer = useRef<number | undefined>(undefined);
  const dirty = document !== saved.document;
  const realBlocked = assistantMode === "real" && tutorConfig.credentialConfigured !== true;
  const index = document.chapters.findIndex((chapter) => chapter.id === active);
  const chapter = document.chapters[index];
  const review = reviews[active];
  const name = (entry: Chapter, position: number) => entry.title || `第 ${position + 1} 章`;

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let activeEffect = true;
    void api("/settings/tutor")
      .then((loaded: components["schemas"]["TutorSettings"]) => {
        if (activeEffect) {
          setTutorConfig({
            providerLabel: loaded.providerLabel || loaded.provider,
            modelId: loaded.preferences.modelId,
            credentialConfigured: loaded.credentialConfigured,
          });
        }
      })
      .catch(() => {
        if (activeEffect) setTutorConfig((prev) => ({ ...prev, credentialConfigured: null }));
      });
    return () => { activeEffect = false; };
  }, [settingsVersion]);
  useEffect(() => { if (trial) trialBack.current?.focus(); }, [trial]);
  useEffect(() => {
    if (chatPresent || !restoreCaret.current) return;
    restoreCaret.current = false;
    const caret = carets.current[active];
    materialInput.current?.focus({ preventScroll: true });
    if (caret) materialInput.current?.setSelectionRange(...caret);
  }, [chatPresent, active]);

  useEffect(() => {
    let current = true;
    setKnowledge(undefined);
    setKnowledgeError("");
    void api("/knowledge/graph?pack=" + document.knowledgePack)
      .then((graph: Knowledge) => { if (current) setKnowledge(graph); })
      .catch((cause: Error) => { if (current) setKnowledgeError(cause.message); });
    return () => { current = false; };
  }, [document.knowledgePack, knowledgeRetry]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => { if (picking) searchInput.current?.focus(); }, [picking !== undefined]);
  useEffect(() => {
    function handleSaveShortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveShortcut.current();
      }
    }
    window.addEventListener("keydown", handleSaveShortcut);
    return () => window.removeEventListener("keydown", handleSaveShortcut);
  }, []);

  useEffect(() => () => {
    window.clearTimeout(savedTimer.current);
    window.clearTimeout(buttonTimer.current);
    window.clearTimeout(toastTimer.current);
  }, []);
  useEffect(() => {
    if (busy || !restoreFocusAfterSave.current) return;
    const { element, selection } = restoreFocusAfterSave.current;
    restoreFocusAfterSave.current = null;
    if (!element.isConnected) return;
    element.focus({ preventScroll: true });
    if (
      selection
      && selection[0] !== null
      && selection[1] !== null
      && (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)
    ) {
      try {
        element.setSelectionRange(selection[0], selection[1]);
      } catch {
        // Ignore input types that do not support selection range.
      }
    }
  }, [busy]);

  function clearSaveFeedback() {
    window.clearTimeout(savedTimer.current);
    window.clearTimeout(buttonTimer.current);
    window.clearTimeout(toastTimer.current);
    setJustSaved(false);
    setSaveButtonReceipt(false);
    setSaveToast(null);
  }

  function triggerSaveFeedback(revision: number, customNotice?: string) {
    const time = formatSavedTime();
    window.clearTimeout(savedTimer.current);
    window.clearTimeout(buttonTimer.current);
    window.clearTimeout(toastTimer.current);
    setLastSavedAt(time);
    setJustSaved(true);
    setSaveButtonReceipt(true);
    setSaveToast({ revision, time, id: Date.now() });
    setNotice(customNotice ?? `草稿已保存 · ${time}`);
    savedTimer.current = window.setTimeout(() => setJustSaved(false), 2400);
    buttonTimer.current = window.setTimeout(() => setSaveButtonReceipt(false), 1800);
    toastTimer.current = window.setTimeout(() => setSaveToast(null), 2200);
  }

  function patch(data: Partial<Document>) {
    setDocument((previous) => ({ ...previous, ...data }));
    clearSaveFeedback();
    setNotice("");
    setPublication(undefined);
  }

  function edit(data: Partial<Chapter>) {
    setDocument((previous) => ({ ...previous, chapters: previous.chapters.map((entry) =>
      entry.id === active ? { ...entry, ...data } : entry) }));
    clearSaveFeedback();
    setNotice("");
    setPublication(undefined);
  }

  function select(id: string) {
    setActive(id);
    setPicking(undefined);
    setSelectionLen(0);
    setConfirmDeleteChapter(false);
    setPythonConfirmOpen(false);
    setShowOutline(false);
    if (showOutline) outlineButton.current?.focus();
  }

  function isChapterEmpty(entry: Chapter) {
    return !entry.title.trim() && !entry.objective.trim() && !entry.markdown.trim()
      && !(entry.knowledgeIds?.length) && !entry.exercise;
  }

  function removeChapter(id: string) {
    if (document.chapters.length <= 1 || busy) return;
    const pos = document.chapters.findIndex((entry) => entry.id === id);
    if (pos < 0) return;
    const remaining = document.chapters.filter((entry) => entry.id !== id);
    const nextActive = remaining[Math.min(pos, remaining.length - 1)].id;
    patch({ chapters: remaining });
    setActive(nextActive);
    setPicking(undefined);
    setSelectionLen(0);
    setConfirmDeleteChapter(false);
    setNotice("已删除章节，保存草稿后生效。");
  }

  async function deleteCurrentDraft() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`${draftsPath}/${saved.id}/delete`, { revision: saved.revision });
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "草稿删除失败，请重试");
      setConfirmDeleteDraft(false);
    } finally {
      setBusy(false);
    }
  }

  function trackSelection(element: HTMLTextAreaElement) {
    const start = element.selectionStart;
    const end = element.selectionEnd;
    carets.current[active] = [start, end];
    setSelectionLen(Math.max(0, end - start));
  }

  function insertMarkdown(snippet: string) {
    if (busy) return;
    const input = materialInput.current;
    const current = chapter.markdown;
    const [start, end] = input
      ? [input.selectionStart, input.selectionEnd]
      : carets.current[active] ?? [current.length, current.length];
    const next = current.slice(0, start) + snippet + current.slice(end);
    if (next.length > 16000) return;
    edit({ markdown: next });
    const caret = start + snippet.length;
    carets.current[active] = [caret, caret];
    setSelectionLen(0);
    requestAnimationFrame(() => {
      materialInput.current?.focus({ preventScroll: true });
      materialInput.current?.setSelectionRange(caret, caret);
    });
  }

  function reorder(id: string, position: number) {
    const chapters = [...document.chapters];
    const from = chapters.findIndex((entry) => entry.id === id);
    if (from < 0 || position === from || position < 0 || position >= chapters.length) return;
    const [moved] = chapters.splice(from, 1);
    chapters.splice(position, 0, moved);
    patch({ chapters });
    setNotice(`${name(moved, from)}已移至第 ${position + 1} 章。`);
  }

  function dropPosition(event: React.DragEvent<HTMLLIElement>, position: number) {
    const box = event.currentTarget.getBoundingClientRect();
    return position + Number(event.clientY >= box.top + box.height / 2);
  }

  async function persist(andClose = false) {
    if (busy) return;
    const prevFocused = !andClose && window.document.activeElement instanceof HTMLElement
      ? window.document.activeElement
      : null;
    restoreFocusAfterSave.current = prevFocused
      ? {
          element: prevFocused,
          selection:
            prevFocused instanceof HTMLTextAreaElement || prevFocused instanceof HTMLInputElement
              ? ([prevFocused.selectionStart, prevFocused.selectionEnd] as const)
              : null,
        }
      : null;
    setBusy(true);
    setSaving(true);
    setError("");
    try {
      const result: Draft = await api(`${draftsPath}/${saved.id}`, { revision: saved.revision, document });
      setSaved(result);
      setDocument(result.document);
      setLatest(undefined);
      if (andClose) {
        restoreFocusAfterSave.current = null;
        close();
      } else {
        triggerSaveFeedback(result.revision);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "草稿保存失败，请重试");
    } finally {
      setSaving(false);
      setBusy(false);
    }
  }
  saveShortcut.current = () => {
    if (!trial && dirty && !busy) void persist();
  };

  async function checkLatest() {
    try { setLatest(await api(`${draftsPath}/${saved.id}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法读取草稿，请重试"); }
  }

  function endPicker() {
    setPicking(undefined);
    pickerTrigger.current?.focus();
  }

  const issueText = (cause: unknown) => cause instanceof Error ? cause.message : "暂时不可用，请重试。";
  function reviewState(id: string, value: ReviewState) {
    setReviews((previous) => ({ ...previous, [id]: value }));
  }

  async function chat() {
    const question = chatPrompt.trim();
    if (!question || assistant.pending || realBlocked) return;
    setChatPartial("");
    setChatError("");
    try {
      const history = chatTurns.slice(-4).map(({ question: q, answer: a }) => ({ question: q, answer: a }));
      const reply = await assistant.run({ kind: "chat", mode: assistantMode, question, history }, setChatPartial);
      if (reply.status !== "completed" || !reply.text.trim()) throw new Error(taskError(reply));
      setChatTurns((turns) => [...turns, { question, answer: reply.text, mode: reply.mode, meta: formatAuthorMetrics(reply) }]);
      setChatPrompt("");
    } catch (cause) { setChatError(issueText(cause)); }
    finally { setChatPartial(""); }
  }

  function toggleChat(open: boolean, returnToBody = false) {
    restoreCaret.current = !open && returnToBody;
    setChatOpen(open);
    if (open) {
      setShowOutline(false);
      requestAnimationFrame(() => chatInput.current?.focus());
    } else askButton.current?.focus({ preventScroll: true });
  }

  async function prepareReview(kind: ReviewRequest["kind"]) {
    const id = active;
    if (dirty) {
      reviewState(id, { ...reviews[id], error: "请先保存草稿，再发送本章材料。" });
      return;
    }
    const selection = carets.current[id];
    const excerpt = selection && selection[0] !== selection[1] ? chapter.markdown.slice(...selection) : "";
    if (excerpt.length > 4000) {
      reviewState(id, { ...reviews[id], error: "选区超过 4000 字，请缩短后重试。" });
      return;
    }
    const request: ReviewRequest = { kind, mode: assistantMode, chapterId: id, revision: saved.revision, excerpt, intent: reviewIntent[id] ?? "" };
    try {
      const materials: ReviewInput = await api(`${draftsPath}/${saved.id}/prepare-review`, request);
      reviewState(id, { request, materials });
    } catch (cause) { reviewState(id, { ...reviews[id], error: issueText(cause) }); }
  }

  async function requestReview(state: ReviewState) {
    if (!state.request || assistant.pending || realBlocked) return;
    const id = state.request.chapterId;
    const outgoing: ReviewRequest = { ...state.request, mode: assistantMode };
    setReviewPending(id);
    reviewState(id, { ...state, request: outgoing, reply: undefined, error: undefined });
    try {
      const reply = await assistant.run(outgoing);
      if (reply.status !== "completed" || !reply.result) throw new Error(taskError(reply));
      reviewState(id, { ...state, request: outgoing, reply });
    } catch (cause) { reviewState(id, { ...state, request: outgoing, error: issueText(cause) }); }
    finally { setReviewPending(undefined); }
  }

  async function adopt(state: ReviewState) {
    if (!state.reply || state.reply.mode === "simulated" || busy || dirty || state.reply.context.version !== saved.revision) return;
    const id = active;
    setBusy(true);
    try {
      const result: Draft = await api(`${draftsPath}/${saved.id}/adopt`, {
        runId: state.reply.runId, chapterId: id, revision: saved.revision,
      });
      setSaved(result);
      setDocument(result.document);
      setPublication(undefined);
      reviewState(id, {});
      triggerSaveFeedback(result.revision, chapter.exercise ? "已替换本章原题，并保存草稿。" : "已加入本章，并保存草稿。");
    } catch (cause) { reviewState(id, { ...state, error: issueText(cause) }); }
    finally { setBusy(false); }
  }

  function jumpToMaterial(quote?: string) {
    const input = materialInput.current;
    if (!input) return;
    input.focus();
    const start = quote ? chapter.markdown.indexOf(quote) : -1;
    if (start >= 0 && quote) input.setSelectionRange(start, start + quote.length);
  }

  async function publish(confirm = false) {
    if (busy || dirty) return;
    setBusy(true);
    setError("");
    try {
      if (confirm) {
        const wasPublished = Boolean(saved.publishedId);
        const result: Draft = await api(`${draftsPath}/${saved.id}/publish`, {
          revision: saved.revision, token: publication?.token,
        });
        setSaved(result);
        setDocument(result.document);
        setPublication(undefined);
        setNotice(wasPublished ? "已发布课程已更新。" : "课程已发布到本机。");
      } else {
        setPublication(await api(`${draftsPath}/${saved.id}/publication`, { revision: saved.revision }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发布失败，请重试");
    } finally { setBusy(false); }
  }

  function closeSettings() {
    setSettingsOpen(false);
    setConfirmDeleteDraft(false);
    settingsButton.current?.focus({ preventScroll: true });
  }

  function openSettings() {
    setPicking(undefined);
    setConfirmDeleteDraft(false);
    setMaterialExpanded(Boolean(document.material.trim()));
    setSettingsOpen(true);
    requestAnimationFrame(() => settingsHeading.current?.focus({ preventScroll: true }));
  }

  function locateIssue(issue: Issue) {
    if (issue.chapterId) {
      setSettingsOpen(false);
      select(issue.chapterId);
    } else {
      setPicking(undefined);
      setSettingsOpen(true);
    }
    if (issue.field === "exercise") {
      const first = document.chapters.find((entry) => entry.id === issue.chapterId);
      if (first && !first.exercise) {
        patch({ chapters: document.chapters.map((entry) => entry === first ? { ...entry, exercise: emptyQuestion } : entry) });
      }
    }
    requestAnimationFrame(() => fields.current[`${issue.chapterId ?? "course"}/${issue.field === "exercise" ? "prompt" : issue.field}`]?.focus());
  }

  function field(owner: string, key: string) {
    return (element: HTMLElement | null) => { fields.current[`${owner}/${key}`] = element; };
  }

  const patchExercise = (partial: Partial<Question>) =>
    edit({ exercise: { ...emptyQuestion, ...(chapter.exercise ?? {}), ...partial } });

  const activeExerciseKind = questionKind(chapter.exercise);
  const currentPythonTest = pythonTests[active];

  async function runDraftPythonTest(trusted = false) {
    const exercise = chapter.exercise;
    if (!exercise || questionKind(exercise) !== "python_code" || currentPythonTest?.running) return;
    const code = exercise.answer.trim() ? exercise.answer : (exercise.starterCode ?? "");
    const testCode = exercise.testCode ?? "";
    const chapterId = active;
    if (!code.trim() || !testCode.trim()) {
      setPythonTests((prev) => ({
        ...prev,
        [chapterId]: { running: false, result: undefined, error: "请先填写初始代码（或参考实现）与测试脚本后再试跑。" },
      }));
      return;
    }
    if (!trusted && !pythonTestTrusted) {
      setPythonConfirmOpen(true);
      return;
    }
    if (trusted) {
      setPythonTestTrusted(true);
      setPythonConfirmOpen(false);
    }
    setPythonTests((prev) => ({ ...prev, [chapterId]: { running: true, result: undefined, error: "" } }));
    try {
      const result: CheckResult = await api(`${draftsPath}/${saved.id}/test-python`, {
        code,
        testCode,
        trustedCustomTest: true,
      });
      setPythonTests((prev) => ({ ...prev, [chapterId]: { running: false, result, error: "" } }));
    } catch (cause) {
      setPythonTests((prev) => ({
        ...prev,
        [chapterId]: { running: false, result: undefined, error: issueText(cause) },
      }));
    }
  }

  function switchTrial(next: boolean) {
    if (next === trial) return;
    if (next) {
      editScroll.current = { pane: chapterPane.current?.scrollTop ?? 0, win: window.scrollY };
      if (chatOpen) toggleChat(false);
      if (settingsOpen) setSettingsOpen(false);
      setConfirmDeleteChapter(false);
      setConfirmDeleteDraft(false);
      setPicking(undefined);
      if (chapterPane.current) chapterPane.current.scrollTop = 0;
      window.scrollTo(0, 0);
    }
    setTrial(next);
    if (!next) requestAnimationFrame(() => {
      if (chapterPane.current) chapterPane.current.scrollTop = editScroll.current.pane;
      window.scrollTo(0, editScroll.current.win);
      trialTrigger.current?.focus({ preventScroll: true });
    });
  }

  return <main className={"author" + (chatPresent ? " author-chat-open" : "") + (trial ? " author-trial" : "")}
    onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      if (settingsOpen) { event.preventDefault(); closeSettings(); }
      else if (picking) { event.preventDefault(); endPicker(); }
      else if (chatOpen) { event.preventDefault(); toggleChat(false); }
      else if (showOutline) { setShowOutline(false); outlineButton.current?.focus(); }
    }}>
    <header className="author-header">
      <span className="brand author-brand" tabIndex={-1} ref={heading}><span className="brand-mark" aria-hidden="true" />DevLearn</span>
      <span className="author-header-divider" aria-hidden="true" />
      <button className="author-back" disabled={busy} onClick={() => dirty ? setLeaving(true) : close()}>
        <span aria-hidden="true">←</span> 返回课程与内容
      </button>
      <div className="author-top-actions">
        <span
          className="author-status"
          role="status"
          data-dirty={dirty}
          data-saved={!trial && !dirty && justSaved ? "recent" : !trial && !dirty && lastSavedAt ? "settled" : undefined}
        >
          {trial
            ? "正在试学"
            : saving
              ? "正在保存草稿…"
              : notice || (dirty ? "有未保存编辑" : lastSavedAt ? `草稿已保存 · ${lastSavedAt}` : "尚未修改")}
        </span>
        {!trial && <button className="author-settings-toggle" ref={settingsButton} aria-expanded={settingsOpen}
          onClick={() => settingsOpen ? closeSettings() : openSettings()}>课程设置</button>}
        {!trial && <button className="author-ask" ref={askButton} aria-expanded={chatOpen}
          onClick={() => toggleChat(!chatOpen)}><span aria-hidden="true">✧</span> 问 Agent</button>}
        {!trial && <div className="author-save-actions">
          <button
            className={
              saveButtonReceipt && !dirty
                ? "author-save-btn is-saved"
                : !saved.publishedId || dirty
                  ? "primary author-save-btn"
                  : "author-save-btn"
            }
            aria-label="保存草稿"
            disabled={!dirty || busy || Boolean(picking)}
            onClick={() => void persist()}
          >
            {saving ? "保存中…" : saveButtonReceipt && !dirty ? "✓ 已保存" : "保存草稿"}
          </button>
          <button disabled={busy} onClick={() => dirty ? setNotice("请先保存草稿，再检查发布条件。") : void publish()}>
            {saved.publishedId ? "更新已发布课程" : "发布到本机"}
          </button>
          {saved.publishedId && <button className="primary" disabled={busy} onClick={() => void learn(saved.publishedId!).catch((cause: Error) => setError(cause.message))}>开始学习</button>}
        </div>}
      </div>
    </header>
    {leaving && <section className="author-alert" aria-label="处理未保存编辑">
      <p>离开前怎样处理未保存的编辑？</p>
      <div className="actions">
        <button disabled={busy} onClick={() => void persist(true)}>保存后离开</button>
        <button disabled={busy} onClick={close}>舍弃未保存编辑</button>
        <button onClick={() => setLeaving(false)}>继续编辑</button>
      </div>
    </section>}
    {error && <section className="author-alert">
      <p role="alert">{error}</p>
      <button disabled={busy} onClick={() => void checkLatest()}>查看最新修订</button>
      {latest && <div>
        <p>最新修订 {latest.revision} · {latest.document.title || "未命名阅读课"}</p>
        <p>{latest.document.chapters.map((entry, position) => name(entry, position)).join("、")}</p>
        <button onClick={() => {
          setSaved(latest); setLatest(undefined); setError("");
          setNotice("已保留当前编辑。再点保存可覆盖最新修订。");
        }}>保留我的编辑以重新保存</button>
      </div>}
    </section>}
    {publication && <section className="author-alert author-publish-card" data-state={publication.issues.length ? "issues" : "ready"} aria-label="发布检查">
      {publication.issues.length ? <>
        <div className="author-publish-head">
          <h2>补齐以下 <span className="author-publish-count">{publication.issues.length}</span> 项必填后即可发布</h2>
          <button type="button" className="author-publish-dismiss" disabled={busy} onClick={() => setPublication(undefined)}>返回草稿</button>
        </div>
        <ul className="author-publish-issues">{publication.issues.map((issue) => <li key={`${issue.chapterId}/${issue.field}`}>
          <button type="button" className="author-publish-issue" onClick={() => locateIssue(issue)}>
            <span className="author-publish-issue-text">{issue.message}</span>
            <span className="author-publish-issue-go" aria-hidden="true">去填写 →</span>
          </button>
        </li>)}</ul>
      </> : <div className="author-publish-ready">
        <div className="author-publish-ready-info">
          <h2>{saved.publishedId ? "确认更新已发布课程" : "确认发布到本机"}</h2>
          <p>{publication.pack?.title} · {document.chapters.length} 章 · 版本 {publication.pack?.version}</p>
        </div>
        <div className="author-publish-ready-actions">
          <button className="primary" disabled={busy} onClick={() => void publish(true)}>
            {saved.publishedId ? "确认更新发布" : "确认发布"}
          </button>
          <button type="button" className="author-publish-dismiss" disabled={busy} onClick={() => setPublication(undefined)}>返回草稿</button>
        </div>
      </div>}
    </section>}
    <div className="author-body" data-chatting={chatPresent}>
      {saveToast && !trial && (
        <div className="author-save-toast" role="status" aria-live="polite" key={saveToast.id}>
          <span className="author-save-toast-icon" aria-hidden="true">✓</span>
          <span>草稿已保存（修订 #{saveToast.revision} · {saveToast.time}）</span>
        </div>
      )}
      <nav className={"author-outline" + (showOutline ? " open" : "")} aria-label="编课章节">
        <div className="author-outline-head">
          <div className="author-course-title">{document.title || "新建阅读课"}</div>
          <div className="author-contents-label">
            <span>章节目录</span>
            <small>{String(document.chapters.length).padStart(2, "0")}</small>
          </div>
          <div className="author-course-progress" role="progressbar" aria-label="章节完成度"
            aria-valuenow={document.chapters.length ? Math.round((document.chapters.filter((entry) => entry.title.trim() && entry.markdown.trim()).length / document.chapters.length) * 100) : 0}
            aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${document.chapters.length ? Math.round((document.chapters.filter((entry) => entry.title.trim() && entry.markdown.trim()).length / document.chapters.length) * 100) : 0}%` }} />
          </div>
        </div>
        <ol ref={outline} onKeyDown={(event) => {
          if (!["ArrowUp", "ArrowDown"].includes(event.key) || !(event.target instanceof HTMLElement) ||
            !event.target.matches(".author-outline-row button")) return;
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".author-outline-row button"));
          const next = buttons.indexOf(event.target as HTMLButtonElement) + (event.key === "ArrowUp" ? -1 : 1);
          if (buttons[next]) { event.preventDefault(); buttons[next].focus(); }
        }} onDragOver={(event) => { if (dragging) event.preventDefault(); }}>
          {document.chapters.map((entry, position) => <li key={entry.id}
            data-active={active === entry.id || undefined}
            data-drop={dropAt === position ? "before" : dropAt === position + 1 && position === document.chapters.length - 1 ? "after" : undefined}
            onDragOver={(event) => {
              if (!dragging) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setDropAt(dropPosition(event, position));
            }} onDrop={(event) => {
              event.preventDefault();
              const id = event.dataTransfer.getData("text/plain");
              if (dragging && id === dragging) {
                const insertion = dropPosition(event, position);
                const from = document.chapters.findIndex((item) => item.id === id);
                reorder(id, insertion - Number(from < insertion));
              }
              setDragging(undefined); setDropAt(undefined);
            }}>
            <div className="author-outline-row">
              <span hidden={trial} draggable={!trial && !busy} className="author-handle" title="拖动排序" aria-hidden="true" onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", entry.id); setDragging(entry.id);
              }} onDragEnd={() => { setDragging(undefined); setDropAt(undefined); }}>⠿</span>
              <button data-chapter-active={active === entry.id} aria-current={active === entry.id ? "step" : undefined} onClick={() => select(entry.id)}>
                <span className="author-chapter-item-label">
                  <span className="author-chapter-index">{String(position + 1).padStart(2, "0")}</span>
                  <span className="author-chapter-sep">{"\u3000"}</span>
                  <span className="author-chapter-name">{name(entry, position)}</span>
                </span>
                {!entry.markdown?.trim() && <small className="author-missing-badge">缺正文</small>}
              </button>
            </div>
            {!trial && active === entry.id && <div className="author-move">
              <button disabled={!position || busy} onClick={() => reorder(entry.id, position - 1)}><span aria-hidden="true">↑</span> 上移</button>
              <button disabled={position === document.chapters.length - 1 || busy} onClick={() => reorder(entry.id, position + 1)}><span aria-hidden="true">↓</span> 下移</button>
              {document.chapters.length > 1 && <button type="button" className="author-delete-chapter" disabled={busy}
                aria-expanded={confirmDeleteChapter}
                onClick={() => isChapterEmpty(entry) ? removeChapter(entry.id) : setConfirmDeleteChapter((value) => !value)}>
                删除本章
              </button>}
            </div>}
            {!trial && active === entry.id && confirmDeleteChapter && document.chapters.length > 1 && (
              <div className="author-inline-confirm" role="group" aria-label="确认删除本章">
                <p>删除「{name(entry, position)}」？保存草稿后生效。</p>
                <div className="actions">
                  <button type="button" className="danger" disabled={busy} onClick={() => removeChapter(entry.id)}>确认删除本章</button>
                  <button type="button" disabled={busy} onClick={() => setConfirmDeleteChapter(false)}>取消</button>
                </div>
              </div>
            )}
          </li>)}</ol>
        <button className="author-add-chapter" hidden={trial} disabled={busy || document.chapters.length >= 12} onClick={() => {
          const id = "chapter-" + crypto.randomUUID().replaceAll("-", "");
          patch({ chapters: [...document.chapters, { id, title: "", objective: "", markdown: "" }] });
          select(id);
          requestAnimationFrame(() => titleInput.current?.focus());
        }}><span aria-hidden="true">+</span> 添加章节</button>
      </nav>
      <section className="author-chapter" ref={chapterPane} aria-label={trial ? "试学章节" : "编辑本章"}>
        <div className="author-measure">
        <div className="author-modes">
          <button ref={trialBack} aria-pressed={!trial} onClick={() => switchTrial(false)}>{trial ? "返回编辑" : "编辑本章"}</button>
          <button ref={trialTrigger} aria-pressed={trial} onClick={() => switchTrial(true)}>试学本章</button>
          {!trial && <ul className="author-readiness" aria-label="本章完成项">
            {([
              ["标题", Boolean(chapter.title.trim()), false],
              ["正文", Boolean(chapter.markdown.trim()), false],
              ["目标", Boolean(chapter.objective.trim()), true],
              ["自测", isExerciseComplete(chapter.exercise), true],
            ] as const).map(([label, done, optional]) => (
              <li
                key={label}
                data-done={done}
                data-optional={optional || undefined}
                title={optional ? `${label}（可选）` : `${label}（必填）`}
              >
                <i aria-hidden="true" />
                {label}
                {optional && <small className="author-readiness-opt">可选</small>}
              </li>
            ))}
          </ul>}
          <button className="author-outline-toggle" ref={outlineButton} onClick={() => setShowOutline(!showOutline)}
            aria-expanded={showOutline}>章节目录 <span aria-hidden="true">☰</span></button>
        </div>
        {trial ? <>
          <div className="author-chapter-number">第 {index + 1} 章</div>
          <h1 className="author-trial-title">{chapter.title || "未命名章节"}</h1>
          {chapter.objective.trim() && <p className="author-trial-objective">{chapter.objective}</p>}
        </> : <>
          <h1 className="author-chapter-number" aria-label={`第 ${index + 1} 章${chapter.title ? ` · ${chapter.title}` : ""}`}>第 {index + 1} 章</h1>
          <div className="author-title">
            <input className="author-title-input" aria-label="章节名称" ref={(element) => { titleInput.current = element; field(active, "title")(element); }}
              disabled={busy} maxLength={80} value={chapter.title} placeholder="输入章节名称（必填）"
              onChange={(event) => edit({ title: event.target.value })} />
            <span className="author-field-tag" data-kind="required">必填</span>
          </div>
          <div className="author-objective">
            <textarea className="author-objective-input" aria-label="本章目标" ref={field(active, "objective")} rows={1}
              disabled={busy} maxLength={200} value={chapter.objective} placeholder="可选：用一句话写明本章学习目标"
              onChange={(event) => edit({ objective: event.target.value })} />
          </div>
        </>}
        <section className="author-tags" aria-label="本章知识点">
          {!trial && (chapter.knowledgeIds ?? []).length === 0 && (
            <span className="author-section-opt">关联知识点（可选）</span>
          )}
          {(chapter.knowledgeIds ?? []).length > 0 && <p>{(chapter.knowledgeIds ?? []).map((id) =>
            <span key={id}>{knowledge?.nodes.find((node) => node.id === id)?.title ?? id}</span>)}</p>}
          {!trial && <button className="author-tags-edit" ref={(element) => { pickerTrigger.current = element; field(active, "knowledgeIds")(element); }}
            disabled={!knowledge || busy}
            onClick={() => { setSettingsOpen(false); setSearch(""); setPicking(chapter.knowledgeIds ?? []); }}>
            <span aria-hidden="true">+</span> 编辑关联
          </button>}
          {knowledgeError && <p role="alert">{knowledgeError} <button onClick={() => setKnowledgeRetry(knowledgeRetry + 1)}>重试读取知识包</button></p>}
        </section>
        {trial ? (
          ([...(chapter.resources ?? []), ...(document.resources ?? [])].length > 0 && (
            <div className="resource-strip" role="region" aria-label="外部参考资源">
              {[...(chapter.resources ?? []), ...(document.resources ?? [])].map((item) => (
                <a
                  key={item.url}
                  className="resource-pill"
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={item.note ? `${item.title} · ${item.note}` : item.url}
                >
                  <span className="resource-pill-kind" data-kind={item.kind}>{resourceKindLabels[item.kind]}</span>
                  <span className="resource-pill-title">{item.title}</span>
                  <span className="resource-pill-ext" aria-hidden="true">↗</span>
                </a>
              ))}
            </div>
          ))
        ) : (
          <ResourceLinksEditor
            label="本章学习链接"
            resources={chapter.resources ?? []}
            disabled={busy}
            onChange={(resources) => edit({ resources })}
          />
        )}
        <ReadingMaterial key={active} material={document.material} markdown={chapter.markdown} />
        {trial ? <article className="author-prose">
          <LessonReading editorial key={active} exercise={chapter.exercise?.prompt.trim() ? chapter.exercise : null}>{chapter.markdown}</LessonReading>
        </article> : <>
        <div className="author-editor-frame">
          <div className="author-editor-bar">
            <div className="author-editor-tools">
              <span className="author-editor-label">
                Markdown 正文 <span className="author-field-tag" data-kind="required">必填</span>
              </span>
              <div className="author-editor-snippets" role="group" aria-label="插入 Markdown 语法">
                {([
                  ["小节", "\n## 小节标题\n"],
                  ["代码", "\n```txt\n示例\n```\n"],
                  ["提示", "\n> 提示："],
                  ["引用", "\n> "],
                ] as const).map(([label, snippet]) => (
                  <button key={label} type="button" disabled={busy}
                    onClick={() => insertMarkdown(snippet)}>{label}</button>
                ))}
              </div>
            </div>
            <div className="author-editor-stats">
              {selectionLen > 0 && <span className="author-selection-pill" data-over={selectionLen > 4000 || undefined} role="status">
                {selectionLen > 4000 ? `已选 ${selectionLen} 字 · 超出 4000 字上限` : `已选 ${selectionLen} 字 · 可按选区拟题`}
              </span>}
              <span className="author-word-count">{chapter.markdown.trim().length} 字</span>
            </div>
          </div>
          <textarea aria-label="本章正文" ref={(element) => { materialInput.current = element; field(active, "markdown")(element); }}
            className="author-material" rows={10} maxLength={16000} value={chapter.markdown} placeholder="输入本章阅读材料（支持 Markdown），选中片段可交给 AI 拟题"
            disabled={busy}
            onSelect={(event) => trackSelection(event.currentTarget)}
            onMouseUp={(event) => trackSelection(event.currentTarget)}
            onKeyUp={(event) => trackSelection(event.currentTarget)}
            onChange={(event) => {
              edit({ markdown: event.target.value });
              setSelectionLen(Math.max(0, event.currentTarget.selectionEnd - event.currentTarget.selectionStart));
            }} />
        </div>
        <fieldset disabled={busy}>
          <section aria-label="编辑本章自测" className="author-question">
            <div className="author-question-head">
              <h3>本章自测 <span className="author-field-tag" data-kind="optional">可选</span></h3>
              {chapter.exercise && (
                <div className="author-question-kind" role="group" aria-label="自测题型">
                  <button
                    type="button"
                    aria-pressed={activeExerciseKind === "short_answer"}
                    onClick={() => {
                      setPythonConfirmOpen(false);
                      patchExercise({ kind: "short_answer" });
                    }}
                  >
                    简答自测
                  </button>
                  <button
                    type="button"
                    aria-pressed={activeExerciseKind === "python_code"}
                    onClick={() => patchExercise({ kind: "python_code" })}
                  >
                    Python 代码题
                  </button>
                </div>
              )}
            </div>
            {chapter.exercise ? (
              activeExerciseKind === "python_code" ? (
                <div className="author-python-question">
                  <label>
                    <span className="author-label-row">题目说明 <span className="author-field-tag" data-kind="required">必填</span></span>
                    <textarea
                      ref={field(active, "prompt")}
                      rows={3}
                      maxLength={1200}
                      value={chapter.exercise.prompt}
                      placeholder="说明要实现的函数名、输入参数与返回要求"
                      onChange={(event) => patchExercise({ prompt: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className="author-label-row">初始代码 <span className="author-field-tag" data-kind="required">必填</span></span>
                    <textarea
                      ref={field(active, "starterCode")}
                      className="author-code-textarea"
                      rows={6}
                      maxLength={16000}
                      spellCheck={false}
                      value={chapter.exercise.starterCode ?? ""}
                      placeholder={"def add(a, b):\n    # 请补全实现\n    raise NotImplementedError\n"}
                      onKeyDown={(event) => handleCodeTabKey(
                        event,
                        chapter.exercise?.starterCode ?? "",
                        16000,
                        (next) => patchExercise({ starterCode: next }),
                      )}
                      onChange={(event) => patchExercise({ starterCode: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className="author-label-row">测试脚本 <span className="author-field-tag" data-kind="required">必填</span></span>
                    <textarea
                      ref={field(active, "testCode")}
                      className="author-code-textarea"
                      rows={6}
                      maxLength={16000}
                      spellCheck={false}
                      value={chapter.exercise.testCode ?? ""}
                      placeholder={"def test_basic():\n    assert add(1, 2) == 3\n"}
                      onKeyDown={(event) => handleCodeTabKey(
                        event,
                        chapter.exercise?.testCode ?? "",
                        16000,
                        (next) => patchExercise({ testCode: next }),
                      )}
                      onChange={(event) => patchExercise({ testCode: event.target.value })}
                    />
                  </label>
                  <label>
                    参考实现（可选，试跑时优先使用）
                    <textarea
                      ref={field(active, "answer")}
                      className="author-code-textarea"
                      rows={4}
                      maxLength={2000}
                      spellCheck={false}
                      value={chapter.exercise.answer}
                      placeholder={"def add(a, b):\n    return a + b\n"}
                      onKeyDown={(event) => handleCodeTabKey(
                        event,
                        chapter.exercise?.answer ?? "",
                        2000,
                        (next) => patchExercise({ answer: next }),
                      )}
                      onChange={(event) => patchExercise({ answer: event.target.value })}
                    />
                  </label>
                  <label>
                    解题思路（可选）
                    <textarea
                      ref={field(active, "rationale")}
                      rows={2}
                      maxLength={2000}
                      value={chapter.exercise.rationale}
                      placeholder="简要说明本题考察的知识点或常见易错点"
                      onChange={(event) => patchExercise({ rationale: event.target.value })}
                    />
                  </label>
                  <div className="actions author-python-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={Boolean(currentPythonTest?.running)}
                      onClick={() => void runDraftPythonTest(false)}
                    >
                      {currentPythonTest?.running ? "试跑中…" : "试跑测试"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!hasExerciseInput(chapter.exercise) || window.confirm("移除本章自测题？")) {
                          setPythonConfirmOpen(false);
                          edit({ exercise: null });
                        }
                      }}
                    >
                      移除自测题
                    </button>
                  </div>
                  {pythonConfirmOpen && !pythonTestTrusted && (
                    <div className="python-trust-banner" role="region" aria-label="确认试跑 Python 测试">
                      <p>将使用本机 Python 在 5 秒限时临时目录试跑测试脚本（优先运行参考实现，留空时运行初始代码），请确认脚本来源可信。</p>
                      <div className="actions">
                        <button type="button" className="primary" onClick={() => void runDraftPythonTest(true)}>
                          确认并试跑
                        </button>
                        <button type="button" onClick={() => setPythonConfirmOpen(false)}>取消</button>
                      </div>
                    </div>
                  )}
                  <CheckResultCard
                    result={currentPythonTest?.result}
                    running={Boolean(currentPythonTest?.running)}
                    error={currentPythonTest?.error ?? ""}
                  />
                </div>
              ) : (
                <>
                  {([
                    ["prompt", "题干", 1200, true],
                    ["answer", "参考答案", 2000, true],
                    ["rationale", "判断依据（可选）", 2000, false],
                  ] as const).map(([key, label, limit, required]) =>
                    <label key={key}>
                      <span className="author-label-row">
                        {label}
                        {required && <span className="author-field-tag" data-kind="required">必填</span>}
                      </span>
                      <textarea ref={field(active, key)} rows={3} maxLength={limit} value={chapter.exercise?.[key] ?? ""}
                        onChange={(event) => patchExercise({ [key]: event.target.value })} />
                    </label>)}
                  <button type="button" onClick={() => {
                    if (!hasExerciseInput(chapter.exercise) || window.confirm("移除本章自测题？")) edit({ exercise: null });
                  }}>移除自测题</button>
                </>
              )
            ) : (
              <div className="actions author-question-empty-actions">
                <button type="button" onClick={() => {
                  edit({ exercise: emptyQuestion });
                  requestAnimationFrame(() => fields.current[`${active}/prompt`]?.focus());
                }}>添加自测题</button>
                <button type="button" onClick={() => {
                  edit({ exercise: { ...emptyQuestion, kind: "python_code" } });
                  requestAnimationFrame(() => fields.current[`${active}/prompt`]?.focus());
                }}>添加 Python 代码题</button>
              </div>
            )}
            <div className="author-review">
              <AuthorModeControl mode={assistantMode} setMode={setAssistantMode}
                disabled={Boolean(assistant.pending)} config={tutorConfig} onOpenSettings={onOpenSettings} />
              <label>出题意图（可选）<input maxLength={500} value={reviewIntent[active] ?? ""}
                onChange={(event) => setReviewIntent({ ...reviewIntent, [active]: event.target.value })} /></label>
              <div className="actions">
                <button disabled={Boolean(assistant.pending)} onClick={() => void prepareReview("draft")}>按本章目标拟题</button>
                {chapter.exercise && activeExerciseKind === "short_answer" && (
                  <button disabled={Boolean(assistant.pending)} onClick={() => void prepareReview("review")}>请 AI 检查这道题</button>
                )}
              </div>
              {reviewPending === active && <div role="status">
                {assistantMode === "real" ? `真实模型（${tutorConfig.providerLabel}）生成中，可能需要 10–30 秒…` : "离线演示检查中…"}
                {" "}
                <button onClick={() => void assistant.cancel().catch((cause) =>
                  reviewState(active, { ...review, error: issueText(cause) }))}>取消拟题</button>
              </div>}
              {review?.error && <p role="alert">{review.error}</p>}
              {review?.materials && !review.reply && reviewPending !== active && <section className="author-alert" aria-label="本次发送的材料">
                <h3>本次发送的材料 · {assistantMode === "real" ? `真实模型（${tutorConfig.providerLabel}）` : "离线演示"}</h3>
                <p>{[review.materials.title, review.materials.objective].filter(Boolean).join(" · ")}</p>
                {review.materials.knowledge.length > 0 && <p>{review.materials.knowledge.join("、")}</p>}
                <div className="self-test-text">{review.materials.material || "本章正文为空。"}</div>
                {review.materials.original && <div className="self-test-text">{Object.values(review.materials.original).join("\n")}</div>}
                {review.materials.intent && <p>{review.materials.intent}</p>}
                <button disabled={dirty || saved.revision !== review.request?.revision || Boolean(assistant.pending) || realBlocked}
                  onClick={() => void requestReview(review)}>确认发送本章材料</button>
                <button onClick={() => reviewState(active, {})}>关闭材料预览</button>
              </section>}
              {review?.reply?.result && <section className="author-alert" aria-label="本章建议">
                <div className="author-review-result-head">
                  <h3>编课建议 · {review.reply.mode === "real" ? `真实模型（${tutorConfig.providerLabel}）` : "离线演示"}</h3>
                  {review.reply.mode === "simulated" && (
                    <span className="author-offline-tag">离线演示 · 不可采纳</span>
                  )}
                </div>
                {formatAuthorMetrics(review.reply) && <small className="author-metrics">{formatAuthorMetrics(review.reply)}</small>}
                <p>{review.reply.result.feedback}</p>
                {review.reply.result.quote && <blockquote>{review.reply.result.quote}</blockquote>}
                <button onClick={() => jumpToMaterial(review.reply?.result?.quote ?? undefined)}>回到材料</button>
                {review.materials?.original && <div><h4>原题</h4><div className="self-test-text">{Object.values(review.materials.original).join("\n")}</div></div>}
                {review.reply.result.exercise && <div><h4>建议题</h4><div className="self-test-text">{Object.values(review.reply.result.exercise).join("\n")}</div></div>}
                {(dirty || saved.revision !== review.reply.context.version) && <p role="status">草稿材料或修订已有变化，请重新核对并生成建议。</p>}
                {review.reply.result.exercise && (
                  <button
                    className="primary"
                    disabled={review.reply.mode === "simulated" || dirty || busy || saved.revision !== review.reply.context.version}
                    onClick={() => void adopt(review)}
                  >
                    {chapter.exercise ? "替换本章原题" : "采纳到本章"}
                  </button>
                )}
                {review.reply.mode === "simulated" && onOpenSettings && (
                  <button type="button" onClick={onOpenSettings}>配置模型</button>
                )}
                <button onClick={() => reviewState(active, {})}>放弃建议</button>
              </section>}
            </div>
          </section>
        </fieldset>
        </>}
        </div>
      </section>
      {settingsOpen && !trial && <aside className="author-settings-drawer" aria-label="课程设置">
        <header>
          <h2 ref={settingsHeading} tabIndex={-1}>课程设置</h2>
          <button type="button" onClick={closeSettings}>关闭设置</button>
        </header>
        <fieldset disabled={busy}>
          <label>
            <span className="author-label-row">课程名称 <span className="author-field-tag" data-kind="required">必填</span></span>
            <input ref={field("course", "title")} maxLength={80} value={document.title} onChange={(e) => patch({ title: e.target.value })} />
          </label>
          <label>课程目标（可选）<textarea ref={field("course", "objective")} maxLength={500} rows={2} value={document.objective} placeholder="可选：简述本课程适合谁学、学完能掌握什么" onChange={(e) => patch({ objective: e.target.value })} /></label>
          <label>内容来源（可选）<input ref={field("course", "source")} maxLength={300} value={document.source} placeholder="可选：留空默认「本机自编课程」" onChange={(e) => patch({ source: e.target.value })} /></label>
          <label>使用说明（可选）<input ref={field("course", "rights")} maxLength={300} value={document.rights} placeholder="可选：留空默认「作者原创学习笔记」" onChange={(e) => patch({ rights: e.target.value })} /></label>
          <details
            className="author-advanced-material"
            open={materialExpanded}
            onToggle={(event) => setMaterialExpanded(event.currentTarget.open)}
          >
            <summary>高级：共享阅读材料（多章共用原稿时使用）</summary>
            <label>
              共享阅读材料（可选）
              <textarea
                maxLength={16000}
                rows={4}
                value={document.material}
                placeholder="仅当多章需要对照同一份共享原稿或轨迹日志时填写"
                onChange={(e) => patch({ material: e.target.value })}
              />
            </label>
          </details>
          <label>知识包<select value={document.knowledgePack} onChange={(e) => {
            const pack = packs.find((item) => item.kind === "knowledge" && item.id === e.target.value);
            if (!pack) return;
            if (document.chapters.some((item) => item.knowledgeIds?.length) &&
                !window.confirm("切换知识包会清除各章原有关联。继续切换？")) return;
            setPicking(undefined);
            patch({ knowledgePack: pack.id, knowledgeVersion: pack.version,
              chapters: document.chapters.map((item) => ({ ...item, knowledgeIds: [] })) });
          }}>{packs.filter((entry) => entry.kind === "knowledge").map((entry) =>
            <option key={entry.id} value={entry.id}>{entry.title} · {entry.version}</option>)}</select></label>
          <ResourceLinksEditor
            label="课程学习链接"
            resources={document.resources ?? []}
            disabled={busy}
            onChange={(resources) => patch({ resources })}
          />
        </fieldset>
        {!saved.publishedId && <div className="author-danger-zone">
          <h3>删除草稿</h3>
          {confirmDeleteDraft ? <div className="inline-confirm" role="group" aria-label="确认删除当前草稿">
            <p>确认删除当前草稿？删除后无法恢复。{dirty ? "未保存的编辑也会一并丢失。" : ""}</p>
            <div className="actions">
              <button type="button" className="danger" disabled={busy} onClick={() => void deleteCurrentDraft()}>确认删除草稿</button>
              <button type="button" disabled={busy} onClick={() => setConfirmDeleteDraft(false)}>取消删除</button>
            </div>
          </div> : <button type="button" className="danger-ghost" disabled={busy} onClick={() => setConfirmDeleteDraft(true)}>
            删除这份草稿
          </button>}
        </div>}
      </aside>}
      {picking && <aside className="author-picker" aria-label="选择知识点" onKeyDown={(event) => {
        if (event.key === "Escape") endPicker();
      }}>
        <h2>第 {index + 1} 章 · {name(chapter, index)}</h2>
        <label>搜索知识点<input ref={searchInput} type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        <div className="author-picker-list">{knowledge?.nodes.filter((node) =>
          picking.includes(node.id) || node.title.toLowerCase().includes(search.trim().toLowerCase()),
        ).map((node) => <label key={node.id}>
          <input type="checkbox" checked={picking.includes(node.id)} onChange={(e) => setPicking(e.target.checked
            ? [...picking, node.id] : picking.filter((id) => id !== node.id))} />{node.title}
        </label>)}</div>
        <div className="actions">
          <button className="primary" onClick={() => { edit({ knowledgeIds: picking }); endPicker(); }}>应用到本章（{picking.length}）</button>
          <button onClick={endPicker}>取消关联编辑</button>
        </div>
      </aside>}
      <div className="author-chat-shell" data-visible={chatPresent} ref={chatPanel} hidden={!chatPresent} inert={!chatOpen}>
      {!trial && <AuthorChatPanel turns={chatTurns} prompt={chatPrompt} setPrompt={setChatPrompt} answer={chatPartial}
        pending={assistant.pending === "chat"} error={chatError} input={chatInput} send={() => void chat()}
        cancel={() => void assistant.cancel().catch((cause) => setChatError(issueText(cause)))} close={() => toggleChat(false, true)}
        mode={assistantMode} setMode={setAssistantMode} modeDisabled={Boolean(assistant.pending)}
        config={tutorConfig} realBlocked={realBlocked} onOpenSettings={onOpenSettings} />}
      </div>
    </div>
  </main>;
}
