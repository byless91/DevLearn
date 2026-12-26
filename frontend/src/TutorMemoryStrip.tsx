import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { api, errorMessage } from "./api";
import { chatMarkdownComponents, chatMarkdownElements, markdownRemarkPlugins } from "./markdown";
import {
  MEMORY_KIND_LABELS,
  memoryCardActions,
  memoryStatusLabel,
  type KnowledgeHit,
  type MemoryCardDraft,
  type MemoryCardView,
  type MemoryKind,
  type MemorySource,
  type MemoryStatus,
} from "./MemoryCardPopover";
import type { SaveNoteTarget } from "./TutorThread";

const USE_PK_STORAGE_KEY = "devlearn.usePersonalKnowledge";

function readUsePersonalKnowledge(): boolean {
  try {
    return sessionStorage.getItem(USE_PK_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function useTutorMemory() {
  const [usePersonalKnowledge, setUsePkState] = useState<boolean>(() => readUsePersonalKnowledge());
  const [captureDraft, setCaptureDraft] = useState<MemoryCardDraft | null>(null);
  const [captureToast, setCaptureToast] = useState("");
  const [compacting, setCompacting] = useState(false);

  useEffect(() => {
    if (!captureToast) return;
    const timer = window.setTimeout(() => setCaptureToast(""), 3200);
    return () => window.clearTimeout(timer);
  }, [captureToast]);

  function setUsePersonalKnowledge(next: boolean) {
    setUsePkState(next);
    try {
      sessionStorage.setItem(USE_PK_STORAGE_KEY, next ? "true" : "false");
    } catch {
      // Ignore storage failures in restricted browsing contexts.
    }
  }

  function notifyCardSaved(card: MemoryCardView) {
    setCaptureDraft(null);
    setCaptureToast(`已保存${MEMORY_KIND_LABELS[card.kind]}卡片「${card.title}」`);
  }

  return {
    usePersonalKnowledge,
    setUsePersonalKnowledge,
    captureDraft,
    openCapture: setCaptureDraft,
    closeCapture: () => setCaptureDraft(null),
    captureToast,
    notifyCardSaved,
    compacting,
    setCompacting,
  };
}

function deriveShortTitle(raw: string, fallback: string): string {
  const line = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((item) => item.replace(/^[#>*\-\d.\s]+/, "").replace(/[`*_]/g, "").trim())
    .find(Boolean);
  if (!line) return fallback.slice(0, 60);
  return line.length > 48 ? line.slice(0, 47).trimEnd() + "…" : line;
}

export function buildMemoryCaptureDraft(params: {
  source: MemorySource;
  text: string;
  question?: string;
  titleHint?: string;
  target?: SaveNoteTarget;
  courseId?: string;
  stepId?: string;
}): MemoryCardDraft {
  const cleanText = params.text.trim().slice(0, 1000);
  const kind: MemoryKind = params.source === "self_test_review" ? "misconception" : "insight";
  const defaultTitle =
    params.source === "self_test_review"
      ? `自测误区：${params.titleHint || deriveShortTitle(params.question || cleanText, "本章自测复盘")}`
      : params.source === "compaction"
        ? `阶段复盘：${params.titleHint || "会话工作记忆"}`
        : params.source === "tutor_selection"
          ? deriveShortTitle(cleanText, params.titleHint || "导师要点摘记")
          : deriveShortTitle(params.question || cleanText, params.titleHint || "导师回复摘记");
  return {
    mode: "create",
    kind,
    source: params.source,
    title: defaultTitle.slice(0, 120),
    content: cleanText,
    packId: params.target?.packId ?? null,
    nodeId: params.target?.nodeId ?? null,
    nodeTitle: params.target?.title ?? null,
    courseId: params.courseId ?? null,
    stepId: params.stepId ?? null,
  };
}

export function TutorMemoryContextToggle({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      className={"tutor-memory-toggle" + (checked ? " is-on" : "")}
      title={checked
        ? "提问时按需结合本机生效中的记忆卡片与个人 Wiki（自检与关系解释自动隔离）"
        : "已关闭：本轮提问不检索个人记忆卡片与个人 Wiki"}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>结合我的知识库</span>
    </label>
  );
}

export function TutorKnowledgeHitsBar({
  hits,
  onOpenNoteTarget,
}: {
  hits?: KnowledgeHit[] | null;
  onOpenNoteTarget?: (target: SaveNoteTarget) => void;
}) {
  const [open, setOpen] = useState(false);
  const [updatedStatus, setUpdatedStatus] = useState<Record<string, MemoryStatus>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  if (!hits || hits.length === 0) return null;

  async function updateHitStatus(hit: KnowledgeHit, nextStatus: MemoryStatus) {
    if (hit.kind !== "card" || busyId) return;
    setBusyId(hit.id);
    setError("");
    try {
      await api(`/memory/cards/${encodeURIComponent(hit.id)}`, { status: nextStatus }, "PUT");
      setUpdatedStatus((prev) => ({ ...prev, [hit.id]: nextStatus }));
    } catch (cause) {
      setError(errorMessage(cause, "更新卡片状态失败，请重试。"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="tutor-memory-hits" data-open={open ? "true" : undefined}>
      <button
        type="button"
        className="tutor-memory-hits-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span>本轮已附带 {hits.length} 条个人知识</span>
      </button>
      {open && (
        <div className="tutor-memory-hits-list">
          {error && <p className="mem-error" role="alert">{error}</p>}
          {hits.map((hit) => {
            const cardKind = hit.kind === "card" ? hit.cardKind : null;
            const status: MemoryStatus = updatedStatus[hit.id] ?? (hit.status ?? "active");
            const primaryAction = cardKind && status === "active"
              ? memoryCardActions(cardKind, status).primary
              : undefined;
            return (
              <div key={`${hit.kind}:${hit.id}`} className="tutor-memory-hit-item">
                <div className="tutor-memory-hit-head">
                  <span className="tutor-memory-reason" data-kind={hit.cardKind ?? "wiki"}>
                    {hit.matchReason}
                  </span>
                  <strong className="tutor-memory-hit-title">{hit.title}</strong>
                  {cardKind && status !== "active" && (
                    <span className="mem-status-badge" data-status={status}>
                      {memoryStatusLabel(cardKind, status)}
                    </span>
                  )}
                </div>
                <p className="tutor-memory-hit-excerpt">{hit.excerpt}</p>
                <div className="tutor-memory-hit-actions">
                  {hit.packId && hit.nodeId && onOpenNoteTarget && (
                    <button
                      type="button"
                      className="mem-link-btn"
                      onClick={() => onOpenNoteTarget({
                        packId: hit.packId!,
                        nodeId: hit.nodeId!,
                        title: hit.title,
                      })}
                    >
                      打开笔记
                    </button>
                  )}
                  {primaryAction && (
                    <button
                      type="button"
                      className="mem-btn-sm"
                      disabled={busyId === hit.id}
                      onClick={() => void updateHitStatus(hit, primaryAction.nextStatus)}
                    >
                      {busyId === hit.id ? "更新中…" : primaryAction.label}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function TutorWorkingMemoryCard({
  state,
  summary,
  onSaveToCard,
}: {
  state?: "compacting" | "compacted" | null;
  summary?: string | null;
  onSaveToCard?: (summary: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const cleanSummary = summary?.trim() ?? "";

  if (!state && !cleanSummary) return null;

  if (state === "compacting") {
    return (
      <div className="tutor-compaction-banner" data-state="compacting" role="status">
        正在整理并压缩当前会话上下文…
      </div>
    );
  }

  if (!cleanSummary) {
    return (
      <div className="tutor-compaction-banner" data-state="compacted" role="status">
        已自动压缩早期对话，释放上下文空间
      </div>
    );
  }

  return (
    <section
      className="tutor-compaction-banner tutor-working-memory"
      data-state="compacted"
      aria-label="工作记忆卡"
    >
      <div className="tutor-wm-head">
        <button
          type="button"
          className="tutor-wm-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span aria-hidden="true">{open ? "▾" : "▸"}</span>
          <span>工作记忆卡</span>
          <small>已整理当前会话上下文</small>
        </button>
        {onSaveToCard && (
          <button
            type="button"
            className="mem-btn-sm"
            onClick={() => onSaveToCard(cleanSummary)}
          >
            沉淀为记忆卡片
          </button>
        )}
      </div>
      {open && (
        <div className="tutor-wm-body">
          <Markdown
            skipHtml
            unwrapDisallowed
            remarkPlugins={markdownRemarkPlugins}
            allowedElements={chatMarkdownElements}
            components={chatMarkdownComponents}
          >
            {cleanSummary}
          </Markdown>
        </div>
      )}
    </section>
  );
}
