import { useEffect, useRef, useState, type RefObject } from "react";
import Markdown from "react-markdown";
import { api } from "./api";
import { chatMarkdownComponents, chatMarkdownElements, markdownRemarkPlugins } from "./markdown";
import type { components } from "./schema";

export type AuthorReply = components["schemas"]["AuthorRunView"];
export type ChatTurn = components["schemas"]["AuthorTurn"];
export type AuthorChatContext = components["schemas"]["AuthorChatContext"];
export type AssistantMode = "simulated" | "real";
export type AuthorTutorConfig = {
  providerLabel: string;
  modelId: string;
  credentialConfigured: boolean | null;
};
export type ChatEntry = ChatTurn & { mode?: AssistantMode; meta?: string };
type ChatRequest = components["schemas"]["AuthorChat"];
const terminal = (status: string) => ["completed", "failed", "cancelled"].includes(status);
const TUTOR_MODE_STORAGE_KEY = "devlearn.tutorMode";

export function readStoredAssistantMode(): AssistantMode {
  try {
    return localStorage.getItem(TUTOR_MODE_STORAGE_KEY) === "real" ? "real" : "simulated";
  } catch {
    return "simulated";
  }
}

export function writeStoredAssistantMode(next: AssistantMode) {
  try {
    localStorage.setItem(TUTOR_MODE_STORAGE_KEY, next);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

type StreamState = Pick<components["schemas"]["State"], "runId" | "status" | "seq" | "text">;

export function useAuthorStream() {
  const current = useRef<string | null>(null);
  const cancelRequested = useRef(false);
  const cancelState = useRef<{ runId: string; status: "inflight" | "done" } | null>(null);
  const stream = useRef<EventSource | null>(null);
  const cancelWait = useRef<(() => void) | null>(null);
  const mounted = useRef(true);

  async function sendCancelOnce(runId: string, silent = false) {
    if (cancelState.current?.runId === runId) return;
    cancelState.current = { runId, status: "inflight" };
    try {
      await api(`/runs/${runId}/cancel`, {});
      if (cancelState.current?.runId === runId) {
        cancelState.current = { runId, status: "done" };
      }
    } catch (cause) {
      if (cancelState.current?.runId === runId) {
        cancelState.current = null;
      }
      if (!silent) throw cause;
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stream.current?.close();
      cancelWait.current?.();
      const activeId = current.current;
      if (activeId === "starting") {
        cancelRequested.current = true;
      } else if (activeId) {
        cancelRequested.current = true;
        void sendCancelOnce(activeId, true);
      }
    };
  }, []);

  async function start<T extends StreamState>(
    startPath: string,
    pollPath: (runId: string) => string,
    body: unknown,
    options?: {
      append?: (text: string) => void;
      busyMessage?: string;
      unmountedMessage?: string;
    },
  ): Promise<T> {
    if (current.current) {
      throw new Error(options?.busyMessage ?? "当前已有进行中的 AI 任务，请等待或取消。");
    }
    current.current = "starting";
    cancelRequested.current = false;
    cancelState.current = null;
    try {
      const reply: T = await api(startPath, body);
      current.current = reply.runId;
      if ((!mounted.current || cancelRequested.current) && !terminal(reply.status)) {
        await sendCancelOnce(reply.runId, true);
      }
      if (!mounted.current) throw new Error(options?.unmountedMessage ?? "已离开当前页面");
      if (terminal(reply.status)) return reply;
      options?.append?.(reply.text);
      await new Promise<void>((resolve) => {
        const source = new EventSource(`/api/runs/${reply.runId}/events?after=${reply.seq}`);
        let seq = reply.seq;
        let text = reply.text;
        stream.current = source;
        const finish = () => { source.close(); resolve(); };
        cancelWait.current = finish;
        source.addEventListener("update", (event) => {
          const data: components["schemas"]["RunEvent"] = JSON.parse(event.data);
          if (data.runId !== reply.runId || data.seq <= seq) return;
          seq = data.seq;
          if (data.type === "delta") { text += data.payload.text; options?.append?.(text); }
          if (terminal(data.type)) finish();
        });
        source.addEventListener("reset", (event) => {
          const state: T = JSON.parse(event.data);
          seq = state.seq; text = state.text; options?.append?.(text);
          if (terminal(state.status)) finish();
        });
        source.onerror = () => {
          void api(pollPath(reply.runId)).then((state: T) => {
            if (terminal(state.status)) finish();
          }).catch(finish);
        };
      });
      if (!mounted.current) throw new Error(options?.unmountedMessage ?? "已离开当前页面");
      return await api(pollPath(reply.runId));
    } finally {
      current.current = null;
      cancelWait.current = null;
      stream.current = null;
    }
  }

  async function cancel() {
    const activeId = current.current;
    if (!activeId) return;
    cancelRequested.current = true;
    if (activeId !== "starting") {
      await sendCancelOnce(activeId, false);
    }
  }

  return { start, cancel };
}

export function useAuthorTask(draftId: string) {
  const [pending, setPending] = useState<"chat">();
  const mounted = useRef(true);
  const stream = useAuthorStream();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function run(body: ChatRequest, append?: (text: string) => void): Promise<AuthorReply> {
    setPending("chat");
    const base = `/author/drafts/${draftId}/tasks`;
    try {
      return await stream.start<AuthorReply>(base, (runId) => `${base}/${runId}`, body, {
        append,
        busyMessage: "当前已有编课任务，请等待或取消。",
        unmountedMessage: "已离开当前编课页",
      });
    } finally {
      if (mounted.current) setPending(undefined);
    }
  }

  return { run, cancel: stream.cancel, pending };
}

export const AUTHOR_ERROR_LABELS: Record<string, string> = {
  missing_credential: "服务端尚未配置当前服务商的 API Key，请点击「配置模型」核对或切回离线演示。",
  provider_auth: "模型服务商认证失败，请在「导师设置」核对 API Key。",
  provider_model: "所选模型不存在或暂不可用，请在「导师设置」切换模型。",
  provider_error: "模型服务商本次返回异常或响应中断，请稍后重试，或在「导师设置」测试连接。",
  model_unavailable: "当前所选模型不可用，请在「导师设置」核对模型名称。",
  worker_exited: "本地编课进程意外退出，请重试。",
  rate_limit: "模型服务商请求频率受限，请稍后重试。",
  provider_network: "无法连接模型服务商端点，请检查 Base URL 与网络状态。",
  model_timeout: "模型响应超时，可重试或切回离线演示。",
  tool_policy: "本次请求触发了安全策略限制，已中止。",
  invalid_author_result: "模型返回的结构不完整或原文引文未命中（可能因输出过长被截断），请重试。",
  cancelled: "任务已取消，可继续编辑或重新发送。",
};

export function taskError(
  reply: Pick<components["schemas"]["State"], "status" | "reason">,
  options?: { fallback?: string; invalidMessage?: string },
) {
  if (reply.status === "cancelled") return AUTHOR_ERROR_LABELS.cancelled;
  if (reply.reason === "invalid_author_result" && options?.invalidMessage) {
    return options.invalidMessage;
  }
  if (reply.reason && AUTHOR_ERROR_LABELS[reply.reason]) return AUTHOR_ERROR_LABELS[reply.reason];
  return options?.fallback ?? "编课助手暂不可用，请重试。";
}

export function formatAuthorMetrics(
  reply: Pick<components["schemas"]["State"], "mode" | "execution" | "metrics">,
): string | undefined {
  if (reply.mode !== "real") return undefined;
  const parts: string[] = [];
  const model = reply.execution?.model ?? reply.execution?.requestedModel;
  if (model) parts.push(`模型 ${model}`);
  if (typeof reply.metrics?.totalMs === "number") {
    parts.push(reply.metrics.totalMs >= 1000
      ? `耗时 ${(reply.metrics.totalMs / 1000).toFixed(1)} s`
      : `耗时 ${reply.metrics.totalMs} ms`);
  }
  if (reply.metrics?.usage) {
    parts.push(`Token 入 ${reply.metrics.usage.input} / 出 ${reply.metrics.usage.output}`);
  }
  return parts.length ? parts.join(" · ") : undefined;
}

export function AuthorModeControl({
  mode,
  setMode,
  disabled,
  config,
  onOpenSettings,
  showOfflineHint = false,
  offlineNote,
  realNote,
}: {
  mode: AssistantMode;
  setMode: (next: AssistantMode) => void;
  disabled: boolean;
  config: AuthorTutorConfig;
  onOpenSettings?: () => void;
  showOfflineHint?: boolean;
  offlineNote?: string;
  realNote?: string;
}) {
  const providerSummary = `${config.providerLabel} · ${config.modelId}`;
  return <div className="author-mode">
    <label className="author-mode-field">
      <span>调用方式</span>
      <select value={mode} disabled={disabled}
        onChange={(event) => setMode(event.target.value === "real" ? "real" : "simulated")}>
        <option value="simulated">离线演示（模板）</option>
        <option value="real">真实模型（{providerSummary}）</option>
      </select>
    </label>
    {mode === "simulated" ? (
      <div className="author-offline-banner" role="note">
        <span>
          {offlineNote ?? (showOfflineHint
            ? "离线演示模式 · 回复为本地模板示例，不连接真实模型"
            : "离线演示模式 · 仅做材料检查，不自动生成建议")}
        </span>
        {onOpenSettings && (
          <button type="button" className="author-offline-config-btn" disabled={disabled} onClick={onOpenSettings}>
            配置模型
          </button>
        )}
      </div>
    ) : config.credentialConfigured === true ? (
      <p className="author-mode-hint">
        真实调用（{providerSummary}）· {realNote ?? "仅发送当前问答或下方可见材料，首字可能需要 10–30 秒，可随时取消。"}
      </p>
    ) : config.credentialConfigured === false ? (
      <div className="author-mode-warning" role="status">
        <span>服务端尚未配置 {config.providerLabel} 凭据，请先配置模型或切回离线演示。</span>
        {onOpenSettings && (
          <button type="button" className="author-offline-config-btn" disabled={disabled} onClick={onOpenSettings}>
            配置模型
          </button>
        )}
      </div>
    ) : (
      <p className="author-mode-warning" role="status">暂时无法确认服务端模型凭据状态，请打开导师设置核对或切回离线演示。</p>
    )}
  </div>;
}

const MAX_CHAT_SELECTION_CHARS = 2000;
const MAX_CHAT_EXERCISE_SUMMARY_CHARS = 2000;

function sliceCodePoints(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

export function buildAuthorChatContext(
  doc: components["schemas"]["DraftDocument"],
  chapterIndex: number,
  selectionExcerpt = "",
): AuthorChatContext {
  const safeIdx = Math.max(0, Math.min(chapterIndex, doc.chapters.length - 1));
  const chapter = doc.chapters[safeIdx];
  return {
    courseTitle: sliceCodePoints(doc.title.trim(), 80),
    courseObjective: sliceCodePoints(doc.objective.trim(), 500),
    chapterOutline: doc.chapters
      .map((entry, idx) => sliceCodePoints(entry.title.trim() || `第 ${idx + 1} 章`, 80))
      .slice(0, 12),
    chapterIndex: safeIdx + 1,
    chapterTitle: sliceCodePoints(chapter.title.trim(), 80),
    chapterObjective: sliceCodePoints(chapter.objective.trim(), 200),
    chapterMarkdown: sliceCodePoints(chapter.markdown, 16000),
    selectionExcerpt: sliceCodePoints(selectionExcerpt.trim(), MAX_CHAT_SELECTION_CHARS),
    exercisePrompt: sliceCodePoints(chapter.exercise?.prompt ?? "", 4000),
    exerciseAnswer: sliceCodePoints(chapter.exercise?.answer ?? "", 4000),
  };
}

export function AuthorChatPanel({ turns, prompt, setPrompt, answer, pending, error, input, send, cancel, close,
  mode, setMode, modeDisabled, config, realBlocked, onOpenSettings, chapterContext, chapterDirty = false,
  rawSelection = "", defaultIncludeContext = true, onIncludeContextChange }: {
  turns: ChatEntry[]; prompt: string; setPrompt: (value: string) => void; answer: string; pending: boolean;
  error: string; input: RefObject<HTMLTextAreaElement | null>; send: (includeContext: boolean) => void; cancel: () => void; close: () => void;
  mode: AssistantMode; setMode: (next: AssistantMode) => void; modeDisabled: boolean;
  config: AuthorTutorConfig; realBlocked: boolean; onOpenSettings?: () => void;
  chapterContext?: AuthorChatContext; chapterDirty?: boolean; rawSelection?: string;
  defaultIncludeContext?: boolean; onIncludeContextChange?: (next: boolean) => void;
}) {
  const [copied, setCopied] = useState("");
  const [includeContext, setIncludeContext] = useState(defaultIncludeContext);
  const logRef = useRef<HTMLDivElement>(null);

  const contextSummary = (() => {
    if (!chapterContext) return "";
    if (!includeContext) return "仅发送下方问题与本面板最近对话，不附带草稿内容。";
    const title = chapterContext.chapterTitle?.trim();
    const mdLen = Array.from((chapterContext.chapterMarkdown ?? "").trim()).length;
    const selLen = Array.from((chapterContext.selectionExcerpt ?? "").trim()).length;
    const selTruncated = rawSelection.length > MAX_CHAT_SELECTION_CHARS
      && Array.from(rawSelection.trim()).length > MAX_CHAT_SELECTION_CHARS;
    const exPromptLen = Array.from((chapterContext.exercisePrompt ?? "").trim()).length;
    const exAnswerLen = Array.from((chapterContext.exerciseAnswer ?? "").trim()).length;
    const hasEx = exPromptLen > 0 || exAnswerLen > 0;
    const exWillCrop = exPromptLen > MAX_CHAT_EXERCISE_SUMMARY_CHARS || exAnswerLen > MAX_CHAT_EXERCISE_SUMMARY_CHARS;
    const parts = [
      `第 ${chapterContext.chapterIndex ?? 1} 章${title ? ` · ${title}` : ""}`,
      mdLen > 0 ? `正文 ${mdLen} 字${mdLen > 6000 ? "（将裁剪至 6000 字）" : ""}` : "正文空",
    ];
    if (selLen > 0) parts.push(`含选区 ${selLen} 字${selTruncated ? "（已截断）" : ""}`);
    if (hasEx) parts.push(exWillCrop ? "含题卡（超 2000 字将裁剪）" : "含题卡");
    if (chapterDirty) parts.push("实时草稿");
    return parts.join(" · ");
  })();

  useEffect(() => {
    const node = logRef.current;
    if (!node) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollTo({ top: node.scrollHeight, behavior: reduced ? "auto" : "smooth" });
  }, [turns.length, answer, pending]);

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied("已复制"); }
    catch { setCopied("剪贴板不可用，请选中回答后手动复制。"); }
  }

  return <aside className="author-chat" aria-label="问 Agent">
    <header><h2>问 Agent</h2><button type="button" onClick={close}>返回正文</button></header>
    <div className="author-chat-log" ref={logRef} aria-live="polite">
      {turns.length === 0 && !pending && !answer && (
        <p className="author-chat-empty">可在此查问概念、找示例或请 Agent 帮忙草拟自测题卡，点「复制回答」即可直接粘贴进章节或题卡。</p>
      )}
      {turns.map((turn, index) => <article key={index} className="author-chat-turn">
        <div className="author-chat-question">
          <span className="author-chat-role">你</span>
          <p>{turn.question}</p>
        </div>
        <div className="author-chat-reply">
          <span className="author-chat-role">Agent</span>
          <div className="author-answer">
            <Markdown
              skipHtml
              remarkPlugins={markdownRemarkPlugins}
              allowedElements={chatMarkdownElements}
              components={chatMarkdownComponents}
              unwrapDisallowed
            >{turn.answer}</Markdown>
          </div>
          {turn.meta && <small className="author-metrics">{turn.meta}</small>}
          <div className="author-chat-reply-actions">
            <button type="button" onClick={() => void copy(turn.answer)}>复制回答</button>
          </div>
        </div>
      </article>)}
      {pending && !answer && <p className="author-chat-status" role="status"><span className="author-waiting">
        {mode === "real" ? `真实模型（${config.providerLabel}）生成中，可能需要 10–30 秒…` : "正在回答…"}
      </span></p>}
      {answer && <div className="author-chat-reply" role="status">
        <span className="author-chat-role">Agent</span>
        <div className="author-answer">
          <Markdown
            skipHtml
            remarkPlugins={markdownRemarkPlugins}
            allowedElements={chatMarkdownElements}
            components={chatMarkdownComponents}
            unwrapDisallowed
          >{answer}</Markdown>
        </div>
      </div>}
    </div>
    <form className="author-chat-composer" onSubmit={(event) => { event.preventDefault(); send(includeContext); }}>
      <AuthorModeControl mode={mode} setMode={setMode} disabled={modeDisabled} config={config} onOpenSettings={onOpenSettings} showOfflineHint />
      {chapterContext && (
        <div className="author-chat-context" role="note">
          <label className="author-chat-context-toggle">
            <input
              type="checkbox"
              checked={includeContext}
              disabled={pending}
              onChange={(event) => {
                const next = event.target.checked;
                setIncludeContext(next);
                onIncludeContextChange?.(next);
              }}
            />
            <span>附带当前编辑章节</span>
          </label>
          <small className="author-chat-context-meta">{contextSummary}</small>
        </div>
      )}
      <label>编课问题<textarea ref={input} maxLength={2000} rows={3} value={prompt} readOnly={pending}
        placeholder="可直接让 Agent 结合本章润色正文、找示例或草拟轻量 Markdown 题卡…"
        onChange={(event) => setPrompt(event.target.value)} /></label>
      <div className="actions">
        <button className="primary" disabled={!prompt.trim() || pending || realBlocked}>发送编课问题</button>
        {pending && <button type="button" onClick={cancel}>取消编课问答</button>}
      </div>
      {copied && <p className="author-chat-feedback" role="status">{copied}</p>}
      {error && <p className="author-chat-feedback" role="alert">{error}</p>}
    </form>
  </aside>;
}
