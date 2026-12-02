import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { api } from "./api";
import type { GraphMentorContext } from "./Graph";
import type { NodeMentorContext } from "./NodeStudy";
import type { ProjectDigest } from "./ResourceLinks";
import type { components } from "./schema";
import { TutorContextBar, TutorThread, type TutorReply, type TutorTurn } from "./TutorThread";

export interface TutorProps {
  ref?: Ref<TutorControls>;
  showingGraph: boolean;
  graphContext?: GraphMentorContext;
  nodeContext?: NodeMentorContext;
  onBusy: (busy: boolean) => void;
  workspace: string;
  project: string;
  offlineOnly: boolean;
  projectDigest?: ProjectDigest | null;
  step: string;
  file?: string;
  chapterNumber?: number;
  chapterObjective?: string;
  selection: string;
  onClearSelection?: () => void;
  version: number;
  title?: string;
  packVersion?: string;
  courseQuestion?: string;
  disk?: { revision?: string; writable: boolean; dirty: boolean };
  onProposal: (id: string) => void;
  onCompleted: (context: TutorReply["context"]) => void;
  onReplyArrived?: (runId: string) => void;
  onCloseGraphTutor?: () => void;
}

type RelationRef = components["schemas"]["RelationRef"];
export interface TutorControls {
  explain: (relation: RelationRef) => void;
  ask: (question: string, selectionOverride?: string) => void;
}

