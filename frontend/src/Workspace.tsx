import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Tutor, type TutorControls } from "./Tutor";
import { Graph, type GraphMentorContext, type Knowledge } from "./Graph";
import { ExercisePanel } from "./ExercisePanel";
import { LocalContent, type Pack } from "./LocalContent";
import { Author, type Draft as AuthorDraft } from "./Author";
import { LessonReading } from "./LessonReading";
import { useChapterMarker } from "./AuthorPresentation";
import type { components } from "./schema";

const Editor = lazy(() => import("./Editor").then((m) => ({ default: m.Editor })));
const builtin = "mini-agent";
type Course = components["schemas"]["CourseView"];
type Step = Course["lessons"][number]["id"];
type Progress = NonNullable<Course["progress"][Step]>;
type WorkspaceId = string;
type Binding = components["schemas"]["Binding"];
type Preview = components["schemas"]["Preview"];
type FolderSelection = components["schemas"]["FolderSelection"];
type DiskFile = components["schemas"]["FileView"];
type Change = components["schemas"]["ChangeView"];
type Draft = { text: string; version: number; baseRevision?: string; baseText?: string };
const progressLabels: Record<Progress, string> = {
  new: "未开始",
  learning: "学习中",
  completed: "已完成",
};
const reviewLabels: Record<NonNullable<Change["reviewStatus"]>, string> = {
  applied: "已应用 · 只读查看这次修改",
  undone: "已撤销 · 只读查看撤销前的差异",
  outdated: "当前文件版本已变化 · 只读查看这次修改",
};
type ChangeError = { text: string; retryProposal?: string; reload?: boolean };
const tabLabels = { 指导: "指导", 编辑: "编辑", Diff: "修改对比", 测试: "测试" } as const;
type LessonTab = keyof typeof tabLabels;
const RAIL_DEFAULT = 216;
const RAIL_MIN = 180;
const RAIL_MAX = 280;
const RIGHT_DEFAULT = 300;
const RIGHT_MIN = 265;
const RIGHT_MAX = 440;
const clampWidth = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)));
const trimPeriod = (value: string) => value.trim().replace(/[。.]+$/u, "");

