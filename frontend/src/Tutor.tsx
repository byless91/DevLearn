import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import Markdown from "react-markdown";
import { api } from "./api";
import type { GraphMentorContext } from "./Graph";
import type { components } from "./schema";

const tutorMarkdownElements = [
  "p", "strong", "em", "code", "pre", "ul", "ol", "li", "blockquote", "h3", "h4", "br", "hr",
];

export interface TutorProps {
  ref?: Ref<TutorControls>;
  showingGraph: boolean;
  graphContext?: GraphMentorContext;
  onBusy: (busy: boolean) => void;
  workspace: string;
  project: string;
  offlineOnly: boolean;
  step: string;
  selection: string;
  version: number;
  title?: string;
  packVersion?: string;
  courseQuestion?: string;
  disk?: { revision?: string; writable: boolean; dirty: boolean };
  onProposal: (id: string) => void;
  onCompleted: (context: Reply["context"]) => void;
  onReplyArrived?: (runId: string) => void;
}
type RelationRef = components["schemas"]["RelationRef"];
export interface TutorControls {
  explain: (relation: RelationRef) => void;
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
const failures: Record<string, string> = {
  missing_credential: "服务端尚未配置模型凭据。",
  model_unavailable: "所选模型无法使用，请检查本地设置。",
  provider_auth: "模型供应商拒绝了凭据。",
  model_timeout: "模型响应超时，可稍后重试。",
  skill_unavailable: "教学 Skill 无法加载，请检查安装内容。",
};

export function Tutor(props: TutorProps) {
  const [reply, show] = useState<Reply>();
  const [records, save] = useState<Record<string, Reply>>({});
  const [mode, setMode] = useState("simulated");
  const [exercise, setExercise] = useState(false);
  const [teaching, setTeaching] = useState<"guided" | "assist">("guided");
  const tutorMode = props.disk?.writable ? teaching : "guided";
  const [drafts, setDrafts] = useState<Partial<Record<string, string>>>({});
  const [failure, setFailure] = useState<{ group: string; message: string }>();
  const [busy, setBusy] = useState(false);
  const stream = useRef<EventSource | null>(null);
  const notifiedRuns = useRef(new Set<string>());
  const group = props.project + "/" + props.workspace;
  const selected = group + "/" + props.step;
  const actualMode = props.offlineOnly || props.disk ? "simulated" : mode;
  const prompt = (actualMode === "real" ? props.courseQuestion : drafts[group] ?? props.courseQuestion) ?? "";
  const error = failure?.group === group ? failure.message : "";
  function fail(message: string) {
    setFailure(message ? { group, message } : undefined);
  }
  const { onBusy } = props;
  useEffect(() => onBusy(busy), [busy, onBusy]);
  useEffect(() => {
    if (!props.packVersion) return;
    let current = true;
    void api("/history?workspace=" + props.workspace + "&step=" + props.step +
      (props.project === "mini-agent" ? "" : "&project=" + props.project))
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
  }, [selected, props.workspace, props.step, props.project, props.packVersion]);
  function remember(run: Reply) {
    show(run);
    const { workspace, step, relation } = run.context;
    save((previous) => ({
      ...previous,
      [run.context.project + "/" + workspace + "/" + (relation ? "graph" : step)]: run,
    }));
    if (!relation && run.status === "completed") props.onCompleted(run.context);
  }
  async function attach(run: Reply, live = false) {
    const notifyArrival = (finalRun: Reply) => {
      if (!live || !terminal(finalRun.status) || notifiedRuns.current.has(finalRun.runId)) return;
      notifiedRuns.current.add(finalRun.runId);
      props.onReplyArrived?.(finalRun.runId);
    };
    remember(run);
    sessionStorage.setItem("devlearn.last", run.runId);
    if (terminal(run.status)) {
      notifyArrival(run);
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
        const latest: Reply = await api(base);
        remember(latest);
        notifyArrival(latest);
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
        void api(base).then((r) => attach(r, live)).catch(err => {fail(String(err));setBusy(false);});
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
      if (event.type === "proposal") current.proposal = event.payload.id;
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
            notifyArrival(latest);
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
  async function send(relation?: RelationRef) {
    if (busy || !props.packVersion || (!relation && !prompt.trim())) return;
    if (!relation && props.disk && (!props.disk.revision || (props.disk.dirty && tutorMode === "assist"))) return;
    setBusy(true);
    fail("");
    try {
      await attach(
        await api("/runs", {
          workspace: props.workspace,
          step: props.step,
          ...(props.project === "mini-agent" ? {} : { project: props.project }),
          packVersion: props.packVersion,
          key: crypto.randomUUID(),
          ...(relation ? { relation } : {
            selection: props.selection,
            version: props.version,
            mode: actualMode,
            exercise: props.disk || props.offlineOnly ? false : exercise,
            question: prompt,
            ...(props.disk ? { disk: { revision: props.disk.revision, dirty: props.disk.dirty, tutorMode } } : {}),
          }),
        }),
        true,
      );
    } catch (e) {
      fail(String(e));
      setBusy(false);
    }
  }
  useImperativeHandle(props.ref, () => ({ explain: (relation) => { void send(relation); } }));
  const visible = records[props.showingGraph ? group + "/graph" : selected];
  const relation = visible?.context.relation;
  return (
    <aside className="tutor">
      <header>
        <h2>AI 学习导师</h2>
        <small>
          {props.showingGraph ? "图谱提问 · 离线模拟" : props.title ? "已关联 · " + props.title : "正在等待课程"}
        </small>
      </header>
      <section className="history" aria-live="polite">
        {visible ? (
          <>
            <div className="tutor-card">
              {relation && <h3>{relation.source.title} · {relation.label} → {relation.target.title}</h3>}
              <small className="tutor-status-meta">
                {visible.mode === "real" ? "DoCode" : "模拟"} ·{" "}
                {labels[visible.status]}
              </small>
              {visible.text && <div className="tutor-response">
                <Markdown skipHtml unwrapDisallowed allowedElements={tutorMarkdownElements}>{visible.text}</Markdown>
              </div>}
              {visible.execution?.model && <small>本次模型 {visible.execution.model}</small>}
              {visible.execution?.skillVersion && <small>分级提示 Skill {visible.execution.skillVersion}</small>}
              {visible.mode === "real" && <small>
                成本 {visible.metrics.cost ?? "未知"}{!visible.metrics.usage && " · 用量未知"}
              </small>}
              {visible.proposal && visible.status === "completed" &&
                <button type="button" onClick={() => props.onProposal(visible.proposal!)}>查看修改提案</button>}
              {relation && <ul className="graph-sources">
                {relation.citations.map((source) => <li key={source.url}>
                  <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
                  <small>{source.version}</small>
                </li>)}
              </ul>}
              {visible.reason && <p className="tutor-reason">{failures[visible.reason] ?? visible.reason}</p>}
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
              {(visible.metrics.totalMs !== null || visible.metrics.usage) && <details className="run-details">
                <summary>调用详情</summary>
                {visible.metrics.totalMs !== null && <small>
                  总耗时 {visible.metrics.totalMs} ms · 首段 {visible.metrics.firstTokenMs ?? "—"} ms
                </small>}
                {visible.metrics.usage && <small>
                  输入 {visible.metrics.usage.input} · 输出 {visible.metrics.usage.output} tokens
                </small>}
              </details>}
            </div>
            {visible.pending && (
              <div className="tutor-approval" role="group" aria-labelledby="tutor-approval-question">
                <p id="tutor-approval-question">允许读取本步练习反馈？</p>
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
          </>
        ) : props.showingGraph && props.graphContext && props.graphContext.relations.length > 0 ? (
          <section className="tutor-graph-prompts" aria-label="当前节点推荐关系提问">
            <small className="tutor-graph-eyebrow">当前节点 · {props.graphContext.nodeTypeLabel}</small>
            <h3>{props.graphContext.nodeTitle}</h3>
            <p className="tutor-graph-hint">点击一条直接关系，由导师结合证据说明方向与依据：</p>
            <div className="tutor-graph-actions">
              {props.graphContext.relations.map((item) => (
                <button key={item.id} type="button" className="tutor-graph-prompt"
                  disabled={busy || !props.packVersion}
                  onClick={() => void send({
                    id: item.id,
                    graphVersion: item.graphVersion,
                    ...(item.graphId ? { graphId: item.graphId } : {}),
                  })}>
                  向导师询问：{item.sourceTitle} · {item.label} → {item.targetTitle}
                </button>
              ))}
            </div>
          </section>
        ) : (
          <p className="tutor-empty">{props.showingGraph ? "在图谱详情选择一条关系，向导师询问它的方向和依据。"
            : props.offlineOnly ? "可以选中原稿中的一条记录，向导师核对当前章节。"
              : "选择练习代码，向导师询问当前步骤。"}</p>
        )}
      </section>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {!props.showingGraph && <>
        {props.disk ? <label>
          <span>教学模式</span>
          <select value={tutorMode} onChange={(event) => setTeaching(event.target.value === "assist" ? "assist" : "guided")}>
            <option value="guided">Guided · 分级提示</option>
            <option value="assist" disabled={!props.disk.writable}>Assist · 修改提案</option>
          </select>
        </label> : props.offlineOnly ? <small>阅读课 · 离线指导</small> : <><label>
          <span>调用方式</span>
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
        </>}
        <textarea
          aria-label="导师问题"
          value={prompt}
          readOnly={actualMode === "real"}
          onChange={(e) => {
            const text = e.target.value;
            setDrafts((previous) => ({ ...previous, [group]: text }));
          }}
        />
        <button className="tutor-send" disabled={busy || !props.packVersion || !prompt.trim() ||
          Boolean(props.disk && (!props.disk.revision || (props.disk.dirty && tutorMode === "assist")))}>发送提问</button>
        {props.disk?.dirty && tutorMode === "assist" && <small>保存或处理草稿后可请求修改提案。</small>}
        </>}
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
