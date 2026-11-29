import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import Markdown from "react-markdown";
import { api } from "./api";
import type { components } from "./schema";

const chatMarkdownElements = ["p", "ul", "ol", "li", "code", "pre", "strong", "em", "blockquote", "h3", "h4"];

export type AuthorReply = components["schemas"]["AuthorRunView"];
export type ReviewRequest = components["schemas"]["AuthorReview"];
export type ReviewInput = components["schemas"]["ReviewInput"];
export type ChatTurn = components["schemas"]["AuthorTurn"];
export type AssistantMode = "simulated" | "real";
export type AuthorTutorConfig = { modelId: string; credentialConfigured: boolean | null };
export type ChatEntry = ChatTurn & { mode?: AssistantMode; meta?: string };
type ChatRequest = components["schemas"]["AuthorChat"];
const terminal = (status: string) => ["completed", "failed", "cancelled"].includes(status);

// ShinyText by David Haz, Copyright (c) 2026. MIT + Commons Clause v1.0.
// Integrated in DevLearn under https://github.com/DavidHDev/react-bits/blob/a30a9da9b40a91c5672fc8cd77785719e8e5b1e6/LICENSE.md
// https://github.com/DavidHDev/react-bits/blob/a30a9da9b40a91c5672fc8cd77785719e8e5b1e6/src/ts-default/TextAnimations/ShinyText/ShinyText.tsx
// Directly reuse the TS source's falloff samples and smoothstep expression for one band.
const FALLOFF = [0, 0.2, 0.4, 0.6, 0.8, 1];
const sheenStops = [...FALLOFF, ...FALLOFF.slice(0, -1).reverse()].map((f, index) => {
  const amount = f * f * (3 - 2 * f);
  return `color-mix(in srgb, #0f766e, #5eead4 ${Math.round(amount * 100)}%) ${30 + index * 3}%`;
});
const sheenStyle = { "--author-sheen": `linear-gradient(105deg, #0f766e, ${sheenStops.join(", ")}, #0f766e)` } as CSSProperties;

export function useAuthorTask(draftId: string) {
  const [pending, setPending] = useState<"chat" | "review">();
  const current = useRef<string | null>(null);
  const cancelRequested = useRef(false);
  const stream = useRef<EventSource>(null);
  const cancelWait = useRef<(() => void) | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stream.current?.close(); cancelWait.current?.(); };
  }, []);

  async function run(body: ReviewRequest | ChatRequest, append?: (text: string) => void): Promise<AuthorReply> {
    if (current.current) throw new Error("当前已有编课任务，请等待或取消。");
    current.current = "starting";
    cancelRequested.current = false;
    setPending(body.kind === "chat" ? "chat" : "review");
    const base = `/author/drafts/${draftId}/tasks`;
    try {
      const reply: AuthorReply = await api(base, body);
      if (!mounted.current) throw new Error("已离开当前编课页");
      current.current = reply.runId;
      if (terminal(reply.status)) return reply;
      if (cancelRequested.current) await api(`/runs/${reply.runId}/cancel`, {});
      append?.(reply.text);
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
          if (data.type === "delta") { text += data.payload.text; append?.(text); }
          if (terminal(data.type)) finish();
        });
        source.addEventListener("reset", (event) => {
          const state: AuthorReply = JSON.parse(event.data);
          seq = state.seq; text = state.text; append?.(text);
          if (terminal(state.status)) finish();
        });
        source.onerror = () => {
          void api(`${base}/${reply.runId}`).then((state: AuthorReply) => {
            if (terminal(state.status)) finish();
          }).catch(finish);
        };
      });
      if (!mounted.current) throw new Error("已离开当前编课页");
      return await api(`${base}/${reply.runId}`);
    } finally {
      current.current = null;
      cancelWait.current = null;
      if (mounted.current) setPending(undefined);
    }
  }

  async function cancel() {
    if (!current.current) return;
    if (current.current === "starting") cancelRequested.current = true;
    else await api(`/runs/${current.current}/cancel`, {});
  }

  return { run, cancel, pending };
}

const authorErrorLabels: Record<string, string> = {
  missing_credential: "服务端未配置 DoCode 凭据，请在「课程与内容 → 导师设置」核对或切回离线模拟。",
  provider_auth: "DoCode 凭据认证失败，请核对密钥。",
  rate_limit: "DoCode 请求频率受限，请稍后重试。",
  provider_network: "无法连接 DoCode 网关，请检查网络后重试。",
  model_timeout: "模型响应超时，可重试或切回离线模拟。",
  tool_policy: "本次请求触发了安全策略限制，已中止。",
  invalid_author_result: "返回的建议格式或原文引文有误，请重试。",
  cancelled: "任务已取消，可继续编辑或重新发送。",
};

