import { useUnsavedEdits, type EditGuard } from "./useHashRoute";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Knowledge } from "./Graph";
import type { Pack } from "./LocalContent";
import type { components } from "./schema";
import { LessonReading, SelfTest } from "./LessonReading";
import { ResourceLinksEditor, resourceKindLabels } from "./ResourceLinks";
import {
  AuthorChatPanel, buildAuthorChatContext, formatAuthorMetrics, readStoredAssistantMode, taskError, useAuthorTask, writeStoredAssistantMode,
  type AssistantMode, type AuthorTutorConfig, type ChatEntry,
} from "./AuthorAssistant";
import { ChapterAiAssist } from "./ChapterAiAssist";
import { ReadingMaterial, useAuthorPanel, useChapterMarker } from "./AuthorPresentation";
import "./author.css";

export type Draft = components["schemas"]["DraftView"];
type Document = Draft["document"];
type Chapter = Document["chapters"][number];
type Question = NonNullable<Chapter["exercise"]>;
type Publication = components["schemas"]["PublicationPreview"];
type Issue = Publication["issues"][number];

const draftsPath = "/author/drafts";
const emptyQuestion: Question = { prompt: "", answer: "" };
const isExerciseComplete = (question?: Question | null) => Boolean(question?.prompt.trim());
function formatSavedTime(date = new Date()) {
  return date.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
}
const hasExerciseInput = (question?: Question | null) =>
  Boolean(question && (question.prompt.trim() || (question.answer ?? "").trim()));

