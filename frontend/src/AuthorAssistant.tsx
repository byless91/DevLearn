import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { api } from "./api";
import type { components } from "./schema";

export type AuthorReply = components["schemas"]["AuthorRunView"];
export type ReviewRequest = components["schemas"]["AuthorReview"];
export type ReviewInput = components["schemas"]["ReviewInput"];
export type ChatTurn = components["schemas"]["AuthorTurn"];
type ChatRequest = components["schemas"]["AuthorChat"];
const terminal = (status: string) => ["completed", "failed", "cancelled"].includes(status);

// ShinyText by David Haz, Copyright (c) 2026. MIT + Commons Clause v1.0.
// Integrated in DevLearn under https://github.com/DavidHDev/react-bits/blob/a30a9da9b40a91c5672fc8cd77785719e8e5b1e6/LICENSE.md
// https://github.com/DavidHDev/react-bits/blob/a30a9da9b40a91c5672fc8cd77785719e8e5b1e6/src/ts-default/TextAnimations/ShinyText/ShinyText.tsx
// Directly reuse the TS source's falloff samples and smoothstep expression for one band.
const FALLOFF = [0, 0.2, 0.4, 0.6, 0.8, 1];
const sheenStops = [...FALLOFF, ...FALLOFF.slice(0, -1).reverse()].map((f, index) => {
  const amount = f * f * (3 - 2 * f);
  return `color-mix(in srgb, #574991, #a598d1 ${Math.round(amount * 100)}%) ${30 + index * 3}%`;
});
const sheenStyle = { "--author-sheen": `linear-gradient(105deg, #574991, ${sheenStops.join(", ")}, #574991)` } as CSSProperties;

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

export function taskError(reply: AuthorReply) {
  if (reply.status === "cancelled") return "任务已取消，可继续编辑或重新发送。";
  if (reply.reason === "invalid_author_result") return "返回的建议格式或原文引文有误，请重试。";
  return "编课助手暂不可用，请重试。";
}

export function AuthorChatPanel({ turns, prompt, setPrompt, answer, pending, error, input, send, cancel, close }: {
  turns: ChatTurn[]; prompt: string; setPrompt: (value: string) => void; answer: string; pending: boolean;
  error: string; input: RefObject<HTMLTextAreaElement | null>; send: () => void; cancel: () => void; close: () => void;
}) {
  const [copied, setCopied] = useState("");
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied("已复制"); }
    catch { setCopied("剪贴板不可用，请选中回答后手动复制。"); }
  }

  return <aside className="author-chat" aria-label="问 Agent">
    <header><h2>问 Agent</h2><button onClick={close}>返回正文</button></header>
    <p className="hint">离线模拟 · 只使用你输入的问题和本课用于追问的对话。</p>
    <form onSubmit={(event) => { event.preventDefault(); send(); }}>
      <label>编课问题<textarea ref={input} maxLength={2000} rows={3} value={prompt} readOnly={pending}
        onChange={(event) => setPrompt(event.target.value)} /></label>
      <div className="actions">
        <button className="primary" disabled={!prompt.trim() || pending}>发送编课问题</button>
        {pending && <button type="button" onClick={cancel}>取消编课问答</button>}
      </div>
    </form>
    <div className="author-chat-log">
      {turns.map((turn, index) => <section key={index}>
        <p>{turn.question}</p>
        <div className="self-test-text author-answer">{turn.answer}</div>
        <button onClick={() => void copy(turn.answer)}>复制回答</button>
      </section>)}
      {pending && !answer && <p role="status"><span className="author-waiting" style={sheenStyle}>正在回答…</span></p>}
      {answer && <div className="self-test-text author-answer" role="status">{answer}</div>}
    </div>
    {copied && <p role="status">{copied}</p>}
    {error && <p role="alert">{error}</p>}
  </aside>;
}
