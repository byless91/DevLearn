import { useCallback, useEffect, useRef, useState } from "react";
import type { components } from "./schema";

type RetryPayload = components["schemas"]["RetryPayload"];

export const TUTOR_FAILURE_MESSAGES: Record<string, string> = {
  missing_credential: "服务端尚未配置当前服务商的 API Key，请先在导师设置中填写。",
  model_unavailable: "当前所选模型暂不可用，请在导师设置中核对模型名称。",
  provider_auth: "模型服务商拒绝了当前 API Key，请在导师设置中核对凭据。",
  provider_model: "所选模型不存在或暂不可用，请在导师设置中切换模型。",
  rate_limit: "模型服务商请求频率受限，可稍后重试或切回离线演示。",
  provider_network: "与模型服务商的连接中断或超时，请重试或检查网络与 Base URL。",
  provider_error: "模型服务商本次返回异常，可稍后重试或在导师设置中测试连接。",
  model_timeout: "模型响应超时，可重试或切回离线演示。",
  worker_exited: "本地助手进程意外退出，点击重试即可恢复。",
  tool_policy: "本次请求触发了安全策略限制，已中止。",
  skill_unavailable: "教学 Skill 无法加载，请检查本地安装内容。",
  cancelled: "已取消本次执行。",
};

const SETTINGS_FIRST_REASONS = new Set([
  "provider_auth",
  "provider_model",
  "missing_credential",
  "model_unavailable",
]);

export function describeTutorFailure(reason?: string | null): string {
  if (!reason) return "模型请求失败，可重试或检查导师设置。";
  return TUTOR_FAILURE_MESSAGES[reason] ?? `请求失败（${reason}），可稍后重试。`;
}

export interface TutorRetryState {
  runId: string;
  attempt: number;
  maxAttempts: number;
  delayMs?: number;
  reason?: string;
}

export interface ResilienceContextSnapshot {
  contextKey: string;
  scope: string;
  mode: "simulated" | "real";
  providerKey: string;
}

export interface PendingFollowup {
  kind: "queued" | "interrupt";
  status: "waiting" | "cancelling" | "paused_error" | "paused_context";
  text: string;
  snapshot: ResilienceContextSnapshot;
}

function sameResilienceContext(a: ResilienceContextSnapshot, b: ResilienceContextSnapshot): boolean {
  return a.contextKey === b.contextKey && a.mode === b.mode && a.providerKey === b.providerKey;
}

function settlePendingFollowup(
  cur: PendingFollowup,
  finalStatus: "completed" | "failed" | "cancelled",
  current: ResilienceContextSnapshot,
): {
  nextPending: PendingFollowup | null;
  ready: { text: string; snapshot: ResilienceContextSnapshot } | null;
  suppressDraftRestore: boolean;
} {
  const matches = sameResilienceContext(cur.snapshot, current);
  if (cur.kind === "interrupt") {
    if (cur.status === "cancelling" && matches) {
      return { nextPending: null, ready: { text: cur.text, snapshot: cur.snapshot }, suppressDraftRestore: true };
    }
    return {
      nextPending: cur.status === "paused_context" ? cur : { ...cur, status: "paused_context" },
      ready: null,
      suppressDraftRestore: true,
    };
  }
  if (cur.status !== "waiting") return { nextPending: cur, ready: null, suppressDraftRestore: false };
  if (!matches) return { nextPending: { ...cur, status: "paused_context" }, ready: null, suppressDraftRestore: false };
  if (finalStatus === "completed") {
    return { nextPending: null, ready: { text: cur.text, snapshot: cur.snapshot }, suppressDraftRestore: false };
  }
  return { nextPending: { ...cur, status: "paused_error" }, ready: null, suppressDraftRestore: false };
}

