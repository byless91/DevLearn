import { useEffect, useRef, useState } from "react";
import { useUnsavedEdits, type EditGuard } from "./useHashRoute";
import { api, ApiError } from "./api";
import { ActionMenu } from "./ActionMenu";
import { LessonReading, ReadingSelectionPopover, useReadingSelectionAsk } from "./LessonReading";
import { NodeMaterialAiAssist } from "./NodeMaterialAiAssist";
import { PersonalWikiAssist } from "./PersonalWikiAssist";
import {
  ProjectResourcesPanel,
  ResourceLinksEditor,
  type CourseResource,
  type ProjectDigest,
} from "./ResourceLinks";
import type { components } from "./schema";

export type NodeStudyData = components["schemas"]["NodeStudyView"];
export type NodeMentorContext = components["schemas"]["NodeContextBrief"];
export type FocusNotesRequest = { packId: string; nodeId: string; tick: number };

const nodeTypeMeta: Record<NodeStudyData["type"], { label: string; color: string }> = {
  domain: { label: "领域", color: "#0f766e" },
  concept: { label: "概念", color: "#6d28d9" },
  framework: { label: "框架", color: "#2563eb" },
  library: { label: "库", color: "#2563eb" },
  architecture: { label: "架构", color: "#0284c7" },
  pattern: { label: "模式", color: "#0284c7" },
  tool: { label: "工具与语言", color: "#475569" },
  project: { label: "项目", color: "#c2410c" },
};

export interface NodeStudyRailProps {
  node: NodeStudyData | null;
  loading: boolean;
  onSelectNeighbor: (nodeId: string) => void;
  onOpenLesson: (step: string, project: string, packVersion: string) => void;
}

