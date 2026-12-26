import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, errorMessage } from "./api";
import {
  formatAuthorMetrics,
  taskError,
  useAuthorStream,
  type AssistantMode,
  type AuthorTutorConfig,
} from "./AuthorAssistant";
import {
  MEMORY_KIND_LABELS,
  memoryCardActions,
  memoryStatusLabel,
  MemoryCardPopover,
  type MemoryCardDraft,
  type MemoryCardView,
  type MemoryStatus,
} from "./MemoryCardPopover";
import type { components } from "./schema";

type NodeStudyData = components["schemas"]["NodeStudyView"];
type PersonalWikiTaskView = components["schemas"]["PersonalWikiTaskView"];
type PersonalWikiResult = components["schemas"]["PersonalWikiResult"];

interface DiffLine {
  type: "same" | "add" | "del";
  text: string;
}

function readDefaultWikiMode(): AssistantMode {
  try {
    return localStorage.getItem("devlearn.tutorMode") === "real" ? "real" : "simulated";
  } catch {
    return "simulated";
  }
}

export function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const before = beforeText.replace(/\r\n/g, "\n").trim() ? beforeText.replace(/\r\n/g, "\n").split("\n") : [];
  const after = afterText.replace(/\r\n/g, "\n").trim() ? afterText.replace(/\r\n/g, "\n").split("\n") : [];
  const m = before.length;
  const n = after.length;
  if (m === 0) return after.map((text) => ({ type: "add", text }));
  if (n === 0) return before.map((text) => ({ type: "del", text }));
  if ((m + 1) * (n + 1) > 250_000) {
    return [
      ...before.map((text): DiffLine => ({ type: "del", text })),
      ...after.map((text): DiffLine => ({ type: "add", text })),
    ];
  }
  const cols = n + 1;
  const dp = new Uint32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i * cols + j] = before[i] === after[j]
        ? dp[(i + 1) * cols + (j + 1)] + 1
        : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (before[i] === after[j]) {
      out.push({ type: "same", text: before[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      out.push({ type: "del", text: before[i] });
      i += 1;
    } else {
      out.push({ type: "add", text: after[j] });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ type: "del", text: before[i] });
    i += 1;
  }
  while (j < n) {
    out.push({ type: "add", text: after[j] });
    j += 1;
  }
  return out;
}

