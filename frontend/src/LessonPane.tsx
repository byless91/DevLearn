import { lazy, Suspense, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { ExercisePanel } from "./ExercisePanel";
import { LessonReading } from "./LessonReading";
import { ProjectResourcesPanel, type CourseResource, type ProjectDigest } from "./ResourceLinks";
import type { Knowledge } from "./Graph";
import type { components } from "./schema";

const Editor = lazy(() => import("./Editor").then((m) => ({ default: m.Editor })));

export type Course = components["schemas"]["CourseView"];
export type { CourseResource, ProjectDigest };
export type Step = Course["lessons"][number]["id"];
export type Progress = NonNullable<Course["progress"][Step]>;
export type Binding = components["schemas"]["Binding"];
export type DiskFile = components["schemas"]["FileView"];
export type Change = components["schemas"]["ChangeView"];
export type BufferDraft = { text: string; version: number; baseRevision?: string; baseText?: string };
export type ChangeError = { text: string; retryProposal?: string; reload?: boolean };

export const tabLabels = { 指导: "指导", 编辑: "编辑", Diff: "修改对比", 测试: "测试" } as const;
export type LessonTab = keyof typeof tabLabels;

const reviewLabels: Record<NonNullable<Change["reviewStatus"]>, string> = {
  applied: "已应用 · 只读查看这次修改",
  undone: "已撤销 · 只读查看撤销前的差异",
  outdated: "当前文件版本已变化 · 只读查看这次修改",
};

const knowledgeTypeColors: Record<Knowledge["nodes"][number]["type"], string> = {
  domain: "#0f766e",
  concept: "#6d28d9",
  framework: "#2563eb",
  library: "#2563eb",
  architecture: "#0284c7",
  pattern: "#0284c7",
  tool: "#475569",
  project: "#c2410c",
};

const trimPeriod = (value: string) => value.trim().replace(/[。.]+$/u, "");

export interface LessonPaneProps {
  course: Course;
  chapter: Course["lessons"][number];
  chapterNumber: number;
  lessonKey: string;
  workspace: string;
  step: Step;
  tab: LessonTab;
  lessonTabs: LessonTab[];
  progress: Progress;
  completionBusy: boolean;
  completionError?: string;
  knowledge?: Knowledge;
  bindings: Binding[];
  binding?: Binding;
  diskFile?: DiskFile;
  diskError: string;
  dirty: boolean;
  hasDraft: boolean;
  stale: boolean;
  tutorBusy: boolean;
  bufferKey: string;
  buffers: Map<string, BufferDraft>;
  previews: Map<string, BufferDraft>;
  pending?: { lesson: string; view: Change; version: number };
  appliedHere?: { id: string; lesson: string; file: string; revision: string };
  appliedStatusRef: RefObject<HTMLDivElement | null>;
  diffHeadingRef: RefObject<HTMLParagraphElement | null>;
  changeBusy: boolean;
  changeError?: ChangeError;
  projectDigest: ProjectDigest | null;
  onProjectDigestChange: (digest: ProjectDigest | null) => void;
  onSelectTab: (tab: LessonTab) => void;
  onShowGraph: (id?: string, pack?: string) => void;
  onChooseWorkspace: (id: string) => void;
  onOpenBindingDialog: () => void;
  onComplete: () => void;
  onGoChapter: (id: Step) => void;
  onDiskChange: (operation: "save" | "undo" | "proposal" | "commit" | "recovery", proposal?: string) => void;
  onReloadFile: () => void;
  onCancelPending: () => void;
  onSelection: (selection: string, version: number) => void;
}

export function LessonPane({
  course,
  chapter,
  chapterNumber,
  lessonKey,
  workspace,
  step,
  tab,
  lessonTabs,
  progress,
  completionBusy,
  completionError,
  knowledge,
  bindings,
  binding,
  diskFile,
  diskError,
  dirty,
  hasDraft,
  stale,
  tutorBusy,
  bufferKey,
  buffers,
  previews,
  pending,
  appliedHere,
  appliedStatusRef,
  diffHeadingRef,
  changeBusy,
  changeError,
  projectDigest,
  onProjectDigestChange,
  onSelectTab,
  onShowGraph,
  onChooseWorkspace,
  onOpenBindingDialog,
  onComplete,
  onGoChapter,
  onDiskChange,
  onReloadFile,
  onCancelPending,
  onSelection,
}: LessonPaneProps) {
  const [isWide, setIsWide] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1280px)").matches : true,
  );
  const [taskExpanded, setTaskExpanded] = useState(false);
  const [codeFullscreen, setCodeFullscreen] = useState(false);
  const [editorHeight, setEditorHeight] = useState<number | null>(null);
  const [resizingCode, setResizingCode] = useState(false);
  const fullscreenButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1280px)");
    const sync = () => setIsWide(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    setTaskExpanded(false);
  }, [lessonKey, tab]);

  useEffect(() => {
    if (tab === "测试") setCodeFullscreen(false);
  }, [tab, course.id]);

  useEffect(() => {
    if (!codeFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setCodeFullscreen(false);
        requestAnimationFrame(() => fullscreenButtonRef.current?.focus({ preventScroll: true }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [codeFullscreen]);

  function startCodeResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (codeFullscreen) return;
    const surface = event.currentTarget.closest(".code-surface");
    const editorHost = surface?.querySelector(".code-editor");
    if (!editorHost) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = editorHost.getBoundingClientRect().height;
    setResizingCode(true);
    const onMove = (move: PointerEvent) => {
      const next = Math.max(260, Math.min(920, Math.round(startHeight + (move.clientY - startY))));
      setEditorHeight(next);
    };
    const onStop = () => {
      setResizingCode(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onStop);
      window.removeEventListener("pointercancel", onStop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onStop);
    window.addEventListener("pointercancel", onStop);
  }

  const sameScreen = Boolean(course.builtIn && isWide);
  const review = pending?.view.reviewStatus;
  const nextLesson = course.lessons[chapterNumber + 1];
  const codeSurface = course.builtIn || course.file.endsWith(".py") || tab === "Diff";
  const rev8 = diskFile?.revision.slice(0, 8) ?? "";
  const rev12 = diskFile?.revision.slice(0, 12) ?? "";
  const statusBadge = binding
    ? (!binding.writable ? `只读 · ${rev8}` : dirty ? `未保存 · ${rev8}` : `已保存 · ${rev8}`)
    : course.builtIn ? (hasDraft ? "页面暂存 · 已修改" : "页面暂存") : "只读原稿";
  const statusDetail = binding
    ? (binding.writable ? "磁盘版本 " : "只读 · 磁盘版本 ") + rev12 + (dirty ? " · 有未保存草稿" : " · 已保存")
    : course.builtIn ? "代码编辑仅保留在当前页面，刷新会清除。学习进度会保存。" : "导入原稿 · 只读";

  const completionActions = (
    <>
      <div className="actions lesson-complete-actions">
        <button disabled={progress === "completed" || completionBusy} onClick={onComplete}>
          {completionBusy ? "正在保存…" : progress === "completed" ? "已完成" : "标记完成"}
        </button>
        {progress === "completed" && (nextLesson ? (
          <button className="primary" onClick={() => onGoChapter(nextLesson.id)}>
            进入第 {chapterNumber + 2} 章
          </button>
        ) : (
          <button onClick={() => onShowGraph(undefined, course.knowledgePack)}>查看知识关系图谱</button>
        ))}
      </div>
      {completionError && <p role="alert">{completionError}</p>}
    </>
  );

  const footerMeta = (
    <footer className="lesson-footer-meta">
      <span>来源：{trimPeriod(course.source)}</span>
      <span aria-hidden="true">·</span>
      <span>版本 {course.version}</span>
      {trimPeriod(course.rights) && (
        <>
          <span aria-hidden="true">·</span>
          <span>{trimPeriod(course.rights)}</span>
        </>
      )}
    </footer>
  );

  const viewTabs = (compact: boolean) => (
    <div className={compact ? "code-surface-tabs" : "lesson-tabs"} role="group" aria-label="章节视图">
      {lessonTabs.map((t) => (
        <button key={t} type="button" aria-pressed={t === tab} onClick={() => onSelectTab(t)}>
          {t === "编辑" && !course.builtIn ? "原稿" : tabLabels[t]}
        </button>
      ))}
    </div>
  );

  const workspaceControls = course.builtIn ? (
    <div className="code-surface-workspace">
      {bindings.length > 0 && (
        <select
          className="code-workspace-select"
          aria-label="当前练习目录"
          value={workspace}
          onChange={(event) => onChooseWorkspace(event.target.value)}
        >
          <option value="practice-a">页面暂存</option>
          {workspace === "practice-b" && <option value="practice-b">练习 B</option>}
          {bindings.map((item) => (
            <option key={item.id} value={item.id}>{item.root}</option>
          ))}
        </select>
      )}
      <button type="button" onClick={onOpenBindingDialog}>绑定本机目录</button>
    </div>
  ) : null;

  const renderCodeRegion = (includeCompactTabs: boolean) => {
    if (binding && (diskError || !diskFile)) {
      return (
        <>
          {(includeCompactTabs || workspaceControls) && (
            <div className="lesson-compact-bar">
              {workspaceControls}
              {includeCompactTabs && viewTabs(true)}
            </div>
          )}
          {diskError ? (
            <div role="alert">
              <p>{diskError}</p>
              <button onClick={onReloadFile}>重新读取文件</button>
            </div>
          ) : (
            <p role="status">正在读取练习文件…</p>
          )}
        </>
      );
    }

    const editorNode = (
      <Suspense fallback={<p role="status">正在加载编辑器…</p>}>
        <Editor
          scope={pending ? "preview/" + pending.view.id : bufferKey}
          file={course.file}
          starter={pending?.view.after ?? diskFile?.text ?? course.starter}
          fileRevision={diskFile?.revision}
          compareTo={pending?.view.before}
          readOnly={!course.builtIn || Boolean(pending || (binding && !binding.writable))}
          diff={tab === "Diff"}
          revealChanges={Boolean(pending)}
          buffers={pending ? previews : buffers}
          onSelection={(selection, version) => {
            if (!pending) onSelection(selection, version);
          }}
        />
      </Suspense>
    );

    const bindingActions = binding && diskFile ? (
      <div className={codeSurface ? "code-surface-actions" : "actions"}>
        {pending ? (
          <>
            {!review && pending.view.kind !== "recovery" && (
              <button className="primary" disabled={changeBusy} onClick={() => onDiskChange("commit")}>
                {pending.view.kind === "undo" ? "确认撤销" : pending.view.kind === "save" ? "确认保存" : "应用修改"}
              </button>
            )}
            <button disabled={changeBusy} onClick={onCancelPending}>
              {review ? "关闭差异" : "取消预览"}
            </button>
          </>
        ) : (
          <>
            {binding.writable && (
              <>
                <button
                  className={dirty ? "primary" : undefined}
                  disabled={!dirty || changeBusy || changeError?.reload}
                  onClick={() => onDiskChange("save")}
                >
                  {stale ? "与最新文件比较草稿" : "预览保存"}
                </button>
                <button
                  disabled={!diskFile.canUndo || dirty || changeBusy || changeError?.reload}
                  onClick={() => onDiskChange("undo")}
                >
                  预览撤销
                </button>
                {diskFile.recoveryRequired && (
                  <button disabled={changeBusy} onClick={() => onDiskChange("recovery")}>
                    比较恢复记录
                  </button>
                )}
              </>
            )}
            {!changeError?.reload && <button disabled={changeBusy} onClick={onReloadFile}>重新读取文件</button>}
          </>
        )}
      </div>
    ) : null;

    return (
      <>
        {binding && diskFile && (
          <>
            {stale && <p role="status">磁盘已更新。草稿仍保留，可与最新版本比较后确认。</p>}
            {diskFile.recoveryRequired && <p role="status">检测到未确认的磁盘变更。请先比较内容。</p>}
            {pending && (
              <p tabIndex={-1} ref={diffHeadingRef}>
                目标 {pending.view.file} · 基准 {pending.view.revision.slice(0, 12)}
                {review && " · " + reviewLabels[review]}
              </p>
            )}
            {pending?.view.kind === "recovery" && <p>比较操作前的快照和当前磁盘内容。</p>}
          </>
        )}
        {codeSurface ? (
          <>
            {codeFullscreen && (
              <div
                className="code-fullscreen-backdrop"
                aria-hidden="true"
                onClick={() => {
                  setCodeFullscreen(false);
                  requestAnimationFrame(() => fullscreenButtonRef.current?.focus({ preventScroll: true }));
                }}
              />
            )}
            <div
              className={"code-surface" + (codeFullscreen ? " is-fullscreen" : "") + (resizingCode ? " is-resizing" : "")}
              style={!codeFullscreen && editorHeight !== null ? { ["--code-editor-height" as string]: `${editorHeight}px` } : undefined}
            >
              <div className="code-surface-bar">
                <div className="code-surface-info">
                  <span className="code-surface-file">{course.file}</span>
                  <span
                    className="code-surface-status"
                    data-dirty={dirty || (!binding && hasDraft) || undefined}
                    title={statusDetail}
                    aria-label={statusDetail}
                  >
                    {statusBadge}
                  </span>
                </div>
                <div className="code-surface-right">
                  {workspaceControls}
                  {includeCompactTabs && viewTabs(true)}
                  {bindingActions}
                  <button
                    ref={fullscreenButtonRef}
                    type="button"
                    className="code-fullscreen-btn"
                    aria-pressed={codeFullscreen}
                    onClick={() => setCodeFullscreen((value) => !value)}
                  >
                    {codeFullscreen ? "退出全屏" : "全屏编码"}
                  </button>
                </div>
              </div>
              {editorNode}
              {!codeFullscreen && (
                <div
                  className="code-resize-handle"
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="调整代码区高度"
                  aria-valuemin={260}
                  aria-valuemax={920}
                  aria-valuenow={editorHeight ?? undefined}
                  tabIndex={0}
                  title="上下拖拽调整代码区高度，双击恢复默认"
                  onPointerDown={startCodeResize}
                  onDoubleClick={() => setEditorHeight(null)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      const host = event.currentTarget.parentElement?.querySelector(".code-editor");
                      const current = editorHeight ?? (host ? Math.round(host.getBoundingClientRect().height) : 480);
                      const next = Math.max(260, Math.min(920, current + (event.key === "ArrowDown" ? 32 : -32)));
                      setEditorHeight(next);
                    } else if (event.key === "Home") {
                      event.preventDefault();
                      setEditorHeight(null);
                    }
                  }}
                />
              )}
            </div>
          </>
        ) : (
          <>
            <p className="muted" title={statusDetail}>{statusBadge}</p>
            {bindingActions}
            {editorNode}
          </>
        )}
      </>
    );
  };

  const taskCollapsed = sameScreen && tab !== "指导" && !taskExpanded;
  const mergedResources = (() => {
    const seen = new Set<string>();
    const list: CourseResource[] = [];
    for (const item of [...(chapter.resources ?? []), ...(course.resources ?? [])]) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      list.push(item);
    }
    return list;
  })();

  return (
    <>
      <header className="chapter-heading">
        <small>第 {chapterNumber + 1} 章</small>
        <h1>{chapter.title}</h1>
        <p className="chapter-objective"><strong>本章目标</strong>{chapter.objective}</p>
      </header>
      <div className="actions knowledge-links" aria-label="本章知识">
        {chapter.knowledgeIds.map((id) => {
          const item = knowledge?.packId === course.knowledgePack
            ? knowledge.nodes.find((entry) => entry.id === id)
            : undefined;
          const dotColor = item ? knowledgeTypeColors[item.type] : "#0f766e";
          return (
            <button
              key={id}
              type="button"
              className="knowledge-pill"
              onClick={() => onShowGraph(id, course.knowledgePack)}
            >
              <i className="knowledge-pill-dot" style={{ background: dotColor }} aria-hidden="true" />
              知识：{item?.title ?? id}
            </button>
          );
        })}
      </div>
      <ProjectResourcesPanel
        key={course.id}
        projectId={course.id}
        resources={mergedResources}
        digest={projectDigest}
        onDigestChange={onProjectDigestChange}
      />

      {!sameScreen && viewTabs(false)}

      {appliedHere && (
        <div className="file-change-notice" ref={appliedStatusRef} tabIndex={-1} role="status">
          <strong>已将修改应用到 {appliedHere.file}。</strong>
          {tab !== "测试" && (!pending || review) && (
            <button className="primary" onClick={() => onSelectTab("测试")}>打开本步测试</button>
          )}
        </div>
      )}
      {changeError && (
        <div className="operation-alert" role="alert">
          <p>{changeError.text}</p>
          {changeError.retryProposal && (
            <button onClick={() => onDiskChange("proposal", changeError.retryProposal)}>重试读取提案</button>
          )}
          {changeError.reload && !diskError && <button onClick={onReloadFile}>重新读取文件</button>}
        </div>
      )}

      {sameScreen ? (
        <div className="lesson-split">
          <section
            className={"lesson-task-card" + (taskCollapsed ? " is-collapsed" : "")}
            aria-label="本步任务"
            data-collapsed={taskCollapsed}
          >
            {taskCollapsed ? (
              <div className="lesson-task-summary">
                <span className="lesson-task-pill">本步任务</span>
                <p className="lesson-task-brief">{chapter.objective}</p>
                <div className="lesson-task-summary-actions">
                  <button
                    type="button"
                    className="lesson-task-toggle"
                    aria-expanded={false}
                    onClick={() => setTaskExpanded(true)}
                  >
                    展开完整讲解
                  </button>
                </div>
              </div>
            ) : (
              <article className="lesson-guide">
                <div className="lesson-task-bar">
                  <div className="actions lesson-entry">
                    {tab === "指导" && (
                      <button className="primary" onClick={() => onSelectTab("编辑")}>打开 {course.file}</button>
                    )}
                    {!binding && <button onClick={onOpenBindingDialog}>配置练习目录</button>}
                  </div>
                  {tab !== "指导" && (
                    <button
                      type="button"
                      className="lesson-task-toggle"
                      aria-expanded={true}
                      onClick={() => setTaskExpanded(false)}
                    >
                      收起讲解
                    </button>
                  )}
                </div>
                <LessonReading key={lessonKey} chapterKey={lessonKey} exercise={chapter.exercise}>
                  {chapter.markdown}
                </LessonReading>
                {completionActions}
                {footerMeta}
              </article>
            )}
          </section>

          {binding?.writable && tab === "测试" && (
            <div className="lesson-compact-bar">
              {workspaceControls}
              {viewTabs(true)}
            </div>
          )}
          {binding?.writable && (
            <ExercisePanel
              key={lessonKey}
              workspace={workspace}
              step={step}
              packVersion={course.version}
              file={course.file}
              revision={diskError ? undefined : diskFile?.revision}
              dirty={dirty}
              busyTutor={tutorBusy}
              hidden={tab !== "测试"}
            />
          )}
          {tab !== "测试" && renderCodeRegion(true)}
        </div>
      ) : (
        <>
          {binding?.writable && (
            <ExercisePanel
              key={lessonKey}
              workspace={workspace}
              step={step}
              packVersion={course.version}
              file={course.file}
              revision={diskError ? undefined : diskFile?.revision}
              dirty={dirty}
              busyTutor={tutorBusy}
              hidden={tab !== "测试"}
            />
          )}
          {tab === "测试" ? null : tab === "指导" ? (
            <article className="lesson-guide">
              <div className="actions lesson-entry">
                <button className="primary" onClick={() => onSelectTab("编辑")}>打开 {course.file}</button>
                {course.builtIn && !binding && <button onClick={onOpenBindingDialog}>配置练习目录</button>}
              </div>
              <LessonReading key={lessonKey} chapterKey={lessonKey} exercise={chapter.exercise}>
                {chapter.markdown}
              </LessonReading>
              {completionActions}
              {footerMeta}
            </article>
          ) : (
            renderCodeRegion(false)
          )}
        </>
      )}
    </>
  );
}
