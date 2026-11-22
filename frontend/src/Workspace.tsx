import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Tutor } from "./Tutor";
import { Graph } from "./Graph";

const Editor = lazy(() =>
  import("./Editor").then((m) => ({ default: m.Editor })),
);
const chapters = [
  { id: "loop", title: "Agent Loop", goal: "理解一次 Agent Loop 的输入与输出" },
  { id: "tools", title: "实现工具调用", goal: "理解异步工具调用与返回值" },
];
export function Workspace() {
  const [workspace, setWorkspace] = useState("practice-a");
  const [step, setStep] = useState("tools");
  const [tab, setTab] = useState("指导");
  const [graphOpened, setGraphOpened] = useState(false);
  const [panel, setPanel] = useState("学习");
  const [selected, setSelected] = useState({ selection: "", version: 1 });
  const buffers = useRef(new Map<string, { text: string; version: number }>());
  const [rail, setRail] = useState(205);
  const [right, setRight] = useState(315);
  const chapter = chapters.find((c) => c.id === step)!;
  function go(id: string) {
    setStep(id);
    setTab("指导");
    setPanel("学习");
    setSelected({
      selection: "",
      version: buffers.current.get(workspace)?.version ?? 1,
    });
  }
  useEffect(() => {
    setSelected({
      selection: "",
      version: buffers.current.get(workspace)?.version ?? 1,
    });
  }, [workspace]);
  return (
    <div
      className="shell"
      style={
        {
          "--left": rail + "px",
          "--right": right + "px",
        } as React.CSSProperties
      }
    >
      <div className="mobilebar">
        {["章节", "学习", "导师"].map((p) => (
          <button
            key={p}
            aria-pressed={panel === p}
            onClick={() => setPanel(p)}
          >
            {p}
          </button>
        ))}
      </div>
      <nav className={"rail pane " + (panel === "章节" ? "mobile-active" : "")}>
        <div className="brand">DevLearn</div>
        <p className="muted">工程学习空间</p>
        <button
          onClick={() => {
            setGraphOpened(true);
            setTab("图谱");
            setPanel("学习");
          }}
        >
          知识关系图谱
        </button>
        <hr />
        <label>
          当前练习目录
          <select
            value={workspace}
            onChange={(e) => setWorkspace(e.target.value)}
          >
            <option value="practice-a">练习 A</option>
            <option value="practice-b">练习 B</option>
          </select>
        </label>
        <h2>Mini Agent</h2>
        {chapters.map((c, i) => (
          <button
            key={c.id}
            aria-pressed={tab !== "图谱" && step === c.id}
            onClick={() => go(c.id)}
          >
            0{i + 1}　{c.title}
          </button>
        ))}
        <label className="width">
          导航宽度
          <input
            type="range"
            min="160"
            max="250"
            value={rail}
            onChange={(e) => setRail(+e.target.value)}
          />
        </label>
      </nav>
      <main
        className={"lesson pane " + (panel === "学习" ? "mobile-active" : "")}
      >
        <small>Agent 开发　/　Mini Agent</small>
        <div hidden={tab !== "图谱"}>{graphOpened && <Graph open={go} />}</div>
        {tab !== "图谱" && (
          <>
            <h1>{chapter.title}</h1>
            <span className="tag">Python</span>{" "}
            <span className="tag">Agent Loop</span>
            <p>{chapter.goal}</p>
            <div className="actions">
              {["指导", "编辑", "Diff"].map((t) => (
                <button
                  key={t}
                  aria-pressed={t === tab}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </div>
            {tab === "指导" ? (
              <article>
                <h2>
                  {step === "tools" ? "观察工具何时返回" : "追踪一轮执行"}
                </h2>
                <p>
                  {step === "tools"
                    ? "打开编辑器，选中 await 表达式。思考调用者会在什么时候拿到工具结果，再向右侧导师提问。"
                    : "追踪一次输入、工具调用和返回。对照下一步骤中的工具函数，找出等待外部结果的位置。"}
                </p>
                <button onClick={() => setTab("编辑")}>打开 loop.py</button>
              </article>
            ) : (
              <Suspense fallback={<p>正在加载编辑器…</p>}>
                <Editor
                  workspace={workspace}
                  diff={tab === "Diff"}
                  buffers={buffers.current}
                  onSelection={(selection, version) =>
                    setSelected({ selection, version })
                  }
                />
              </Suspense>
            )}
          </>
        )}
      </main>
      <div
        className={"mentor pane " + (panel === "导师" ? "mobile-active" : "")}
      >
        <Tutor workspace={workspace} step={step} {...selected} />
        <label className="width">
          导师栏宽度
          <input
            type="range"
            min="270"
            max="420"
            value={right}
            onChange={(e) => setRight(+e.target.value)}
          />
        </label>
      </div>
    </div>
  );
}
