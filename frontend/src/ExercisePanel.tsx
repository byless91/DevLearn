import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { components } from "./schema";

type CheckRun = components["schemas"]["State"];
type CheckPreview = components["schemas"]["CheckPreview"];
type Step = components["schemas"]["Lesson"]["id"];
export type CheckResult = components["schemas"]["CheckResult"];
type Progress = "new" | "learning" | "completed";
type Props = {
  workspace: string;
  step: Step;
  packVersion: string;
  file: string;
  revision?: string;
  dirty: boolean;
  busyTutor: boolean;
  hidden: boolean;
};

export function CheckResultCard({
  result,
  running = false,
  error = "",
  progress,
  completionBusy = false,
  onComplete,
}: {
  result?: CheckResult;
  running?: boolean;
  error?: string;
  progress?: Progress;
  completionBusy?: boolean;
  onComplete?: () => void;
}) {
  if (!running && !error && !result) return null;
  const passedCount = result ? result.cases.filter((item) => item.passed).length : 0;
  const totalCount = result?.cases.length ?? 0;
  const state = running ? "active" : error ? "fail" : result?.passed ? "pass" : "fail";
  return (
    <div className="exercise-result page-check-result" aria-live="polite" data-result={state}>
      <div className="page-check-head">
        <strong>
          {running
            ? "正在运行测试…"
            : error
              ? "测试未能完成"
              : result?.passed
                ? `全部通过 · ${passedCount} / ${totalCount}`
                : `未通过 · ${passedCount} / ${totalCount}`}
        </strong>
        {result && !running && (
          <small className="page-check-meta">
            {result.checkId === "custom-python" ? "自编 Python 测试" : `内置检查 ${result.checkId}`}
            {" · "}
            {result.revision.slice(0, 8)}
          </small>
        )}
      </div>
      {error && <p className="page-check-error" role="alert">{error}</p>}
      {result && !running && (
        <ul className="page-check-cases">
          {result.cases.map((item, idx) => (
            <li key={`${idx}-${item.name}`} data-passed={item.passed ? "true" : "false"}>
              <span className="page-check-badge" aria-hidden="true">
                {item.passed ? "✓" : "✕"}
              </span>
              <span className="page-check-case-body">
                <span className="page-check-case-name">
                  {item.passed ? "通过" : "未通过"} · {item.name}
                </span>
                {item.detail && <small className="page-check-case-detail">{item.detail}</small>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {result?.passed && !running && onComplete && progress !== "completed" && (
        <div className="page-check-complete-hint" role="status">
          <span>全部用例已通过，可以标记本章完成。</span>
          <button type="button" disabled={completionBusy} onClick={onComplete}>
            {completionBusy ? "正在保存…" : "标记本章完成"}
          </button>
        </div>
      )}
    </div>
  );
}

export function PageExercisePanel({
  file,
  hasDraft,
  running,
  result,
  error,
  hidden,
  progress,
  completionBusy,
  onRun,
  onBackToEdit,
  onComplete,
}: {
  file: string;
  hasDraft: boolean;
  running: boolean;
  result?: CheckResult;
  error: string;
  hidden: boolean;
  progress?: Progress;
  completionBusy?: boolean;
  onRun: () => void;
  onBackToEdit: () => void;
  onComplete?: () => void;
}) {
  return (
    <section className="exercise-panel page-exercise-panel" aria-label="本步测试" hidden={hidden}>
      <div className="page-exercise-head">
        <div>
          <h2>本步检查</h2>
          <p className="muted">
            {file} · {hasDraft ? "页面暂存（已修改）" : "页面暂存（原稿）"} · 5 秒限时临时目录直接跑测，无需绑定本机文件夹
          </p>
        </div>
        <div className="actions page-exercise-actions">
          <button className="primary" type="button" disabled={running} onClick={onRun}>
            {running ? "运行中…" : "运行测试"}
          </button>
          <button type="button" onClick={onBackToEdit}>返回编辑代码</button>
        </div>
      </div>
      <CheckResultCard
        result={result}
        running={running}
        error={error}
        progress={progress}
        completionBusy={completionBusy}
        onComplete={onComplete}
      />
    </section>
  );
}

const ended = (status: CheckRun["status"]) =>
  status === "completed" || status === "failed" || status === "cancelled";
const errors: Record<string, string> = {
  check_timeout: "测试超时，执行已停止。",
  check_output_limit: "测试输出超过上限，执行已停止。",
  check_process_failed: "测试进程退出异常，请重新运行。",
  check_bad_result: "测试结果无法读取，请重新运行。",
  service_interrupted: "服务中断，测试已停止。",
};

export function ExercisePanel(props: Props) {
  const { workspace, step, packVersion, revision, dirty, busyTutor } = props;
  const base = "/workspaces/" + workspace + "/tests";
  const [run, setRun] = useState<CheckRun>();
  const [preview, setPreview] = useState<CheckPreview>();
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [retry, setRetry] = useState(0);
  const stream = useRef<EventSource | null>(null);
  const active = Boolean(run && !ended(run.status));
  const detail = run?.context.check;
  const stale = Boolean(detail && revision && detail.revision !== revision);

  useEffect(() => {
    let current = true;
    void api(base + "/" + step)
      .then((value: CheckRun | null) => { if (current && value) setRun(value); })
      .catch((e: Error) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [base, step, retry]);

  const runId = active ? run?.runId : undefined;
  useEffect(() => {
    if (!runId) return;
    const path = "/runs/" + runId;
    const source = new EventSource("/api" + path + "/events");
    stream.current = source;
    async function refresh() {
      try {
        const latest: CheckRun = await api(path);
        if (stream.current === source && ended(latest.status)) {
          source.close();
          setRun(latest);
          setError("");
        }
      } catch (e) {
        if (stream.current === source) setError(String(e));
      }
    }
    source.addEventListener("update", (event) => {
      try {
        if (ended(JSON.parse(event.data).type)) void refresh();
      } catch {
        void refresh();
      }
    });
    source.addEventListener("reset", () => void refresh());
    source.onerror = () => { void refresh(); };
    return () => {
      stream.current = null;
      source.close();
    };
  }, [runId]);

  async function action(type: "preview" | "start" | "cancel") {
    if (submitting) return;
    if (type !== "cancel" && (!revision || dirty || active || busyTutor)) return;
    setSubmitting(true);
    setError("");
    try {
      if (type === "preview") {
        setPreview(await api(base + "/preview", { step, packVersion, revision }));
      } else if (type === "start" && preview) {
        if (preview.check.revision !== revision) throw new Error("文件版本已变，请重新预览测试");
        setRun(await api("/runs", {
          key: crypto.randomUUID(), workspace, step, packVersion, testToken: preview.token,
        }));
        setPreview(undefined);
      } else if (type === "cancel" && run) {
        await api("/runs/" + run.runId + "/cancel", {});
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (type === "start") setPreview(undefined);
    } finally {
      setSubmitting(false);
    }
  }

  return <section className="exercise-panel" aria-label="练习测试" hidden={props.hidden}>
    <h2>本步检查</h2>
    <p>{props.file} · {revision ? "磁盘版本 " + revision.slice(0, 12) : "文件不可用"}</p>
    {dirty && <p>请先保存或处理草稿，再运行测试。</p>}
    {error && <p role="alert">{error}</p>}
    {preview && <div className="binding-info">
      <p>运行内置检查 {preview.check.checkId} · 检查器 {preview.check.checkerVersion} · 版本 {preview.check.revision.slice(0, 12)}</p>
      <p>在临时目录运行本次已保存的练习副本。代码使用当前 Windows 用户权限，请仅确认运行你信任的代码。</p>
      <div className="actions">
        <button className="primary" type="button" disabled={submitting || dirty || busyTutor || revision !== preview.check.revision}
          onClick={() => void action("start")}>确认运行测试</button>
        <button type="button" onClick={() => setPreview(undefined)}>取消测试预览</button>
      </div>
    </div>}
    {!preview && !active && <button className="primary" type="button" disabled={submitting || dirty || busyTutor || !revision}
      onClick={() => void action("preview")}>预览本步测试</button>}
    {active && <button type="button" disabled={submitting} onClick={() => void action("cancel")}>取消测试</button>}
    {run && <div className="exercise-result" aria-live="polite"
      data-result={stale ? "stale" : run.checkResult?.passed ? "pass" : active ? "active" : "attention"}>
      <strong>{active ? "正在检查…" : run.status === "cancelled" ? "测试已取消"
        : run.status === "failed" ? errors[run.reason ?? ""] ?? "无法完成测试，请重试。"
        : run.checkResult?.passed ? "检查通过" : "检查未通过"}</strong>
      {detail && <p>检查器 {detail.checkerVersion} · 版本 {detail.revision.slice(0, 12)}{stale && " · 旧版本结果"}</p>}
      {run.checkResult && <ul>{run.checkResult.cases.map((item) =>
        <li key={item.name}>{item.passed ? "通过" : "未通过"} · {item.name}
          {item.detail && <small> · {item.detail}</small>}</li>)}</ul>}
    </div>}
    {error && !run && <button type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>重新读取记录</button>}
  </section>;
}
