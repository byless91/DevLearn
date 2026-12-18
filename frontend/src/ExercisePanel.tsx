import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, errorMessage } from "./api";
import type { components } from "./schema";

type PythonInspection = components["schemas"]["PythonInspection"];
type InspectionInput = components["schemas"]["LessonPythonInspection"] | components["schemas"]["DraftPythonInspection"];
type InspectionState<T> = { body: T; loading: boolean; report?: PythonInspection; error?: string };

export function usePythonInspection<T extends InspectionInput>(scope: string) {
  const [state, setState] = useState<InspectionState<T>>();
  const request = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    setState(undefined);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope]);

  function clear() {
    request.current?.abort();
    request.current = null;
    setState(undefined);
  }

  async function start(body: T) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ body, loading: true });
    try {
      const report: PythonInspection = await api("/exercises/inspect", body, "POST", { signal: controller.signal });
      if (request.current === controller) setState({ body, report, loading: false });
    } catch (cause) {
      if (request.current === controller) setState({ body, error: errorMessage(cause), loading: false });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  return { state, clear, start };
}

const sourceLabels = { starter: "初始代码", reference: "参考实现", tests: "测试脚本" };
const findingLabels = {
  file: "文件或目录操作", command: "系统命令", network: "网络调用", dynamic: "动态执行", native: "原生调用",
};
type PythonSource = { source: keyof typeof sourceLabels; code: string };

export function PythonTrustPanel({ label, confirmLabel, inspection, sources, description, onConfirm, onCancel, onRetry }: {
  label: string;
  confirmLabel: string;
  inspection: InspectionState<InspectionInput>;
  sources: PythonSource[];
  description?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const heading = useRef<HTMLParagraphElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const { report, loading, error } = inspection;
  const syntax = report?.syntaxErrors ?? [];
  const findings = report?.findings ?? [];
  return (
    <div className="python-trust-banner" role="region" aria-label={label}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}>
      <p ref={heading} tabIndex={-1}><strong>运行前核对代码</strong></p>
      {description}
      <p>确认后，代码将以当前 Windows 用户权限运行，可以访问该账户能访问的文件和网络。请只运行可信内容。</p>
      {loading && <p role="status">正在本机预检…</p>}
      {error && <p role="alert">{error}</p>}
      {syntax.map(({ source, line }) =>
        <p role="alert" key={source}>{sourceLabels[source]}第 {line} 行有语法错误，请修正后重新预检。</p>
      )}
      {report && (
        <>
          {!syntax.length && !findings.length && <p>预检未发现直接可见的敏感操作。仍需核对代码并确认。</p>}
          {findings.length > 0 && <p><strong>发现需要核对的操作</strong></p>}
          {report.omitted > 0 && <p>另有 {report.omitted} 处未列出，请核对完整内容。</p>}
          {sources.map(({source, code}) => {
            const matches = findings.filter(item => item.source === source);
            const expanded = matches.length > 0 || syntax.some(item => item.source === source);
            return (
              <details key={source} open={expanded}>
                <summary>{source === "tests" ? "查看完整测试脚本" : sourceLabels[source]}</summary>
                {matches.length > 0 && <ul>{matches.map(({ category, line }) =>
                  <li key={category + line}>{findingLabels[category]} · 第 {line} 行</li>
                )}</ul>}
                <pre>{code}</pre>
              </details>
            );
          })}
          <p>预检可能遗漏别名和动态调用。</p>
        </>
      )}
      <div className="actions">
        {report && !syntax.length && <button type="button" className="primary" onClick={onConfirm}>{confirmLabel}</button>}
        {error && <button type="button" className="primary" onClick={onRetry}>重新预检</button>}
        <button type="button" onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}

type CheckRun = components["schemas"]["State"];
type CheckPreview = components["schemas"]["CheckPreview"];
type Step = components["schemas"]["Lesson"]["id"];
export type CheckResult = components["schemas"]["CheckResult"];
export type CheckCase = CheckResult["cases"][number];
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
  headerControls?: ReactNode;
  onEdit: () => void;
  completion: ReactNode;
  onAskTutor?: (result: CheckResult, item: CheckCase) => void;
};

function CheckCaseDiff({ item }: { item: CheckCase }) {
  if (item.passed || (item.expected == null && item.actual == null)) return null;
  return (
    <dl className="check-case-diff">
      {item.expected != null && (
        <div className="check-diff-row is-expected">
          <dt>期望</dt>
          <dd><code>{item.expected}</code></dd>
        </div>
      )}
      {item.actual != null && (
        <div className="check-diff-row is-actual">
          <dt>实际</dt>
          <dd><code>{item.actual}</code></dd>
        </div>
      )}
    </dl>
  );
}

function failuresFirst(cases: CheckCase[]) {
  return [...cases].sort((a, b) => Number(a.passed) - Number(b.passed));
}