export function useTutorResilience(options: {
  busy: boolean;
  context: ResilienceContextSnapshot;
  onDispatch: (text: string) => void;
}) {
  const { busy, context, onDispatch } = options;
  const [retryState, setRetryState] = useState<TutorRetryState | null>(null);
  const [pending, setPending] = useState<PendingFollowup | null>(null);
  const [readyToSend, setReadyToSend] = useState<{
    text: string;
    snapshot: ResilienceContextSnapshot;
  } | null>(null);

  const pendingRef = useRef<PendingFollowup | null>(null);
  pendingRef.current = pending;
  const contextRef = useRef<ResilienceContextSnapshot>(context);
  contextRef.current = context;
  const dispatchRef = useRef(onDispatch);
  dispatchRef.current = onDispatch;

  const { contextKey, mode, providerKey } = context;

  useEffect(() => {
    const current = contextRef.current;
    setPending((prev) => {
      if (!prev || prev.status === "paused_context" || sameResilienceContext(prev.snapshot, current)) return prev;
      const next: PendingFollowup = { ...prev, status: "paused_context" };
      pendingRef.current = next;
      return next;
    });
    setReadyToSend((prev) => {
      if (!prev || sameResilienceContext(prev.snapshot, current)) return prev;
      const paused: PendingFollowup = { kind: "queued", status: "paused_context", text: prev.text, snapshot: prev.snapshot };
      pendingRef.current = paused;
      setPending(paused);
      return null;
    });
  }, [contextKey, mode, providerKey]);

  useEffect(() => {
    if (busy || !readyToSend) return;
    const item = readyToSend;
    setReadyToSend(null);
    if (!sameResilienceContext(item.snapshot, contextRef.current)) {
      const paused: PendingFollowup = { kind: "queued", status: "paused_context", text: item.text, snapshot: item.snapshot };
      pendingRef.current = paused;
      setPending(paused);
      return;
    }
    dispatchRef.current(item.text);
  }, [busy, readyToSend, contextKey, mode, providerKey]);

  const onRetryEvent = useCallback((runId: string, payload: RetryPayload) => {
    if (payload.stage === "start") {
      setRetryState({
        runId,
        attempt: payload.attempt,
        maxAttempts: payload.maxAttempts ?? 2,
        delayMs: payload.delayMs ?? undefined,
        reason: payload.reason ?? undefined,
      });
    } else {
      setRetryState((prev) => (prev?.runId === runId ? null : prev));
    }
  }, []);

  const clearRetry = useCallback((runId?: string) => {
    setRetryState((prev) => (!prev || (runId && prev.runId !== runId) ? prev : null));
  }, []);

  const queueNext = useCallback((text: string): boolean => {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const cur = pendingRef.current;
    if (cur && (cur.status === "waiting" || cur.status === "cancelling")) return false;
    const next: PendingFollowup = { kind: "queued", status: "waiting", text: trimmed, snapshot: { ...contextRef.current } };
    pendingRef.current = next;
    setPending(next);
    return true;
  }, []);

  const interruptAndAsk = useCallback((text: string, cancelActive: () => void): boolean => {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const next: PendingFollowup = { kind: "interrupt", status: "cancelling", text: trimmed, snapshot: { ...contextRef.current } };
    pendingRef.current = next;
    setPending(next);
    cancelActive();
    return true;
  }, []);

  const onRunSettled = useCallback(
    (finalStatus: "completed" | "failed" | "cancelled"): { suppressDraftRestore: boolean } => {
      setRetryState(null);
      const cur = pendingRef.current;
      if (!cur) return { suppressDraftRestore: false };
      const outcome = settlePendingFollowup(cur, finalStatus, contextRef.current);
      pendingRef.current = outcome.nextPending;
      setPending(outcome.nextPending);
      if (outcome.ready) setReadyToSend(outcome.ready);
      return { suppressDraftRestore: outcome.suppressDraftRestore };
    },
    [],
  );

  const restoreToInput = useCallback((applyText: (text: string) => void) => {
    const cur = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    setReadyToSend(null);
    if (cur) applyText(cur.text);
  }, []);

  const clearPending = useCallback(() => {
    pendingRef.current = null;
    setPending(null);
    setReadyToSend(null);
  }, []);

  const sendPausedNow = useCallback(() => {
    const cur = pendingRef.current;
    if (!cur || busy || cur.status !== "paused_error") return;
    if (!sameResilienceContext(cur.snapshot, contextRef.current)) {
      const paused: PendingFollowup = { ...cur, status: "paused_context" };
      pendingRef.current = paused;
      setPending(paused);
      return;
    }
    pendingRef.current = null;
    setPending(null);
    dispatchRef.current(cur.text);
  }, [busy]);

  const resetAll = useCallback(() => {
    setRetryState(null);
    pendingRef.current = null;
    setPending(null);
    setReadyToSend(null);
  }, []);

  const hasActiveQueue = Boolean(pending && (pending.status === "waiting" || pending.status === "cancelling"));

  return {
    retryState, pending, hasActiveQueue,
    onRetryEvent, clearRetry, queueNext, interruptAndAsk,
    onRunSettled, restoreToInput, clearPending, sendPausedNow, resetAll,
  };
}

