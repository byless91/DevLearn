import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { components } from "./schema";

type CheckRun = components["schemas"]["State"];
type CheckPreview = components["schemas"]["CheckPreview"];
type Step = components["schemas"]["Lesson"]["id"];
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