export function taskError(reply: AuthorReply) {
  if (reply.status === "cancelled") return authorErrorLabels.cancelled;
  if (reply.reason && authorErrorLabels[reply.reason]) return authorErrorLabels[reply.reason];
  return "编课助手暂不可用，请重试。";
}

export function formatAuthorMetrics(reply: AuthorReply): string | undefined {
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

export function AuthorModeControl({ mode, setMode, disabled, config, showOfflineHint = false }: {
  mode: AssistantMode;
  setMode: (next: AssistantMode) => void;
  disabled: boolean;
  config: AuthorTutorConfig;
  showOfflineHint?: boolean;
}) {
  return <div className="author-mode">
    <label className="author-mode-field">
      <span>调用方式</span>
      <select value={mode} disabled={disabled}
        onChange={(event) => setMode(event.target.value === "real" ? "real" : "simulated")}>
        <option value="simulated">离线模拟</option>
        <option value="real">真实模型（DoCode · {config.modelId}）</option>
      </select>
    </label>
    {mode === "simulated" ? (showOfflineHint && <p className="hint">离线模拟 · 只使用你输入的问题和本课用于追问的对话。</p>)
      : config.credentialConfigured === true ? (
        <p className="author-mode-hint">真实调用（DoCode · {config.modelId}）· 仅发送当前问答或下方可见材料，首字可能需要 10–30 秒，可随时取消。</p>
      ) : config.credentialConfigured === false ? (
        <p className="author-mode-warning" role="status">服务端未配置 DoCode 凭据，请在「课程与内容 → 导师设置」核对或切回离线模拟。</p>
      ) : (
        <p className="author-mode-warning" role="status">暂时无法确认服务端 DoCode 凭据状态，请在「课程与内容 → 导师设置」核对或切回离线模拟。</p>
      )}
  </div>;
}

export function AuthorChatPanel({ turns, prompt, setPrompt, answer, pending, error, input, send, cancel, close,
  mode, setMode, modeDisabled, config, realBlocked }: {
  turns: ChatEntry[]; prompt: string; setPrompt: (value: string) => void; answer: string; pending: boolean;
  error: string; input: RefObject<HTMLTextAreaElement | null>; send: () => void; cancel: () => void; close: () => void;
  mode: AssistantMode; setMode: (next: AssistantMode) => void; modeDisabled: boolean;
  config: AuthorTutorConfig; realBlocked: boolean;
}) {
  const [copied, setCopied] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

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
        <p className="author-chat-empty">可在此查问概念、找示例或斟酌表达。回答仅供参考，不会自动修改章节正文。</p>
      )}
      {turns.map((turn, index) => <article key={index} className="author-chat-turn">
        <div className="author-chat-question">
          <span className="author-chat-role">你</span>
          <p>{turn.question}</p>
        </div>
        <div className="author-chat-reply">
          <span className="author-chat-role">Agent</span>
          <div className="author-answer">
            <Markdown skipHtml allowedElements={chatMarkdownElements} unwrapDisallowed>{turn.answer}</Markdown>
          </div>
          {turn.meta && <small className="author-metrics">{turn.meta}</small>}
          <div className="author-chat-reply-actions">
            <button type="button" onClick={() => void copy(turn.answer)}>复制回答</button>
          </div>
        </div>
      </article>)}
      {pending && !answer && <p className="author-chat-status" role="status"><span className="author-waiting" style={sheenStyle}>
        {mode === "real" ? "真实模型（DoCode）生成中，可能需要 10–30 秒…" : "正在回答…"}
      </span></p>}
      {answer && <div className="author-chat-reply" role="status">
        <span className="author-chat-role">Agent</span>
        <div className="author-answer">
          <Markdown skipHtml allowedElements={chatMarkdownElements} unwrapDisallowed>{answer}</Markdown>
        </div>
      </div>}
    </div>
    <form className="author-chat-composer" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <AuthorModeControl mode={mode} setMode={setMode} disabled={modeDisabled} config={config} showOfflineHint />
      <label>编课问题<textarea ref={input} maxLength={2000} rows={3} value={prompt} readOnly={pending}
        placeholder="输入想问的概念、示例或表达…"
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