export function Author({ guard, requestLeave, initial, packs, close, learn, onExportPublished, settingsVersion = 0, onOpenSettings }: {
  guard: EditGuard;
  requestLeave: (action: () => void) => void;
  initial: Draft;
  packs: Pack[];
  close: () => void;
  learn: (id: string) => Promise<void>;
  onExportPublished: (zoneId: string, courseId: string, trigger: HTMLElement) => void;
  settingsVersion?: number;
  onOpenSettings?: () => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [publishedCourse, setPublishedCourse] = useState<{ zoneId: string; id: string; updated: boolean }>();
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
  const [assistantMode, setAssistantMode] = useState<AssistantMode>(() => readStoredAssistantMode());
  const assistantModeTouched = useRef(false);
  const [tutorConfig, setTutorConfig] = useState<AuthorTutorConfig>({
    providerLabel: "DoCode",
    modelId: "deepseek-v4.1-flash",
    credentialConfigured: null,
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chapterAiOpen, setChapterAiOpen] = useState(false);
  const [exercisePreview, setExercisePreview] = useState(false);
  const [materialExpanded, setMaterialExpanded] = useState(() => Boolean(initial.document.material.trim()));
  const [selectionRange, setSelectionRange] = useState<[number, number] | null>(null);
  const [confirmDeleteChapter, setConfirmDeleteChapter] = useState(false);
  const [confirmDeleteDraft, setConfirmDeleteDraft] = useState(false);
  const chatInput = useRef<HTMLTextAreaElement>(null);
  const chatPanel = useRef<HTMLDivElement>(null);
  const chatIncludeContext = useRef(true);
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
  const chapterChecks = document.chapters.map(entry => ({
    title: Boolean(entry.title.trim()), markdown: Boolean(entry.markdown.trim()),
    objective: Boolean(entry.objective.trim()), knowledgeIds: Boolean(entry.knowledgeIds?.length),
    exercise: isExerciseComplete(entry.exercise),
  }));
  const readyChapters = chapterChecks.filter(check => check.title && check.markdown).length;
  const readingProgress = Math.round(readyChapters / document.chapters.length * 100);
  const checklist = [
    { key: "reading" as const, label: "正文齐备", count: readyChapters, first: chapterChecks.findIndex(check => !check.title || !check.markdown) },
    ...([["本章目标", "objective"], ["关联知识点", "knowledgeIds"], ["自测", "exercise"]] as const)
      .map(([label, key]) => ({
        key, label, count: chapterChecks.filter(check => check[key]).length,
        first: chapterChecks.findIndex(check => !check[key]),
      })),
  ];
  const name = (entry: Chapter, position: number) => entry.title || `第 ${position + 1} 章`;

  function chooseAssistantMode(next: AssistantMode) {
    assistantModeTouched.current = true;
    setAssistantMode(next);
    writeStoredAssistantMode(next);
  }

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
          if (!loaded.credentialConfigured && !assistantModeTouched.current) {
            setAssistantMode("simulated");
          }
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
  useUnsavedEdits(guard, dirty, busy, () => persist(true));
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
    setPublishedCourse(undefined);
  }

  function edit(data: Partial<Chapter>) {
    setDocument((previous) => ({ ...previous, chapters: previous.chapters.map((entry) =>
      entry.id === active ? { ...entry, ...data } : entry) }));
    clearSaveFeedback();
    setNotice("");
    setPublication(undefined);
    setPublishedCourse(undefined);
  }

  function select(id: string) {
    clearSelection();
    setActive(id);
    setPicking(undefined);
    setConfirmDeleteChapter(false);
    setExercisePreview(false);
    setShowOutline(false);
    if (showOutline) outlineButton.current?.focus();
  }

  function locateMissing(order: number, key: (typeof checklist)[number]["key"]) {
    const entry = document.chapters[order];
    const question = entry.exercise;
    let target: string = key;
    if (key === "reading") target = entry.title.trim() ? "markdown" : "title";
    if (key === "exercise") {
      target = !question ? "addExercise" : "prompt";
    }
    switchTrial(false);
    select(entry.id);
    requestAnimationFrame(() => fields.current[`${entry.id}/${target}`]?.focus());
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
    clearSelection(id);
    setActive(nextActive);
    setPicking(undefined);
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

  function clearSelection(removeId?: string) {
    if (removeId) delete carets.current[removeId];
    const prev = carets.current[active];
    if (prev && prev[1] > prev[0]) carets.current[active] = [prev[1], prev[1]];
    setSelectionRange(null);
  }
  function trackSelection(element: HTMLTextAreaElement) {
    const { selectionStart: start, selectionEnd: end } = element;
    carets.current[active] = [start, end];
    setSelectionRange((prev) => (end > start ? (prev && prev[0] === start && prev[1] === end ? prev : [start, end]) : null));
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
    setSelectionRange(null);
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
      if (!andClose) triggerSaveFeedback(result.revision);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "草稿保存失败，请重试";
      setError(message);
      return message;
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

  const selectionLen = selectionRange ? Math.max(0, selectionRange[1] - selectionRange[0]) : 0;
  const chatSelection = selectionRange ? chapter.markdown.slice(selectionRange[0], selectionRange[1]) : "";
  const liveChatContext = buildAuthorChatContext(document, index, chatSelection);

  async function chat(includeContext: boolean) {
    const question = chatPrompt.trim();
    if (!question || assistant.pending || realBlocked) return;
    setChatPartial("");
    setChatError("");
    try {
      const history = chatTurns.slice(-4).map(({ question: q, answer: a }) => ({ question: q, answer: a }));
      const reply = await assistant.run(
        { kind: "chat", mode: assistantMode, question, history, ...(includeContext ? { context: liveChatContext } : {}) },
        setChatPartial,
      );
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

  async function publish(confirm = false) {
    if (busy || dirty) return;
    setBusy(true);
    setError("");
    setPublishedCourse(undefined);
    setNotice("");
    try {
      if (confirm) {
        const wasPublished = Boolean(saved.publishedId);
        const result: Draft = await api(`${draftsPath}/${saved.id}/publish`, {
          revision: saved.revision, token: publication?.token,
        });
        setSaved(result);
        setDocument(result.document);
        setPublication(undefined);
        if (result.publishedId) setPublishedCourse({
          zoneId: result.document.knowledgePack, id: result.publishedId, updated: wasPublished,
        });
      } else {
        setPublication(await api(`${draftsPath}/${saved.id}/publication`, { revision: saved.revision }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发布失败，请重试");
    } finally { setBusy(false); }
  }

  function startLearning(id: string) {
    requestLeave(() => void learn(id).catch((cause: Error) => setError(cause.message)));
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

  function switchTrial(next: boolean) {
    if (next === trial) return;
    if (next) {
      editScroll.current = { pane: chapterPane.current?.scrollTop ?? 0, win: window.scrollY };
      if (chatOpen) toggleChat(false);
      if (settingsOpen) setSettingsOpen(false);
      if (chapterAiOpen) setChapterAiOpen(false);
      setConfirmDeleteChapter(false);
      setConfirmDeleteDraft(false);
      setPicking(undefined);
      clearSelection();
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
      <button className="author-back" disabled={busy} onClick={() => requestLeave(close)}>
        <span aria-hidden="true">←</span> 返回课程与内容
      </button>
      <div className="author-top-actions">
        {(!publishedCourse || trial) && <span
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
        </span>}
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
          {saved.publishedId && !publishedCourse && <button className="primary" disabled={busy}
            onClick={() => startLearning(saved.publishedId!)}>开始学习</button>}
        </div>}
      </div>
    </header>
    {!trial && publishedCourse && !dirty && (
      <div className="author-alert author-publish-receipt">
        <p role="status"><span>{publishedCourse.updated ? "已发布课程已更新。" : "课程已发布到本机。"}</span> 分享给他人需导出专区包。</p>
        <div className="actions">
          <button type="button" disabled={busy} onClick={event =>
            onExportPublished(publishedCourse.zoneId, publishedCourse.id, event.currentTarget)}>导出专区包</button>
          <button type="button" disabled={busy} className="primary" onClick={() => startLearning(publishedCourse.id)}>开始学习</button>
        </div>
      </div>
    )}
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
          <div className="author-course-progress" role="progressbar" aria-label="正文齐备"
            aria-valuetext={`${readyChapters} / ${document.chapters.length} 章`}
            aria-valuenow={readingProgress}
            aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${readingProgress}%` }} />
          </div>
          {!trial && checklist.some(item => item.first >= 0) && (
            <details className="author-completion-guide">
              <summary>完善建议</summary>
              <ul>{checklist.map(({ key, label, count, first }) => {
                const value = `${label} ${count} / ${document.chapters.length}`;
                return <li key={label}>{first < 0 ? <span>{value}</span>
                  : <button type="button" disabled={busy} onClick={() => locateMissing(first, key)}>
                    {value}<span aria-hidden="true"> →</span>
                  </button>}</li>;
              })}</ul>
              <small>目标、关联和自测均可选。</small>
            </details>
          )}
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
              ["标题", chapterChecks[index].title, false],
              ["正文", chapterChecks[index].markdown, false],
              ["目标", chapterChecks[index].objective, true],
              ["自测", chapterChecks[index].exercise, true],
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
          {!trial && <button
            type="button"
            className={"author-tags-edit author-ai-assist-toggle" + (chapterAiOpen ? " is-active" : "")}
            aria-expanded={chapterAiOpen}
            disabled={!knowledge || busy}
            onClick={() => setChapterAiOpen((open) => !open)}
          >
            <span aria-hidden="true">✧</span> AI 补目标与关联
          </button>}
          {knowledgeError && <p role="alert">{knowledgeError} <button onClick={() => setKnowledgeRetry(knowledgeRetry + 1)}>重试读取知识包</button></p>}
          {!trial && !chapterAiOpen && chapterChecks[index].markdown
            && (!chapterChecks[index].objective || !chapterChecks[index].knowledgeIds)
            && <small className="author-creator-hint">可用「AI 补目标与关联」预览建议。</small>}
        </section>
        {!trial && chapterAiOpen && knowledge && (
          <ChapterAiAssist
            draftId={saved.id}
            revision={saved.revision}
            chapterId={active}
            chapterMarkdown={chapter.markdown}
            currentObjective={chapter.objective}
            existingKnowledgeIds={chapter.knowledgeIds ?? []}
            dirty={dirty}
            saving={saving}
            externalBusy={busy || Boolean(assistant.pending)}
            mode={assistantMode}
            onModeChange={chooseAssistantMode}
            tutorConfig={tutorConfig}
            onOpenSettings={onOpenSettings}
            getSelectionExcerpt={() => {
              const el = materialInput.current;
              if (!el || el.selectionEnd <= el.selectionStart) return "";
              return chapter.markdown.slice(el.selectionStart, el.selectionEnd);
            }}
            onSaveDraft={() => persist()}
            onApply={({ objective, addKnowledgeIds }) => {
              const patchData: Partial<Chapter> = {};
              let objectiveApplied = false;
              if (objective !== undefined) {
                patchData.objective = objective;
                objectiveApplied = true;
              }
              const existing = chapter.knowledgeIds ?? [];
              let addedKnowledgeCount = 0;
              if (addKnowledgeIds.length > 0) {
                const merged = Array.from(new Set([...existing, ...addKnowledgeIds])).slice(0, 30);
                addedKnowledgeCount = Math.max(0, merged.length - existing.length);
                if (addedKnowledgeCount > 0) {
                  patchData.knowledgeIds = merged;
                }
              }
              if (Object.keys(patchData).length > 0) {
                edit(patchData);
                setNotice("已填入 AI 建议（正文未改动），请核对后保存草稿。");
              }
              return { objectiveApplied, addedKnowledgeCount };
            }}
            onClose={() => setChapterAiOpen(false)}
          />
        )}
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
                {selectionLen > 4000 ? `已选 ${selectionLen} 字 · 超出 4000 字上限` : `已选 ${selectionLen} 字 · 可供 AI 补目标与关联`}
              </span>}
              <span className="author-word-count">{chapter.markdown.trim().length} 字</span>
            </div>
          </div>
          <textarea aria-label="本章正文" ref={(element) => { materialInput.current = element; field(active, "markdown")(element); }}
            className="author-material" rows={10} maxLength={16000} value={chapter.markdown} placeholder="输入本章阅读材料（支持 Markdown），选中片段可供 AI 补目标与关联"
            disabled={busy}
            onSelect={(e) => trackSelection(e.currentTarget)} onMouseUp={(e) => trackSelection(e.currentTarget)} onKeyUp={(e) => trackSelection(e.currentTarget)}
            onChange={(e) => { edit({ markdown: e.target.value }); trackSelection(e.currentTarget); }} />
        </div>
        <fieldset disabled={busy}>
          <section aria-label="编辑本章自测" className="author-question">
            <div className="author-question-head">
              <h3>本章自测 <span className="author-field-tag" data-kind="optional">可选</span></h3>
              {chapter.exercise && (
                <div className="author-question-kind" role="group" aria-label="题卡视图">
                  <button
                    type="button"
                    aria-pressed={!exercisePreview}
                    onClick={() => setExercisePreview(false)}
                  >
                    编辑题卡
                  </button>
                  <button
                    type="button"
                    aria-pressed={exercisePreview}
                    onClick={() => setExercisePreview(true)}
                  >
                    预览效果
                  </button>
                </div>
              )}
            </div>
            {chapter.exercise ? (
              exercisePreview ? (
                <div className="author-question-preview">
                  {chapter.exercise.prompt.trim() ? (
                    <SelfTest editorial exercise={chapter.exercise} />
                  ) : (
                    <p className="author-creator-hint">请先填写题目 Markdown 后预览学习者视角效果。</p>
                  )}
                </div>
              ) : (
                <div className="author-question-fields">
                  <div className="author-question-field">
                    <div className="author-label-row">
                      <label htmlFor="author-exercise-prompt">
                        题目（Markdown） <span className="author-field-tag" data-kind="required">必填</span>
                      </label>
                      <span className="author-question-tools">
                        <button
                          type="button"
                          className="author-snippet-btn"
                          onClick={() => {
                            const cur = chapter.exercise?.prompt ?? "";
                            const snippet = (cur.trim() ? "\n\n" : "") + "```python\n# 在此粘贴代码片段\n```\n";
                            if (cur.length + snippet.length <= 4000) patchExercise({ prompt: cur + snippet });
                          }}
                        >
                          插入代码块
                        </button>
                        <small className="author-char-count">{(chapter.exercise.prompt ?? "").length} / 4000</small>
                      </span>
                    </div>
                    <textarea
                      id="author-exercise-prompt"
                      ref={field(active, "prompt")}
                      className="author-markdown-textarea"
                      rows={6}
                      maxLength={4000}
                      value={chapter.exercise.prompt}
                      placeholder={"支持普通 Markdown：可写代码块、代码填空、简答、选择或纠错题。\n例：指出下方函数在空列表输入时会发生什么：\n```python\ndef avg(xs):\n    return sum(xs) / len(xs)\n```"}
                      onChange={(event) => patchExercise({ prompt: event.target.value })}
                    />
                  </div>
                  <div className="author-question-field">
                    <div className="author-label-row">
                      <label htmlFor="author-exercise-answer">参考答案或判分要点（可选 Markdown）</label>
                      <small className="author-char-count">{(chapter.exercise.answer ?? "").length} / 4000</small>
                    </div>
                    <textarea
                      id="author-exercise-answer"
                      ref={field(active, "answer")}
                      className="author-markdown-textarea"
                      rows={4}
                      maxLength={4000}
                      value={chapter.exercise.answer ?? ""}
                      placeholder="可选：填写标准答案、关键判分要点或常见误区；留空即作为开放思考题，学习者仍可请求导师点评。"
                      onChange={(event) => patchExercise({ answer: event.target.value })}
                    />
                  </div>
                  <div className="actions author-question-footer">
                    <button
                      type="button"
                      onClick={() => {
                        if (!hasExerciseInput(chapter.exercise) || window.confirm("移除本章自测题？")) {
                          setExercisePreview(false);
                          edit({ exercise: null });
                        }
                      }}
                    >
                      移除自测题
                    </button>
                    <small className="author-creator-hint">
                      可在右上角「问 Agent」或外部 Agent 中草拟题目，直接复制粘贴到这里。
                    </small>
                  </div>
                </div>
              )
            ) : (
              <div className="actions author-question-empty-actions">
                <button type="button" ref={field(active, "addExercise")} onClick={() => {
                  setExercisePreview(false);
                  edit({ exercise: emptyQuestion });
                  requestAnimationFrame(() => fields.current[`${active}/prompt`]?.focus());
                }}>添加自测题卡</button>
                <small className="author-creator-hint">
                  支持普通 Markdown（含代码块、填空、简答、选择、纠错），参考答案可留空；也可请「问 Agent」或外部 Agent 拟题后直接粘贴。
                </small>
              </div>
            )}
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
        pending={assistant.pending === "chat"} error={chatError} input={chatInput} send={(includeContext) => void chat(includeContext)}
        cancel={() => void assistant.cancel().catch((cause) => setChatError(issueText(cause)))} close={() => toggleChat(false, true)}
        mode={assistantMode} setMode={chooseAssistantMode} modeDisabled={Boolean(assistant.pending)} config={tutorConfig}
        realBlocked={realBlocked} onOpenSettings={onOpenSettings} chapterContext={liveChatContext} chapterDirty={dirty} rawSelection={chatSelection}
        defaultIncludeContext={chatIncludeContext.current} onIncludeContextChange={(next) => { chatIncludeContext.current = next; }} />}
      </div>
    </div>
  </main>;
}
