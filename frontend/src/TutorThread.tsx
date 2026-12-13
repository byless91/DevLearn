import { isValidElement, useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import Markdown from "react-markdown";
import type { GraphMentorContext } from "./Graph";
import type { NodeMentorContext } from "./NodeStudy";
import type { ProjectDigest } from "./ResourceLinks";
import type { components } from "./schema";

const tutorMarkdownElements = [
  "p", "strong", "em", "code", "pre", "ul", "ol", "li", "blockquote", "h3", "h4", "br", "hr",
];

export type TutorReply = components["schemas"]["State"];
export type TutorTurn = {
  runId: string;
  question?: string;
  reply: TutorReply;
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

const FOLLOWUP_CHIPS = ["再给一点提示", "举个具体例子"] as const;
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

function TutorReplyActions({
  text,
  saveTargets,
  onSaveToNote,
}: {
  text: string;
  saveTargets?: SaveNoteTarget[];
  onSaveToNote?: (target: SaveNoteTarget, markdown: string) => Promise<void>;
}) {
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedLabel, setSavedLabel] = useState("");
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
    setMenuOpen(false);
    try {
      await onSaveToNote(target, text);
      setSavedLabel(saveTargets && saveTargets.length === 1 ? "✓ 已存笔记" : `✓ 已存入「${target.title}」`);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "保存笔记失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  const targets = saveTargets ?? [];
  const canSave = Boolean(onSaveToNote && targets.length > 0);
  const singleTarget = targets.length === 1 ? targets[0] : undefined;

  return (
    <div className="tutor-card-actions" role="group" aria-label="回复操作">
      <button
        type="button"
        className="tutor-card-action-btn"
        onClick={() => void handleCopyReply()}
      >
        {copied ? "已复制" : "复制回答"}
      </button>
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
      {saveError && <small className="tutor-action-error" role="alert">{saveError}</small>}
    </div>
  );
}

export interface TutorThreadProps {
  threadKey: string;
  turns: TutorTurn[];
  compactionState?: "compacting" | "compacted" | null;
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
  labels: Record<TutorReply["status"], string>;
  failures: Record<string, string>;
  coaching?: React.ReactNode;
  onQuickAsk: (question: string) => void;
  onExplainRelation: (relation: components["schemas"]["RelationRef"]) => void;
  onApprove: (runId: string, callId: string, allow: boolean) => void;
  onProposal: (id: string) => void;
  saveNoteTargets?: SaveNoteTarget[];
  onSaveToNote?: (target: SaveNoteTarget, markdown: string) => Promise<void>;
}

function buildQuickPrompts(
  courseQuestion: string | undefined,
  offlineOnly: boolean,
  projectDigest?: ProjectDigest | null,
  nodeContext?: NodeMentorContext,
): QuickPromptItem[] {
  const candidates: QuickPromptItem[] = [];
  if (projectDigest && projectDigest.files.length > 0) {
    candidates.push(
      { text: "帮我梳理这个项目的核心目录和入口调用链", intent: "walkthrough" },
      { text: "这个项目最关键的配置或模块边界在哪里？", intent: "breakdown" },
    );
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
  threadKey,
  turns,
  compactionState,
  showingGraph,
  graphContext,
  nodeContext,
  offlineOnly,
  projectDigest,
  courseQuestion,
  title,
  currentStep,
  lessons,
  busy,
  canSend,
  labels,
  failures,
  coaching,
  onQuickAsk,
  onExplainRelation,
  onApprove,
  onProposal,
  saveNoteTargets,
  onSaveToNote,
}: TutorThreadProps) {
  const [showEarlier, setShowEarlier] = useState(false);
  const logRef = useRef<HTMLElement>(null);
  const latest = turns[turns.length - 1];

  useEffect(() => {
    setShowEarlier(false);
  }, [threadKey]);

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

    return (
      <div className="tutor-turn" key={turn.runId} data-latest={isLatest || undefined}>
        {showDivider && stepMeta && (
          <div className="tutor-chapter-divider" role="separator">
            <span>切至{stepMeta.badge}{stepMeta.title ? ` · ${stepMeta.title}` : ""}</span>
          </div>
        )}
        {questionText && !relation && (
          <div className="tutor-user-bubble">
            <div className="tutor-user-head">
              <span className="tutor-role">你</span>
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
              {stepMeta && !questionText && <span className="tutor-step-badge">{stepMeta.badge}</span>}
            </span>
            <small className="tutor-status-meta">
              {visible.mode === "real"
                ? (PROVIDER_DISPLAY_LABELS[visible.execution?.provider ?? ""] ?? "真实模型")
                : "模拟"} · {labels[visible.status]}
            </small>
          </div>
          {relation && <h3>{relation.source.title} · {relation.label} → {relation.target.title}</h3>}
          {visible.text && (
            <div className="tutor-response">
              <Markdown
                skipHtml
                unwrapDisallowed
                allowedElements={tutorMarkdownElements}
                components={{ pre: TutorCodeBlock }}
              >
                {visible.text}
              </Markdown>
            </div>
          )}
          {streaming && (
            <div className="tutor-streaming-indicator" role="status" aria-label="导师正在生成回复">
              <span className="tutor-streaming-dots" aria-hidden="true">
                <i className="tutor-streaming-dot" />
                <i className="tutor-streaming-dot" />
                <i className="tutor-streaming-dot" />
              </span>
              <span>正在生成…</span>
            </div>
          )}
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
          {visible.reason && <p className="tutor-reason">{failures[visible.reason] ?? visible.reason}</p>}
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
          {visible.status === "completed" && visible.text.trim() && (
            <TutorReplyActions
              text={visible.text}
              saveTargets={saveNoteTargets}
              onSaveToNote={onSaveToNote}
            />
          )}
        </div>
        {isLatest && (coaching || visible.status === "completed") && !busy && canSend && (
          <div className="tutor-followups" aria-label="快捷追问">
            {coaching ?? FOLLOWUP_CHIPS.map((chip) => (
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
        <div className="tutor-thread">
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
          {compactionState && (
            <div
              className="tutor-compaction-banner"
              data-state={compactionState}
              role="status"
            >
              {compactionState === "compacting"
                ? "正在自动压缩早期上下文…"
                : "已自动压缩早期对话，释放上下文空间"}
            </div>
          )}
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
  selectionSource?: "editor" | "reading";
  autoCodePath?: string;
  autoCodeActive?: boolean;
  onDismissAutoCode?: () => void;
  hasLessonContent?: boolean;
  includeLessonContext?: boolean;
  onToggleLessonContext?: (include: boolean) => void;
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
  onClearSelection?: () => void;
}

export function TutorContextBar({
  children,
  onDismissTest,
  onUseProjectIndex,
  showingGraph,
  graphContext,
  file,
  plainReading,
  chapterNumber,
  title,
  selection,
  selectionSource,
  autoCodePath,
  autoCodeActive,
  onDismissAutoCode,
  hasLessonContent,
  includeLessonContext,
  onToggleLessonContext,
  testSummary,
  testPassed,
  nodeContext,
  projectDigest,
  includeFullProjectDigest,
  references,
  onRemoveReference,
  boundLocal,
  actualMode,
  providerLabel,
  onClearSelection,
}: TutorContextBarProps) {
  const trimmed = selection.trim();
  const lines = trimmed ? selection.split(/\r?\n/).length : 0;
  const chars = trimmed ? [...selection].length : 0;
  const stepLabel = chapterNumber !== undefined && chapterNumber >= 0
    ? `第 ${chapterNumber + 1} 章`
    : title ?? "当前步骤";
  const fileLabel = file || "当前文件";
  const attachments = [
    showingGraph ? "图谱" : nodeContext ? "知识点教材" : hasLessonContent && includeLessonContext && "本章正文",
    trimmed ? "选区" : autoCodeActive && "本步代码",
    testSummary && "测试结果",
    projectDigest && (includeFullProjectDigest ? "全量源码" : "项目索引"),
    references?.length ? references.length + " 项引用" : null,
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
          <>
            <span className="tutor-context-chip">
              知识点 · {nodeContext.title}
            </span>
            {trimmed && (
              <span className="tutor-context-chip is-selection">
                <span>已引用正文 · {chars} 字</span>
                {onClearSelection && (
                  <button
                    type="button"
                    className="tutor-context-clear"
                    aria-label="清除引用选区"
                    title="清除引用选区"
                    onClick={onClearSelection}
                  >
                    ×
                  </button>
                )}
              </span>
            )}
          </>
        ) : trimmed ? (
          <span className="tutor-context-chip is-selection">
            <span>
              {selectionSource === "reading"
                ? `已引用正文 · ${chars} 字`
                : `${fileLabel} · 已选 ${lines} 行（${chars} 字）`}
            </span>
            {onClearSelection && (
              <button
                type="button"
                className="tutor-context-clear"
                aria-label={selectionSource === "reading" ? "清除引用选区" : "清除代码选区"}
                title={selectionSource === "reading" ? "清除引用选区" : "清除代码选区"}
                onClick={onClearSelection}
              >
                ×
              </button>
            )}
          </span>
        ) : autoCodeActive && autoCodePath ? (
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
              includeFullProjectDigest
                ? `${projectDigest.sourceRef} · 每轮附带全部核心源码摘要`
                : `${projectDigest.sourceRef} · 默认仅注入目录树与文件索引，可用 @文件名 点读源码`
            }
          >
            <span>{includeFullProjectDigest
              ? `全量源码 · ${projectDigest.files.length} 个文件`
              : `已索引 ${projectDigest.files.length} 个项目文件`}</span>
            {includeFullProjectDigest && (
              <button type="button" className="tutor-context-clear" aria-label="改为仅附带项目索引" onClick={onUseProjectIndex}>×</button>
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