export function NodeStudyRail({
  node,
  loading,
  onSelectNeighbor,
  onOpenLesson,
}: NodeStudyRailProps) {
  const meta = node ? nodeTypeMeta[node.type] : undefined;

  return (
    <section className="node-rail" aria-label="知识点导航">
      {loading && !node ? (
        <p className="hint" role="status">正在加载知识点…</p>
      ) : node ? (
        <>
          <div className="node-rail-current">
            <div className="node-rail-type">
              <i className="knowledge-pill-dot" style={{ background: meta?.color ?? "#0f766e" }} aria-hidden="true" />
              <span>{meta?.label ?? node.type}</span>
              <span aria-hidden="true">·</span>
              <span>{node.packTitle}</span>
            </div>
            <h2>{node.title}</h2>
          </div>

          {node.neighbors.length > 0 && (
            <div className="node-rail-group">
              <h3>关联知识点（{node.neighbors.length}）</h3>
              <ul className="node-rail-list" aria-label="关联知识点">
                {node.neighbors.map((neighbor) => {
                  const nMeta = nodeTypeMeta[neighbor.type];
                  const dirLabel = neighbor.direction === "outgoing"
                    ? `${neighbor.edgeLabel} →`
                    : `← ${neighbor.edgeLabel}`;
                  return (
                    <li key={`${neighbor.direction}/${neighbor.edgeKind}/${neighbor.id}`}>
                      <button
                        type="button"
                        className="node-rail-neighbor"
                        title={neighbor.reason}
                        onClick={() => onSelectNeighbor(neighbor.id)}
                      >
                        <span className="node-rail-neighbor-title">
                          <i className="knowledge-pill-dot" style={{ background: nMeta.color }} aria-hidden="true" />
                          <span className="node-rail-neighbor-name">{neighbor.title}</span>
                        </span>
                        <small className="node-rail-rel">{dirLabel}</small>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {node.lessons.length > 0 && (() => {
            const completedCount = node.lessons.filter((lesson) => lesson.completed).length;
            return (
              <div className="node-rail-group">
                <h3>
                  {completedCount > 0
                    ? `关联课程（${completedCount} / ${node.lessons.length} 已完成）`
                    : `关联课程（${node.lessons.length}）`}
                </h3>
                <ul className="node-rail-list" aria-label="关联课程">
                  {node.lessons.map((lesson) => (
                    <li key={`${lesson.project}/${lesson.id}`}>
                      <button
                        type="button"
                        className={"node-rail-lesson" + (lesson.completed ? " is-completed" : "")}
                        data-completed={lesson.completed ? "true" : undefined}
                        aria-description={lesson.completed ? "已完成" : undefined}
                        onClick={() => onOpenLesson(lesson.id, lesson.project, lesson.packVersion)}
                      >
                        <span className="node-rail-lesson-title">
                          <span>{lesson.title}</span>
                          {lesson.completed && <span className="node-lesson-done" aria-hidden="true">✓ 已完成</span>}
                        </span>
                        <small>{lesson.projectTitle}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })()}
        </>
      ) : null}
    </section>
  );
}

export interface NodeStudyMainProps {
  guard: EditGuard;
  node: NodeStudyData | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onUpdated: (next: NodeStudyData) => void;
  onDigestChange: (digest: ProjectDigest | null) => void;
  includeFullProjectDigest?: boolean;
  onIncludeFullProjectDigestChange?: (include: boolean) => void;
  onFocusTutor?: () => void;
  onReferenceProjectFile?: (filePath: string) => "added" | "exists" | "full" | "self_check" | "unavailable";
  onQuoteToTutor?: (snippet: string) => void;
  focusNotesRequest?: FocusNotesRequest | null;
  onConsumeFocusNotes?: (tick: number) => void;
  editMaterialRequest?: FocusNotesRequest | null;
  onConsumeEditMaterial?: (tick: number) => void;
  onStartSelfCheck?: () => void;
  restoreNotes?: boolean;
  onNotesTabChange?: (isNotes: boolean) => void;
  settingsVersion?: number;
  onOpenSettings?: () => void;
}

export function NodeStudyMain({
  guard,
  node,
  loading,
  error,
  onRetry,
  onUpdated,
  onDigestChange,
  includeFullProjectDigest,
  onIncludeFullProjectDigestChange,
  onFocusTutor,
  onReferenceProjectFile,
  onQuoteToTutor,
  focusNotesRequest,
  onConsumeFocusNotes,
  editMaterialRequest,
  onConsumeEditMaterial,
  onStartSelfCheck,
  restoreNotes,
  onNotesTabChange,
  settingsVersion = 0,
  onOpenSettings,
}: NodeStudyMainProps) {
  const [activeTab, chooseTab] = useState<"material" | "notes">(restoreNotes ? "notes" : "material");
  function setActiveTab(tab: "material" | "notes") {
    chooseTab(tab);
    onNotesTabChange?.(tab === "notes");
  }
  const [notesHighlighted, setNotesHighlighted] = useState(false);
  const [base, setBase] = useState<Pick<NodeStudyData, "markdown" | "resources" | "revision">>();
  const [personal, setPersonal] = useState(false);
  const editing = Boolean(base);
  const [conflict, setConflict] = useState(false);
  const [draftMarkdown, setDraftMarkdown] = useState("");
  const [draftResources, setDraftResources] = useState<CourseResource[]>([]);
  const [busy, setBusy] = useState(false);
  const [masteryBusy, setMasteryBusy] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState<string>();
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [aiDraftOpen, setAiDraftOpen] = useState(false);
  const [noticeHovered, setNoticeHovered] = useState(false);
  const [noticeFocused, setNoticeFocused] = useState(false);
  const editMaterial = useRef<HTMLButtonElement>(null);
  const resetCancel = useRef<HTMLButtonElement>(null);
  const dirty = Boolean(base && (draftMarkdown !== base.markdown
    || JSON.stringify(draftResources) !== JSON.stringify(base.resources)));
  const chars = [...draftMarkdown].length;
  const bytes = new TextEncoder().encode(draftMarkdown).length;
  const limits = [chars > 32000 && "32000 字符", bytes > 32768 && "UTF-8 32 KiB"].filter(Boolean);
  const sizeError = limits.length ? `正文超过${limits.join("和")}上限，请精简后再保存。` : "";
  useUnsavedEdits(guard, dirty, busy, saveEdit);
  const readingRef = useRef<HTMLElement | null>(null);
  const personalSectionRef = useRef<HTMLElement | null>(null);
  const materialTabRef = useRef<HTMLButtonElement | null>(null);
  const notesTabRef = useRef<HTMLButtonElement | null>(null);
  const consumedFocusTickRef = useRef(0);
  const consumedEditMaterialTickRef = useRef(0);
  const highlightTimerRef = useRef<number | null>(null);
  const focusNotesRef = useRef(focusNotesRequest);
  focusNotesRef.current = focusNotesRequest;
  const readingAsk = useReadingSelectionAsk(
    readingRef,
    Boolean(onQuoteToTutor && !editing && !loading && !error && node),
    `${node?.packId ?? ""}/${node?.nodeId ?? ""}/${editing}/${activeTab}`,
  );

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
  }, []);

  useEffect(() => {
    setBase(undefined);
    setConflict(false);
    setConfirmingReset(undefined);
    setSaveError("");
    setNotice("");
    setAiDraftOpen(false);
    setNotesHighlighted(false);
    const pendingFocus = focusNotesRef.current;
    const matchesPendingFocus = Boolean(
      node
      && pendingFocus
      && pendingFocus.packId === node.packId
      && pendingFocus.nodeId === node.nodeId
      && pendingFocus.tick > consumedFocusTickRef.current,
    );
    if (!matchesPendingFocus) {
      setActiveTab(restoreNotes ? "notes" : "material");
    }
  }, [node?.packId, node?.nodeId]);

  useEffect(() => {
    if (loading || !node || !focusNotesRequest) return;
    if (focusNotesRequest.packId !== node.packId || focusNotesRequest.nodeId !== node.nodeId) return;
    if (focusNotesRequest.tick <= consumedFocusTickRef.current) return;
    consumedFocusTickRef.current = focusNotesRequest.tick;
    onConsumeFocusNotes?.(focusNotesRequest.tick);
    if (editing && dirty) return;
    if (editing) {
      setBase(undefined);
      setSaveError("");
    }
    setActiveTab("notes");
    const reducedMotion = typeof window !== "undefined"
      && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
    setNotesHighlighted(true);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => setNotesHighlighted(false), 650);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const section = personalSectionRef.current;
        if (!section) return;
        const scrollTarget = section.lastElementChild instanceof HTMLElement ? section.lastElementChild : section;
        scrollTarget.scrollIntoView({
          block: "nearest",
          behavior: reducedMotion ? "auto" : "smooth",
        });
      });
    });
  }, [node?.packId, node?.nodeId, loading, focusNotesRequest, editing, dirty, onConsumeFocusNotes]);

  useEffect(() => {
    if (loading || !node || !editMaterialRequest) return;
    if (editMaterialRequest.packId !== node.packId || editMaterialRequest.nodeId !== node.nodeId) return;
    if (editMaterialRequest.tick <= consumedEditMaterialTickRef.current) return;
    consumedEditMaterialTickRef.current = editMaterialRequest.tick;
    onConsumeEditMaterial?.(editMaterialRequest.tick);
    if (editing && dirty) return;
    setPersonal(false);
    setActiveTab("material");
    setDraftMarkdown(node.markdown);
    setDraftResources(node.resources);
    setConfirmingReset(undefined);
    setSaveError("");
    setNotice("");
    setConflict(false);
    setBase(node);
  }, [node, loading, editMaterialRequest, editing, dirty, onConsumeEditMaterial]);

  useEffect(() => {
    if (!notice) {
      setNoticeHovered(false);
      setNoticeFocused(false);
      return;
    }
    if (noticeHovered || noticeFocused) return;
    const timer = window.setTimeout(() => setNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [notice, noticeHovered, noticeFocused]);

  useEffect(() => {
    if (!confirmingReset || busy) return;
    resetCancel.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        setConfirmingReset(undefined);
        editMaterial.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmingReset, busy]);

  if (error) {
    return (
      <div className="operation-alert" role="alert">
        <p>{error}</p>
        <button type="button" onClick={onRetry}>重新加载知识点</button>
      </div>
    );
  }

  if (loading || !node) {
    return <p role="status">正在加载知识点学习页…</p>;
  }

  const meta = nodeTypeMeta[node.type];
  const nodePath = `/knowledge/nodes/${node.packId}/${node.nodeId}`;

  function beginEdit(isPersonal: boolean) {
    setNotice("");
    if (!node) return;
    const source = isPersonal ? node.personal : node;
    setPersonal(isPersonal);
    setActiveTab(isPersonal ? "notes" : "material");
    setDraftMarkdown(source.markdown);
    setDraftResources(source.resources);
    setConfirmingReset(undefined);
    setSaveError("");
    setNotice("");
    setAiDraftOpen(false);
    setConflict(false);
    setBase(source);
  }

  async function saveEdit() {
    if (sizeError) return sizeError;
    if (busy || !base) return "当前无法保存，请稍后重试。";
    setBusy(true);
    setSaveError("");
    setNotice("");
    try {
      const updated: NodeStudyData = await api(
        nodePath,
        { target: personal ? "personal" : "material", revision: base.revision, markdown: draftMarkdown, resources: draftResources },
        "PUT",
      );
      onUpdated(updated);
      setBase(undefined);
      setAiDraftOpen(false);
      setNotice(personal ? "笔记已保存。" : "教材已保存。");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "保存知识点内容失败，请重试";
      setConflict(cause instanceof ApiError && cause.status === 409);
      setSaveError(message);
      return message;
    } finally {
      setBusy(false);
    }
  }

  async function reloadLatest() {
    setBusy(true);
    try {
      onUpdated(await api(nodePath));
      setBase(undefined);
      setConflict(false);
      setSaveError("");
      setConfirmingReset(undefined);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "重新载入失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function resetToDefault() {
    if (busy || !node || !node.hasOverride) return;
    setBusy(true);
    setSaveError("");
    setNotice("");
    try {
      const restored: NodeStudyData = await api(nodePath, { target: "material", revision: confirmingReset }, "DELETE");
      onUpdated(restored);
      setBase(undefined);
      setConfirmingReset(undefined);
      setActiveTab("material");
      setNotice(restored.hasDefault ? "已恢复内置默认教材。" : "已恢复默认知识点摘要。");
    } catch (cause) {
      setConflict(cause instanceof ApiError && cause.status === 409);
      setConfirmingReset(undefined);
      setSaveError(cause instanceof Error ? cause.message : "恢复默认内容失败，请重试");
    } finally {
      setBusy(false);
      requestAnimationFrame(() => editMaterial.current?.focus());
    }
  }

  async function toggleMastery() {
    if (busy || masteryBusy || !node) return;
    setMasteryBusy(true);
    setSaveError("");
    setNotice("");
    try {
      const updated: NodeStudyData = await api(
        `${nodePath}/mastery`,
        { mastered: !node.mastered },
        "POST",
      );
      onUpdated(updated);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "更新知识点已学状态失败，请重试");
    } finally {
      setMasteryBusy(false);
    }
  }

  const masteryControl = (
    <button
      type="button"
      className={"node-mastery-btn" + (node.mastered ? " is-mastered" : "")}
      aria-pressed={node.mastered}
      disabled={busy || masteryBusy}
      onClick={() => void toggleMastery()}
    >
      {masteryBusy ? "正在更新…" : node.mastered ? "取消已学标记" : "标记为已学"}
    </button>
  );

  const hasPersonalNotes = Boolean(node.personal.markdown.trim() || node.personal.resources.length > 0);
  const totalLessons = node.lessons.length;
  const completedLessons = node.lessons.filter((lesson) => lesson.completed).length;
  const learningStatus = node.mastered ? "已学" : completedLessons > 0 ? "已接触" : "尚未学习";

  return (
    <section className="node-study" aria-label={`知识点学习：${node.title}`}>
      <header className="chapter-heading node-study-head">
        <div className="node-study-head-top">
          <small>
            <i className="knowledge-pill-dot" style={{ background: meta.color }} aria-hidden="true" />
            {node.packTitle} · {meta.label}
          </small>
          <div className="node-study-actions">
            {editing ? (
              <>
                <button type="button" className="primary" disabled={busy || Boolean(sizeError)} onClick={() => void saveEdit()}>
                  {busy ? "正在保存…" : personal ? "保存笔记" : "保存教材"}
                </button>
                <button type="button" disabled={busy} onClick={() => { setBase(undefined); setAiDraftOpen(false); setSaveError(""); }}>
                  {dirty ? "放弃修改" : "取消"}
                </button>
              </>
            ) : (
              <>
                {masteryControl}
                {onStartSelfCheck && (
                  <button
                    type="button"
                    className="node-selfcheck-btn"
                    disabled={busy || masteryBusy}
                    onClick={onStartSelfCheck}
                  >
                    让导师考考我
                  </button>
                )}
                <button type="button" ref={editMaterial} disabled={busy || masteryBusy} onClick={() => beginEdit(false)}>
                  编辑教材
                </button>
                {node.hasOverride && (
                  <ActionMenu label="教材更多操作">
                    <button
                      type="button"
                      className="danger-ghost"
                      disabled={busy || masteryBusy}
                      aria-expanded={Boolean(confirmingReset)}
                      onClick={() => {
                        setSaveError("");
                        setConfirmingReset((value) => value ? undefined : node.revision);
                      }}
                    >
                      恢复默认
                    </button>
                  </ActionMenu>
                )}
              </>
            )}
          </div>
        </div>
        <h1>{node.title}</h1>
        <p className="chapter-objective"><strong>核心简介</strong>{node.summary}</p>
        <div className="node-evidence-strip" role="group" aria-label="学习记录">
          <span className={"node-evidence-chip" + (node.mastered ? " is-mastered" : "")}
            data-evidence="mastery" data-learning-status={learningStatus}>
            {node.mastered && "✓ "}{learningStatus}
          </span>
          {totalLessons > 0 && (
            <span
              className={"node-evidence-chip" + (completedLessons === totalLessons ? " is-complete" : "")}
              data-evidence="lessons"
            >
              关联章节 {completedLessons} / {totalLessons} 已完成
            </span>
          )}
          {hasPersonalNotes && (
            <span className="node-evidence-chip is-noted" data-evidence="notes">
              已记个人笔记
            </span>
          )}
        </div>
      </header>

      {confirmingReset && node.hasOverride && !editing && (
        <div className="inline-confirm" role="group" aria-label="确认恢复默认内容">
          <p>确认恢复默认教材和教材链接？此操作无法撤销。我的笔记不受影响。</p>
          <div className="actions">
            <button type="button" className="danger" disabled={busy} onClick={() => void resetToDefault()}>
              {busy ? "正在恢复…" : "确认恢复默认"}
            </button>
            <button type="button" ref={resetCancel} disabled={busy}
              onClick={() => { setConfirmingReset(undefined); editMaterial.current?.focus(); }}>
              取消
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className="node-study-notice" role="status" aria-live="polite"
          onMouseEnter={() => setNoticeHovered(true)} onMouseLeave={() => setNoticeHovered(false)}
          onFocus={() => setNoticeFocused(true)}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setNoticeFocused(false); }}>
          <span>{notice}</span>
          <button type="button" className="node-study-notice-close" aria-label="关闭提示" onClick={() => setNotice("")}>×</button>
        </div>
      )}
      {saveError && <p role="alert">{saveError}</p>}
      {conflict && <button disabled={busy} onClick={() => void reloadLatest()}>{dirty ? "放弃修改并重新载入" : "重新载入最新内容"}</button>}

      {editing ? (
        <div className="node-study-editor">
          <div className="node-study-editor-bar">
            <span>{personal ? "我的笔记 · 不随专区导出" : "教材 · 可随专区分享"}</span>
            <div className="node-study-editor-bar-right">
              {!personal && (
                <button
                  type="button"
                  className={"node-ai-toggle-btn" + (aiDraftOpen ? " is-active" : "")}
                  aria-expanded={aiDraftOpen}
                  disabled={busy}
                  onClick={() => setAiDraftOpen((open) => !open)}
                >
                  <span aria-hidden="true">✧</span> AI 起草微课
                </button>
              )}
              <small><span>{chars} / 32000 字符</span><span>UTF-8 {bytes} / 32768 字节</span></small>
            </div>
          </div>
          {!personal && !aiDraftOpen && !draftMarkdown.trim() && (
            <p className="hint">「AI 起草微课」可使用已发布的关联章节或你提供的材料。</p>
          )}
          {!personal && aiDraftOpen && (
            <NodeMaterialAiAssist
              node={node}
              currentMarkdown={draftMarkdown}
              disabled={busy}
              settingsVersion={settingsVersion}
              onOpenSettings={onOpenSettings}
              onApply={(action, drafted) => {
                setDraftMarkdown((previous) => {
                  if (action === "append" && previous.trim()) {
                    return `${previous.trimEnd()}\n\n${drafted.trim()}`;
                  }
                  return drafted.trim();
                });
                setSaveError("");
                setNotice(
                  action === "append"
                    ? "已将 AI 微课追加到教材编辑框末尾，请审校后点击「保存教材」。"
                    : "已将 AI 微课填入教材编辑框，请审校后点击「保存教材」。",
                );
              }}
              onClose={() => setAiDraftOpen(false)}
            />
          )}
          {sizeError && <p role="alert">{sizeError}</p>}
          <textarea
            autoFocus
            aria-label={personal ? "笔记正文" : "知识点正文"}
            className="node-study-textarea"
            rows={16}
            disabled={busy}
            value={draftMarkdown}
            placeholder="使用 Markdown 记录这个知识点的通俗理解、代码示例与避坑清单"
            onChange={(event) => { setDraftMarkdown(event.target.value); setSaveError(""); }}
          />
          <ResourceLinksEditor
            label={personal ? "个人链接" : "知识点学习链接"}
            resources={draftResources}
            disabled={busy}
            onChange={setDraftResources}
          />
        </div>
      ) : (
        <>
          <div className="node-study-reader">
          <div
            className="node-study-tabs"
            role="tablist"
            aria-label="知识点视图"
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                event.preventDefault();
                const next = activeTab === "material" ? "notes" : "material";
                setActiveTab(next);
                requestAnimationFrame(() => {
                  (next === "material" ? materialTabRef.current : notesTabRef.current)?.focus();
                });
              } else if (event.key === "Home") {
                event.preventDefault();
                setActiveTab("material");
                requestAnimationFrame(() => materialTabRef.current?.focus());
              } else if (event.key === "End") {
                event.preventDefault();
                setActiveTab("notes");
                requestAnimationFrame(() => notesTabRef.current?.focus());
              }
            }}
          >
            <button
              ref={materialTabRef}
              id="node-tab-material"
              type="button"
              role="tab"
              className="node-study-tab"
              aria-selected={activeTab === "material"}
              aria-controls="node-panel-material"
              tabIndex={activeTab === "material" ? 0 : -1}
              onClick={() => setActiveTab("material")}
            >
              教材
            </button>
            <button
              ref={notesTabRef}
              id="node-tab-notes"
              type="button"
              role="tab"
              className="node-study-tab"
              aria-selected={activeTab === "notes"}
              aria-controls="node-panel-notes"
              tabIndex={activeTab === "notes" ? 0 : -1}
              title={hasPersonalNotes ? "我的笔记（已有笔记）" : "我的笔记（暂无内容）"}
              onClick={() => setActiveTab("notes")}
            >
              <span>我的笔记</span>
              {hasPersonalNotes && <span className="node-study-tab-dot" aria-hidden="true" />}
            </button>
          </div>
          {activeTab === "material" && (
              <ProjectResourcesPanel
                key={`${node.packId}/${node.nodeId}`}
                projectId={node.nodeId}
                digestBasePath={nodePath}
                resources={node.resources}
                digest={node.digest ?? null}
                includeFullDigest={includeFullProjectDigest}
                onIncludeFullDigestChange={onIncludeFullProjectDigestChange}
                onDigestChange={onDigestChange}
                onFocusTutor={onFocusTutor}
                onReferenceProjectFile={onReferenceProjectFile}
              />
          )}
          {activeTab === "material" ? (
            <div
              id="node-panel-material"
              role="tabpanel"
              aria-labelledby="node-tab-material"
              className="node-study-tabpanel"
            >
              <article className="lesson-guide node-study-reading" ref={readingRef}>
                <ReadingSelectionPopover
                  popover={readingAsk.popover}
                  onAsk={onQuoteToTutor}
                  onDismiss={readingAsk.dismiss}
                />
                <LessonReading key={`${node.packId}/${node.nodeId}/${node.updatedAt ?? "default"}`}>
                  {node.markdown}
                </LessonReading>
              </article>
            </div>
          ) : (
            <div
              id="node-panel-notes"
              role="tabpanel"
              aria-labelledby="node-tab-notes"
              className="node-study-tabpanel"
            >
              <article className="lesson-guide node-study-reading is-notes-view" ref={readingRef}>
                <ReadingSelectionPopover
                  popover={readingAsk.popover}
                  onAsk={onQuoteToTutor}
                  onDismiss={readingAsk.dismiss}
                />
                <section
                  ref={personalSectionRef}
                  className={"node-study-personal" + (notesHighlighted ? " is-highlighted" : "")}
                  aria-label="我的笔记"
                >
                  <div className="node-study-head-top node-study-personal-head">
                    <h2>我的笔记</h2>
                    <button
                      type="button"
                      className={!hasPersonalNotes ? "primary" : undefined}
                      disabled={busy || masteryBusy}
                      onClick={() => beginEdit(true)}
                    >
                      编辑笔记
                    </button>
                  </div>
                  {node.personal.legacy && <p className="hint">原有内容，仅自己可见</p>}
                  {hasPersonalNotes ? (
                    <>
                      {node.personal.markdown.trim() && (
                        <LessonReading key={`${node.packId}/${node.nodeId}/notes/${node.personal.revision}`}>
                          {node.personal.markdown}
                        </LessonReading>
                      )}
                      {node.personal.resources.length > 0 && (
                        <div className="node-study-personal-links">
                          {node.personal.resources.map((link) => (
                            <p key={link.url}>
                              <a href={link.url} target="_blank" rel="noopener noreferrer">{link.title}</a>
                              {link.note ? ` ${link.note}` : ""}
                            </p>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="node-study-notes-empty">
                      还没有个人笔记。可在右侧导师回答中划选片段点击「存选中片段」，或点击「编辑笔记」记录要点。
                    </p>
                  )}
                </section>
                <PersonalWikiAssist
                  node={node}
                  disabled={busy || masteryBusy}
                  settingsVersion={settingsVersion}
                  onOpenSettings={onOpenSettings}
                  onUpdated={onUpdated}
                  onNotice={setNotice}
                />
              </article>
            </div>
          )}
          </div>
          <footer className="lesson-footer-meta node-study-footer">
            <span>
              {node.hasOverride && node.updatedAt
                ? `教材已保存 · 更新于 ${node.updatedAt.replace("T", " ").replace("Z", " UTC")}`
                : node.hasDefault
                  ? "内置知识点教材 · 可随时点击「编辑教材」自定义"
                  : "由图谱摘要生成 · 可随时点击「编辑教材」补充教材"}
            </span>
          </footer>
        </>
      )}
    </section>
  );
}