export function Workspace() {
  const [project, setProject] = useState(builtin);
  const [linkVersion, setLinkVersion] = useState<string>();
  const [packs, setPacks] = useState<Pack[]>([]);
  const [contentVisible, setContentVisible] = useState(false);
  const [author, setAuthor] = useState<AuthorDraft>();
  const [draftReload, setDraftReload] = useState(0);
  const [contentError, setContentError] = useState("");
  const contentBack = useRef<HTMLButtonElement>(null);
  const contentTrigger = useRef<HTMLButtonElement>(null);
  const [workspace, setWorkspace] = useState<WorkspaceId>("practice-a");
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [bindingForm, showBindingForm] = useState(false);
  const directoryPanel = useRef<HTMLDetailsElement>(null);
  const directoryTrigger = useRef<HTMLButtonElement>(null);
  const [bindingRoot, setBindingRoot] = useState("");
  const [bindingAction, setBindingAction] = useState("read");
  const [bindingPreview, setBindingPreview] = useState<Preview>();
  const [bindingError, setBindingError] = useState("");
  const [bindingOperation, setBindingOperation] = useState<"choose" | "preview" | "confirm" | "unbind">();
  const [disk, setDisk] = useState<Partial<Record<string, DiskFile>>>({});
  const [diskError, setDiskError] = useState("");
  const [diskRetry, setDiskRetry] = useState(0);
  const [change, setChange] = useState<{ lesson: string; view: Change; version: number }>();
  const [changeBusy, setChangeBusy] = useState(false);
  const [changeError, setChangeError] = useState<ChangeError>();
  const [applied, setApplied] = useState<{ id: string; lesson: string; file: string; revision: string }>();
  const appliedStatus = useRef<HTMLDivElement>(null);
  const diffHeading = useRef<HTMLParagraphElement>(null);
  const [step, setStep] = useState<Step>("messages");
  const [tab, setTab] = useState<LessonTab>("指导");
  const [graphOpened, setGraphOpened] = useState(false);
  const [graphVisible, setGraphVisible] = useState(false);
  const [knowledge, setKnowledge] = useState<Knowledge>();
  const [graphPack, setGraphPack] = useState("agent-development");
  const [graphError, setGraphError] = useState("");
  const [graphRetry, setGraphRetry] = useState(0);
  const [graphTarget, setGraphTarget] = useState<{ id: string; fromTag?: boolean }>();
  const [graphContext, setGraphContext] = useState<GraphMentorContext>();
  const graphHeading = useRef<HTMLHeadingElement>(null);
  const graphTrigger = useRef<HTMLElement | null>(null);
  const tutor = useRef<TutorControls>(null);
  const [tutorBusy, setTutorBusy] = useState(false);
  const [tutorUnread, setTutorUnread] = useState(false);
  const [panel, setPanel] = useState("学习");
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const [views, setViews] = useState<Partial<Record<WorkspaceId, Course>>>({});
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [completion, setCompletion] = useState<{ key: string; busy: boolean; error: string }>();
  const [selected, setSelected] = useState({ key: "", selection: "", version: 1 });
  const buffers = useRef(new Map<string, Draft>());
  const positions = useRef(new Map<string, { step: Step; workspace: WorkspaceId; tab: LessonTab }>());
  const previews = useRef(new Map<string, Draft>());
  const [rail, setRail] = useState(RAIL_DEFAULT);
  const [right, setRight] = useState(RIGHT_DEFAULT);
  const [layoutResetNotice, setLayoutResetNotice] = useState("");
  const [resizing, setResizing] = useState<"left" | "right" | null>(null);
  const resizeOrigin = useRef<{ side: "left" | "right"; startX: number; startWidth: number } | null>(null);
  const viewKey = project + "/" + workspace;
  const course = views[viewKey];
  const binding = project === builtin ? bindings.find((item) => item.id === workspace) : undefined;
  const bindingBusy = bindingOperation !== undefined;
  const pickingFolder = bindingOperation === "choose";
  const diskFile = disk[workspace];
  const chapter = course?.lessons.find((lesson) => lesson.id === step);
  const chapterNumber = course?.lessons.findIndex((lesson) => lesson.id === step);
  const chapterTrack = useRef<HTMLDivElement>(null);
  const activeChapter = !graphVisible && !contentVisible ? step : "";
  useChapterMarker(chapterTrack, activeChapter, course?.lessons.map((lesson) => lesson.id).join("/") ?? "");
  const scope = course ? project + "/" + course.version + "/" + workspace : viewKey;
  const bufferKey = binding ? "disk/" + workspace : scope;
  const draft = buffers.current.get(bufferKey);
  const dirty = Boolean(binding && draft && draft.text !== draft.baseText);
  const hasDraft = Boolean(course?.builtIn && draft && (binding ? dirty : draft.text !== course.starter));
  const stale = Boolean(dirty && diskFile && draft?.baseRevision !== diskFile.revision);
  const lessonKey = scope + "/" + step;
  const lessonRef = useRef(lessonKey);
  lessonRef.current = lessonKey;
  const pending = change?.lesson === lessonKey && tab === "Diff" ? change : undefined;
  const review = pending?.view.reviewStatus;
  const appliedHere = !dirty && applied?.lesson === lessonKey && applied.revision === diskFile?.revision ? applied : undefined;
  const progress = course?.progress[step] ?? "new";
  const status = completion?.key === lessonKey ? completion : undefined;
  const lessonTabs: LessonTab[] = !course?.builtIn ? ["指导", "编辑"] :
    binding?.writable ? ["指导", "编辑", "Diff", "测试"] : ["指导", "编辑", "Diff"];
  const availableCourses = packs.filter((item) => item.kind === "project");
  const domain = packs.find((item) => item.kind === "knowledge" && item.id === course?.knowledgePack)?.title
    ?? (knowledge?.packId === course?.knowledgePack ? knowledge?.title : course?.knowledgePack);

  useEffect(() => { if (appliedHere) appliedStatus.current?.focus(); }, [appliedHere]);
  useEffect(() => { if (pending) diffHeading.current?.focus(); }, [pending]);
  useEffect(() => { if (panel === "导师") setTutorUnread(false); }, [panel]);
  useEffect(() => {
    if (rail !== RAIL_DEFAULT || right !== RIGHT_DEFAULT) setLayoutResetNotice("");
  }, [rail, right]);

  async function refreshPacks() {
    setPacks(await api("/packs"));
    setContentError("");
    setGraphRetry((value) => value + 1);
  }

  useEffect(() => { void api("/packs").then(setPacks).catch((error: Error) => setContentError(error.message)); }, []);
  useEffect(() => { if (contentVisible) contentBack.current?.focus(); }, [contentVisible]);

  useEffect(() => {
    void api("/workspaces").then(setBindings).catch((error: Error) => setBindingError(error.message));
  }, []);

  useEffect(() => {
    if (!binding) return;
    let current = true;
    setDiskError("");
    void api("/workspaces/" + binding.id + "/file")
      .then((value: DiskFile) => {
        if (!current) return;
        installFile(binding.id, value);
        setChangeError((previous) => previous?.reload ? undefined : previous);
      })
      .catch((error: Error) => { if (current) setDiskError(error.message); });
    return () => { current = false; };
  }, [binding, diskRetry]);

  function chooseWorkspace(id: string) {
    setSelected({ key: "", selection: "", version: 1 });
    setDiskError("");
    setChange(undefined);
    setChangeError(undefined);
    if (tab === "测试") setTab("指导");
    setWorkspace(id);
  }

  function installFile(id: string, value: DiskFile, replaceDraft = false) {
    const key = "disk/" + id;
    const existing = buffers.current.get(key);
    // Monaco keeps this buffer while the disk revision stays the same.
    if (replaceDraft || !existing || (existing.baseRevision !== value.revision && existing.text === existing.baseText)) {
      buffers.current.set(key, { text: value.text, baseText: value.text, baseRevision: value.revision,
        version: (existing?.version ?? 0) + 1 });
    }
    setDisk((old) => ({ ...old, [id]: value }));
  }

  async function diskChange(operation: "save" | "undo" | "proposal" | "commit" | "recovery", proposal?: string) {
    if (!binding?.writable || !diskFile || changeBusy) return;
    if (operation === "commit" && (!pending || review || draft?.version !== pending.version)) {
      setChangeError({ text: "草稿已改变，请重新预览。" });
      return;
    }
    if (dirty && operation === "undo") {
      setChangeError({ text: "请先保存或处理编辑草稿。" });
      return;
    }
    if (operation === "commit" || (operation === "proposal" && applied?.id !== proposal)) setApplied(undefined);
    if (operation === "proposal") setPanel("学习");
    setChangeBusy(true);
    setChangeError(undefined);
    const base = "/workspaces/" + workspace;
    try {
      if (operation === "commit" && pending) {
        const { id, revision, file, kind } = pending.view;
        const updated: DiskFile = await api(base + "/commit", { id, revision });
        installFile(workspace, updated, true);
        if (kind === "assist") setApplied({ id, lesson: lessonKey, file, revision: updated.revision });
        if (lessonRef.current !== lessonKey) return;
        setChange(undefined);
        setTab("编辑");
      } else {
        const view: Change = operation === "proposal"
          ? await api(base + "/changes/" + proposal)
          : operation === "recovery" ? await api(base + "/recovery")
          : await api(base + "/" + operation + "/preview", {
            revision: diskFile.revision,
            ...(operation === "save" ? { text: draft?.text ?? diskFile.text } : {}),
          });
        if (lessonRef.current !== lessonKey) return;
        if (dirty && operation === "proposal" && !view.reviewStatus) {
          setChangeError({ text: "请先保存或处理编辑草稿。" });
          return;
        }
        if (view.reviewStatus && view.reviewStatus !== "applied") setApplied(undefined);
        previews.current.clear();
        setChange({ lesson: lessonKey, view, version: draft?.version ?? 1 });
        setTab("Diff");
        setPanel("学习");
      }
    } catch (error) {
      if (lessonRef.current !== lessonKey) return;
      const interrupted = error instanceof TypeError;
      const detail = interrupted ? "连接暂时中断。" : error instanceof Error ? error.message : String(error);
      if (operation === "proposal") {
        setChange(undefined);
        setChangeError({ text: "修改提案暂时无法读取。" + detail, retryProposal: interrupted ? proposal : undefined });
      } else if (operation === "commit") {
        setChange(undefined);
        setTab("编辑");
        setChangeError({ text: "未能确认写入结果。请重新读取文件，核对磁盘内容。" + detail, reload: true });
      } else {
        setChangeError({ text: "无法预览变更。" + detail, reload: true });
      }
    } finally {
      setChangeBusy(false);
    }
  }

  function reloadFile() {
    setChange(undefined);
    setDiskRetry((value) => value + 1);
  }

  function openPracticeDirectory() {
    if (directoryPanel.current) directoryPanel.current.open = true;
    showBindingForm(true);
    setPanel("章节");
    requestAnimationFrame(() => directoryTrigger.current?.focus());
  }

  async function changeBinding(operation: NonNullable<typeof bindingOperation>) {
    if (bindingBusy) return;
    setBindingOperation(operation);
    setBindingError("");
    try {
      if (operation === "choose") {
        const selection: FolderSelection = await api("/workspaces/folder-picker", {});
        if (selection.path !== null) {
          setBindingRoot(selection.path);
          setBindingPreview(undefined);
        }
      } else if (operation === "preview") {
        setBindingPreview(await api("/workspaces/preview", { root: bindingRoot, action: bindingAction }));
      } else if (operation === "confirm" && bindingPreview) {
        const added: Binding = await api("/workspaces/confirm", { token: bindingPreview.token });
        setBindings((items) => [...items, added]);
        chooseWorkspace(added.id);
        setTab("编辑");
        setGraphVisible(false);
        setPanel("学习");
        setBindingPreview(undefined);
        setBindingRoot("");
        showBindingForm(false);
      } else if (operation === "unbind" && binding) {
        await api("/workspaces/" + binding.id + "/unbind", {});
        setBindings((items) => items.filter((item) => item.id !== binding.id));
        buffers.current.delete(bufferKey);
        chooseWorkspace("practice-a");
      }
    } catch (error) {
      setBindingError(error instanceof Error ? error.message : String(error));
      if (operation !== "choose") setBindingPreview(undefined);
    } finally {
      setBindingOperation(undefined);
    }
  }

  useEffect(() => {
    let current = true;
    setGraphError("");
    void api("/knowledge/graph" + (graphPack === "agent-development" ? "" : "?pack=" + graphPack))
      .then((value: Knowledge) => { if (current) setKnowledge(value); })
      .catch((error: Error) => { if (current) setGraphError(error.message); });
    return () => { current = false; };
  }, [graphPack, graphRetry]);

  function showGraph(id?: string, pack?: string, fromTag = false) {
    if (!fromTag) {
      const focused = document.activeElement;
      graphTrigger.current = focused instanceof HTMLElement ? focused : null;
    }
    if (id) setGraphTarget({ id, fromTag });
    if (pack && pack !== graphPack) {
      setGraphPack(pack);
      setKnowledge(undefined);
      setGraphContext(undefined);
      if (!id) setGraphTarget(undefined);
    }
    setContentVisible(false);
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
    void api("/projects/" + project + "?workspace=" + workspace + (linkVersion ? "&version=" + linkVersion : ""))
      .then((loaded: Course) => {
        if (!current) return;
        setViews((previous) => {
          const last = previous[viewKey];
          const progress = { ...loaded.progress };
          if (last?.version === loaded.version) {
            for (const { id } of loaded.lessons) {
              if (last.progress[id] === "completed") progress[id] = "completed";
              if (last.progress[id] === "learning" && progress[id] === "new") {
                progress[id] = "learning";
              }
            }
          }
          return { ...previous, [viewKey]: { ...loaded, progress } };
        });
        setStep((active) => loaded.lessons.some((lesson) => lesson.id === active) ? active : loaded.lessons[0].id);
      })
      .catch((error: Error) => {
        if (current) setLoadError(error.message);
      });
    return () => { current = false; };
  }, [project, workspace, viewKey, linkVersion, retry]);

  function handleRemovedProject(removedId: string) {
    positions.current.delete(removedId);
    setViews((previous) => {
      const next = { ...previous };
      for (const key of Object.keys(next)) {
        if (key.startsWith(removedId + "/")) delete next[key];
      }
      return next;
    });
    if (project === removedId) {
      setProject(builtin);
      setWorkspace("practice-a");
      setStep("messages");
      setTab("指导");
      setLinkVersion(undefined);
      setSelected({ key: "", selection: "", version: 1 });
      setChange(undefined);
      setChangeError(undefined);
      setDiskError("");
    }
  }

  function handleRemovedGraph(removedId: string) {
    if (graphPack === removedId) {
      setGraphPack("agent-development");
      setKnowledge(undefined);
      setGraphTarget(undefined);
      setGraphContext(undefined);
    }
  }

  function openProject(id: string, target?: string, version?: string) {
    if (id !== project) {
      positions.current.set(project, { step, workspace, tab });
      const saved = positions.current.get(id);
      chooseWorkspace(saved?.workspace ?? "practice-a");
      setProject(id);
      setStep(target ?? saved?.step ?? "messages");
      setTab(target ? "指导" : saved?.tab ?? "指导");
    } else if (target) {
      setChange(undefined);
      setChangeError(undefined);
      setStep(target);
      setTab("指导");
    }
    setLinkVersion(version);
    setSelected({ key: "", selection: "", version: 1 });
    setGraphVisible(false);
    setContentVisible(false);
    setPanel("学习");
  }

  function go(id: string) {
    const target = course?.lessons.find((lesson) => lesson.id === id);
    if (!target) return;
    setSelected({ key: "", selection: "", version: 1 });
    setChange(undefined);
    setChangeError(undefined);
    setStep(target.id);
    setTab("指导");
    setGraphVisible(false);
    setPanel("学习");
  }

  function updateProgress(owner: string, target: string, id: string, version: string | null | undefined, next: Progress) {
    const key = owner + "/" + target;
    setViews((previous) => {
      const view = previous[key];
      const lesson = view?.lessons.find((item) => item.id === id);
      if (!view || !lesson || version !== view.version || view.progress[lesson.id] === "completed") {
        return previous;
      }
      return {
        ...previous,
        [key]: { ...view, progress: { ...view.progress, [lesson.id]: next } },
      };
    });
  }

  async function complete() {
    if (!course || completion?.busy) return;
    setCompletion({ key: lessonKey, busy: true, error: "" });
    try {
      await api("/progress", { workspace, step, packVersion: course.version,
        ...(project === builtin ? {} : { project }) });
      updateProgress(project, workspace, step, course.version, "completed");
      setCompletion((last) => last?.key === lessonKey ? undefined : last);
    } catch (error) {
      setCompletion((last) => last?.key === lessonKey
        ? { key: lessonKey, busy: false, error: error instanceof Error ? error.message : String(error) }
        : last);
    }
  }

  function startResize(side: "left" | "right", event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeOrigin.current = { side, startX: event.clientX, startWidth: side === "left" ? rail : right };
    setResizing(side);
    try { event.currentTarget.setPointerCapture(event.pointerId); }
    catch { /* synthetic pointer events without active pointer id */ }
  }

  function moveResize(event: React.PointerEvent<HTMLDivElement>) {
    const origin = resizeOrigin.current;
    if (!origin) return;
    const delta = event.clientX - origin.startX;
    if (origin.side === "left") {
      setRail(clampWidth(origin.startWidth + delta, RAIL_MIN, RAIL_MAX));
    } else {
      setRight(clampWidth(origin.startWidth - delta, RIGHT_MIN, RIGHT_MAX));
    }
  }

  function endResize(event: React.PointerEvent<HTMLDivElement>) {
    if (!resizeOrigin.current) return;
    resizeOrigin.current = null;
    setResizing(null);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch { /* ignore */ }
  }

  function keyResize(side: "left" | "right", event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const stepPx = event.key === "ArrowRight" ? 12 : -12;
    if (side === "left") {
      setRail((value) => clampWidth(value + stepPx, RAIL_MIN, RAIL_MAX));
    } else {
      setRight((value) => clampWidth(value - stepPx, RIGHT_MIN, RIGHT_MAX));
    }
  }

  return (<>
    <div className="shell" hidden={Boolean(author)} data-view={contentVisible ? "content" : undefined}
      data-resizing={resizing ? "true" : undefined}
      style={{ "--left": rail + "px", "--right": right + "px" } as React.CSSProperties}>
      <div className="mobilebar" role="group" aria-label="学习工作台面板">
        <div className="mobilebar-tabs">
          {["章节", "学习", "导师"].map((p) => (
            <button key={p} aria-pressed={panel === p} onClick={() => setPanel(p)}>
              {p}
              {p === "导师" && tutorUnread && <span className="mobilebar-unread" aria-hidden="true" />}
            </button>
          ))}
        </div>
        {course && <span className="mobilebar-course" title={course.title}>{course.title}</span>}
      </div>
      <nav className={"rail pane " + (panel === "章节" ? "mobile-active" : "")}>
        <div className="brand"><span className="brand-mark" aria-hidden="true" />DevLearn</div>
        {course && <section className="chapter-list" aria-label="课程章节">
          <h2>{course.title}</h2>
          {availableCourses.length > 1 && <label>
            当前项目<select value={project} aria-describedby={hasDraft ? "course-draft" : undefined}
              onChange={(e) => openProject(e.target.value)}>
              {availableCourses.map((item) =>
                <option key={item.id} value={item.id}>{item.title} · {item.builtIn ? "代码练习" : "阅读课"}</option>)}
            </select>
            {hasDraft && <small id="course-draft">切换时，本页保留草稿。刷新会清除。</small>}
          </label>}
          <div ref={chapterTrack} className="chapter-track">{course.lessons.map((lesson, index) => {
            const state = course.progress[lesson.id] ?? "new";
            const number = String(index + 1).padStart(2, "0");
            return <button className="chapter-link" key={lesson.id}
              aria-label={number + "　" + lesson.title} aria-description={progressLabels[state]}
              aria-pressed={activeChapter === lesson.id} data-chapter-active={activeChapter === lesson.id} onClick={() => go(lesson.id)}>
              <span className="chapter-number">{number}</span>
              <span>{lesson.title}</span>
              <small aria-hidden="true" data-progress={state}>
                {state === "completed" ? "✓" : state === "learning" ? "◔" : "○"} {progressLabels[state]}
              </small>
            </button>;
          })}</div>
        </section>}
        <details ref={directoryPanel} className="rail-disclosure">
        <summary>练习目录</summary>
        <label>
          当前练习目录
          <select value={workspace} onChange={(e) => chooseWorkspace(e.target.value)}>
            <option value="practice-a">练习 A</option>
            <option value="practice-b">练习 B</option>
            {project === builtin && bindings.map((item) => <option key={item.id} value={item.id}>{item.root}</option>)}
          </select>
        </label>
        {project === builtin && <button ref={directoryTrigger} aria-expanded={bindingForm}
          onClick={() => showBindingForm(!bindingForm)}>绑定本机目录</button>}
        {project === builtin && bindingForm && <form className="binding-form" onSubmit={(event) => {
          event.preventDefault();
          void changeBinding("preview");
        }}>
          <label>本机绝对路径<input required disabled={pickingFolder} value={bindingRoot} onChange={(event) => {
            setBindingRoot(event.target.value);
            setBindingPreview(undefined);
          }} /></label>
          <button type="button" disabled={bindingBusy} onClick={() => void changeBinding("choose")}>选择文件夹</button>
          {pickingFolder && <small role="status">请在 Windows 窗口选择文件夹，或取消后手动输入。</small>}
          <label>绑定方式<select value={bindingAction} onChange={(event) => {
            setBindingAction(event.target.value);
            setBindingPreview(undefined);
          }}>
            <option value="read">只读接入已有练习</option>
            <option value="initialize">在空目录初始化练习</option>
          </select></label>
          <button disabled={bindingBusy}>预览绑定</button>
          {bindingPreview && <div className="binding-info">
            <p>{bindingPreview.root}</p>
            <p>{bindingPreview.file} · {bindingPreview.writable ? "初始化可写副本" : "只读接入"}</p>
            <button type="button" disabled={bindingBusy} onClick={() => void changeBinding("confirm")}>确认绑定</button>
          </div>}
        </form>}
        {bindingError && <p role="alert">{bindingError}</p>}
        {binding && <div className="binding-info">
          <p title={binding.root}>{binding.file} · {binding.writable ? "已初始化" : "只读"}</p>
          <button disabled={bindingBusy} onClick={() => void changeBinding("unbind")}>解除绑定</button>
        </div>}
        </details>
        <button className="rail-link" aria-pressed={graphVisible} onClick={() => showGraph()}>知识关系图谱</button>
        <button className="rail-link" ref={contentTrigger} aria-pressed={contentVisible}
          onClick={() => { setContentVisible(true); setPanel("学习"); }}>课程与内容</button>
        <div className="rail-layout-footer">
          <button type="button" className="rail-reset-layout"
            disabled={rail === RAIL_DEFAULT && right === RIGHT_DEFAULT}
            onClick={() => {
              setRail(RAIL_DEFAULT);
              setRight(RIGHT_DEFAULT);
              setLayoutResetNotice("已恢复默认栏宽。");
            }}>
            重置布局
          </button>
          {layoutResetNotice && <small className="rail-reset-status" role="status">{layoutResetNotice}</small>}
        </div>
      </nav>
      <div className="pane-splitter pane-splitter-left" role="separator" tabIndex={0}
        aria-orientation="vertical" aria-label="调整导航栏宽度"
        aria-valuemin={RAIL_MIN} aria-valuemax={RAIL_MAX} aria-valuenow={rail}
        data-dragging={resizing === "left" || undefined}
        onPointerDown={(event) => startResize("left", event)}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={() => setRail(RAIL_DEFAULT)}
        onKeyDown={(event) => keyResize("left", event)} />
      <main className={"lesson pane " + (panel === "学习" ? "mobile-active" : "")}>
        {(course || contentVisible) && <div className="lesson-crumb-bar">
          {course && <small className="lesson-crumb">{domain}　/　{course.title}</small>}
          {contentVisible && <button className="lesson-back-btn" ref={contentBack} onClick={() => {
            setContentVisible(false);
            requestAnimationFrame(() => contentTrigger.current?.focus());
          }}>返回学习位置</button>}
        </div>}
        <div hidden={!contentVisible}>
          {contentError && <p role="alert">{contentError} <button onClick={() =>
            void refreshPacks().catch((error: Error) => setContentError(error.message))}>重新读取内容</button></p>}
          <LocalContent packs={packs} update={refreshPacks} openProject={openProject}
            openGraph={(id) => showGraph(undefined, id)} openDraft={setAuthor} draftReload={draftReload}
            onRemovedProject={handleRemovedProject} onRemovedGraph={handleRemovedGraph} />
        </div>
        <div hidden={contentVisible}>
        {loadError && <div role="alert"><p>{loadError}</p><button onClick={() => setRetry((n) => n + 1)}>重新加载课程</button></div>}
        {!course && !loadError && <p role="status">正在加载课程…</p>}
        <div hidden={!graphVisible}>
          <header className="graph-heading">
            <div><small>{knowledge?.title ?? "知识包"}{knowledge && " · " + knowledge.version}</small>
              <h1 tabIndex={-1} ref={graphHeading}>知识关系图谱</h1>
            </div>
            <button onClick={returnToCourse}>返回课程</button>
          </header>
          {graphError && <div role="alert">
            <p>{graphError}</p><button onClick={() => setGraphRetry((value) => value + 1)}>重新加载图谱</button>
          </div>}
          {!knowledge && !graphError && <p role="status">正在加载知识图谱…</p>}
          {graphOpened && knowledge && <Graph key={knowledge.packId} data={knowledge}
            open={(id, owner, version) => openProject(owner, id, version)} target={graphTarget}
            openTaggedGraph={(pack, id) => showGraph(id, pack, true)}
            onContextChange={setGraphContext}
            explaining={tutorBusy || !course} explain={(relation) => {
              setPanel("导师");
              tutor.current?.explain(relation);
            }} />}
        </div>
        <div className="workbench-chapter" hidden={graphVisible} data-tab={tab}>
        {course && chapter && <>
          <header className="chapter-heading">
            <small>第 {(chapterNumber ?? 0) + 1} 章</small>
            <h1>{chapter.title}</h1>
            <p className="chapter-objective"><strong>本章目标</strong>{chapter.objective}</p>
          </header>
          <div className="actions knowledge-links" aria-label="本章知识">
            {chapter.knowledgeIds.map((id) =>
              <button key={id} onClick={() => showGraph(id, course.knowledgePack)}>
                知识：{knowledge?.packId === course.knowledgePack
                  ? knowledge.nodes.find((item) => item.id === id)?.title ?? id : id}
              </button>)}
          </div>
          <div className="lesson-tabs" role="group" aria-label="章节视图">
            {lessonTabs.map((t) => (
              <button key={t} aria-pressed={t === tab} onClick={() => { setChange(undefined); setTab(t); }}>
                {t === "编辑" && !course.builtIn ? "原稿" : tabLabels[t]}
              </button>
            ))}
          </div>
          {appliedHere && <div className="file-change-notice" ref={appliedStatus} tabIndex={-1} role="status">
            <strong>已将修改应用到 {appliedHere.file}。</strong>
            {tab !== "测试" && (!pending || review) && <button className="primary" onClick={() => { setChange(undefined); setTab("测试"); }}>打开本步测试</button>}
          </div>}
          {changeError && <div className="operation-alert" role="alert">
            <p>{changeError.text}</p>
            {changeError.retryProposal && <button onClick={() => void diskChange("proposal", changeError.retryProposal)}>重试读取提案</button>}
            {changeError.reload && !diskError && <button onClick={reloadFile}>重新读取文件</button>}
          </div>}
          {binding?.writable && <ExercisePanel key={lessonKey} workspace={workspace} step={step}
            packVersion={course.version} file={course.file} revision={diskError ? undefined : diskFile?.revision}
            dirty={dirty} busyTutor={tutorBusy} hidden={tab !== "测试"} />}
          {tab === "测试" ? null : tab === "指导" ? (
            <article className="lesson-guide">
              <div className="actions lesson-entry">
                <button className="primary" onClick={() => setTab("编辑")}>打开 {course.file}</button>
                {course.builtIn && !binding && <button onClick={openPracticeDirectory}>配置练习目录</button>}
              </div>
              <LessonReading key={lessonKey} chapterKey={lessonKey} exercise={chapter.exercise}>{chapter.markdown}</LessonReading>
              <div className="actions">
                <button disabled={progress === "completed" || completion?.busy} onClick={() => void complete()}>
                  {status?.busy ? "正在保存…" : progress === "completed" ? "已完成" : "标记完成"}
                </button>
              </div>
              {status?.error && <p role="alert">{status.error}</p>}
              <footer className="lesson-footer-meta">
                <span>来源：{trimPeriod(course.source)}</span>
                <span aria-hidden="true">·</span>
                <span>版本 {course.version}</span>
                {trimPeriod(course.rights) && <>
                  <span aria-hidden="true">·</span>
                  <span>{trimPeriod(course.rights)}</span>
                </>}
              </footer>
          </article>
          ) : binding && (diskError || !diskFile) ? (
            diskError ? <div role="alert"><p>{diskError}</p>
              <button onClick={reloadFile}>重新读取文件</button></div>
              : <p role="status">正在读取练习文件…</p>
          ) : (() => {
            const codeSurface = course.builtIn || course.file.endsWith(".py") || tab === "Diff";
            const rev8 = diskFile?.revision.slice(0, 8) ?? "";
            const rev12 = diskFile?.revision.slice(0, 12) ?? "";
            const statusBadge = binding
              ? (!binding.writable ? `只读 · ${rev8}` : dirty ? `未保存 · ${rev8}` : `已保存 · ${rev8}`)
              : course.builtIn ? (hasDraft ? "页面暂存 · 已修改" : "页面暂存") : "只读原稿";
            const statusDetail = binding
              ? (binding.writable ? "磁盘版本 " : "只读 · 磁盘版本 ") + rev12 + (dirty ? " · 有未保存草稿" : " · 已保存")
              : course.builtIn ? "代码编辑仅保留在当前页面，刷新会清除。学习进度会保存。" : "导入原稿 · 只读";
            const editorNode = <Suspense fallback={<p role="status">正在加载编辑器…</p>}>
              <Editor scope={pending ? "preview/" + pending.view.id : bufferKey} file={course.file}
                starter={pending?.view.after ?? diskFile?.text ?? course.starter}
                fileRevision={diskFile?.revision}
                compareTo={pending?.view.before} readOnly={!course.builtIn || Boolean(pending || (binding && !binding.writable))}
                diff={tab === "Diff"} revealChanges={Boolean(pending)} buffers={pending ? previews.current : buffers.current}
                onSelection={(selection, version) => {
                  if (!pending) setSelected({ key: lessonKey, selection, version });
                }} />
            </Suspense>;
            const bindingActions = binding && diskFile ? (
              <div className={codeSurface ? "code-surface-actions" : "actions"}>
                {pending ? <>
                  {!review && pending.view.kind !== "recovery" && <button className="primary" disabled={changeBusy} onClick={() => void diskChange("commit")}>
                    {pending.view.kind === "undo" ? "确认撤销" : pending.view.kind === "save" ? "确认保存" : "应用修改"}
                  </button>}
                  <button disabled={changeBusy} onClick={() => { setChange(undefined); setTab("编辑"); }}>
                    {review ? "关闭差异" : "取消预览"}
                  </button>
                </> : <>
                  {binding.writable && <>
                    <button className={dirty ? "primary" : undefined} disabled={!dirty || changeBusy || changeError?.reload} onClick={() => void diskChange("save")}>
                      {stale ? "与最新文件比较草稿" : "预览保存"}
                    </button>
                    <button disabled={!diskFile.canUndo || dirty || changeBusy || changeError?.reload} onClick={() => void diskChange("undo")}>预览撤销</button>
                    {diskFile.recoveryRequired && <button disabled={changeBusy}
                      onClick={() => void diskChange("recovery")}>比较恢复记录</button>}
                  </>}
                  {!changeError?.reload && <button disabled={changeBusy} onClick={reloadFile}>重新读取文件</button>}
                </>}
              </div>
            ) : null;
            return <>
              {binding && diskFile && <>
                {stale && <p role="status">磁盘已更新。草稿仍保留，可与最新版本比较后确认。</p>}
                {diskFile.recoveryRequired && <p role="status">检测到未确认的磁盘变更。请先比较内容。</p>}
                {pending && <p tabIndex={-1} ref={diffHeading}>
                  目标 {pending.view.file} · 基准 {pending.view.revision.slice(0, 12)}
                  {review && " · " + reviewLabels[review]}
                </p>}
                {pending?.view.kind === "recovery" && <p>比较操作前的快照和当前磁盘内容。</p>}
              </>}
              {codeSurface ? <div className="code-surface">
                <div className="code-surface-bar">
                  <div className="code-surface-info">
                    <span className="code-surface-file">{course.file}</span>
                    <span className="code-surface-status" data-dirty={dirty || (!binding && hasDraft) || undefined}
                      title={statusDetail} aria-label={statusDetail}>{statusBadge}</span>
                  </div>
                  {bindingActions}
                </div>
                {editorNode}
              </div> : <>
                <p className="muted" title={statusDetail}>{statusBadge}</p>
                {bindingActions}
                {editorNode}
              </>}
            </>;
          })()}
        </>}
        </div>
        </div>
      </main>
      <div className="pane-splitter pane-splitter-right" role="separator" tabIndex={0}
        aria-orientation="vertical" aria-label="调整导师栏宽度"
        aria-valuemin={RIGHT_MIN} aria-valuemax={RIGHT_MAX} aria-valuenow={right}
        data-dragging={resizing === "right" || undefined}
        onPointerDown={(event) => startResize("right", event)}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={() => setRight(RIGHT_DEFAULT)}
        onKeyDown={(event) => keyResize("right", event)} />
      <div className={"mentor pane " + (panel === "导师" ? "mobile-active" : "")}>
        <Tutor ref={tutor} showingGraph={graphVisible} graphContext={graphVisible ? graphContext : undefined}
          onBusy={setTutorBusy}
          workspace={workspace} project={project} offlineOnly={project !== builtin}
          step={step} title={chapter?.title}
          packVersion={chapter ? course?.version : undefined} courseQuestion={course?.question}
          disk={binding ? { writable: binding.writable, dirty, revision: diskError ? undefined : diskFile?.revision } : undefined}
          onProposal={(id) => void diskChange("proposal", id)}
          selection={selected.key === lessonKey ? selected.selection : ""}
          version={selected.key === lessonKey ? selected.version : (buffers.current.get(scope)?.version ?? 1)}
          onCompleted={(context) => updateProgress(context.project, context.workspace, context.step, context.packVersion, "learning")}
          onReplyArrived={() => { if (panelRef.current !== "导师") setTutorUnread(true); }} />
      </div>
    </div>
    {author && <Author key={author.id} initial={author} packs={packs} learn={async (id) => {
      await refreshPacks();
      setAuthor(undefined);
      setDraftReload((value) => value + 1);
      openProject(id);
    }} close={() => {
      setAuthor(undefined);
      setDraftReload((value) => value + 1);
      void refreshPacks().catch((error: Error) => setContentError(error.message));
      requestAnimationFrame(() => document.getElementById("new-reading-course")?.focus());
    }} />}
  </>);
}
