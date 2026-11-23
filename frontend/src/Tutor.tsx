import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { components } from "./schema";

export interface TutorProps {
  workspace: string;
  step: string;
  selection: string;
  version: number;
  title?: string;
  packVersion?: string;
  courseQuestion?: string;
  onCompleted: (context: Reply["context"]) => void;
}
type Reply = components["schemas"]["State"];
const terminal = (s: string) =>
  ["completed", "failed", "cancelled"].includes(s);
const labels: Record<Reply["status"], string> = {
  starting: "正在启动",
  running: "执行中",
  cancelling: "正在取消",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

export function Tutor(props: TutorProps) {
  const [reply, show] = useState<Reply>();
  const [records, save] = useState<Record<string, Reply>>({});
  const [mode, setMode] = useState("simulated");
  const [exercise, setExercise] = useState(false);
  const [draft, setDraft] = useState<string>();
  const prompt = (mode === "real" ? props.courseQuestion : draft ?? props.courseQuestion) ?? "";
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const stream = useRef<EventSource | null>(null);
  const selected = props.workspace + "/" + props.step;
  useEffect(() => {
    let current = true;
    void api("/history?workspace=" + props.workspace + "&step=" + props.step)
      .then(({ last }) => {
        if (current && last)
          save((previous) =>
            previous[selected] ? previous : { ...previous, [selected]: last },
          );
      })
      .catch((e) => {
        if (current) fail(String(e));
      });
    return () => {
      current = false;
    };
  }, [selected, props.workspace, props.step]);
  function remember(run: Reply) {
    show(run);
    save((previous) => ({
      ...previous,
      [run.context.workspace + "/" + run.context.step]: run,
    }));
    if (run.status === "completed") props.onCompleted(run.context);
  }
  async function attach(run: Reply) {
    remember(run);
    sessionStorage.setItem("devlearn.last", run.runId);
    if (terminal(run.status)) {
      setBusy(false);
      return;
    }
    setBusy(true);
    const base = "/runs/" + run.runId;
    let seq = run.seq;
    let current = { ...run };
    stream.current?.close();
    const source = new EventSource("/api" + base + "/events?after=" + seq);
    stream.current = source;
    const finish = async () => {
      source.close();
      try {
        remember(await api(base));
      } catch (e) {
        fail(String(e));
      }
      setBusy(false);
    };
    source.addEventListener("reset", (e) => {
      current = JSON.parse(e.data);
      seq = current.seq;
      remember(current);
      if (terminal(current.status)) void finish();
    });
    source.addEventListener("update", (e) => {
      let event: components["schemas"]["RunEvent"];
      try {
        event = JSON.parse(e.data);
        if (!event || typeof event.payload !== "object" || !event.payload ||
            (event.type === "delta" && typeof event.payload.text !== "string") ||
            (event.type === "approval" && typeof event.payload.callId !== "string") ||
            event.seq > seq + 1) throw new Error("事件需要重新同步");
      } catch {
        source.close();
        void api(base).then(attach).catch(err => {fail(String(err));setBusy(false);});
        return;
      }
      if (
        event.runId !== run.runId ||
        !Number.isInteger(event.seq) ||
        event.seq <= seq
      )
        return;
      seq = event.seq;
      current = { ...current, seq, status: "running" };
      if (event.type === "delta") current.text += event.payload.text;
      if (event.type === "tool") current.tool = event.payload;
      if (event.type === "approval") current.pending = event.payload.callId;
      if (["approved", "rejected"].includes(event.type)) current.pending = null;
      if (
        event.type === "completed" ||
        event.type === "failed" ||
        event.type === "cancelled"
      ) {
        current.status = event.type;
        current.reason = event.payload.reason ?? null;
        current.pending = null;
        remember(current);
        void finish();
        return;
      }
      remember(current);
    });
    source.onerror = () => {
      fail("事件流断开，正在重连");
      void api(base)
        .then((latest) => {
          if (stream.current === source && terminal(latest.status)) {
            source.close();
            remember(latest);
            setBusy(false);
            fail("");
          }
        })
        .catch(() => {});
    };
    source.onopen = () => fail("");
  }
  useEffect(() => {
    let mounted = true;
    const last = sessionStorage.getItem("devlearn.last");
    if (last)
      void api("/runs/" + last)
        .then((r) => {
          if (mounted) void attach(r);
        })
        .catch(() => {
          sessionStorage.removeItem("devlearn.last");
        });
    return () => {
      mounted = false;
      stream.current?.close();
    };
  }, []);
  async function send() {
    if (!props.packVersion || !prompt.trim()) return;
    setBusy(true);
    fail("");
    try {
      await attach(
        await api("/runs", {
          workspace: props.workspace,
          step: props.step,
          selection: props.selection,
          version: props.version,
          packVersion: props.packVersion,
          key: crypto.randomUUID(),
          mode,
          exercise,
          question: prompt,
        }),
      );
    } catch (e) {
      fail(String(e));
      setBusy(false);
    }
  }
  const visible = records[selected];
  return (
    <aside className="tutor">
      <header>
        <h2>AI 学习导师</h2>
        <small>
          {props.title ? "已关联 · " + props.title : "正在等待课程"}
        </small>
      </header>
      <section className="history" aria-live="polite">
        {visible ? (
          <>
            <small>
              {visible.mode === "real" ? "DoCode" : "模拟"} ·{" "}
              {labels[visible.status]}
            </small>
            <p>{visible.text}</p>
            {visible.reason && <p>{visible.reason}</p>}
            {visible.tool && (
              <small>
                工具 · {String(visible.tool.name)} ·{" "}
                {visible.tool.stage === "tool_execution_end"
                  ? "已结束"
                  : visible.status === "failed" || visible.status === "cancelled"
                    ? "已中断"
                    : "执行中"}
              </small>
            )}
            {visible.pending && (
              <div>
                允许读取本步练习反馈？
                {[true, false].map((allow) => (
                  <button
                    key={String(allow)}
                    onClick={() =>
                      void api("/runs/" + visible.runId + "/approval", {
                        callId: visible.pending,
                        allow,
                      }).catch((e) => fail(String(e)))
                    }
                  >
                    {allow ? "允许一次" : "拒绝"}
                  </button>
                ))}
              </div>
            )}
            {visible.metrics.totalMs !== null && (
              <small>
                总耗时 {visible.metrics.totalMs} ms · 首段{" "}
                {visible.metrics.firstTokenMs ?? "—"} ms
              </small>
            )}
            {visible.metrics.usage && (
              <small>
                输入 {visible.metrics.usage.input} · 输出{" "}
                {visible.metrics.usage.output} tokens
              </small>
            )}
          </>
        ) : (
          <p>选择练习代码，向导师询问当前步骤。</p>
        )}
      </section>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label>
          调用方式
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="simulated">离线模拟</option>
            <option value="real">真实模型 · 仅内置样例</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={exercise}
            onChange={(e) => setExercise(e.target.checked)}
          />
          获取本步反馈
        </label>
        <textarea
          aria-label="导师问题"
          value={prompt}
          readOnly={mode === "real"}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button disabled={busy || !props.packVersion || !prompt.trim()}>发送提问</button>
        {busy && reply && (
          <button
            type="button"
            onClick={() =>
              void api("/runs/" + reply.runId + "/cancel", {}).catch((e) =>
                fail(String(e)),
              )
            }
          >
            取消执行
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    </aside>
  );
}