export function CheckResultCard({
  result,
  running = false,
  error = "",
  progress,
  completionBusy = false,
  busyTutor = false,
  variant = "card",
  nextChapterNumber,
  onComplete,
  onNextChapter,
  onTransfer,
  onAskTutor,
}: {
  result?: CheckResult;
  running?: boolean;
  error?: string;
  progress?: Progress;
  completionBusy?: boolean;
  busyTutor?: boolean;
  variant?: "card" | "drawer";
  nextChapterNumber?: number;
  onComplete?: () => void;
  onNextChapter?: () => void;
  onTransfer?: () => void;
  onAskTutor?: (result: CheckResult, item: CheckCase) => void;
}) {
  if (!running && !error && !result) return null;
  const passedCount = result ? result.cases.filter((item) => item.passed).length : 0;
  const totalCount = result?.cases.length ?? 0;
  const state = running ? "active" : error ? "fail" : result?.passed ? "pass" : "fail";
  const showCompleteBar = Boolean(
    result?.passed && !running && onComplete,
  );
  return (
    <div
      className={"exercise-result page-check-result" + (variant === "drawer" ? " is-drawer" : "")}
      aria-live="polite"
      data-result={state}
    >
      {variant !== "drawer" && (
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
      )}
      {error && <p className="page-check-error" role="alert">{error}</p>}
      {result && !running && (
        <ul className="page-check-cases">
          {failuresFirst(result.cases).map((item, idx) => (
            <li key={`${idx}-${item.name}`} data-passed={item.passed ? "true" : "false"}>
              <span className="page-check-badge" aria-hidden="true">
                {item.passed ? "✓" : "✕"}
              </span>
              <span className="page-check-case-body">
                <span className="page-check-case-top">
                  <span className="page-check-case-name">
                    {item.passed ? "通过" : "未通过"} · {item.name}
                  </span>
                  {!item.passed && onAskTutor && (
                    <button
                      type="button"
                      className="check-ask-tutor-btn"
                      disabled={busyTutor}
                      onClick={() => onAskTutor(result, item)}
                    >
                      问导师排查
                    </button>
                  )}
                </span>
                {item.detail && <small className="page-check-case-detail">{item.detail}</small>}
                <CheckCaseDiff item={item} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {showCompleteBar && (
        <div className="page-check-complete-hint" role="status">
          <span>
            {progress === "completed" ? "本章已完成，本次测试全部通过。" : "全部用例已通过，可以标记本章完成。"}
          </span>
          <div className="page-check-complete-actions">
            {onComplete && progress !== "completed" && (
              <button type="button" className="primary" disabled={completionBusy} onClick={onComplete}>
                {completionBusy ? "正在保存…" : "标记本章完成"}
              </button>
            )}
            {progress === "completed" && nextChapterNumber !== undefined && onNextChapter && (
              <button
                type="button"
                className="primary"
                onClick={onNextChapter}
              >
                进入第 {nextChapterNumber} 章
              </button>
            )}
            {onTransfer && <button type="button" disabled={busyTutor} onClick={onTransfer}>换个情境试试</button>}
          </div>
        </div>
      )}
    </div>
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
  const stale = Boolean(detail && (dirty || !revision || detail.revision !== revision));
  const checked = !stale && !active && !preview && run?.status === "completed" && run.checkResult;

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
        if (stream.current === source) setError(errorMessage(e));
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
      setError(errorMessage(e));
      if (type === "start") setPreview(undefined);
    } finally {
      setSubmitting(false);
    }
  }

  return <section className="exercise-panel" aria-label="练习测试" hidden={props.hidden}>
    {props.headerControls && <div className="exercise-panel-nav">{props.headerControls}</div>}
    <h2>本步检查</h2>
    <p>{props.file} · {revision ? "磁盘版本 " + revision.slice(0, 12) : "文件不可用"}</p>
    {dirty && <p>请返回编辑，预览保存并确认后再测试。</p>}
    {!preview && !active && (dirty || (checked && !checked.passed)) &&
      <button className="primary" onClick={props.onEdit}>返回编辑</button>}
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
    {!preview && !active && <button className={dirty || checked ? undefined : "primary"} type="button" disabled={submitting || dirty || busyTutor || !revision}
      onClick={() => void action("preview")}>预览本步测试</button>}
    {active && <button type="button" disabled={submitting} onClick={() => void action("cancel")}>取消测试</button>}
    {run && <div className="exercise-result" aria-live="polite"
      data-result={stale ? "stale" : run.checkResult?.passed ? "pass" : active ? "active" : "attention"}>
      <strong>{active ? "正在检查…" : run.status === "cancelled" ? "测试已取消"
        : run.status === "failed" ? errors[run.reason ?? ""] ?? "无法完成测试，请重试。"
        : run.checkResult?.passed ? "检查通过" : "检查未通过"}</strong>
      {detail && <p>检查器 {detail.checkerVersion} · 版本 {detail.revision.slice(0, 12)}{stale && " · 旧版本结果"}</p>}
      {run.checkResult && <ul className="exercise-case-list">{failuresFirst(run.checkResult.cases).map((item) =>
        <li key={item.name} className="exercise-case-item">
          <div className="page-check-case-top">
            <span>
              {item.passed ? "通过" : "未通过"} · {item.name}
              {item.detail && <small> · {item.detail}</small>}
            </span>
            {checked && !item.passed && props.onAskTutor && (
              <button
                type="button"
                className="check-ask-tutor-btn"
                disabled={busyTutor}
                onClick={() => props.onAskTutor!(checked, item)}
              >
                问导师排查
              </button>
            )}
          </div>
          <CheckCaseDiff item={item} />
        </li>)}</ul>}
    </div>}
    {checked && checked.passed && props.completion}
    {error && !run && <button type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>重新读取记录</button>}
  </section>;
}