function NodeMemoryCardsBar({
  cards,
  loading,
  expanded,
  busyCardId,
  disabled,
  onToggleExpand,
  onCreate,
  onSetStatus,
  onEdit,
}: {
  cards: MemoryCardView[];
  loading: boolean;
  expanded: boolean;
  busyCardId: string | null;
  disabled: boolean;
  onToggleExpand: () => void;
  onCreate: () => void;
  onSetStatus: (card: MemoryCardView, nextStatus: MemoryStatus) => void;
  onEdit: (card: MemoryCardView) => void;
}) {
  return (
    <div className="wiki-cards-box">
      <div className="wiki-cards-head">
        <button
          type="button"
          className="wiki-cards-toggle"
          aria-expanded={expanded}
          onClick={onToggleExpand}
        >
          <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          <span>关联记忆卡片（{loading ? "…" : cards.length}）</span>
        </button>
        <button type="button" className="mem-btn-sm" disabled={disabled} onClick={onCreate}>
          + 新增卡片
        </button>
      </div>
      {expanded && (
        <div className="wiki-cards-list">
          {cards.length === 0 ? (
            <p className="wiki-cards-empty">该知识点下还没有关联记忆卡片，可点击「+ 新增卡片」记录误区或心得。</p>
          ) : (
            cards.map((card) => {
              const actions = memoryCardActions(card.kind, card.status);
              const cardBusy = disabled || busyCardId === card.id;
              return (
                <div key={card.id} className="wiki-mini-card" data-status={card.status}>
                  <div className="wiki-mini-card-main">
                    <div className="wiki-mini-card-head">
                      <span className="mem-badge" data-kind={card.kind}>{MEMORY_KIND_LABELS[card.kind]}</span>
                      <span className="mem-status-badge" data-status={card.status}>
                        {memoryStatusLabel(card.kind, card.status)}
                      </span>
                      <strong>{card.title}</strong>
                    </div>
                    <p>{card.content}</p>
                  </div>
                  <div className="wiki-mini-card-actions">
                    {actions.primary && (
                      <button
                        type="button"
                        className="mem-btn-sm"
                        disabled={cardBusy}
                        onClick={() => onSetStatus(card, actions.primary!.nextStatus)}
                      >
                        {actions.primary.label}
                      </button>
                    )}
                    <button type="button" className="mem-btn-sm" disabled={disabled} onClick={() => onEdit(card)}>
                      编辑
                    </button>
                    {actions.archive && (
                      <button
                        type="button"
                        className="mem-btn-sm"
                        disabled={cardBusy}
                        onClick={() => onSetStatus(card, actions.archive!.nextStatus)}
                      >
                        {actions.archive.label}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

function WikiDiffPreview({
  beforeMarkdown,
  result,
  replyMeta,
  stale,
  running,
  applying,
  applyError,
  onConfirm,
  onResynthesize,
  onDiscard,
}: {
  beforeMarkdown: string;
  result: PersonalWikiResult;
  replyMeta?: string;
  stale: boolean;
  running: boolean;
  applying: boolean;
  applyError: string;
  onConfirm: () => void;
  onResynthesize: () => void;
  onDiscard: () => void;
}) {
  const diffLines = useMemo(
    () => computeLineDiff(beforeMarkdown, result.markdown),
    [beforeMarkdown, result.markdown],
  );
  const addedCount = diffLines.filter((line) => line.type === "add").length;
  const removedCount = diffLines.filter((line) => line.type === "del").length;
  return (
    <section className="wiki-diff-panel" aria-label="个人 Wiki 整理预览">
      <div className="wiki-diff-head">
        <div>
          <h3>个人 Wiki 整理预览（确认后才写入「我的笔记」）</h3>
          <small>
            基于 {result.sourceCount} 条本地素材 · +{addedCount} 行 / -{removedCount} 行
            {replyMeta ? ` · ${replyMeta}` : ""}
          </small>
        </div>
        <div className="wiki-diff-actions">
          <button type="button" disabled={applying} onClick={onDiscard}>放弃预览</button>
          {stale && (
            <button type="button" disabled={running || applying} onClick={onResynthesize}>
              {running ? "正在重新整理…" : "重新整理"}
            </button>
          )}
          <button type="button" className="primary" disabled={applying || stale} onClick={onConfirm}>
            {applying ? "正在写入…" : "确认写入我的笔记"}
          </button>
        </div>
      </div>
      <p className="wiki-diff-summary">{result.summary}</p>
      {stale && (
        <p className="mem-error" role="alert">整理期间你的笔记已更新，请重新整理，以保留最新内容。</p>
      )}
      {result.gaps && result.gaps.length > 0 && (
        <ul className="wiki-diff-gaps" aria-label="待补充建议">
          {result.gaps.map((gap) => <li key={gap}>待补充：{gap}</li>)}
        </ul>
      )}
      {applyError && <p className="mem-error" role="alert">{applyError}</p>}
      <div className="wiki-diff-lines" role="region" aria-label="前后内容差异对比">
        {diffLines.map((line, index) => (
          <div key={index} className={`wiki-diff-line is-${line.type}`}>
            <span className="wiki-diff-gutter" aria-hidden="true">
              {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
            </span>
            <span className="wiki-diff-text">{line.text || "\u00A0"}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function WikiSynthBar({
  disabled, running, applying, hasSources, mode, tutorConfig,
  onSynthesize, onCancel, onModeChange,
}: {
  disabled: boolean;
  running: boolean;
  applying: boolean;
  hasSources: boolean;
  mode: AssistantMode;
  tutorConfig: AuthorTutorConfig;
  onSynthesize: () => void;
  onCancel: () => void;
  onModeChange: (next: AssistantMode) => void;
}) {
  return (
    <div className="wiki-synth-bar">
      <div className="wiki-synth-controls">
        <button type="button" className="wiki-synth-btn" disabled={disabled || running || applying || !hasSources}
          title={hasSources ? "将当前笔记与关联卡片整理为 4 段个人 Wiki（预览 Diff 后再确认写入）" : "请先记录个人笔记或关联卡片"}
          onClick={onSynthesize}>
          <span aria-hidden="true">✧</span> {running ? "正在整理个人 Wiki…" : "AI 整理为个人 Wiki"}
        </button>
        {running && <button type="button" className="mem-btn-sm" onClick={onCancel}>取消</button>}
        <select className="wiki-mode-select" aria-label="Wiki 整理调用方式" disabled={disabled || running || applying}
          value={mode} onChange={(event) => onModeChange(event.target.value === "real" ? "real" : "simulated")}>
          <option value="simulated">离线演示</option>
          <option value="real">真实模型（{tutorConfig.providerLabel} · {tutorConfig.modelId}）</option>
        </select>
      </div>
      {!hasSources && (
        <small className="wiki-synth-hint">先记一段笔记或添加 1 张记忆卡片，即可一键整理为结构化个人 Wiki。</small>
      )}
    </div>
  );
}

function WikiInsufficientNotice({
  summary, onOpenSettings, onDismiss,
}: {
  summary: string;
  onOpenSettings?: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="wiki-insufficient" role="status">
      <p>{summary}</p>
      <div className="wiki-insufficient-actions">
        {onOpenSettings && <button type="button" className="mem-btn-sm" onClick={onOpenSettings}>配置模型</button>}
        <button type="button" className="mem-btn-sm" onClick={onDismiss}>收起</button>
      </div>
    </div>
  );
}

export interface PersonalWikiAssistProps {
  node: NodeStudyData;
  disabled?: boolean;
  settingsVersion?: number;
  onOpenSettings?: () => void;
  onUpdated: (next: NodeStudyData) => void;
  onNotice?: (message: string) => void;
}

export function PersonalWikiAssist({
  node,
  disabled = false,
  settingsVersion = 0,
  onOpenSettings,
  onUpdated,
  onNotice,
}: PersonalWikiAssistProps) {
  const scopeKey = `${node.packId}:${node.nodeId}`;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const reqSeqRef = useRef(0);
  const modeTouchedRef = useRef(false);
  const stream = useAuthorStream();

  const [cards, setCards] = useState<MemoryCardView[]>([]);
  const [cardsLoading, setCardsLoading] = useState(true);
  const [cardsExpanded, setCardsExpanded] = useState(true);
  const [busyCardId, setBusyCardId] = useState<string | null>(null);
  const [draft, setDraft] = useState<MemoryCardDraft | null>(null);
  const [mode, setMode] = useState<AssistantMode>(() => readDefaultWikiMode());
  const [tutorConfig, setTutorConfig] = useState<AuthorTutorConfig>({
    providerLabel: "DoCode", modelId: "deepseek-v4.1-flash", credentialConfigured: null,
  });
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [applyError, setApplyError] = useState("");
  const [replyMeta, setReplyMeta] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<PersonalWikiResult | null>(null);

  const loadCards = useCallback(async () => {
    setCardsLoading(true);
    try {
      const loaded: MemoryCardView[] = await api(
        `/memory/cards?packId=${encodeURIComponent(node.packId)}&nodeId=${encodeURIComponent(node.nodeId)}&limit=50`,
      );
      if (scopeKeyRef.current === `${node.packId}:${node.nodeId}`) {
        setCards(loaded.filter((item) => item.status !== "archived"));
      }
    } catch {
      if (scopeKeyRef.current === `${node.packId}:${node.nodeId}`) setCards([]);
    } finally {
      if (scopeKeyRef.current === `${node.packId}:${node.nodeId}`) setCardsLoading(false);
    }
  }, [node.packId, node.nodeId]);

  useEffect(() => {
    setResult(null); setError(""); setApplyError(""); setReplyMeta(undefined);
    void loadCards();
  }, [loadCards]);

  useEffect(() => {
    let active = true;
    void api("/settings/tutor")
      .then((loaded: components["schemas"]["TutorSettings"]) => {
        if (!active) return;
        setTutorConfig({
          providerLabel: loaded.providerLabel || loaded.provider,
          modelId: loaded.preferences.modelId,
          credentialConfigured: loaded.credentialConfigured,
        });
        if (!modeTouchedRef.current) {
          setMode(loaded.credentialConfigured && readDefaultWikiMode() === "real" ? "real" : "simulated");
        }
      })
      .catch(() => { if (active) setTutorConfig((prev) => ({ ...prev, credentialConfigured: null })); });
    return () => { active = false; };
  }, [settingsVersion]);

  async function setCardStatus(card: MemoryCardView, nextStatus: MemoryStatus) {
    setBusyCardId(card.id); setError("");
    try {
      await api(`/memory/cards/${encodeURIComponent(card.id)}`, { status: nextStatus }, "PUT");
      await loadCards();
    } catch (cause) {
      setError(errorMessage(cause, "更新卡片状态失败，请重试。"));
    } finally {
      setBusyCardId(null);
    }
  }

  async function synthesizeWiki() {
    if (running || applying || disabled) return;
    const seq = ++reqSeqRef.current;
    const startScope = scopeKey;
    setRunning(true); setError(""); setApplyError(""); setResult(null); setReplyMeta(undefined);
    try {
      const reply = await stream.start<PersonalWikiTaskView>(
        `/memory/wiki/${encodeURIComponent(node.packId)}/${encodeURIComponent(node.nodeId)}/synthesize`,
        (runId) => `/memory/wiki/${encodeURIComponent(node.packId)}/${encodeURIComponent(node.nodeId)}/tasks/${encodeURIComponent(runId)}`,
        { mode },
        { busyMessage: "当前已有执行中的 AI 任务，请等待或先取消。", unmountedMessage: "已离开当前知识点" },
      );
      if (reqSeqRef.current !== seq || scopeKeyRef.current !== startScope) return;
      if (reply.status !== "completed" || !reply.result) {
        setError(taskError(reply, {
          fallback: "个人 Wiki 整理暂不可用，请重试。",
          invalidMessage: "模型返回的 Wiki 格式不完整或超出篇幅限制，请重试。",
        }));
        return;
      }
      setReplyMeta(formatAuthorMetrics(reply));
      setResult(reply.result);
    } catch (cause) {
      if (reqSeqRef.current === seq && scopeKeyRef.current === startScope) {
        setError(errorMessage(cause, "个人 Wiki 整理失败，请重试。"));
      }
    } finally {
      if (reqSeqRef.current === seq && scopeKeyRef.current === startScope) setRunning(false);
    }
  }

  const wikiStale = Boolean(result && result.kind === "wiki" && result.currentRevision !== node.personal.revision);

  async function confirmWriteWiki() {
    if (!result || result.kind !== "wiki" || applying || result.currentRevision !== node.personal.revision) return;
    setApplying(true); setApplyError("");
    try {
      const updated: NodeStudyData = await api(
        `/knowledge/nodes/${encodeURIComponent(node.packId)}/${encodeURIComponent(node.nodeId)}`,
        { target: "personal", revision: result.currentRevision, markdown: result.markdown, resources: node.personal.resources },
        "PUT",
      );
      setResult(null);
      onUpdated(updated);
      onNotice?.("已将整理后的个人 Wiki 写入「我的笔记」（教材内容未受影响）。");
    } catch (cause) {
      setApplyError(
        cause instanceof ApiError && cause.status === 409
          ? "「我的笔记」已在外处更新，未覆盖你的手写内容。请刷新后再重新整理。"
          : errorMessage(cause, "写入「我的笔记」失败，请重试。"),
      );
    } finally {
      setApplying(false);
    }
  }

  const hasSources = Boolean(node.personal.markdown.trim()) || cards.length > 0;
  return (
    <div className="wiki-assist-wrap">
      <NodeMemoryCardsBar
        cards={cards} loading={cardsLoading} expanded={cardsExpanded} busyCardId={busyCardId}
        disabled={disabled || running || applying} onToggleExpand={() => setCardsExpanded((v) => !v)}
        onCreate={() => setDraft({
          mode: "create", kind: "insight", title: "", content: "", source: "manual",
          packId: node.packId, nodeId: node.nodeId, nodeTitle: node.title,
        })}
        onSetStatus={(c, next) => void setCardStatus(c, next)}
        onEdit={(c) => setDraft({
          mode: "edit", cardId: c.id, title: c.title, content: c.content, kind: c.kind, status: c.status,
          source: c.source, packId: node.packId, nodeId: node.nodeId, nodeTitle: node.title,
        })}
      />
      <WikiSynthBar
        disabled={disabled} running={running} applying={applying} hasSources={hasSources}
        mode={mode} tutorConfig={tutorConfig} onSynthesize={() => void synthesizeWiki()}
        onCancel={() => void stream.cancel()}
        onModeChange={(next) => { modeTouchedRef.current = true; setMode(next); }}
      />
      {error && <p className="mem-error" role="alert">{error}</p>}
      {result && result.kind === "insufficient" && (
        <WikiInsufficientNotice summary={result.summary} onOpenSettings={onOpenSettings} onDismiss={() => setResult(null)} />
      )}
      {result && result.kind === "wiki" && (
        <WikiDiffPreview
          beforeMarkdown={node.personal.markdown} result={result} replyMeta={replyMeta}
          stale={wikiStale} running={running} applying={applying} applyError={applyError}
          onConfirm={() => void confirmWriteWiki()} onResynthesize={() => void synthesizeWiki()}
          onDiscard={() => { setResult(null); setApplyError(""); }}
        />
      )}
      <MemoryCardPopover draft={draft} fixedNode onSaved={() => { setDraft(null); void loadCards(); }} onClose={() => setDraft(null)} />
    </div>
  );
}
