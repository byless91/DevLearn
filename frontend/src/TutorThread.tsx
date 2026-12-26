import { isValidElement, useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import Markdown from "react-markdown";
import type { GraphMentorContext } from "./Graph";
import { chatMarkdownComponents, chatMarkdownElements, markdownRemarkPlugins } from "./markdown";
import type { MemorySource } from "./MemoryCardPopover";
import type { NodeMentorContext } from "./NodeStudy";
import type { ProjectDigest } from "./ResourceLinks";
import type { components } from "./schema";
import { TutorKnowledgeHitsBar, TutorWorkingMemoryCard } from "./TutorMemoryStrip";
import { TutorErrorRecoveryCard, TutorRetryBanner, type TutorRetryState } from "./TutorResilience";

export type TutorReply = components["schemas"]["State"];
export type TutorTurn = {
  runId: string;
  question?: string;
  reply: TutorReply;
  isSelfTestReview?: boolean;
};

export type TutorReferenceOption = {
  digestVersion?: string;
  kind: "chapter" | "node" | "project_file";
  id: string;
  packId?: string;
  label: string;
  sublabel?: string;
};

export type SaveNoteTarget = {
  packId: string;
  nodeId: string;
  title: string;
};

export function referenceOptionKey(item: Pick<TutorReferenceOption, "kind" | "id" | "packId">): string {
  return `${item.kind}:${item.packId ?? ""}:${item.id}`;
}

type QuickPromptIntent = "breakdown" | "pitfall" | "walkthrough";
type QuickPromptItem = { text: string; intent: QuickPromptIntent };

const GUIDED_FOLLOWUP_CHIPS = ["再给一点提示", "举个具体例子"] as const;
const DIRECT_FOLLOWUP_CHIPS = ["换个说法", "举个具体例子"] as const;
const SELF_CHECK_ACTION_LABELS: Record<"ask" | "answer" | "explain", string> = {
  ask: "自检出题",
  answer: "自检点评",
  explain: "自检讲解",
};
const MIN_EXCERPT_CHARS = 2;
const MAX_EXCERPT_CHARS = 8000;
const PROVIDER_DISPLAY_LABELS: Record<string, string> = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  ollama: "Ollama",
  "do-code": "DoCode",
  custom: "自定义模型",
};

export function TutorBadgeIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" />
      <polygon points="10.4,5.6 9.1,9.1 5.6,10.4 6.9,6.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

function PromptIntentIcon({ intent }: { intent: QuickPromptIntent }) {
  if (intent === "pitfall") {
    return (
      <svg className="tutor-prompt-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 2.4 14 13H2L8 2.4Z" />
        <path d="M8 6.4v2.8M8 11.2h.01" />
      </svg>
    );
  }
  if (intent === "walkthrough") {
    return (
      <svg className="tutor-prompt-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5.5 4.5 2.5 8l3 3.5M10.5 4.5 13.5 8l-3 3.5M8.9 3.5l-1.8 9" />
      </svg>
    );
  }
  return (
    <svg className="tutor-prompt-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 4.5h10M3 8h7M3 11.5h5" />
      <circle cx="12" cy="10.5" r="1.8" />
    </svg>
  );
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return extractNodeText(node.props.children);
  return "";
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand when clipboard API is blocked.
  }
  try {
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.appendChild(helper);
    helper.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(helper);
    return ok;
  } catch {
    return false;
  }
}

function TutorCodeBlock({ children, ...rest }: ComponentPropsWithoutRef<"pre">) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  async function handleCopy() {
    const text = extractNodeText(children).replace(/\n$/, "");
    if (!text) return;
    if (await copyTextToClipboard(text)) {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <div className="tutor-code-block">
      <button
        type="button"
        className="tutor-code-copy"
        aria-label={copied ? "已复制代码" : "复制代码"}
        onClick={() => void handleCopy()}
      >
        {copied ? "已复制" : "复制"}
      </button>
      <pre {...rest}>{children}</pre>
    </div>
  );
}

type ExcerptSaveFeedback = {
  saving?: boolean;
  target?: SaveNoteTarget;
  error?: string;
  at?: number;
};

type ReplySelectionPopoverState = {
  runId: string;
  text: string;
  top: number;
  left: number;
  menuWidth: number;
  menuOffsetX: number;
  menuAbove: boolean;
};

function isInsideIgnoredReplySelection(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement;
  return Boolean(
    el?.closest(
      "button, summary, details.tutor-meta, details.run-details, .tutor-card-actions, .tutor-memory-hits, .tutor-save-selection-popover, input, textarea",
    ),
  );
}

