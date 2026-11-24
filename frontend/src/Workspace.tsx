import { lazy, Suspense, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { api } from "./api";
import { Tutor, type TutorControls } from "./Tutor";
import { Graph, type Knowledge } from "./Graph";
import type { components } from "./schema";

const Editor = lazy(() => import("./Editor").then((m) => ({ default: m.Editor })));
type Course = components["schemas"]["CourseView"];
type Step = Course["lessons"][number]["id"];
type Progress = NonNullable<Course["progress"][Step]>;
type WorkspaceId = "practice-a" | "practice-b";
const progressLabels: Record<Progress, string> = {
  new: "未开始",
  learning: "学习中",
  completed: "已完成",
};
const markdownElements = ["h2", "h3", "p", "ol", "ul", "li", "code", "pre", "strong", "em", "blockquote"];

export function Workspace() {
  const [workspace, setWorkspace] = useState<WorkspaceId>("practice-a");
  const [step, setStep] = useState<Step>("messages");
  const [tab, setTab] = useState("指导");
  const [graphOpened, setGraphOpened] = useState(false);
  const [graphVisible, setGraphVisible] = useState(false);
  const [knowledge, setKnowledge] = useState<Knowledge>();
  const [graphError, setGraphError] = useState("");
  const [graphRetry, setGraphRetry] = useState(0);
  const [graphTarget, setGraphTarget] = useState<{ id: string }>();
  const graphHeading = useRef<HTMLHeadingElement>(null);
  const graphTrigger = useRef<HTMLElement | null>(null);
  const tutor = useRef<TutorControls>(null);
  const [tutorBusy, setTutorBusy] = useState(false);
  const [panel, setPanel] = useState("学习");
  const [views, setViews] = useState<Partial<Record<WorkspaceId, Course>>>({});
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [completion, setCompletion] = useState<{ key: string; busy: boolean; error: string }>();
  const [selected, setSelected] = useState({ key: "", selection: "", version: 1 });
  const buffers = useRef(new Map<string, { text: string; version: number }>());
  const [rail, setRail] = useState(205);
  const [right, setRight] = useState(315);
  const course = views[workspace];
  const chapter = course?.lessons.find((lesson) => lesson.id === step);
  const scope = course ? course.version + "/" + workspace : workspace;
  const lessonKey = scope + "/" + step;
  const progress = course?.progress[step] ?? "new";
  const status = completion?.key === lessonKey ? completion : undefined;

  useEffect(() => {
    let current = true;
    setGraphError("");
    void api("/knowledge/graph")
      .then((value: Knowledge) => { if (current) setKnowledge(value); })
      .catch((error: Error) => { if (current) setGraphError(error.message); });
    return () => { current = false; };
  }, [graphRetry]);

  function showGraph(id?: string) {
    const focused = document.activeElement;
    graphTrigger.current = focused instanceof HTMLElement ? focused : null;
    if (id) setGraphTarget({ id });
    setGraphOpened(true);
    setGraphVisible(true);
    setPanel("学习");
  }

  useEffect(() => { if (graphVisible) graphHeading.current?.focus(); }, [graphVisible]);

  function returnToCourse() {
    setGraphVisible(false);
    requestAnimationFrame(() => graphTrigger.current?.focus());
  }

  useEffect(() => {
    let current = true;
    setLoadError("");
    void api("/projects/mini-agent?workspace=" + workspace)
      .then((loaded: Course) => {
        if (!current) return;
        setViews((previous) => {
          const last = previous[workspace];
          const progress = { ...loaded.progress };
          if (last?.version === loaded.version) {
            for (const { id } of loaded.lessons) {
              if (last.progress[id] === "completed") progress[id] = "completed";
              if (last.progress[id] === "learning" && progress[id] === "new") {
                progress[id] = "learning";
              }
            }
          }
          return { ...previous, [workspace]: { ...loaded, progress } };
        });
      })
      .catch((error: Error) => {
        if (current) setLoadError(error.message);
      });
    return () => { current = false; };
  }, [workspace, retry]);

  function go(id: string) {
    const target = course?.lessons.find((lesson) => lesson.id === id);
    if (!target) return;
    setSelected({ key: "", selection: "", version: 1 });
    setStep(target.id);
    setTab("指导");
    setGraphVisible(false);
    setPanel("学习");
  }

  function updateProgress(target: string, id: string, version: string | null | undefined, next: Progress) {
    if (target !== "practice-a" && target !== "practice-b") return;
    setViews((previous) => {
      const view = previous[target];
      const lesson = view?.lessons.find((item) => item.id === id);
      if (!view || !lesson || version !== view.version || view.progress[lesson.id] === "completed") {
        return previous;
      }
      return {
        ...previous,
        [target]: { ...view, progress: { ...view.progress, [lesson.id]: next } },
      };
    });
  }

  async function complete() {
    if (!course || completion?.busy) return;
    setCompletion({ key: lessonKey, busy: true, error: "" });
    try {
      await api("/progress", { workspace, step, packVersion: course.version });
      updateProgress(workspace, step, course.version, "completed");
      setCompletion((last) => last?.key === lessonKey ? undefined : last);
    } catch (error) {
      setCompletion((last) => last?.key === lessonKey
        ? { key: lessonKey, busy: false, error: error instanceof Error ? error.message : String(error) }
        : last);
    }
  }

  return (
    <div className="shell" style={{ "--left": rail + "px", "--right": right + "px" } as React.CSSProperties}>
      <div className="mobilebar">
        {["章节", "学习", "导师"].map((p) => (
          <button key={p} aria-pressed={panel === p} onClick={() => setPanel(p)}>{p}</button>
        ))}
      </div>
      <nav className={"rail pane " + (panel === "章节" ? "mobile-active" : "")}>
        <div className="brand">DevLearn</div>
        <p className="muted">工程学习空间</p>
        <button aria-pressed={graphVisible} onClick={() => showGraph()}>
          知识关系图谱
        </button>
        <hr />
        <label>
          当前练习目录
          <select value={workspace} onChange={(e) => {
            setSelected({ key: "", selection: "", version: 1 });
            setWorkspace(e.target.value as WorkspaceId);
          }}>
            <option value="practice-a">练习 A</option>
            <option value="practice-b">练习 B</option>
          </select>
        </label>
        {course && <>
          <h2>{course.title}</h2>
          {course.lessons.map((lesson, index) => (
            <div className="step-entry" key={lesson.id}>
              <button aria-pressed={!graphVisible && step === lesson.id} onClick={() => go(lesson.id)}>
                0{index + 1}　{lesson.title}
              </button>
              <small>{progressLabels[course.progress[lesson.id] ?? "new"]}</small>
            </div>
          ))}
        </>}
        <label className="width">
          导航宽度
          <input type="range" min="160" max="250" value={rail} onChange={(e) => setRail(+e.target.value)} />
        </label>
      </nav>
      <main className={"lesson pane " + (panel === "学习" ? "mobile-active" : "")}>
        <small>Agent 开发{course && "　/　" + course.title}</small>
        {loadError && <div role="alert"><p>{loadError}</p><button onClick={() => setRetry((n) => n + 1)}>重新加载课程</button></div>}
        {!course && !loadError && <p role="status">正在加载课程…</p>}
        <div hidden={!graphVisible}>
          <header className="graph-heading">
            <div><small>Agent 开发专区{knowledge && " · " + knowledge.version}</small>
              <h1 tabIndex={-1} ref={graphHeading}>知识关系图谱</h1>
            </div>
            <button onClick={returnToCourse}>返回课程</button>
          </header>
          {graphError && <div role="alert">
            <p>{graphError}</p><button onClick={() => setGraphRetry((value) => value + 1)}>重新加载图谱</button>
          </div>}
          {!knowledge && !graphError && <p role="status">正在加载知识图谱…</p>}
          {graphOpened && knowledge && <Graph data={knowledge} open={go} target={graphTarget}
            explaining={tutorBusy || !course} explain={(relation) => {
              setPanel("导师");
              tutor.current?.explain(relation);
            }} />}
        </div>
        <div hidden={graphVisible}>
        {course && chapter && <>
          <h1>{chapter.title}</h1>
          <span className="tag">Python</span>
          <p>{chapter.objective}</p>
          <div className="actions knowledge-links" aria-label="本章知识">
            {chapter.knowledgeIds.map((id) =>
              <button key={id} onClick={() => showGraph(id)}>
                知识：{knowledge?.nodes.find((item) => item.id === id)?.title ?? id}
              </button>)}
          </div>
          <div className="actions">
            {["指导", "编辑", "Diff"].map((t) => (
              <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>{t}</button>
            ))}
          </div>
          {tab === "指导" ? (
            <article className="lesson-guide">
              <Markdown skipHtml allowedElements={markdownElements} unwrapDisallowed>
                {chapter.markdown}
              </Markdown>
              <div className="actions">
                <button onClick={() => setTab("编辑")}>打开 {course.file}</button>
                <button disabled={progress === "completed" || completion?.busy} onClick={() => void complete()}>
                  {status?.busy ? "正在保存…" : progress === "completed" ? "已完成" : "标记完成"}
                </button>
              </div>
              {status?.error && <p role="alert">{status.error}</p>}
              <small>{course.source}。版本 {course.version}。{course.rights}</small>
            </article>
          ) : <>
            <p className="muted">代码编辑仅保留在当前页面，刷新会清除。学习进度会保存。</p>
            <Suspense fallback={<p>正在加载编辑器…</p>}>
              <Editor scope={scope} file={course.file} starter={course.starter} diff={tab === "Diff"}
                buffers={buffers.current}
                onSelection={(selection, version) => setSelected({ key: lessonKey, selection, version })} />
            </Suspense>
          </>}
        </>}
        </div>
      </main>
      <div className={"mentor pane " + (panel === "导师" ? "mobile-active" : "")}>
        <Tutor ref={tutor} showingGraph={graphVisible} onBusy={setTutorBusy}
          workspace={workspace} step={step} title={chapter?.title}
          packVersion={course?.version} courseQuestion={course?.question}
          selection={selected.key === lessonKey ? selected.selection : ""}
          version={selected.key === lessonKey ? selected.version : (buffers.current.get(scope)?.version ?? 1)}
          onCompleted={(context) => updateProgress(context.workspace, context.step, context.packVersion, "learning")} />
        <label className="width">
          导师栏宽度
          <input type="range" min="270" max="420" value={right} onChange={(e) => setRight(+e.target.value)} />
        </label>
      </div>
    </div>
  );
}