const terminal = (s: string) => ["completed", "failed", "cancelled"].includes(s);
const labels: Record<TutorReply["status"], string> = {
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

const TUTOR_MODE_STORAGE_KEY = "devlearn.tutorMode";

function readStoredTutorMode(): "simulated" | "real" {
  try {
    return localStorage.getItem(TUTOR_MODE_STORAGE_KEY) === "real" ? "real" : "simulated";
  } catch {
    return "simulated";
  }
}

function writeStoredTutorMode(next: "simulated" | "real") {
  try {
    localStorage.setItem(TUTOR_MODE_STORAGE_KEY, next);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export function Tutor(props: TutorProps) {
  const [reply, show] = useState<TutorReply>();
  const [threads, setThreads] = useState<Record<string, TutorTurn[]>>({});
  const [mode, setMode] = useState<"simulated" | "real">(() => readStoredTutorMode());
  const [credentialConfigured, setCredentialConfigured] = useState<boolean | null>(null);
  const [exercise, setExercise] = useState(false);
  const [teaching, setTeaching] = useState<"guided" | "assist">("guided");
  const tutorMode = props.disk?.writable ? teaching : "guided";
  const [drafts, setDrafts] = useState<Partial<Record<string, string>>>({});
  const [failure, setFailure] = useState<{ group: string; message: string }>();
  const [busy, setBusy] = useState(false);
  const stream = useRef<EventSource | null>(null);
  const notifiedRuns = useRef(new Set<string>());
  const isNode = Boolean(props.nodeContext);
  const group = props.nodeContext
    ? `node/${props.nodeContext.packId}/${props.nodeContext.nodeId}`
    : props.project + "/" + props.workspace;
  const selected = props.nodeContext ? group : group + "/" + props.step;
  const realAllowed = credentialConfigured === true;
  const realBlocked = credentialConfigured === false;
  const actualMode: "simulated" | "real" = props.disk && !isNode
    ? "simulated"
    : mode === "real" && realAllowed
      ? "real"
      : "simulated";
  const prompt = drafts[group] ?? "";
  const error = failure?.group === group ? failure.message : "";
  const canSend = isNode
    ? true
    : Boolean(props.packVersion && !(props.disk && (!props.disk.revision || (props.disk.dirty && tutorMode === "assist"))));

  useEffect(() => {
    let active = true;
    void api("/settings/tutor")
      .then((loaded: components["schemas"]["TutorSettings"]) => {
        if (active) setCredentialConfigured(loaded.credentialConfigured);
      })
      .catch(() => {
        if (active) setCredentialConfigured(null);
      });
    return () => { active = false; };
  }, []);

  function fail(message: string) {
    setFailure(message ? { group, message } : undefined);
  }

  const { onBusy } = props;
  useEffect(() => onBusy(busy), [busy, onBusy]);

  useEffect(() => {
    if (isNode || !props.packVersion) return;
    let current = true;
    void api("/history?workspace=" + props.workspace + "&step=" + props.step +
      (props.project === "mini-agent" ? "" : "&project=" + props.project))
      .then(({ last }: { last?: TutorReply | null }) => {
        if (current && last) {
          setThreads((previous) =>
            previous[selected]?.length ? previous : { ...previous, [selected]: [{ runId: last.runId, reply: last }] },
          );
        }
      })
      .catch((e) => {
        if (current) fail(String(e));
      });
    return () => {
      current = false;
    };
  }, [isNode, selected, props.workspace, props.step, props.project, props.packVersion]);

  function remember(run: TutorReply, question?: string) {
    show(run);
    const { workspace, step, relation, node } = run.context;
    const key = node
      ? `node/${node.packId}/${node.nodeId}`
      : run.context.project + "/" + workspace + "/" + (relation ? "graph" : step);
    setThreads((previous) => {
      const list = previous[key] ?? [];
      const idx = list.findIndex((entry) => entry.runId === run.runId);
      if (idx >= 0) {
        const next = [...list];
        next[idx] = { ...next[idx], reply: run, ...(question && !next[idx].question ? { question } : {}) };
        return { ...previous, [key]: next };
      }
      return { ...previous, [key]: [...list, { runId: run.runId, question, reply: run }] };
    });
    if (!relation && !node && run.status === "completed") props.onCompleted(run.context);
  }

  async function attach(run: TutorReply, live = false, question?: string) {
    const notifyArrival = (finalRun: TutorReply) => {
      if (!live || !terminal(finalRun.status) || notifiedRuns.current.has(finalRun.runId)) return;
      notifiedRuns.current.add(finalRun.runId);
      props.onReplyArrived?.(finalRun.runId);
    };
    remember(run, question);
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
        const latest: TutorReply = await api(base);
        remember(latest, question);
        notifyArrival(latest);
      } catch (e) {
        fail(String(e));
      }
      setBusy(false);
    };
    source.addEventListener("reset", (e) => {
      current = JSON.parse(e.data);
      seq = current.seq;
      remember(current, question);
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
        void api(base).then((r) => attach(r, live, question)).catch((err) => {
          fail(String(err));
          setBusy(false);
        });
        return;
      }
      if (event.runId !== run.runId || !Number.isInteger(event.seq) || event.seq <= seq) return;
      seq = event.seq;
      current = { ...current, seq, status: "running" };
      if (event.type === "delta") current.text += event.payload.text;
      if (event.type === "tool") current.tool = event.payload;
      if (event.type === "approval") current.pending = event.payload.callId;
      if (event.type === "proposal") current.proposal = event.payload.id;
      if (["approved", "rejected"].includes(event.type)) current.pending = null;
      if (event.type === "completed" || event.type === "failed" || event.type === "cancelled") {
        current.status = event.type;
        current.reason = event.payload.reason ?? null;
        current.pending = null;
        remember(current, question);
        void finish();
        return;
      }
      remember(current, question);
    });
    source.onerror = () => {
      fail("事件流断开，正在重连");
      void api(base)
        .then((latest) => {
          if (stream.current === source && terminal(latest.status)) {
            source.close();
            remember(latest, question);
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
    if (last) {
      void api("/runs/" + last)
        .then((r) => {
          if (mounted) void attach(r);
        })
        .catch(() => {
          sessionStorage.removeItem("devlearn.last");
        });
    }
    return () => {
      mounted = false;
      stream.current?.close();
    };
  }, []);

  async function send(relation?: RelationRef, overrideQuestion?: string, selectionOverride?: string) {
    const outgoing = (overrideQuestion ?? prompt).trim().slice(0, 500);
    const outgoingSelection = selectionOverride !== undefined ? selectionOverride.slice(0, 2048) : props.selection;
    const fromInput = !relation && overrideQuestion === undefined;
    if (busy || (!isNode && !props.packVersion) || (!relation && !outgoing)) return;
    if (!isNode && !relation && props.disk && (!props.disk.revision || (props.disk.dirty && tutorMode === "assist"))) return;
    setBusy(true);
    fail("");
    try {
      const payload = props.nodeContext && !relation
        ? {
          key: crypto.randomUUID(),
          mode: actualMode,
          question: outgoing,
          node: { packId: props.nodeContext.packId, nodeId: props.nodeContext.nodeId },
        }
        : {
          workspace: props.workspace,
          step: props.step,
          ...(props.project === "mini-agent" ? {} : { project: props.project }),
          packVersion: props.packVersion,
          key: crypto.randomUUID(),
          ...(relation ? { relation } : {
            selection: outgoingSelection,
            version: props.version,
            mode: actualMode,
            exercise: props.disk || props.offlineOnly ? false : exercise,
            question: outgoing,
            ...(props.disk ? { disk: { revision: props.disk.revision, dirty: props.disk.dirty, tutorMode } } : {}),
          }),
        };
      const created: TutorReply = await api("/runs", payload);
      if (fromInput) {
        setDrafts((previous) => ({ ...previous, [group]: "" }));
      }
      await attach(
        created,
        true,
        relation ? undefined : outgoing,
      );
    } catch (e) {
      fail(String(e));
      setBusy(false);
    }
  }

  useImperativeHandle(props.ref, () => ({
    explain: (relation) => { void send(relation); },
    ask: (question, selectionOverride) => { void send(undefined, question, selectionOverride); },
  }));

  const threadKey = props.showingGraph ? group + "/graph" : selected;
  const turns = threads[threadKey] ?? [];
  const showComposer = !props.showingGraph || Boolean(busy && reply) || Boolean(error);

  return (
    <aside className="tutor">
      <header className="tutor-header">
        <div className="tutor-header-copy">
          <h2>AI 学习导师</h2>
          <small>
            {props.showingGraph
              ? "图谱提问 · 离线模拟"
              : props.nodeContext
                ? "已关联 · 知识点：" + props.nodeContext.title
                : props.title
                  ? "已关联 · " + props.title
                  : "正在等待课程"}
          </small>
        </div>
        {props.onCloseGraphTutor && (
          <button
            type="button"
            className="tutor-header-close"
            onClick={props.onCloseGraphTutor}
          >
            收起导师
          </button>
        )}
      </header>
      <TutorThread
        threadKey={threadKey}
        turns={turns}
        showingGraph={props.showingGraph}
        graphContext={props.graphContext}
        nodeContext={props.nodeContext}
        offlineOnly={isNode || props.offlineOnly}
        projectDigest={props.projectDigest}
        courseQuestion={props.nodeContext ? undefined : props.courseQuestion}
        chapterObjective={props.nodeContext ? undefined : props.chapterObjective}
        busy={busy}
        canSend={canSend}
        labels={labels}
        failures={failures}
        onQuickAsk={(question) => void send(undefined, question)}
        onExplainRelation={(relation) => void send(relation)}
        onApprove={(runId, callId, allow) => {
          void api("/runs/" + runId + "/approval", { callId, allow }).catch((e) => fail(String(e)));
        }}
        onProposal={props.onProposal}
      />
      {showComposer && (
        <form
          className="tutor-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          {!props.showingGraph && (
            <>
              <TutorContextBar
                file={props.file}
                chapterNumber={props.chapterNumber}
                title={props.title}
                selection={isNode ? "" : props.selection}
                nodeContext={props.nodeContext}
                projectDigest={props.projectDigest}
                onClearSelection={isNode ? undefined : props.onClearSelection}
              />
              <div className="tutor-composer-box">
                <textarea
                  aria-label="导师问题"
                  value={prompt}
                  placeholder={
                    props.nodeContext
                      ? `向导师提问关于「${props.nodeContext.title}」的任何问题（Ctrl+Enter 发送）`
                      : (props.courseQuestion || "输入你想问的问题（Ctrl+Enter 发送）")
                  }
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      void send();
                    }
                  }}
                  onChange={(e) => {
                    const text = e.target.value;
                    setDrafts((previous) => ({ ...previous, [group]: text }));
                  }}
                />
                <div className="tutor-composer-foot">
                  <div className="tutor-composer-controls">
                    {props.disk && !isNode ? (
                      <select
                        className="tutor-mode-select"
                        aria-label="教学模式"
                        value={tutorMode}
                        onChange={(event) => setTeaching(event.target.value === "assist" ? "assist" : "guided")}
                      >
                        <option value="guided">Guided · 分级提示</option>
                        <option value="assist" disabled={!props.disk.writable}>Assist · 修改提案</option>
                      </select>
                    ) : (
                      <>
                        <select
                          className="tutor-mode-select"
                          aria-label="调用方式"
                          value={actualMode}
                          onChange={(e) => {
                            const next = e.target.value === "real" ? "real" : "simulated";
                            setMode(next);
                            writeStoredTutorMode(next);
                          }}
                        >
                          <option value="simulated">离线演示（模板）</option>
                          <option value="real" disabled={!realAllowed}>
                            {realBlocked ? "真实模型（DoCode · 未配置密钥）" : "真实模型（DoCode）"}
                          </option>
                        </select>
                        {!isNode && !props.offlineOnly && (
                          <label className="tutor-tool-check">
                            <input
                              type="checkbox"
                              checked={exercise}
                              onChange={(e) => setExercise(e.target.checked)}
                            />
                            获取本步反馈
                          </label>
                        )}
                      </>
                    )}
                  </div>
                  <button className="tutor-send" disabled={busy || !canSend || !prompt.trim()}>
                    发送提问
                  </button>
                </div>
              </div>
              {realBlocked && <small className="tutor-tool-note">未配置 DoCode 密钥，当前仅可使用离线演示。</small>}
              {!isNode && props.disk?.dirty && tutorMode === "assist" && (
                <small className="tutor-tool-note">保存或处理草稿后可请求修改提案。</small>
              )}
            </>
          )}
          {busy && reply && (
            <button
              type="button"
              onClick={() =>
                void api("/runs/" + reply.runId + "/cancel", {}).catch((e) => fail(String(e)))
              }
            >
              取消执行
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </aside>
  );
}