export function TutorRetryBanner({ retry }: { retry: TutorRetryState }) {
  const lead = retry.reason === "provider_network"
    ? "网络连接波动，正在自动重试"
    : "响应繁忙，正在自动重试";
  return (
    <div className="tutor-retry-banner" role="status" aria-live="polite">
      <span className="tutor-retry-dot" aria-hidden="true" />
      <span>
        {lead}（{retry.attempt}/{retry.maxAttempts}）…
      </span>
    </div>
  );
}

export function TutorErrorRecoveryCard({
  reason,
  hasPartialText,
  canRetry,
  canOpenSettings,
  canSwitchOffline,
  onRetry,
  onOpenSettings,
  onSwitchOffline,
}: {
  reason?: string | null;
  hasPartialText: boolean;
  canRetry: boolean;
  canOpenSettings: boolean;
  canSwitchOffline: boolean;
  onRetry?: () => void;
  onOpenSettings?: () => void;
  onSwitchOffline?: () => void;
}) {
  const settingsFirst = Boolean(reason && SETTINGS_FIRST_REASONS.has(reason));
  const retryBtn = canRetry && onRetry ? (
    <button
      key="retry"
      type="button"
      className={"tutor-recovery-btn" + (!settingsFirst ? " is-primary" : "")}
      onClick={onRetry}
    >
      重试
    </button>
  ) : null;
  const settingsBtn = canOpenSettings && onOpenSettings ? (
    <button
      key="settings"
      type="button"
      className={"tutor-recovery-btn" + (settingsFirst ? " is-primary" : "")}
      onClick={onOpenSettings}
    >
      打开导师设置
    </button>
  ) : null;
  const offlineBtn = canSwitchOffline && onSwitchOffline ? (
    <button
      key="offline"
      type="button"
      className="tutor-recovery-btn"
      onClick={onSwitchOffline}
    >
      切回离线演示
    </button>
  ) : null;
  const actions = settingsFirst
    ? [settingsBtn, offlineBtn, retryBtn]
    : [retryBtn, settingsBtn, offlineBtn];

  return (
    <div
      className="tutor-recovery-card"
      role="alert"
      data-reason={reason ?? "unknown"}
    >
      {hasPartialText && (
        <p className="tutor-recovery-partial">
          回答生成中途断开，以上为已接收部分内容。
        </p>
      )}
      <p className="tutor-recovery-message">{describeTutorFailure(reason)}</p>
      <div className="tutor-recovery-actions">{actions}</div>
    </div>
  );
}

export function TutorQueueBar({
  pending,
  busy,
  onEdit,
  onClear,
  onSendNow,
}: {
  pending: PendingFollowup;
  busy: boolean;
  onEdit: () => void;
  onClear: () => void;
  onSendNow: () => void;
}) {
  const badge = pending.status === "cancelling"
    ? "正在打断并改问…"
    : pending.status === "paused_context"
      ? "已暂停自动发送"
      : pending.status === "paused_error"
        ? "排队已暂停"
        : "已排队下一问";
  const hint = pending.status === "paused_context"
    ? "课程或模型已切换，已暂停自动发送。"
    : pending.status === "paused_error"
      ? "上一轮未完成，已保留你的下一问。"
      : undefined;

  return (
    <div
      className={"tutor-queue-bar" + (pending.status.startsWith("paused") ? " is-paused" : "")}
      role="status"
      aria-live="polite"
      data-status={pending.status}
    >
      <div className="tutor-queue-head">
        <span className="tutor-queue-badge">{badge}</span>
        <div className="tutor-queue-actions">
          {pending.status === "waiting" && (
            <>
              <button type="button" className="tutor-queue-action" onClick={onEdit}>
                修改
              </button>
              <button type="button" className="tutor-queue-action" onClick={onClear}>
                取消排队
              </button>
            </>
          )}
          {pending.status === "cancelling" && (
            <button type="button" className="tutor-queue-action" onClick={onEdit}>
              取消改问
            </button>
          )}
          {pending.status === "paused_error" && (
            <>
              {!busy && (
                <button type="button" className="tutor-queue-action is-primary" onClick={onSendNow}>
                  立即发送
                </button>
              )}
              <button type="button" className="tutor-queue-action" onClick={onEdit}>
                恢复到输入框
              </button>
              <button type="button" className="tutor-queue-action" onClick={onClear}>
                清空
              </button>
            </>
          )}
          {pending.status === "paused_context" && (
            <>
              <button type="button" className="tutor-queue-action" onClick={onEdit}>
                恢复到输入框
              </button>
              <button type="button" className="tutor-queue-action" onClick={onClear}>
                清空
              </button>
            </>
          )}
        </div>
      </div>
      {hint && <p className="tutor-queue-hint">{hint}</p>}
      <p className="tutor-queue-preview" title={pending.text}>{pending.text}</p>
    </div>
  );
}

