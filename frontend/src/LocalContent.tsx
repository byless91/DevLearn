import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { ActionMenu, useDesktop } from "./ActionMenu";
import { api, apiBlob, errorMessage } from "./api";
import type { components } from "./schema";
import type { Draft } from "./Author";
import { ZoneBundleImportPanel, type BundleInstalled } from "./ZoneBundleImportPanel";

export type Pack = components["schemas"]["PackInfo"];
export type ZoneSummary = components["schemas"]["ZoneSummary"];
type Preview = components["schemas"]["PackPreview"];
const traceCourse = "agent-trace";
const defaultZone = "agent-development";
const contentTabs = ["我的课程", "编课草稿", "学习专区", "数据备份"] as const;
const RESTORE_COMMAND = String.raw`$python = if (Test-Path '.\runtime\python\python.exe') {
  '.\runtime\python\python.exe'
} else {
  '.\backend\.venv\Scripts\python.exe'
}
& $python -m backend.serve --restore '.\学习快照.db' --into '.\恢复副本'`;

export function LocalContent({
  packs,
  zones,
  activeZone,
  update,
  onBundleInstalled,
  onPackInstalled,
  courseProgress,
  openProject,
  openGraph,
  openDraft,
  draftReload,
  onRemovedProject,
  onRemovedGraph,
  onOpenCreateZone,
  onOpenMarkdown,
  onCreateCourse,
  createBusy,
  createError,
  onCloneZone,
  onRemoveZone,
  onExportZone,
}: {
  packs: Pack[];
  zones: ZoneSummary[];
  activeZone: string;
  update: () => Promise<void>;
  onBundleInstalled?: (installed: BundleInstalled) => Promise<void>;
  onPackInstalled?: (pack: Pack) => Promise<void>;
  courseProgress: (pack: Pack) => { completed: number; total: number; started: boolean } | undefined;
  openProject: (id: string) => void;
  openGraph: (id: string) => void;
  openDraft: (draft: Draft) => void;
  draftReload: number;
  onRemovedProject?: (id: string) => void;
  onRemovedGraph?: (id: string) => void;
  onOpenCreateZone: () => void;
  onOpenMarkdown: (trigger: HTMLElement, onCreated?: () => void) => void;
  onCreateCourse: () => Promise<boolean>;
  createBusy: boolean;
  createError: string;
  onCloneZone: (id: string) => Promise<void>;
  onRemoveZone: (zone: ZoneSummary, cascade?: boolean) => Promise<void>;
  onExportZone: (zoneId: string, trigger: HTMLElement) => void;
}) {
  const desktop = useDesktop();
  const [importSource, setImportSource] = useState<"bundle" | "directory">();
  const [bundleImportBusy, setBundleImportBusy] = useState(false);
  const importOpen = importSource === "directory";
  const [root, setRoot] = useState("");
  const [kind, setKind] = useState<Pack["kind"]>("project");
  const [preview, setPreview] = useState<Preview>();
  const previewPanel = useRef<HTMLDivElement>(null);
  const createTrigger = useRef<HTMLElement>(null);
  const guide = useRef<HTMLDetailsElement>(null);
  const importPathInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const importBusy = busy || bundleImportBusy;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftLoading, setDraftLoading] = useState(true);
  const [draftError, setDraftError] = useState("");
  const [draftNotice, setDraftNotice] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftRetry, setDraftRetry] = useState(0);
  const [confirmDraftId, setConfirmDraftId] = useState<string>();
  const [confirmPackId, setConfirmPackId] = useState<string>();
  const [confirmZoneId, setConfirmZoneId] = useState<string>();
  const [zoneDeleteError, setZoneDeleteError] = useState("");
  const [scope, setScope] = useState<"zone" | "all">("zone");
  const [task, setTask] = useState(0);
  const taskTabs = useRef<HTMLDivElement>(null);
  const [publication, setPublication] = useState<"all" | "published" | "draft">("all");
  const [backupConfirmOpen, setBackupConfirmOpen] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState("");
  const [backupError, setBackupError] = useState("");
  const [restoreCopied, setRestoreCopied] = useState(false);
  const restoreCopyTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (restoreCopyTimer.current !== null) window.clearTimeout(restoreCopyTimer.current);
  }, []);

  useEffect(() => {
    let current = true;
    setDraftLoading(true);
    void api("/author/drafts").then((loaded: Draft[]) => {
      if (current) { setDrafts(loaded); setDraftError(""); }
    }).catch((cause: Error) => { if (current) setDraftError(cause.message); })
      .finally(() => { if (current) setDraftLoading(false); });
    return () => { current = false; };
  }, [draftReload, draftRetry]);

  useEffect(() => {
    if (preview) previewPanel.current?.focus();
  }, [preview]);

  useEffect(() => {
    if (importOpen) requestAnimationFrame(() => importPathInput.current?.focus());
  }, [importOpen]);

  function showImport(next?: typeof importSource) {
    if (importBusy || next === importSource) return;
    if (importOpen && preview) {
      void api("/packs/cancel", { token: preview.token }).catch(() => {});
      setPreview(undefined);
    }
    setError("");
    setImportSource(next);
    if (!next) createTrigger.current?.focus({ preventScroll: true });
  }

  function closeImport() {
    showImport();
  }

  function selectDrafts() {
    setTask(1);
    setPublication("all");
  }

  async function startCourse() {
    if (await onCreateCourse()) selectDrafts();
  }

  async function editDraft(id: string, copy = false) {
    setDraftBusy(true);
    setDraftError("");
    setDraftNotice("");
    setConfirmDraftId(undefined);
    try {
      const draft: Draft = await api(`/author/drafts/${id}${copy ? "/copy" : ""}`, copy ? {} : undefined);
      setTask(1);
      if (copy) setPublication("all");
      openDraft(draft);
    } catch (cause) {
      setDraftError(cause instanceof Error ? cause.message : "无法打开草稿");
    } finally {
      setDraftBusy(false);
    }
  }

  async function deleteDraft(draft: Draft) {
    if (draftBusy) return;
    setDraftBusy(true);
    setDraftError("");
    setDraftNotice("");
    try {
      await api(`/author/drafts/${draft.id}/delete`, { revision: draft.revision });
      setConfirmDraftId(undefined);
      setDraftNotice("草稿已删除。");
      setDraftRetry((value) => value + 1);
    } catch (cause) {
      setDraftError(cause instanceof Error ? cause.message : "无法删除草稿");
    } finally {
      setDraftBusy(false);
    }
  }

  async function removePack(item: Pack) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/packs/${item.id}/remove`, { kind: item.kind, version: item.version });
      setConfirmPackId(undefined);
      if (item.kind === "project") {
        onRemovedProject?.(item.id);
        setDraftRetry((value) => value + 1);
      } else {
        onRemovedGraph?.(item.id);
      }
      await update();
      setNotice(item.kind === "project" ? `已移除课程「${item.title}」。` : `已移除知识包「${item.title}」。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法移除内容包");
    } finally {
      setBusy(false);
    }
  }

  async function handleCloneZone(zone: ZoneSummary) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await onCloneZone(zone.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "复制专区失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveZone(zone: ZoneSummary, cascade = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    setZoneDeleteError("");
    setNotice("");
    try {
      await onRemoveZone(zone, cascade);
      setConfirmZoneId(undefined);
      setNotice(
        cascade
          ? `已删除自建专区「${zone.title}」及其关联内容。`
          : `已删除自建专区「${zone.title}」。`,
      );
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "无法删除专区";
      setZoneDeleteError(msg);
      setError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function act(action: "preview" | "bundled" | "confirm" | "cancel") {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "preview") setPreview(await api("/packs/preview", { root, kind }));
      else if (action === "bundled") setPreview(await api("/packs/preview", { bundled: traceCourse }));
      else if (preview) {
        if (action === "confirm") {
          const installed: Pack = await api("/packs/confirm", { token: preview.token });
          if (onPackInstalled) {
            await onPackInstalled(installed);
          } else {
            await update();
          }
          setNotice("已安装 " + installed.title);
          setRoot("");
          if (installed.id === traceCourse) openProject(traceCourse);
        } else {
          await api("/packs/" + action, { token: preview.token });
        }
        setPreview(undefined);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (action === "confirm") setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void act("preview");
  }

  async function handleExportBackup() {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupError("");
    setBackupNotice("");
    try {
      const { blob, filename } = await apiBlob("/maintenance/backup");
      const objectUrl = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      }
      setBackupConfirmOpen(false);
      setBackupNotice(`已导出学习库备份：${filename}`);
    } catch (cause) {
      setBackupError(errorMessage(cause, "导出学习库备份失败，请稍后重试。"));
    } finally {
      setBackupBusy(false);
    }
  }

  async function copyRestoreCommand() {
    setBackupError("");
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(RESTORE_COMMAND);
      } else {
        const area = document.createElement("textarea");
        area.value = RESTORE_COMMAND;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      setRestoreCopied(true);
      if (restoreCopyTimer.current !== null) window.clearTimeout(restoreCopyTimer.current);
      restoreCopyTimer.current = window.setTimeout(() => setRestoreCopied(false), 2500);
    } catch {
      setBackupError("无法访问剪贴板，请手动选中上方恢复命令复制。");
    }
  }

  const allCourses = packs.filter((item) => item.kind === "project");
  const courses = scope === "all"
    ? allCourses
    : allCourses.filter((item) => (item.knowledgePack ?? defaultZone) === activeZone);
  const scopedDrafts = scope === "all"
    ? drafts
    : drafts.filter((draft) => draft.document.knowledgePack === activeZone);
  const filteredDrafts = scopedDrafts.filter((draft) =>
    publication === "all" || Boolean(draft.publishedId) === (publication === "published"));
  const counts = [courses.length, !drafts.length && (draftLoading || draftError) ? undefined : filteredDrafts.length, zones.length];
  const importedKnowledgeById = new Map(
    packs.filter((item) => item.kind === "knowledge" && !item.builtIn).map((item) => [item.id, item]),
  );
  const activeZoneTitle = zones.find((zone) => zone.id === activeZone)?.title ?? activeZone;
  const zoneTitle = (id: string | null | undefined) => zones.find((zone) => zone.id === (id ?? defaultZone))?.title;
  const showBundledTrace = (scope === "all" || activeZone === defaultZone)
    && !allCourses.some((course) => course.id === traceCourse);

  function selectTask(next: number) {
    setTask(next);
    setConfirmPackId(undefined);
    setConfirmDraftId(undefined);
    setConfirmZoneId(undefined);
    if (!backupBusy) setBackupConfirmOpen(false);
  }

  function closeRowConfirmation(event: MouseEvent<HTMLButtonElement>, clear: () => void) {
    event.currentTarget.closest(".course-row")?.querySelector<HTMLElement>("summary")?.focus();
    clear();
  }

  return (
    <section
      className="local-content"
      aria-label="课程与内容"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          if (guide.current?.open && guide.current.contains(event.target as Node)) {
            event.preventDefault();
            guide.current.open = false;
            guide.current.querySelector("summary")?.focus();
          } else if (importSource && !importBusy) {
            event.preventDefault();
            closeImport();
          } else if (backupConfirmOpen && !backupBusy) {
            event.preventDefault();
            setBackupConfirmOpen(false);
          }
        }
      }}
    >
      <header className="content-page-head">
        <h1>课程与内容</h1>
        <div className="content-head-actions">
          <details className="content-creator-guide" ref={guide}>
            <summary>创作指南</summary>
            <div>
              <p>先选课程所属的学习专区。同一专区的课程共用知识图谱。</p>
              <p>从「编课草稿」续写和更新。本机发布后可试学；分享给他人时导出专区包。</p>
              <a href="https://github.com/byless91/DevLearn/blob/main/docs/COURSE_DEVELOPER_GUIDE.md"
                target="_blank" rel="noopener noreferrer">完整指南 · GitHub</a>
            </div>
          </details>
          <ActionMenu label="创建内容" text="创建内容 ▾" triggerRef={createTrigger}>
            <p>当前专区：{activeZoneTitle}</p>
            <button type="button" aria-label="新建阅读课" disabled={draftBusy || createBusy} onClick={startCourse}>
              <span>新建阅读课</span><small>从空白草稿开始</small>
            </button>
            <button type="button" aria-label="从 Markdown 创建" disabled={draftBusy || createBusy} onClick={() => {
              if (createTrigger.current) onOpenMarkdown(createTrigger.current, selectDrafts);
            }}>
              <span>从 Markdown 创建</span><small>先预览拆章，再生成草稿</small>
            </button>
            <button type="button" aria-label="新建学习专区" onClick={onOpenCreateZone}>
              <span>新建学习专区</span><small>归拢共用知识点和课程</small>
            </button>
            <hr />
            <button type="button" aria-label="导入已有内容" disabled={importBusy} onClick={() => showImport("bundle")}>
              <span>导入已有内容</span><small>安装专区包或本机目录</small>
            </button>
          </ActionMenu>
        </div>
      </header>
      {createError && <p role="alert">{createError}</p>}

      {importSource && (
        <div className="content-import-sources" role="group" aria-label="导入来源">
          <button type="button" aria-pressed={importSource === "bundle"} disabled={importBusy}
            onClick={() => showImport("bundle")}>专区包（ZIP / GitHub）</button>
          <button type="button" aria-pressed={importOpen} disabled={importBusy}
            onClick={() => showImport("directory")}>本机目录</button>
        </div>
      )}

      {importSource === "bundle" && (
        <ZoneBundleImportPanel
          update={update}
          onInstalled={onBundleInstalled}
          openGraph={openGraph}
          onClose={closeImport}
          onBusyChange={setBundleImportBusy}
        />
      )}

      {importOpen && (
        <section className="content-import-panel" aria-label="导入本机目录">
          <div className="content-import-head">
            <h2>导入本机目录</h2>
            <button type="button" disabled={busy} onClick={closeImport}>收起</button>
          </div>
          <form onSubmit={submit}>
            <label>
              内容类型
              <select
                disabled={busy || Boolean(preview)}
                value={kind}
                onChange={(e) => setKind(e.target.value as Pack["kind"])}
              >
                <option value="project">项目包</option>
                <option value="knowledge">知识包</option>
              </select>
            </label>
            <label>
              内容包绝对路径
              <input
                ref={importPathInput}
                required
                disabled={busy || Boolean(preview)}
                value={root}
                placeholder="例如 D:\courses\my-pack"
                onChange={(e) => setRoot(e.target.value)}
              />
            </label>
            {!preview && (
              <div className="actions">
                <button className="primary" disabled={busy}>预览导入</button>
              </div>
            )}
          </form>
        </section>
      )}

      {preview && (
        <div className="pack-preview" tabIndex={-1} ref={previewPanel}>
          <strong>{preview.pack.title}</strong>
          <p>{preview.pack.kind === "project" ? "项目包" : "知识包"} · {preview.pack.id} · 版本 {preview.pack.version}</p>
          <p>{preview.pack.source}。{preview.pack.rights}</p>
          <p>{preview.pack.kind === "project" ? "阅读、静态原稿、离线指导和进度记录" : "浏览节点、关系与引用"}</p>
          <div className="actions">
            <button className="primary" disabled={busy} onClick={() => void act("confirm")}>确认导入</button>
            <button disabled={busy} onClick={() => void act("cancel")}>取消导入</button>
          </div>
        </div>
      )}

      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {draftNotice && <p role="status">{draftNotice}</p>}
      {draftError && (
        <p role="alert">
          {draftError}{" "}
          <button onClick={() => setDraftRetry(draftRetry + 1)}>重试读取草稿</button>
        </p>
      )}

      <div ref={taskTabs} className="content-task-tabs" role="tablist" aria-label="内容管理"
        onKeyDown={event => {
          const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          const next = offset ? (task + offset + contentTabs.length) % contentTabs.length
            : event.key === "Home" ? 0 : event.key === "End" ? contentTabs.length - 1 : undefined;
          if (next === undefined) return;
          event.preventDefault();
          selectTask(next);
          taskTabs.current?.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
        }}>
        {contentTabs.map((label, index) => (
          <button key={label} id={`content-tab-${index}`} role="tab" type="button"
            aria-controls={`content-panel-${index}`} aria-selected={task === index}
            aria-description={counts[index] === undefined ? undefined : `${counts[index]} 项`}
            tabIndex={task === index ? 0 : -1} onClick={() => selectTask(index)}>
            {label}{counts[index] !== undefined && <small aria-hidden="true">{counts[index]}</small>}
          </button>
        ))}
      </div>
      {task < 2 && <div className="content-filters">
        <label>专区 <select aria-label="课程与草稿筛选范围" value={scope}
          onChange={event => {
            setScope(event.target.value === "all" ? "all" : "zone");
            setConfirmPackId(undefined);
            setConfirmDraftId(undefined);
          }}>
          <option value="zone">当前专区（{activeZoneTitle}）</option>
          <option value="all">全部专区</option>
        </select></label>
        {task === 1 && <label>发布状态 <select aria-label="草稿发布状态" value={publication}
          onChange={event => {
            const next = event.target.value;
            setPublication(next === "published" || next === "draft" ? next : "all");
            setConfirmDraftId(undefined);
          }}>
          <option value="all">全部状态</option>
          <option value="draft">未发布</option>
          <option value="published">已发布</option>
        </select></label>}
      </div>}

      <section id="content-panel-0" role="tabpanel" aria-labelledby="content-tab-0"
        className="content-group" hidden={task !== 0}>
        {courses.length === 0 && !showBundledTrace ? (
          <div className="content-empty-card">
            <p>{scope === "zone" ? `「${activeZoneTitle}」暂无课程。可切换到全部专区，或导入课程。` : "暂无课程。可导入课程或新建阅读课。"}</p>
            <button type="button" disabled={draftBusy || createBusy} onClick={startCourse}>新建阅读课</button>
          </div>
        ) : (
          <ul className="pack-list content-cards">
            {courses.map((item) => {
              const confirming = confirmPackId === item.id;
              const badgeKind = item.interactive ? "code" : "reading";
              const badgeLabel = item.interactive ? "代码练习" : item.builtIn ? "内置阅读课" : "阅读课";
              const progress = courseProgress(item);
              const action = !progress ? "进入课程" : progress.completed === progress.total ? "复习课程"
                : progress.started ? "继续学习" : "开始学习";
              const sourceDraft = drafts.some((draft) => draft.publishedId === item.id);
              return (
                <li className="course-row content-card" key={item.id}>
                  <div className="content-card-main">
                    <div className="content-card-title-row">
                      <strong>{item.title}</strong>
                      <span className="content-badge" data-kind={badgeKind}>{badgeLabel}</span>
                    </div>
                    <small>{[zoneTitle(item.knowledgePack), sourceDraft && "本机发布",
                      progress && `${progress.completed} / ${progress.total} 章已完成`].filter(Boolean).join(" · ")}</small>
                  </div>
                  <div className="course-row-actions">
                    <button className="primary" onClick={() => openProject(item.id)}>{action}</button>
                    <ActionMenu label={item.title + " · 更多操作"}>
                      <small className="content-menu-meta">版本 {item.version}<br />{item.source}</small>
                      {!item.builtIn && (
                      <button
                        type="button"
                        className="danger-ghost"
                        disabled={busy}
                        aria-expanded={confirming}
                        onClick={() => { setError(""); setConfirmPackId(confirming ? undefined : item.id); }}
                      >
                        移除课程
                      </button>
                      )}
                    </ActionMenu>
                  </div>
                  {!item.builtIn && confirming && (
                    <div className="inline-confirm" role="group" aria-label="确认移除课程">
                      <p>确认移除课程「{item.title}」？移除后将从本机课程列表清除，无法恢复。</p>
                      <div className="actions">
                        <button type="button" className="danger" disabled={busy} onClick={() => void removePack(item)}>
                          确认移除课程
                        </button>
                        <button type="button" disabled={busy} onClick={event => closeRowConfirmation(event, () => setConfirmPackId(undefined))}>
                          取消移除
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
            {showBundledTrace && (
              <li className="course-row content-card content-card-bundled">
                <div className="content-card-main">
                  <div className="content-card-title-row">
                    <strong>读懂一次 Agent 调用轨迹</strong>
                    <span className="content-badge" data-kind="reading">示例阅读课</span>
                  </div>
                  <small>2 章 · 离线轨迹分析与调用 ID 配对练习</small>
                </div>
                <div className="course-row-actions">
                  <button disabled={busy || Boolean(preview)} onClick={() => void act("bundled")}>
                    预览轨迹课
                  </button>
                </div>
              </li>
            )}
          </ul>
        )}
      </section>

        <section id="content-panel-1" role="tabpanel" aria-labelledby="content-tab-1"
          className="content-group" hidden={task !== 1}>
          {filteredDrafts.length === 0 ? (draftLoading ? (
            <p role="status">正在读取草稿…</p>
          ) : !draftError && (
            <div className="content-empty-card">
              <p>{scopedDrafts.length ? "没有符合发布状态的草稿。可调整筛选。" : `暂无草稿。可新建空白阅读课，或将已有 Markdown 拆章导入至「${activeZoneTitle}」。`}</p>
              {!scopedDrafts.length && (
                <div className="content-empty-actions">
                  <button type="button" disabled={draftBusy || createBusy} onClick={event => onOpenMarkdown(event.currentTarget, selectDrafts)}>
                    从 Markdown 创建
                  </button>
                </div>
              )}
            </div>
          )) : (
          <ul className="pack-list content-cards">
            {filteredDrafts.map((draft) => {
              const title = draft.document.title || "未命名阅读课";
              const confirming = confirmDraftId === draft.id;
              const published = allCourses.find(item => item.id === draft.publishedId);
              return (
                <li key={draft.id} className="course-row content-card">
                  <div className="content-card-main">
                    <div className="content-card-title-row">
                      <strong>{title}</strong>
                      <span className="content-badge" data-kind={draft.publishedId ? "published" : "draft"}>
                        {draft.publishedId ? "已有发布版" : "未发布草稿"}
                      </span>
                    </div>
                    <small>{zoneTitle(draft.document.knowledgePack)} · {draft.document.chapters.length} 章</small>
                  </div>
                  <div className="course-row-actions">
                    <button className="primary" disabled={draftBusy} onClick={() => void editDraft(draft.id, false)}>
                      继续编课
                    </button>
                    <ActionMenu label={title + " · 更多操作"}>
                    <small className="content-menu-meta">草稿修订 {draft.revision}</small>
                    {published && (
                      <button disabled={draftBusy} onClick={() => openProject(published.id)}>
                        打开已发布课程
                      </button>
                    )}
                    {draft.publishedId && (
                      <button disabled={draftBusy} onClick={() => void editDraft(draft.id, true)}>
                        另存为新课
                      </button>
                    )}
                    <button
                      type="button"
                      className="danger-ghost"
                      disabled={draftBusy}
                      aria-expanded={confirming}
                      onClick={() => { setDraftError(""); setConfirmDraftId(confirming ? undefined : draft.id); }}
                    >
                      删除草稿
                    </button>
                    </ActionMenu>
                  </div>
                  {confirming && (
                    <div className="inline-confirm" role="group" aria-label="确认删除草稿">
                      <p>
                        {draft.publishedId
                          ? `确认删除「${title}」的草稿记录？已发布到本机的课程会保留。`
                          : `确认删除草稿「${title}」？删除后无法恢复。`}
                      </p>
                      <div className="actions">
                        <button type="button" className="danger" disabled={draftBusy} onClick={() => void deleteDraft(draft)}>
                          确认删除草稿
                        </button>
                        <button type="button" disabled={draftBusy} onClick={event => closeRowConfirmation(event, () => setConfirmDraftId(undefined))}>
                          取消删除
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          )}
        </section>

      <section id="content-panel-2" role="tabpanel" aria-labelledby="content-tab-2"
        className="content-group" hidden={task !== 2}>
        <div className="content-group-head">
          <div className="content-group-title">
            <h2>学习专区</h2>
            <small>{zones.length} 个</small>
          </div>
          <button type="button" className="content-group-action" disabled={busy} onClick={onOpenCreateZone}>
            新建学习专区
          </button>
        </div>
        <ul className="pack-list content-cards">
          {zones.map((zone) => {
            const importedPack = zone.zoneKind === "imported" ? importedKnowledgeById.get(zone.id) : undefined;
            const confirmingPack = Boolean(importedPack && confirmPackId === importedPack.id);
            const confirmingZone = zone.zoneKind === "custom" && confirmZoneId === zone.id;
            const badgeLabel = zone.zoneKind === "builtin" ? "内置专区" : zone.zoneKind === "custom" ? "自建专区" : "已导入";
            const actions = (
              <>
                <button type="button" disabled={busy} onClick={event => {
                  const button = event.currentTarget;
                  onExportZone(zone.id, button.closest(".action-menu")?.querySelector("summary") ?? button);
                }}>
                  导出专区包
                </button>
                <button type="button" disabled={busy} onClick={() => void handleCloneZone(zone)}>
                  复制为我的专区
                </button>
                {zone.zoneKind === "custom" && (
                  <button
                    type="button"
                    className="danger-ghost"
                    disabled={busy}
                    aria-expanded={confirmingZone}
                    onClick={() => {
                      setError("");
                      setZoneDeleteError("");
                      setConfirmZoneId(confirmingZone ? undefined : zone.id);
                    }}
                  >
                    删除专区
                  </button>
                )}
                {importedPack && (
                  <button
                    type="button"
                    className="danger-ghost"
                    disabled={busy}
                    aria-expanded={confirmingPack}
                    onClick={() => { setError(""); setConfirmPackId(confirmingPack ? undefined : importedPack.id); }}
                  >
                    移除知识包
                  </button>
                )}
              </>
            );
            return (
              <li className="course-row content-card" key={zone.id}>
                <div className="content-card-main">
                  <div className="content-card-title-row">
                    <strong>{zone.title}</strong>
                    <span className="content-badge" data-kind={zone.zoneKind}>{badgeLabel}</span>
                    {zone.id === activeZone && <span className="content-badge" data-kind="code">当前专区</span>}
                  </div>
                  <small>
                    {zone.nodeCount} 个知识点 · {zone.courseCount} 门课程
                    {zone.summary ? ` · ${zone.summary}` : ""}
                  </small>
                </div>
                <div className="course-row-actions">
                  <button onClick={() => openGraph(zone.id)}>
                    {zone.zoneKind === "imported" ? "打开知识包" : "进入图谱"}
                  </button>
                  {desktop ? <ActionMenu label={zone.title + " · 更多操作"}>{actions}</ActionMenu> : actions}
                </div>
                {confirmingZone && (() => {
                  const zoneCourses = allCourses.filter(
                    (item) => !item.builtIn && (item.knowledgePack ?? defaultZone) === zone.id,
                  );
                  const zoneDrafts = drafts.filter(
                    (draft) => draft.document.knowledgePack === zone.id,
                  );
                  const hasLinked = zoneCourses.length > 0 || zoneDrafts.length > 0;
                  const linkedParts: string[] = [];
                  if (zoneCourses.length > 0) {
                    const titles = zoneCourses.map((item) => item.title).join("、");
                    linkedParts.push(`${zoneCourses.length} 门课程（${titles}）`);
                  }
                  if (zoneDrafts.length > 0) {
                    const titles = zoneDrafts
                      .map((draft) => draft.document.title || "未命名阅读课")
                      .join("、");
                    linkedParts.push(`${zoneDrafts.length} 份草稿（${titles}）`);
                  }
                  return (
                    <div className="inline-confirm" role="group" aria-label="确认删除专区">
                      {hasLinked ? (
                        <>
                          <p>
                            该专区包含 {linkedParts.join(" 与 ")}。点击下方按钮将一并删除专区「{zone.title}」及其全部关联课程、草稿、微课与个人标签，且无法恢复。
                          </p>
                        </>
                      ) : (
                        <p>确认删除自建专区「{zone.title}」？删除后其图谱、微课与个人标签将无法恢复。</p>
                      )}
                      {zoneDeleteError && (
                        <p className="inline-confirm-error" role="alert">{zoneDeleteError}</p>
                      )}
                      <div className="actions">
                        <button
                          type="button"
                          className="danger"
                          disabled={busy}
                          onClick={() => void handleRemoveZone(zone, hasLinked)}
                        >
                          {hasLinked ? "一并删除专区及关联内容" : "确认删除专区"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => { setZoneDeleteError(""); setConfirmZoneId(undefined); }}
                        >
                          取消删除
                        </button>
                      </div>
                    </div>
                  );
                })()}
                {importedPack && confirmingPack && (
                  <div className="inline-confirm" role="group" aria-label="确认移除知识包">
                    <p>确认移除知识包「{importedPack.title}」？移除后将从本机知识包列表清除。</p>
                    <div className="actions">
                      <button type="button" className="danger" disabled={busy} onClick={() => void removePack(importedPack)}>
                        确认移除知识包
                      </button>
                      <button type="button" disabled={busy} onClick={() => setConfirmPackId(undefined)}>
                        取消移除
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section id="content-panel-3" role="tabpanel" aria-labelledby="content-tab-3"
        className="content-group" hidden={task !== 3}>
        <div className="content-group-head">
          <div className="content-group-title">
            <h2>本机数据备份</h2>
            <small>独立快照 · 仅离线恢复</small>
          </div>
        </div>
        <div className="content-card content-backup-card">
          <div className="content-backup-row">
            <div className="content-card-main">
              <strong>导出个人学习库备份（.db）</strong>
              <small>打包本机进度、私人笔记、自编课程与自定义图谱为独立 SQLite 文件，便于换机或定期留档。</small>
            </div>
            <div className="course-row-actions">
              <button
                type="button"
                disabled={backupBusy}
                aria-expanded={backupConfirmOpen}
                onClick={() => {
                  setBackupError("");
                  setBackupNotice("");
                  setBackupConfirmOpen((value) => !value);
                }}
              >
                导出学习库备份
              </button>
            </div>
          </div>
          {backupConfirmOpen && (
            <div className="inline-confirm content-backup-confirm" role="group" aria-label="确认导出学习库备份">
              <p>备份包含学习进度、私人笔记与自编内容，可能含读码缓存和历史代码。快照未加密，不含 API 密钥，请妥善保管，切勿当作专区包分享。</p>
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={backupBusy}
                  onClick={() => void handleExportBackup()}
                >
                  {backupBusy ? "正在生成备份…" : "确认导出备份"}
                </button>
                <button
                  type="button"
                  disabled={backupBusy}
                  onClick={() => setBackupConfirmOpen(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}
          {backupNotice && <p className="content-backup-status" role="status">{backupNotice}</p>}
          {backupError && <p role="alert">{backupError}</p>}
          <details className="content-backup-restore">
            <summary>如何恢复备份？</summary>
            <div className="content-backup-restore-body">
              <p>先导出备份并停止 DevLearn。在 DevLearn 所在目录打开 PowerShell，将下方的「学习快照.db」和「恢复副本」换成备份文件和新的空目录，再执行命令。</p>
              <div className="content-backup-cmd-row">
                <code>{RESTORE_COMMAND}</code>
                <button type="button" onClick={() => void copyRestoreCommand()}>
                  {restoreCopied ? "已复制" : "复制恢复命令"}
                </button>
              </div>
              <small>恢复完成后，在另开的 PowerShell 中把 DEVLEARN_DATA_DIR 指向恢复目录，再从该窗口运行 .\DevLearn.cmd。练习目录绑定会降为只读。退出服务并关闭试开窗口后，按原方式启动即可回到原库。</small>
            </div>
          </details>
        </div>
      </section>
    </section>
  );
}