function TutorReplyActions({
  text, offlineExample, blockSaveNote, saveTargets, onSaveToNote, onOpenNoteTarget,
  excerptFeedback, onClearExcerptFeedback, onSaveMemoryCard, memoryCardLabel, memoryCardDisabledReason,
}: {
  text: string;
  offlineExample: boolean;
  blockSaveNote?: string;
  saveTargets?: SaveNoteTarget[];
  onSaveToNote?: (target: SaveNoteTarget, markdown: string) => Promise<void>;
  onOpenNoteTarget?: (target: SaveNoteTarget) => void;
  excerptFeedback?: ExcerptSaveFeedback;
  onClearExcerptFeedback?: () => void;
  onSaveMemoryCard?: () => void;
  memoryCardLabel?: string;
  memoryCardDisabledReason?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastWholeSaved, setLastWholeSaved] = useState<{ target: SaveNoteTarget; label: string; at: number } | null>(null);
  const [saveError, setSaveError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const saveWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && saveWrapRef.current?.contains(event.target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  async function handleCopyReply() {
    if (await copyTextToClipboard(text)) {
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
    }
  }

  async function handleSaveTarget(target: SaveNoteTarget) {
    if (!onSaveToNote || saving) return;
    setSaving(true);
    setSaveError("");
    onClearExcerptFeedback?.();
    setMenuOpen(false);
    try {
      await onSaveToNote(target, text);
      setLastWholeSaved({
        target,
        label: saveTargets && saveTargets.length === 1 ? "✓ 已存笔记" : `✓ 已存入「${target.title}」`,
        at: Date.now(),
      });
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "保存笔记失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  const targets = saveTargets ?? [];
  const canSave = Boolean(onSaveToNote && targets.length > 0);
  const singleTarget = targets.length === 1 ? targets[0] : undefined;
  const savedLabel = lastWholeSaved?.label ?? "";
  const activeJumpTarget = excerptFeedback?.target && (!lastWholeSaved || (excerptFeedback.at ?? 0) >= lastWholeSaved.at)
    ? excerptFeedback.target
    : lastWholeSaved?.target ?? null;
  const displayedError = saveError || excerptFeedback?.error || "";

  return (
    <div className="tutor-card-actions" role="group" aria-label="回复操作">
      <button type="button" className="tutor-card-action-btn" onClick={() => void handleCopyReply()}>
        {copied ? "已复制" : "复制回答"}
      </button>
      {onSaveMemoryCard && (
        <button
          type="button"
          className="tutor-card-action-btn"
          disabled={Boolean(memoryCardDisabledReason)}
          title={memoryCardDisabledReason || `将本条回复${memoryCardLabel ?? "存为记忆卡片"}`}
          onClick={onSaveMemoryCard}
        >
          {memoryCardLabel ?? "存为记忆卡片"}
        </button>
      )}
      {canSave && (
        <div className="tutor-save-wrap" ref={saveWrapRef}>
          {singleTarget ? (
            <button
              type="button"
              className={"tutor-card-action-btn" + (savedLabel ? " is-saved" : "")}
              disabled={saving}
              title={`追加到「${singleTarget.title}」个人笔记`}
              onClick={() => void handleSaveTarget(singleTarget)}
            >
              {saving ? "保存中…" : savedLabel || "存为笔记"}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={"tutor-card-action-btn" + (savedLabel ? " is-saved" : "")}
                disabled={saving}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => {
                  setMenuOpen((value) => !value);
                  setSaveError("");
                }}
              >
                {saving ? "保存中…" : savedLabel || "存为笔记 ▾"}
              </button>
              {menuOpen && (
                <div className="tutor-save-menu" role="menu" aria-label="选择目标知识点">
                  <small className="tutor-save-menu-head">追加到知识点笔记</small>
                  {targets.map((target) => (
                    <button
                      key={`${target.packId}/${target.nodeId}`}
                      type="button"
                      role="menuitem"
                      className="tutor-save-menu-item"
                      onClick={() => void handleSaveTarget(target)}
                    >
                      {target.title}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {excerptFeedback?.saving && (
        <span className="tutor-excerpt-status" role="status">正在保存摘记…</span>
      )}
      {!excerptFeedback?.saving && excerptFeedback?.target && (
        <span className="tutor-excerpt-saved" role="status">
          {targets.length === 1 ? "✓ 已存摘记" : `✓ 已存摘记至「${excerptFeedback.target.title}」`}
        </span>
      )}
      {canSave && offlineExample && (
        <small className="tutor-offline-save" role={lastWholeSaved ? "status" : undefined}>
          {activeJumpTarget ? "已保存（离线示例内容）" : "存为笔记时将保存离线示例内容。"}
        </small>
      )}
      {!canSave && blockSaveNote && (
        <small className="tutor-offline-save">{blockSaveNote}</small>
      )}
      {onOpenNoteTarget && activeJumpTarget && (
        <button
          type="button"
          className="tutor-card-action-btn is-link"
          title={`打开「${activeJumpTarget.title}」的我的笔记`}
          onClick={() => onOpenNoteTarget(activeJumpTarget)}
        >
          查看笔记
        </button>
      )}
      {displayedError && <small className="tutor-action-error" role="alert">{displayedError}</small>}
    </div>
  );
}

export interface TutorThreadProps {
  threadKey: string;
  turns: TutorTurn[];
  cancellingRunId?: string;
  compactionState?: "compacting" | "compacted" | null;
  compactionSummary?: string | null;
  captureToast?: string;
  onCaptureMemory?: (params: { source: MemorySource; text: string; question?: string; isSelfTestReview?: boolean }) => void;
  showingGraph: boolean;
  graphContext?: GraphMentorContext;
  nodeContext?: NodeMentorContext;
  offlineOnly: boolean;
  projectDigest?: ProjectDigest | null;
  courseQuestion?: string;
  chapterObjective?: string;
  title?: string;
  currentStep?: string;
  lessons?: { id: string; title: string }[];
  busy: boolean;
  canSend: boolean;
  selfCheckActive?: boolean;
  teachingStyle?: "guided" | "direct";
  labels: Record<TutorReply["status"], string>;
  failures: Record<string, string>;
  coaching?: React.ReactNode;
  onQuickAsk: (question: string) => void;
  onExplainRelation: (relation: components["schemas"]["RelationRef"]) => void;
  onApprove: (runId: string, callId: string, allow: boolean) => void;
  onProposal: (id: string) => void;
  saveNoteTargets?: SaveNoteTarget[];
  onSaveToNote?: (target: SaveNoteTarget, markdown: string) => Promise<void>;
  onOpenNoteTarget?: (target: SaveNoteTarget) => void;
  retryState?: TutorRetryState | null;
  onRetryTurn?: (turn: TutorTurn) => void;
  onOpenSettings?: () => void;
  onSwitchOffline?: () => void;
}

function buildQuickPrompts(
  courseQuestion: string | undefined,
  offlineOnly: boolean,
  projectDigest?: ProjectDigest | null,
  nodeContext?: NodeMentorContext,
): QuickPromptItem[] {
  const candidates: QuickPromptItem[] = [];
  if (projectDigest && projectDigest.files.length > 0) {
    if (projectDigest.sourceType === "doc") {
      candidates.push(
        { text: "帮我提炼这份参考文档的核心概念和关键用法", intent: "breakdown" },
        { text: "这份文档和当前学习内容怎么对照理解？", intent: "walkthrough" },
      );
    } else {
      candidates.push(
        { text: "帮我梳理这个项目的核心目录和入口调用链", intent: "walkthrough" },
        { text: "这个项目最关键的配置或模块边界在哪里？", intent: "breakdown" },
      );
    }
  }
  if (nodeContext) {
    candidates.push(
      { text: `用大白话讲清「${nodeContext.title}」解决什么问题`, intent: "breakdown" },
      { text: `「${nodeContext.title}」在工程实践里最容易踩哪些坑？`, intent: "pitfall" },
      { text: `给一个能对照理解「${nodeContext.title}」的最小工程示例`, intent: "walkthrough" },
    );
  }
  if (courseQuestion?.trim()) {
    candidates.push({ text: courseQuestion.trim(), intent: "walkthrough" });
  }
  if (!nodeContext) {
    candidates.push(
      {
        text: offlineOnly ? "这一章应该先核对原稿里的哪条关键信息？" : "帮我拆解这一步的实现思路",
        intent: "breakdown",
      },
      {
        text: offlineOnly ? "怎么判断我的结论有足够原文依据？" : "我的实现最容易漏掉哪些边界条件？",
        intent: "pitfall",
      },
      {
        text: offlineOnly ? "结合原稿给我梳理这一步的核心逻辑" : "带我走读这一步相关的关键代码",
        intent: "walkthrough",
      },
    );
  }
  const seen = new Set<string>();
  const unique: QuickPromptItem[] = [];
  for (const item of candidates) {
    if (seen.has(item.text)) continue;
    seen.add(item.text);
    unique.push(item);
    if (unique.length >= 3) break;
  }
  return unique;
}

const isTerminal = (status: TutorReply["status"]) =>
  status === "completed" || status === "failed" || status === "cancelled";

export function TutorThread({
  threadKey, turns, cancellingRunId, compactionState, compactionSummary, captureToast, onCaptureMemory,
  showingGraph, graphContext, nodeContext, offlineOnly, projectDigest, courseQuestion, title, currentStep,
  lessons, busy, canSend, selfCheckActive, teachingStyle, labels, failures, coaching,
  onQuickAsk, onExplainRelation, onApprove, onProposal, saveNoteTargets, onSaveToNote, onOpenNoteTarget,
  retryState, onRetryTurn, onOpenSettings, onSwitchOffline,
}: TutorThreadProps) {
  const [showEarlier, setShowEarlier] = useState(false);
  const [selectionPopover, setSelectionPopover] = useState<ReplySelectionPopoverState | null>(null);
  const [selectionMenuOpen, setSelectionMenuOpen] = useState(false);
  const [selectionSaving, setSelectionSaving] = useState(false);
  const [excerptFeedbackByRun, setExcerptFeedbackByRun] = useState<Record<string, ExcerptSaveFeedback>>({});
  const logRef = useRef<HTMLElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const latest = turns[turns.length - 1];
  const waitingRunId = latest?.reply.status === "running" && !latest.reply.text
    && latest.runId !== cancellingRunId && (!currentStep || latest.reply.context.step === currentStep)
    ? latest.runId : undefined;
  const [wait, setWait] = useState<{ runId: string; seconds: number }>();
  useEffect(() => {
    setWait(undefined);
    if (!waitingRunId) return;
    const started = performance.now();
    const interval = window.setInterval(() => {
      const seconds = Math.floor((performance.now() - started) / 1000);
      if (seconds >= 3) setWait({ runId: waitingRunId, seconds });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [waitingRunId, threadKey]);
  const saveTargets = saveNoteTargets ?? [];
  const canSaveExcerpt = Boolean(onSaveToNote && saveTargets.length > 0);
  const canShowSelectionBar = Boolean(canSaveExcerpt || onCaptureMemory);

  useEffect(() => {
    setShowEarlier(false);
    setSelectionPopover(null);
    setSelectionMenuOpen(false);
    setExcerptFeedbackByRun({});
  }, [threadKey]);

  useEffect(() => {
    if (!canShowSelectionBar) {
      setSelectionPopover(null);
      setSelectionMenuOpen(false);
    }
  }, [canShowSelectionBar]);

  useEffect(() => {
    if (!canShowSelectionBar) return;
    const logEl = logRef.current;
    const clearPopover = () => { setSelectionPopover(null); setSelectionMenuOpen(false); };

    function syncReplySelection() {
      if (selectionSaving) return;
      const threadEl = threadRef.current;
      const scrollEl = logRef.current;
      const sel = window.getSelection();
      if (!threadEl || !scrollEl || !sel || sel.isCollapsed || sel.rangeCount === 0) { clearPopover(); return; }
      const range = sel.getRangeAt(0);
      const nodeEl = (n: Node) => (n instanceof Element ? n : n.parentElement);
      const replyEl = nodeEl(range.commonAncestorContainer)?.closest<HTMLElement>(".tutor-response[data-saveable-reply]");
      if (!replyEl || !threadEl.contains(replyEl)) { clearPopover(); return; }
      const startReply = nodeEl(range.startContainer)?.closest<HTMLElement>(".tutor-response[data-saveable-reply]");
      const endReply = nodeEl(range.endContainer)?.closest<HTMLElement>(".tutor-response[data-saveable-reply]");
      if (startReply !== replyEl || endReply !== replyEl) { clearPopover(); return; }
      if (
        isInsideIgnoredReplySelection(range.startContainer)
        || isInsideIgnoredReplySelection(range.endContainer)
        || isInsideIgnoredReplySelection(range.commonAncestorContainer)
      ) { clearPopover(); return; }
      const trimmed = sel.toString().trim();
      const charLen = [...trimmed].length;
      const runId = replyEl.dataset.saveableReply;
      const threadRect = threadEl.getBoundingClientRect();
      const scrollRect = scrollEl.getBoundingClientRect();
      if (charLen < MIN_EXCERPT_CHARS || charLen > MAX_EXCERPT_CHARS || !runId || threadRect.width <= 0) {
        clearPopover();
        return;
      }
      let rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        const firstRect = range.getClientRects()[0];
        if (!firstRect) { clearPopover(); return; }
        rect = firstRect;
      }
      const halfWidth = 56;
      const rawLeft = rect.left - threadRect.left + rect.width / 2;
      const minLeft = Math.min(halfWidth, threadRect.width / 2);
      const maxLeft = Math.max(minLeft, threadRect.width - halfWidth);
      const left = Math.round(Math.max(minLeft, Math.min(maxLeft, rawLeft)));
      const aboveTop = rect.top - threadRect.top - 36;
      const roomAbove = rect.top - scrollRect.top >= 40 && aboveTop >= 4;
      const top = Math.round(roomAbove ? aboveTop : rect.bottom - threadRect.top + 6);
      const menuWidth = Math.round(Math.min(208, Math.max(150, threadRect.width - 8)));
      const menuMinCenter = Math.min(menuWidth / 2 + 4, threadRect.width / 2);
      const menuMaxCenter = Math.max(menuMinCenter, threadRect.width - menuWidth / 2 - 4);
      const menuCenter = Math.max(menuMinCenter, Math.min(menuMaxCenter, left));
      const menuOffsetX = Math.round(menuCenter - left);
      const menuAbove = rect.bottom + 180 > scrollRect.bottom && rect.top - scrollRect.top > 180;
      setSelectionPopover((previous) => {
        if (previous && (previous.runId !== runId || previous.text !== trimmed)) setSelectionMenuOpen(false);
        return { runId, text: trimmed, top, left, menuWidth, menuOffsetX, menuAbove };
      });
    }

    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") clearPopover(); };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      syncReplySelection();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".tutor-save-selection-popover")) return;
      setSelectionMenuOpen(false);
      const threadEl = threadRef.current;
      if (!threadEl || !(target instanceof Node) || !threadEl.contains(target)) {
        setSelectionPopover(null);
      }
    };
    const onScroll = () => {
      clearPopover();
    };

    document.addEventListener("selectionchange", syncReplySelection);
    document.addEventListener("mouseup", syncReplySelection);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    logEl?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("selectionchange", syncReplySelection);
      document.removeEventListener("mouseup", syncReplySelection);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      logEl?.removeEventListener("scroll", onScroll);
    };
  }, [canShowSelectionBar, selectionSaving, threadKey, turns.length]);

  async function handleSaveExcerpt(runId: string, target: SaveNoteTarget, snippet: string) {
    if (!onSaveToNote || selectionSaving) return;
    const cleaned = snippet.trim().slice(0, MAX_EXCERPT_CHARS);
    if (!cleaned) return;
    setSelectionSaving(true);
    setSelectionMenuOpen(false);
    setSelectionPopover(null);
    window.getSelection()?.removeAllRanges();
    setExcerptFeedbackByRun((previous) => ({
      ...previous,
      [runId]: { saving: true },
    }));
    try {
      await onSaveToNote(target, cleaned);
      setExcerptFeedbackByRun((previous) => ({
        ...previous,
        [runId]: { target, at: Date.now() },
      }));
    } catch (cause) {
      setExcerptFeedbackByRun((previous) => ({
        ...previous,
        [runId]: {
          error: cause instanceof Error ? cause.message : "保存摘记失败，请重试",
        },
      }));
    } finally {
      setSelectionSaving(false);
    }
  }

  useEffect(() => {
    const el = logRef.current;
    if (!el || turns.length === 0) return;
    el.scrollTop = el.scrollHeight;
  }, [turns.length, latest?.reply.text, latest?.reply.status, latest?.reply.pending, currentStep, compactionState]);

  const RECENT_VISIBLE_TURNS = 6;
  const earlierTurns = turns.length > RECENT_VISIBLE_TURNS ? turns.slice(0, -RECENT_VISIBLE_TURNS) : [];
  const recentTurns = turns.length > RECENT_VISIBLE_TURNS ? turns.slice(-RECENT_VISIBLE_TURNS) : turns;
  const quickPrompts = buildQuickPrompts(courseQuestion, offlineOnly, projectDigest, nodeContext);

  function describeStep(stepId: string, fallbackTitle?: string | null) {
    const idx = lessons ? lessons.findIndex((item) => item.id === stepId) : -1;
    const badge = idx >= 0 ? `第 ${idx + 1} 章` : stepId;
    const resolvedTitle = fallbackTitle || (idx >= 0 ? lessons?.[idx]?.title : undefined);
    return { badge, title: resolvedTitle };
  }

  function renderTurn(turn: TutorTurn, isLatest: boolean, prevTurn?: TutorTurn) {
    const visible = turn.reply;
    const relation = visible.context.relation;
    const isCourseTurn = !showingGraph && !nodeContext && !relation && !visible.context.node;
    const stepMeta = isCourseTurn
      ? describeStep(visible.context.step, visible.stepTitle ?? visible.context.title)
      : null;
    const showDivider = Boolean(
      isCourseTurn && prevTurn && !prevTurn.reply.context.relation && !prevTurn.reply.context.node
      && prevTurn.reply.context.step !== visible.context.step,
    );
    const streaming = !isTerminal(visible.status);
    const questionText = turn.question || visible.question || undefined;
    const selfCheckAction = visible.selfCheck?.action;
    const isOfflineSelfCheck = Boolean(visible.selfCheck && visible.mode === "simulated");

    return (
      <div
        className="tutor-turn"
        key={turn.runId}
        data-latest={isLatest || undefined}
        data-selfcheck={selfCheckAction || undefined}
      >
        {showDivider && stepMeta && (
          <div className="tutor-chapter-divider" role="separator">
            <span>切至{stepMeta.badge}{stepMeta.title ? ` · ${stepMeta.title}` : ""}</span>
          </div>
        )}
        {questionText && !relation && (
          <div className="tutor-user-bubble">
            <div className="tutor-user-head">
              <span className="tutor-role">你</span>
              {selfCheckAction === "answer" && <span className="tutor-selfcheck-tag">自检作答</span>}
              {stepMeta && <span className="tutor-step-badge">{stepMeta.badge}</span>}
            </div>
            <p>{questionText}</p>
          </div>
        )}
        <div className="tutor-card" data-streaming={streaming || undefined}>
          <div className="tutor-card-head">
            <span className="tutor-role-wrap">
              <span className="tutor-turn-avatar" aria-hidden="true">
                <TutorBadgeIcon size={11} />
              </span>
              <span className="tutor-role">导师</span>
              {selfCheckAction && (
                <span
                  className={
                    "tutor-selfcheck-tag"
                    + (selfCheckAction === "ask" && visible.selfCheck?.status === "insufficient" ? " is-warn" : "")
                  }
                  data-action={selfCheckAction}
                  data-status={visible.selfCheck?.status || undefined}
                >
                  {selfCheckAction === "ask" && visible.selfCheck?.status === "insufficient"
                    ? "依据不足"
                    : SELF_CHECK_ACTION_LABELS[selfCheckAction]}
                </span>
              )}
              {stepMeta && !questionText && <span className="tutor-step-badge">{stepMeta.badge}</span>}
            </span>
            <small className="tutor-status-meta">
              {visible.mode === "simulated"
                ? <span className="tutor-offline-label">离线示例</span>
                : (PROVIDER_DISPLAY_LABELS[visible.execution?.provider ?? ""] ?? "真实模型")}
              {" · "}{labels[visible.status]}
            </small>
          </div>
          {relation && <h3>{relation.source.title} · {relation.label} → {relation.target.title}</h3>}
          {visible.text && (
            <div
              className="tutor-response"
              data-saveable-reply={
                visible.status === "completed" && visible.text.trim() && !isOfflineSelfCheck
                  ? turn.runId
                  : undefined
              }
            >
              <Markdown
                skipHtml
                unwrapDisallowed
                remarkPlugins={markdownRemarkPlugins}
                allowedElements={chatMarkdownElements}
                components={{ ...chatMarkdownComponents, pre: TutorCodeBlock }}
              >
                {visible.text}
              </Markdown>
            </div>
          )}
          {streaming && (retryState?.runId === turn.runId ? (
            <TutorRetryBanner retry={retryState} />
          ) : (
            <div className="tutor-streaming-indicator" role="status" aria-label="导师正在生成回复">
              <span className="tutor-streaming-dots" aria-hidden="true">
                <i className="tutor-streaming-dot" />
                <i className="tutor-streaming-dot" />
                <i className="tutor-streaming-dot" />
              </span>
              {waitingRunId === turn.runId && wait?.runId === turn.runId
                ? <span>正在思考与组织回复（已等待 <span className="tutor-wait-seconds" aria-hidden="true">{wait.seconds}s</span>），可随时取消…</span>
                : <span>正在生成…</span>}
            </div>
          ))}
          {visible.execution?.model && <small className="tutor-meta-line">本次模型 {visible.execution.model}</small>}
          {visible.mode === "real" && (
            <small className="tutor-meta-line">
              成本 {visible.metrics.cost ?? "未知"}
              {!visible.metrics.usage && " · 用量未知"}
            </small>
          )}
          {visible.proposal && visible.status === "completed" && (
            <button type="button" onClick={() => onProposal(visible.proposal!)}>查看修改提案</button>
          )}
          {relation && (
            <ul className="graph-sources">
              {relation.citations.map((source) => (
                <li key={source.url}>
                  <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
                  <small>{source.version}</small>
                </li>
              ))}
            </ul>
          )}
          {visible.status === "failed" ? (
            <TutorErrorRecoveryCard
              reason={visible.reason}
              hasPartialText={Boolean(visible.text.trim())}
              canRetry={!busy && canSend && Boolean(onRetryTurn && (questionText || relation || !selfCheckAction))}
              canOpenSettings={Boolean(onOpenSettings)}
              canSwitchOffline={Boolean(onSwitchOffline && visible.mode === "real")}
              onRetry={() => onRetryTurn?.(turn)}
              onOpenSettings={onOpenSettings}
              onSwitchOffline={onSwitchOffline}
            />
          ) : (
            visible.reason && <p className="tutor-reason">{failures[visible.reason] ?? visible.reason}</p>
          )}
          {visible.tool && (
            <small className="tutor-meta-line">
              工具 · {String(visible.tool.name)} ·{" "}
              {visible.tool.stage === "tool_execution_end"
                ? "已结束"
                : visible.status === "failed" || visible.status === "cancelled"
                  ? "已中断"
                  : "执行中"}
            </small>
          )}
          {(visible.metrics.totalMs !== null || visible.metrics.usage || visible.execution?.skillVersion) && (
            <details className="run-details">
              <summary>调用详情</summary>
              {visible.execution?.skillVersion && (
                <small>分级提示 Skill {visible.execution.skillVersion}</small>
              )}
              {visible.metrics.totalMs !== null && (
                <small>
                  总耗时 {visible.metrics.totalMs} ms · 首段 {visible.metrics.firstTokenMs ?? "—"} ms
                </small>
              )}
              {visible.metrics.usage && (
                <small>
                  输入 {visible.metrics.usage.input} · 输出 {visible.metrics.usage.output} tokens
                </small>
              )}
            </details>
          )}
          {visible.status === "completed" && visible.knowledgeHits && visible.knowledgeHits.length > 0 && (
            <TutorKnowledgeHitsBar hits={visible.knowledgeHits} onOpenNoteTarget={onOpenNoteTarget} />
          )}
          {visible.status === "completed" && visible.text.trim() && (
            <TutorReplyActions
              text={visible.text}
              offlineExample={visible.mode === "simulated"}
              blockSaveNote={isOfflineSelfCheck ? "离线演示自检模板不存为笔记" : undefined}
              saveTargets={isOfflineSelfCheck ? undefined : saveNoteTargets}
              onSaveToNote={isOfflineSelfCheck ? undefined : onSaveToNote}
              onOpenNoteTarget={isOfflineSelfCheck ? undefined : onOpenNoteTarget}
              onSaveMemoryCard={
                onCaptureMemory && !selfCheckAction && !visible.compacted
                  ? () => onCaptureMemory({
                    source: turn.isSelfTestReview ? "self_test_review" : "tutor_reply",
                    text: visible.text,
                    question: turn.question,
                    isSelfTestReview: turn.isSelfTestReview,
                  })
                  : undefined
              }
              memoryCardLabel={turn.isSelfTestReview ? "存为误区卡片" : "存为记忆卡片"}
              memoryCardDisabledReason={visible.mode === "simulated" ? "离线演示回复不存为记忆卡片，避免示例模板污染个人知识库" : undefined}
              excerptFeedback={excerptFeedbackByRun[turn.runId]}
              onClearExcerptFeedback={() => setExcerptFeedbackByRun((prev) => {
                if (!(turn.runId in prev)) return prev;
                const next = { ...prev }; delete next[turn.runId]; return next;
              })}
            />
          )}
        </div>
        {isLatest && (coaching || (!selfCheckActive && visible.status === "completed")) && !busy && canSend && (
          <div className="tutor-followups" aria-label="快捷追问">
            {coaching ?? (teachingStyle === "direct" ? DIRECT_FOLLOWUP_CHIPS : GUIDED_FOLLOWUP_CHIPS).map((chip) => (
              <button
                key={chip}
                type="button"
                className="tutor-followup-chip"
                onClick={() => onQuickAsk(chip)}
              >
                {chip}
              </button>
            ))}
          </div>
        )}
        {isLatest && visible.pending && (
          <div className="tutor-approval" role="group" aria-labelledby="tutor-approval-question">
            <p id="tutor-approval-question">允许读取本步练习反馈？</p>
            {[true, false].map((allow) => (
              <button
                key={String(allow)}
                type="button"
                onClick={() => onApprove(visible.runId, visible.pending!, allow)}
              >
                {allow ? "允许一次" : "拒绝"}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  const showCurrentStepDivider = Boolean(
    !showingGraph && !nodeContext && currentStep && latest
    && !latest.reply.context.relation && !latest.reply.context.node
    && latest.reply.context.step !== currentStep,
  );
  const currentStepMeta = currentStep ? describeStep(currentStep, title) : null;

  return (
    <section className="history" ref={logRef} aria-live="polite">
      {turns.length > 0 ? (
        <div className="tutor-thread" ref={threadRef}>
          {canShowSelectionBar && selectionPopover && (() => {
            const selTurn = turns.find((item) => item.runId === selectionPopover.runId);
            const selOffline = selTurn?.reply.mode === "simulated";
            return (
            <div className="tutor-save-selection-popover"
              style={{ top: `${selectionPopover.top}px`, left: `${selectionPopover.left}px` }}
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => event.stopPropagation()}>
              {canSaveExcerpt && (saveTargets.length === 1 ? (
                <button type="button" className="tutor-save-selection-btn" disabled={selectionSaving}
                  title={`仅保存所选片段到「${saveTargets[0].title}」个人笔记`}
                  onClick={() => void handleSaveExcerpt(selectionPopover.runId, saveTargets[0], selectionPopover.text)}>
                  存选中片段
                </button>
              ) : (
                <>
                  <button type="button" className="tutor-save-selection-btn" disabled={selectionSaving}
                    aria-haspopup="menu" aria-expanded={selectionMenuOpen}
                    onClick={() => setSelectionMenuOpen((open) => !open)}>
                    存选中片段 ▾
                  </button>
                  {selectionMenuOpen && (
                    <div className={"tutor-save-selection-menu" + (selectionPopover.menuAbove ? " is-above" : "")}
                      role="menu" aria-label="选择摘记目标知识点"
                      style={{ width: `${selectionPopover.menuWidth}px`, left: `calc(50% + ${selectionPopover.menuOffsetX}px)` }}>
                      <small className="tutor-save-menu-head">存选中片段至笔记</small>
                      {saveTargets.map((target) => (
                        <button key={`${target.packId}/${target.nodeId}`} type="button" role="menuitem" className="tutor-save-menu-item"
                          onClick={() => void handleSaveExcerpt(selectionPopover.runId, target, selectionPopover.text)}>
                          {target.title}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ))}
              {onCaptureMemory && (
                <button type="button" className="tutor-save-selection-btn" disabled={selectionSaving || selOffline}
                  title={selOffline ? "离线演示回复不存为记忆卡片" : "将所选片段保存为记忆卡片"}
                  onClick={() => {
                    onCaptureMemory({ source: "tutor_selection", text: selectionPopover.text, question: selTurn?.question });
                    setSelectionPopover(null);
                    setSelectionMenuOpen(false);
                    window.getSelection()?.removeAllRanges();
                  }}>
                  存为记忆卡片
                </button>
              )}
            </div>
            );
          })()}
          {earlierTurns.length > 0 && (
            <div className="tutor-earlier">
              <button
                type="button"
                className="tutor-earlier-toggle"
                aria-expanded={showEarlier}
                onClick={() => setShowEarlier(!showEarlier)}
              >
                {showEarlier ? "收起较早对话" : `查看较早的 ${earlierTurns.length} 轮对话`}
              </button>
              {showEarlier && (
                <div className="tutor-earlier-list">
                  {earlierTurns.map((turn, idx) => renderTurn(turn, false, idx > 0 ? earlierTurns[idx - 1] : undefined))}
                </div>
              )}
            </div>
          )}
          {recentTurns.map((turn, idx) =>
            renderTurn(
              turn,
              idx === recentTurns.length - 1,
              idx > 0 ? recentTurns[idx - 1] : earlierTurns[earlierTurns.length - 1],
            ),
          )}
          {showCurrentStepDivider && currentStepMeta && (
            <div className="tutor-chapter-divider is-current" role="separator">
              <span>切至{currentStepMeta.badge}{currentStepMeta.title ? ` · ${currentStepMeta.title}` : ""}</span>
            </div>
          )}
          <TutorWorkingMemoryCard
            state={compactionState}
            summary={compactionSummary}
            onSaveToCard={onCaptureMemory ? (summary) => onCaptureMemory({ source: "compaction", text: summary }) : undefined}
          />
          {captureToast && <p className="tutor-memory-toast" role="status">{captureToast}</p>}
        </div>
      ) : showingGraph && graphContext && graphContext.relations.length > 0 ? (
        <section className="tutor-graph-prompts" aria-label="当前节点推荐关系提问">
          <small className="tutor-graph-eyebrow">当前节点 · {graphContext.nodeTypeLabel}</small>
          <h3>{graphContext.nodeTitle}</h3>
          <p className="tutor-graph-hint">点击一条直接关系由导师结合证据说明，或在下方直接自由提问：</p>
          <div className="tutor-graph-actions">
            {graphContext.relations.slice(0, 2).map((item) => (
              <button
                key={item.id}
                type="button"
                className="tutor-graph-prompt"
                disabled={busy || !canSend}
                onClick={() => onExplainRelation({
                  id: item.id,
                  graphVersion: item.graphVersion,
                  ...(item.graphId ? { graphId: item.graphId } : {}),
                })}
              >
                向导师询问：{item.sourceTitle} · {item.label} → {item.targetTitle}
              </button>
            ))}
          </div>
        </section>
      ) : !showingGraph && selfCheckActive ? (
        <p className="tutor-empty">
          已进入知识点自检准备状态。确认下方教材范围与模型后，点击「出一道题」开始检验理解。
        </p>
      ) : !showingGraph && quickPrompts.length > 0 ? (
        <section className="tutor-quick-prompts tutor-welcome-card" aria-label="快捷提问">
          <div className="tutor-graph-actions">
            {quickPrompts.slice(0, 2).map((item) => (
              <button
                key={item.text}
                type="button"
                className="tutor-graph-prompt is-intent"
                disabled={busy || !canSend}
                onClick={() => onQuickAsk(item.text)}
              >
                <PromptIntentIcon intent={item.intent} />
                <span className="tutor-prompt-text">{item.text}</span>
                <span className="tutor-prompt-arrow" aria-hidden="true">→</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <p className="tutor-empty">
          {showingGraph
            ? "可在下方直接针对当前知识图谱自由提问，或在画布中点选节点与关系查看依据。"
            : offlineOnly
              ? "可以选中原稿中的一条记录，向导师核对当前章节。"
              : "选择练习代码，向导师询问当前步骤。"}
        </p>
      )}
    </section>
  );
}

export interface TutorContextBarProps {
  children?: React.ReactNode;
  onDismissTest: () => void;
  onUseProjectIndex: () => void;
  showingGraph?: boolean;
  graphContext?: GraphMentorContext;
  file?: string;
  plainReading?: boolean;
  chapterNumber?: number;
  title?: string;
  selection: string;
  autoCodePath?: string;
  autoCodeActive?: boolean;
  onDismissAutoCode?: () => void;
  hasLessonContent?: boolean;
  includeLessonContext?: boolean;
  onToggleLessonContext?: (include: boolean) => void;
  usePersonalKnowledge?: boolean;
  testSummary?: string;
  testPassed?: boolean;
  nodeContext?: NodeMentorContext;
  projectDigest?: ProjectDigest | null;
  includeFullProjectDigest?: boolean;
  references?: TutorReferenceOption[];
  onRemoveReference?: (key: string) => void;
  boundLocal?: boolean;
  actualMode?: "simulated" | "real";
  providerLabel?: string;
}

export function TutorContextBar({
  children, onDismissTest, onUseProjectIndex, showingGraph, graphContext,
  file, plainReading, chapterNumber, title, selection, autoCodePath, autoCodeActive, onDismissAutoCode,
  hasLessonContent, includeLessonContext, onToggleLessonContext, usePersonalKnowledge,
  testSummary, testPassed, nodeContext, projectDigest, includeFullProjectDigest,
  references, onRemoveReference, boundLocal, actualMode, providerLabel,
}: TutorContextBarProps) {
  const trimmed = selection.trim();
  const stepLabel = chapterNumber !== undefined && chapterNumber >= 0
    ? `第 ${chapterNumber + 1} 章`
    : title ?? "当前步骤";
  const fileLabel = file || "当前文件";
  const isDocDigest = projectDigest?.sourceType === "doc";
  const attachments = [
    showingGraph ? "图谱" : nodeContext ? "知识点教材" : hasLessonContent && includeLessonContext && "本章正文",
    trimmed ? "选区" : autoCodeActive && "本步代码",
    testSummary && "测试结果",
    projectDigest && (isDocDigest
      ? (includeFullProjectDigest ? "文档正文" : "文档索引")
      : (includeFullProjectDigest ? "全量源码" : "项目索引")),
    references?.length ? references.length + " 项引用" : null,
    usePersonalKnowledge && "个人知识库",
  ].filter(Boolean).join("、");
  const summary = (boundLocal ? "本机文件 · " : "") + (attachments || "仅当前步骤信息");

  return (
    <details className="tutor-attachments" onKeyDown={(e) => {
      if (e.key !== "Escape" || !e.currentTarget.open) return;
      e.preventDefault();
      e.currentTarget.open = false;
      e.currentTarget.querySelector("summary")?.focus();
    }}>
      <summary title={summary}>本轮附带 · {summary}</summary>
      <div className="tutor-context-bar" aria-label="当前提问上下文">
        {showingGraph ? (
          <span className="tutor-context-chip">
            {graphContext ? `图谱 · ${graphContext.nodeTitle}` : "图谱 · 全局问答"}
          </span>
        ) : nodeContext ? (
          <span className="tutor-context-chip">
            知识点 · {nodeContext.title}
          </span>
        ) : !trimmed && autoCodeActive && autoCodePath ? (
          <span className="tutor-context-chip is-auto-code">
            <span>{autoCodePath} · 已自动附带本步代码</span>
            {onDismissAutoCode && (
              <button
                type="button"
                className="tutor-context-clear"
                aria-label="取消自动附带本步代码"
                title="取消自动附带本步代码"
                onClick={onDismissAutoCode}
              >
                ×
              </button>
            )}
          </span>
        ) : (
          <span className="tutor-context-chip">
            {plainReading ? stepLabel : `${fileLabel} · ${stepLabel}`}
          </span>
        )}
        {!showingGraph && !nodeContext && hasLessonContent && (
          includeLessonContext ? (
            <span className="tutor-context-chip is-lesson">
              <span>附带本章内容</span>
              {onToggleLessonContext && (
                <button
                  type="button"
                  className="tutor-context-clear"
                  aria-label="取消附带本章内容"
                  title="本步暂不附带本章内容"
                  onClick={() => onToggleLessonContext(false)}
                >
                  ×
                </button>
              )}
            </span>
          ) : (
            <button
              type="button"
              className="tutor-context-chip is-lesson-off"
              title="重新附带本章内容供导师参考"
              onClick={() => onToggleLessonContext?.(true)}
            >
              + 附带本章内容
            </button>
          )
        )}
        {boundLocal && (
          <span
            className={`tutor-context-chip ${actualMode === "real" ? "is-external-send" : "is-local-only"}`}
            title={
              actualMode === "real"
                ? `已选择 ${providerLabel || "真实模型"}，仅发送当前选区或本步代码片段，不会自动写盘`
                : "当前为本机离线模拟模式，代码不会发送到外部服务"
            }
          >
            {actualMode === "real"
              ? `本机文件 · 仅发送选区/当前片段至 ${providerLabel || "真实模型"}`
              : "本机文件 · 仅本机离线"}
          </span>
        )}
        {!nodeContext && !showingGraph && testSummary && (
          <span
            className={`tutor-context-chip ${testPassed ? "is-test-pass" : "is-test-fail"}`}
            title={testSummary}
          >
            <span>{testPassed ? "测试 · 已通过" : "测试 · 未通过"}</span>
            <button type="button" className="tutor-context-clear" aria-label="移除测试结果" onClick={onDismissTest}>×</button>
          </span>
        )}
        {projectDigest && !showingGraph && (
          <span
            className="tutor-context-chip is-project"
            title={
              isDocDigest
                ? (includeFullProjectDigest
                  ? `${projectDigest.sourceRef} · 每轮附带参考文档正文`
                  : `${projectDigest.sourceRef} · 默认仅注入文档索引，可用 @ 点读正文`)
                : (includeFullProjectDigest
                  ? `${projectDigest.sourceRef} · 每轮附带全部核心源码摘要`
                  : `${projectDigest.sourceRef} · 默认仅注入目录树与文件索引，可用 @文件名 点读源码`)
            }
          >
            <span>{isDocDigest
              ? (includeFullProjectDigest ? "文档正文" : "已索引参考文档")
              : (includeFullProjectDigest
                ? `全量源码 · ${projectDigest.files.length} 个文件`
                : `已索引 ${projectDigest.files.length} 个项目文件`)}</span>
            {includeFullProjectDigest && (
              <button
                type="button"
                className="tutor-context-clear"
                aria-label={isDocDigest ? "改为仅附带文档索引" : "改为仅附带项目索引"}
                onClick={onUseProjectIndex}
              >
                ×
              </button>
            )}
          </span>
        )}
        {references && references.map((item) => {
          const key = referenceOptionKey(item);
          return (
            <span key={key} className="tutor-context-chip is-reference" title={item.sublabel ? `${item.sublabel} · ${item.label}` : item.label}>
              <span>@{item.label}</span>
              {onRemoveReference && (
                <button
                  type="button"
                  className="tutor-context-clear"
                  aria-label={`移除引用 ${item.label}`}
                  title={`移除引用 ${item.label}`}
                  onClick={() => onRemoveReference(key)}
                >
                  ×
                </button>
              )}
            </span>
          );
        })}
        {children}
      </div>
    </details>
  );
}