export function formatDurationMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} 秒（${ms} ms）`;
  return `${ms} ms`;
}

export function formatRunCost(
  cost: number | null | undefined,
  currency?: "CNY" | "USD" | null,
): string {
  if (typeof cost !== "number" || !Number.isFinite(cost)) return "—";
  const sym = currency === "USD" ? "$" : "¥";
  if (cost > 0 && cost < 0.0001) return `<${sym}0.0001`;
  return `${sym}${cost.toFixed(4)}`;
}

export function TutorRunDetails({ reply }: { reply: components["schemas"]["State"] }) {
  const m = reply.metrics;
  const hasAny =
    m.totalMs !== null
    || m.contextMs != null
    || m.retrievalMs != null
    || Boolean(m.usage)
    || Boolean(reply.execution?.skillVersion)
    || reply.mode === "real";
  if (!hasAny) return null;

  const genMs =
    m.totalMs !== null && m.firstTokenMs !== null
      ? Math.max(0, m.totalMs - m.firstTokenMs)
      : null;

  return (
    <details className="run-details">
      <summary>调用详情</summary>
      <dl className="run-details-grid">
        {m.totalMs !== null && (
          <>
            <dt>本次总耗时</dt>
            <dd>{formatDurationMs(m.totalMs)}</dd>
          </>
        )}
        {m.contextMs != null && (
          <>
            <dt>上下文准备</dt>
            <dd>
              <span>{m.contextMs} ms</span>
              {m.contextTrimmed && <span className="run-details-tag">已按预算裁剪</span>}
            </dd>
          </>
        )}
        {m.retrievalMs != null && (
          <>
            <dt>知识库检索</dt>
            <dd>{m.retrievalMs} ms</dd>
          </>
        )}
        {m.firstTokenMs !== null && (
          <>
            <dt>等待首字</dt>
            <dd>{formatDurationMs(m.firstTokenMs)}</dd>
          </>
        )}
        {genMs !== null && (
          <>
            <dt>回答生成</dt>
            <dd>{formatDurationMs(genMs)}</dd>
          </>
        )}
        {m.ragRetrievedCount != null && (
          <>
            <dt>知识库附带</dt>
            <dd>{m.ragRetrievedCount} 条 → {m.ragInjectedCount ?? 0} 条</dd>
          </>
        )}
        {(m.retryCount != null || reply.mode === "real") && (
          <>
            <dt>自动重试</dt>
            <dd>{m.retryCount ?? 0} 次</dd>
          </>
        )}
        {m.usage && (
          <>
            <dt>Token 用量</dt>
            <dd>
              输入 {(m.usage.input ?? 0).toLocaleString()} · 输出 {(m.usage.output ?? 0).toLocaleString()}
            </dd>
          </>
        )}
        {reply.mode === "real" && (
          <>
            <dt>预计费用</dt>
            <dd data-testid="run-details-cost">{formatRunCost(m.cost, m.priceCurrency)}</dd>
          </>
        )}
        {reply.execution?.skillVersion && (
          <>
            <dt>分级提示 Skill</dt>
            <dd>{reply.execution.skillVersion}</dd>
          </>
        )}
      </dl>
    </details>
  );
}

export function TutorOfflineGuide({ onOpenSettings }: { onOpenSettings?: () => void }) {
  return (
    <div className="tutor-offline-guide" role="note" aria-label="离线演示说明">
      <p className="tutor-offline-guide-copy">
        当前为<strong>离线演示模式</strong>（固定教学示例，不消耗费用），点下方示例即可体验。
      </p>
      {onOpenSettings && (
        <button type="button" className="tutor-offline-guide-link" onClick={onOpenSettings}>
          配置本机 Ollama 或 API Key
        </button>
      )}
    </div>
  );
}
