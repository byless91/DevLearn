import { ActionMenu } from "./ActionMenu";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError, errorMessage } from "./api";
import type { components } from "./schema";

export type CourseResource = components["schemas"]["CourseResource"];
export type ProjectDigest = components["schemas"]["ProjectDigestView"];
type FolderSelection = components["schemas"]["FolderSelection"];

export const resourceKindLabels: Record<CourseResource["kind"], string> = {
  github: "GitHub",
  video: "视频",
  doc: "文档",
};

export function isGithubUrl(url: string): boolean {
  return /^https:\/\/(?:www\.)?github\.com\//i.test(url.trim());
}

export function inferResourceKind(url: string): CourseResource["kind"] {
  const lower = url.trim().toLowerCase();
  if (isGithubUrl(lower)) return "github";
  if (/^https:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|bilibili\.com|vimeo\.com)\//.test(lower)) return "video";
  return "doc";
}

function isReadableResource(item: CourseResource): boolean {
  return isGithubUrl(item.url) || item.kind === "doc";
}

function kindForUrl(url: string): "github" | "doc" {
  return isGithubUrl(url) ? "github" : "doc";
}

function projectName(kind: string, path: string) {
  const clean = path.trim().replace(/[\\/]+$/, "");
  if (kind === "github") return clean.replace(/^https:\/\/(?:www\.)?github\.com\//i, "").split("/tree/")[0];
  if (kind === "doc") {
    if (/^https:\/\//i.test(clean)) {
      try {
        const parsed = new URL(clean);
        const suffix = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
        return parsed.hostname + suffix;
      } catch {
        return clean;
      }
    }
    return clean;
  }
  return clean.split(/[\\/]/).pop() || path;
}

function formatKb(bytes: number): string {
  return bytes < 512 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

function formatProjectReadError(cause: unknown, kind: "local" | "github" | "doc"): string {
  const raw = errorMessage(cause);
  if (kind === "local" && raw.includes("目录或练习文件不可用")) {
    return "未找到该本机目录或无法读取，请点「选择文件夹」重新选取或核对路径。";
  }
  return raw;
}

export function formatDisplaySourceRef(sourceType: string, sourceRef: string): string {
  const clean = sourceRef.trim();
  if (!clean) return "";
  const isLocalPath = sourceType === "local" || /^[A-Za-z]:[\\/]|^\//.test(clean);
  if (!isLocalPath) return clean;
  const trimmed = clean.replace(/[\\/]+$/, "");
  const segments = trimmed
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0 && !/^[A-Za-z]:$/.test(segment));
  if (segments.length === 0) return trimmed || clean;
  if (segments.length <= 2) return segments.join("/");
  return segments.slice(-2).join("/");
}

export interface ResourceLinksEditorProps {
  label: string;
  resources: CourseResource[];
  disabled?: boolean;
  onChange: (next: CourseResource[]) => void;
}

export function ResourceLinksEditor({ label, resources, disabled = false, onChange }: ResourceLinksEditorProps) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState<CourseResource["kind"]>("github");
  const [kindTouched, setKindTouched] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  function handleUrlChange(nextUrl: string) {
    setUrl(nextUrl);
    setError("");
    if (!kindTouched) setKind(inferResourceKind(nextUrl));
  }

  function addLink() {
    const cleanTitle = title.trim();
    const cleanUrl = url.trim();
    if (!cleanTitle) {
      setError("请填写链接标题。");
      return;
    }
    if (!/^https:\/\/[^\s\\]+$/.test(cleanUrl)) {
      setError("请填写合法的 https:// 链接。");
      return;
    }
    if (resources.some((item) => item.url === cleanUrl)) {
      setError("该链接已添加。");
      return;
    }
    if (resources.length >= 8) {
      setError("最多添加 8 条学习链接。");
      return;
    }
    onChange([...resources, { title: cleanTitle, url: cleanUrl, kind, note: note.trim() }]);
    setTitle("");
    setUrl("");
    setNote("");
    setKind("github");
    setKindTouched(false);
    setError("");
    setOpen(false);
  }

  return (
    <section className="author-resources" aria-label={label}>
      <div className="author-resources-head">
        <strong>{label}</strong>
        <small>{resources.length} / 8</small>
        {!disabled && resources.length < 8 && (
          <button
            type="button"
            className="author-resources-add"
            aria-expanded={open}
            onClick={() => { setOpen((value) => !value); setError(""); }}
          >
            {open ? "收起添加" : "+ 添加学习链接"}
          </button>
        )}
      </div>

      {resources.length > 0 && (
        <ul className="author-resource-list">
          {resources.map((item, idx) => (
            <li key={item.url} className="author-resource-item">
              <div className="author-resource-main">
                <span className="resource-pill-kind" data-kind={item.kind}>{resourceKindLabels[item.kind]}</span>
                <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
                {item.note && <small>{item.note}</small>}
              </div>
              {!disabled && (
                <button
                  type="button"
                  className="danger-ghost"
                  aria-label={`移除链接 ${item.title}`}
                  onClick={() => onChange(resources.filter((_, i) => i !== idx))}
                >
                  移除
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {open && !disabled && (
        <div className="author-resource-form" role="group" aria-label={`添加${label}`}>
          <label>
            链接标题
            <input
              maxLength={80}
              value={title}
              placeholder="例如：项目仓库 / 讲解视频 / 官方文档"
              onChange={(e) => { setTitle(e.target.value); setError(""); }}
            />
          </label>
          <label>
            链接地址（HTTPS）
            <input
              type="url"
              maxLength={512}
              value={url}
              placeholder="https://github.com/owner/repo"
              onChange={(e) => handleUrlChange(e.target.value)}
            />
          </label>
          <label>
            链接类型
            <select
              value={kind}
              onChange={(e) => { setKind(e.target.value as CourseResource["kind"]); setKindTouched(true); }}
            >
              <option value="github">GitHub 项目</option>
              <option value="video">视频课程</option>
              <option value="doc">技术文档</option>
            </select>
          </label>
          <label>
            备注或视频要点（可选）
            <textarea
              rows={2}
              maxLength={240}
              value={note}
              placeholder="可记录要重点关注的目录、时间点或阅读线索"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <button type="button" className="primary" onClick={addLink}>确认添加链接</button>
            <button type="button" onClick={() => setOpen(false)}>取消</button>
          </div>
        </div>
      )}
    </section>
  );
}

export interface ProjectResourcesPanelProps {
  projectId: string;
  digestBasePath?: string;
  resources: CourseResource[];
  digest: ProjectDigest | null;
  includeFullDigest?: boolean;
  onIncludeFullDigestChange?: (include: boolean) => void;
  leading?: ReactNode;
  fileAction?: ReactNode;
  onDigestChange: (digest: ProjectDigest | null) => void;
  onFocusTutor?: () => void;
  onReferenceProjectFile?: (filePath: string) => "added" | "exists" | "full" | "self_check" | "unavailable";
}

export function ProjectResourcesPanel({
  projectId,
  digestBasePath,
  resources,
  digest,
  includeFullDigest = false,
  onIncludeFullDigestChange,
  leading,
  fileAction,
  onDigestChange,
  onFocusTutor,
  onReferenceProjectFile,
}: ProjectResourcesPanelProps) {
  const basePath = digestBasePath ?? `/projects/${projectId}`;
  const path = basePath + "/digest";
  const readableResources = resources.filter(isReadableResource);
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<"idle" | "choose" | "resync" | "reading" | "preview" | "clear" | "saving">("idle");
  const [source, setSource] = useState<"preset" | "custom" | "local">("preset");
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<components["schemas"]["DigestPreview"]>();
  const [previewKind, setPreviewKind] = useState<"local" | "github" | "doc">("github");
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [appliedGuide, setAppliedGuide] = useState("");
  const [guideHovered, setGuideHovered] = useState(false);
  const [guideFocused, setGuideFocused] = useState(false);
  const guideRemaining = useRef(5000);
  const read = useRef<{ id: string; controller: AbortController } | undefined>(undefined);
  const returnToMenu = useRef(false);
  const focusSubmitNext = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const submitBtn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const kind: "local" | "github" | "doc" = source === "local"
    ? "local"
    : stage === "resync" && digest
      ? digest.sourceType
      : kindForUrl(target);
  const editing = stage === "choose" || stage === "resync";
  const selectedPreset = source === "preset" ? readableResources.find(item => item.url === target) : undefined;
  const isDocDigest = digest?.sourceType === "doc";
  const canSelectFiles = stage === "preview" && Boolean(preview) && previewKind !== "doc" && (preview?.files.length ?? 0) > 1;
  const selectedSet = new Set(selectedPaths);
  const selectedPreviewFiles = canSelectFiles && preview
    ? preview.files.filter((item) => selectedSet.has(item.path))
    : (preview?.files ?? []);
  const selectedCount = selectedPreviewFiles.length;
  const selectedBytes = selectedPreviewFiles.reduce((sum, item) => sum + item.bytes, 0);
  const allSelected = Boolean(preview && selectedCount === preview.files.length);

  function togglePreviewFile(filePath: string) {
    setError("");
    setSelectedPaths((current) => (
      current.includes(filePath)
        ? current.filter((item) => item !== filePath)
        : [...current, filePath]
    ));
  }

  function release() {
    const current = read.current;
    if (!current) return;
    read.current = undefined;
    current.controller.abort();
    void api(path + "/cancel", {readId: current.id}).catch(() => {});
  }

  useEffect(() => {
    setAppliedGuide("");
    window.addEventListener("pagehide", release);
    return () => {
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [path]);

  useEffect(() => {
    if (!open || stage === "idle" || stage === "saving") return;
    if (focusSubmitNext.current) {
      focusSubmitNext.current = false;
      submitBtn.current?.focus({ preventScroll: true });
      submitBtn.current?.closest("form, .project-digest-bar")?.scrollIntoView({ block: "nearest" });
      return;
    }
    const field = panel.current?.querySelector<HTMLElement>("[data-first]");
    field?.focus({preventScroll: true});
    field?.closest("form, .project-digest-bar")?.scrollIntoView({block:"nearest"});
    field?.closest("footer")?.scrollIntoView({block:"nearest"});
  }, [stage, open]);

  useEffect(() => {
    guideRemaining.current = 5000;
  }, [appliedGuide]);

  useEffect(() => {
    if (!appliedGuide || !open) {
      setGuideHovered(false);
      setGuideFocused(false);
    }
  }, [appliedGuide, open]);

  useEffect(() => {
    if (!appliedGuide || !open || stage !== "idle" || guideHovered || guideFocused) return;
    const started = performance.now();
    const timer = window.setTimeout(() => setAppliedGuide(""), guideRemaining.current);
    return () => {
      window.clearTimeout(timer);
      guideRemaining.current = Math.max(0, guideRemaining.current - (performance.now() - started));
    };
  }, [appliedGuide, open, stage, guideHovered, guideFocused]);

  function select(next: typeof source) {
    setSource(next);
    setTarget(next === "preset" ? (readableResources[0]?.url ?? "") : "");
    setError("");
  }

  function configure(resync = false) {
    returnToMenu.current = Boolean(digest);
    setOpen(true);
    setNotice("");
    setAppliedGuide("");
    setError("");
    if (resync && digest?.target) {
      setTarget(digest.target);
      setSource(digest.sourceType === "local" ? "local" : "custom");
      setStage("resync");
    } else {
      select(readableResources.length ? "preset" : "local");
      setStage("choose");
      if (resync) setNotice("旧缓存没有完整读取地址，请重新选择来源。");
    }
  }

  function openWithResource(item: CourseResource) {
    if (stage === "saving" || stage === "reading") return;
    release();
    setPreview(undefined);
    setSelectedPaths([]);
    returnToMenu.current = Boolean(digest);
    const alreadyOpenChoose = open && stage === "choose";
    focusSubmitNext.current = !alreadyOpenChoose;
    setOpen(true);
    setSource("preset");
    setTarget(item.url);
    setStage("choose");
    setNotice("");
    setAppliedGuide("");
    setError("");
    if (alreadyOpenChoose) {
      requestAnimationFrame(() => {
        submitBtn.current?.focus({ preventScroll: true });
        submitBtn.current?.closest("form, .project-digest-bar")?.scrollIntoView({ block: "nearest" });
      });
    }
  }

  function reset(message: string, nextAppliedGuide = "") {
    release();
    setPreview(undefined);
    setSelectedPaths([]);
    setStage("idle");
    setOpen(stage !== "choose" || Boolean(digest));
    setNotice(message);
    setAppliedGuide(nextAppliedGuide);
    setError("");
    requestAnimationFrame(() => {
      const menu = returnToMenu.current && panel.current?.querySelector("summary");
      (menu || trigger.current)?.focus();
      returnToMenu.current = false;
    });
  }

  async function runSync(event: FormEvent) {
    event.preventDefault();
    if (!editing || read.current || !target.trim() || picking) return;
    const current = {id: crypto.randomUUID(), controller: new AbortController()};
    read.current = current;
    const syncKind = kind;
    setPreviewKind(syncKind);
    setError("");
    setNotice("");
    setAppliedGuide("");
    setStage("reading");
    try {
      const data: components["schemas"]["DigestPreview"] = await api(path + "/preview", {
        kind: syncKind, target: target.trim(), readId: current.id, expected: digest?.fetchedAt ?? null,
      }, "POST", {timeoutMs: 35_000, signal: current.controller.signal});
      if (read.current !== current) return;
      setPreview(data);
      setSelectedPaths(data.files.map((item) => item.path));
      setOpen(true);
      setStage("preview");
    } catch (cause) {
      if (read.current !== current) return;
      release();
      setStage(stage);
      setOpen(true);
      setError(formatProjectReadError(cause, syncKind));
    }
  }

  async function commit() {
    if (stage !== "clear" && (!preview || !read.current)) return;
    if (stage !== "clear" && canSelectFiles && selectedCount === 0) return;
    const clearing = stage === "clear";
    const pending = read.current;
    read.current = undefined;
    setError("");
    setStage("saving");
    try {
      const updated = clearing
        ? await api(path, {expected: digest?.fetchedAt}, "DELETE").then(() => null)
        : await api(path + "/apply", {
            readId: pending!.id,
            token: preview!.token,
            ...(canSelectFiles && !allSelected ? { selectedPaths: selectedPreviewFiles.map((item) => item.path) } : {}),
          } satisfies components["schemas"]["ApplyRead"]);
      onDigestChange(updated);
      reset(
        clearing ? "已清除本机缓存。" : "",
        !clearing && updated ? projectName(updated.sourceType, updated.sourceRef) : "",
      );
    } catch (cause) {
      if (clearing) {
        reset("");
        setError(errorMessage(cause));
      } else if (cause instanceof ApiError && cause.status === 422 && pending && preview) {
        read.current = pending;
        setOpen(true);
        setStage("preview");
        setError(formatProjectReadError(cause, previewKind));
      } else {
        release();
        setPreview(undefined);
        setSelectedPaths([]);
        setOpen(true);
        setAppliedGuide("");
        setStage(digest?.target === target.trim() ? "resync" : "choose");
        setError(formatProjectReadError(cause, previewKind));
      }
    }
  }

  function handleReferenceFile(filePath: string) {
    if (!onReferenceProjectFile) return;
    const result = onReferenceProjectFile(filePath);
    setAppliedGuide("");
    if (result === "added") {
      setNotice(`已将 ${filePath} 加入右侧导师引用，可直接提问。`);
    } else if (result === "exists") {
      setNotice(`已引用 ${filePath}，光标已定位到右侧导师输入框。`);
    } else if (result === "full") {
      setNotice("右侧导师本轮已达 3 项引用上限，请先移除一项再添加。");
    } else if (result === "self_check") {
      setNotice("当前处于知识点自检，请先退出自检后再引用资料提问。");
    }
  }

  async function pickLocalFolder() {
    setPicking(true);
    setError("");
    try {
      const selection: FolderSelection = await api("/workspaces/folder-picker", {});
      if (selection.path !== null) setTarget(selection.path);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPicking(false);
    }
  }

  const files = (data: Pick<ProjectDigest, "files" | "tree">, selectable = false) => <>
    <ul className="project-digest-files">
      {data.files.map(item => {
        const checked = !selectable || selectedSet.has(item.path);
        const icon = <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" stroke="currentColor" strokeWidth="1.5" fill="none">
          <path d={/\.(md|txt|rst)$/i.test(item.path) ? "M4 2h8l4 4v12H4zM11 2v5h5M7 10h6M7 14h4" : "m6 6-4 4 4 4m8-8 4 4-4 4M12 3 8 17"}/>
        </svg>;
        return <li key={item.path} title={item.reason} data-selected={selectable ? (checked ? "true" : "false") : undefined}>
          {selectable ? (
            <label className="project-digest-file-check">
              <input
                type="checkbox"
                checked={checked}
                aria-label={`选择文件 ${item.path}`}
                onChange={() => togglePreviewFile(item.path)}
              />
              {icon}
              <code>{item.path}</code>
            </label>
          ) : (
            <>
              {stage === "preview" && icon}
              <code>{item.path}</code>
            </>
          )}
          <span className="project-digest-file-right">
            <span className="project-digest-meta">{stage !== "preview" && item.reason + " · "}{formatKb(item.bytes)}</span>
            {stage === "idle" && onReferenceProjectFile && (
              <button
                type="button"
                className="project-digest-ref-btn"
                aria-label={`引用 ${item.path} 向导师提问`}
                onClick={() => handleReferenceFile(item.path)}
              >
                引用提问
              </button>
            )}
          </span>
        </li>;
      })}
    </ul>
    {data.tree && <details className="project-digest-tree"><summary>精简目录树</summary><pre>{data.tree}</pre></details>}
  </>;
  const stop = <button type="button" data-first onClick={() => reset("已取消读取，当前项目未变。")}>取消读取</button>;
  const cancel = () => reset(stage === "preview" ? "已放弃预览，当前项目未变。" : "");
  const folder = <svg className="meta-strip-icon" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <path d="M2 18V6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20"/>
  </svg>;
  const projectControl = <>
    <button type="button" ref={trigger} className="meta-strip-trigger project-trigger"
      title={!open ? "让右侧 AI 导师只读分析外部开源或本机项目" : undefined}
      aria-expanded={open} disabled={stage === "saving"} onClick={() => {
        if (!digest && stage === "idle") configure();
        else if (editing) cancel();
        else setOpen(!open);
      }}>
      {folder}
      项目读码{!open && digest && stage === "idle" && <span className="digest-collapsed-mode"> · {includeFullDigest ? (isDocDigest ? "附带正文" : "附带源码") : "仅索引"}</span>}{!open && stage === "reading" ? " · 读取中" : !open && stage === "preview" ? " · 待确认" : ""}
    </button>
    {!open && stage === "reading" && stop}
  </>;
  const selectedName = digest && formatDisplaySourceRef(digest.sourceType, digest.sourceRef);
  return (
    <div className="project-resources-area" onKeyDown={event => {
      if (event.key !== "Escape" || picking || stage === "saving") return;
      if (stage !== "idle") {
        event.stopPropagation();
        cancel();
      }
    }}>
      <div className="lesson-meta-strip">
        {leading}
        <div className="lesson-meta-triggers">
          {!fileAction && projectControl}
          {resources.length > 0 && <button type="button" className="meta-strip-trigger"
            aria-expanded={resourcesOpen} onClick={() => setResourcesOpen(!resourcesOpen)}>
            <svg className="meta-strip-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <path d="M3 2h6l4 4v8H3zM9 2v4h4M5 9h6M5 11h5"/>
            </svg>
            参考资源 ({resources.length})
            <svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor"><path d="m2 4 4 4 4-4"/></svg>
          </button>}
        </div>
      </div>

      {resourcesOpen && <div className="resource-strip" role="region" aria-label="外部参考资源">
        {resources.map(item => isReadableResource(item) ? (
          <span key={item.url} className="resource-pill-group">
            <a className="resource-pill" href={item.url} target="_blank"
              rel="noopener noreferrer" title={item.note ? item.title + " · " + item.note : item.url}>
              <span className="resource-pill-kind" data-kind={item.kind}>{resourceKindLabels[item.kind]}</span>
              <span className="resource-pill-title">{item.title}</span><span aria-hidden="true">↗</span>
            </a>
            <button
              type="button"
              className="resource-pill-read"
              aria-label={`读取「${item.title}」供导师参考`}
              title="在下方打开并预选该资料，确认后读取"
              disabled={stage === "saving" || stage === "reading"}
              onClick={() => openWithResource(item)}
            >
              读入
            </button>
          </span>
        ) : (
          <a key={item.url} className="resource-pill" href={item.url} target="_blank"
            rel="noopener noreferrer" title={item.note ? item.title + " · " + item.note : item.url}>
            <span className="resource-pill-kind" data-kind={item.kind}>{resourceKindLabels[item.kind]}</span>
            <span className="resource-pill-title">{item.title}</span><span aria-hidden="true">↗</span>
          </a>
        ))}
      </div>}

      <div className={fileAction ? "lesson-read-head" : "project-inline"}>
      {fileAction && <div className="lesson-meta-triggers">{fileAction}{projectControl}</div>}
      {open && (digest || error || notice || appliedGuide || stage !== "idle") && (
        <div ref={panel} className="project-digest-bar" role="region" aria-label="Agent 项目读码">
          {digest && stage !== "preview" && <div className="project-digest-row" role="status">
            <span className="digest-current">{isDocDigest ? "当前文档" : "当前项目"}</span>
            <strong className="project-digest-ref" title={digest.target || digest.sourceRef}>{selectedName}</strong>
            <span className="project-digest-badge">
              {isDocDigest
                ? `${formatKb(digest.totalBytes)} · ${includeFullDigest ? "附带正文" : "仅索引"}`
                : `${digest.files.length} 个文件 · ${formatKb(digest.totalBytes)} · ${includeFullDigest ? "附带源码" : "仅索引"}`}
            </span>
            {stage === "idle" && <ActionMenu label="项目操作">
              <button type="button" onClick={() => configure(true)}>重新同步</button>
              <button type="button" onClick={() => configure()}>切换来源</button>
              <button type="button" className="danger-ghost" onClick={() => { returnToMenu.current = true; setStage("clear"); setNotice(""); setAppliedGuide(""); setError(""); }}>清除缓存</button>
            </ActionMenu>}
          </div>}
          {appliedGuide && stage === "idle" && (
            <div className="digest-applied-guide"
              onMouseEnter={() => setGuideHovered(true)}
              onMouseLeave={() => setGuideHovered(false)}
              onFocus={() => setGuideFocused(true)}
              onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setGuideFocused(false);
              }}>
              <p role="status">
                {isDocDigest ? (
                  <>已接入参考文档 <strong>{appliedGuide}</strong>（默认仅向导师提供索引）。可一键引用正文提问，或在右侧输入 <code>@</code> 点读。</>
                ) : (
                  <>已接入 <strong>{appliedGuide}</strong>（当前仅向导师提供目录与文件索引）。在右侧输入 <code>@</code> 可点读单个文件源码，或直接向导师提问。</>
                )}
              </p>
              <div className="digest-applied-actions">
                {isDocDigest && onReferenceProjectFile && digest?.files[0] && (
                  <button
                    type="button"
                    className="digest-ask-tutor-btn is-primary"
                    onClick={() => handleReferenceFile(digest.files[0].path)}
                  >
                    引用此文档提问
                  </button>
                )}
                {onFocusTutor && (
                  <button type="button" className="digest-ask-tutor-btn" onClick={onFocusTutor}>
                    去向导师提问
                  </button>
                )}
                <button
                  type="button"
                  className="digest-guide-close"
                  aria-label="关闭提示"
                  onClick={() => setAppliedGuide("")}
                >
                  ×
                </button>
              </div>
            </div>
          )}
          {notice && <small role="status">{notice}</small>}
          {error && <p role="alert">{error}</p>}
          {editing && <form className="project-digest-form" onSubmit={runSync}>
            <div className="digest-form-top">
              <strong>{stage === "resync" ? "重新同步" : digest ? "切换来源" : "选择资料来源"}</strong>
              <ol className="digest-steps" aria-label="项目读码步骤">
                <li aria-current="step">1 选择来源</li>
                <li>2 预览确认</li>
                <li>3 向导师提问</li>
              </ol>
            </div>
            {!digest && stage === "choose" && (
              <p className="digest-subtitle">
                {digestBasePath
                  ? "让右侧 AI 导师只读分析外部项目或参考文档，配合当前知识点对照理解。"
                  : "让右侧 AI 导师只读分析外部项目或参考文档，配合本章对照架构与细节。"}
              </p>
            )}
            {stage === "choose" && <>
              <div className="project-digest-kind" role="group" aria-label="资料来源方式">
                {readableResources.length > 0 && <button type="button" disabled={picking} aria-pressed={source === "preset"} onClick={() => select("preset")}>参考资源</button>}
                <button type="button" disabled={picking} aria-pressed={source === "local"} onClick={() => select("local")}>本机目录</button>
                <button type="button" disabled={picking} aria-pressed={source === "custom"} onClick={() => select("custom")}>自定义链接</button>
              </div>
              {source === "preset" ? <>
                <select data-first aria-label="参考资源" title={target} value={target} onChange={e => { setTarget(e.target.value); setError(""); }}>
                  {readableResources.map(item => (
                    <option value={item.url} key={item.url}>
                      {item.title}（{isGithubUrl(item.url) ? "GitHub" : "文档"}）
                    </option>
                  ))}
                </select>
                {selectedPreset?.note?.trim() && (
                  <p className="digest-preset-note">推荐看点：{selectedPreset.note.trim()}</p>
                )}
              </> : <div className="binding-path-row">
                <input required data-first disabled={picking} value={target}
                  aria-label={source === "local" ? "本机只读目录路径" : "GitHub 项目或参考文档链接"}
                  placeholder={source === "local" ? "填写本机目录绝对路径" : "https://github.com/owner/repo 或静态文档 HTTPS 链接"}
                  onChange={e => { setTarget(e.target.value); setError(""); }}/>
                {source === "local" && <button type="button" disabled={picking} onClick={pickLocalFolder}>{picking ? "正在打开…" : "选择文件夹"}</button>}
              </div>}
            </>}
            {target && stage === "resync" && <code className="digest-target-code" title={target}>{formatDisplaySourceRef(kind, target)}</code>}
            {digest ? (
              <p className="digest-impact">
                {kind === "local"
                  ? "仅只读扫描本机目录（最多 12 个文件 / 64 KiB），"
                  : kind === "doc"
                    ? "将联网提取静态网页正文（上限 32 KiB），"
                    : "将联网读取公开 GitHub 项目（最多 12 个文件 / 64 KiB），"}
                先预览，确认使用后才替换当前缓存，默认仅附带索引。
              </p>
            ) : (
              <small className="digest-hint">
                {kind === "local"
                  ? "仅只读扫描本机目录（最多 12 个文件 / 64 KiB），先预览确认后再本机缓存，默认仅附带索引。"
                  : kind === "doc"
                    ? "将联网提取静态网页正文（上限 32 KiB），先预览确认后再本机缓存，默认仅附带索引。"
                    : "将联网读取公开 GitHub 项目（最多 12 个文件 / 64 KiB），先预览确认后再本机缓存，默认仅附带索引。"}
              </small>
            )}
            <div className="actions">
              <button type="button" data-first={stage === "resync" || undefined} disabled={picking} onClick={cancel}>取消</button>
              <button ref={submitBtn} type="submit" className="primary" disabled={!target.trim() || picking}>{error ? "重新读取" : "确认读取"}</button>
            </div>
          </form>}
          {stage === "reading" && <div className="digest-step project-digest-reading">
            <div className="project-digest-reading-main" role="status">
              <span className="project-digest-spinner" aria-hidden="true"/>
              <div className="project-digest-reading-copy">
                <strong>{kind === "doc" ? "正在提取参考文档正文…" : "正在读取项目核心文件…"}</strong>
                <code title={target}>{formatDisplaySourceRef(kind, target)}</code>
              </div>
            </div>
            <div className="actions project-digest-reading-actions">
              <button type="button" onClick={() => {setOpen(false); trigger.current?.focus();}}>收起</button>
              {stop}
            </div>
          </div>}
          {stage === "preview" && preview && <div className="digest-step candidate">
            <header>
              <h3>{folder}{previewKind === "doc" ? "文档预览" : "项目预览"}</h3>
              <small>{previewKind === "local" ? "本机只读目录" : previewKind === "doc" ? "参考文档" : "GitHub 公开项目"}</small>
            </header>
            <div className="candidate-source">
              <strong>{selectedPreset?.title || projectName(previewKind, target)}</strong>
              <small title={target.trim()}>{formatDisplaySourceRef(previewKind, target)}</small>
            </div>
            <div className="candidate-count">
              <strong>{previewKind === "doc" ? "已提取的文档" : "已读取的文件"}</strong>
              <span className="candidate-count-right">
                <small>
                  {previewKind === "doc"
                    ? `正文 ${formatKb(preview.totalBytes)}`
                    : canSelectFiles
                      ? `已选 ${selectedCount} / ${preview.files.length} 个文件 · ${formatKb(selectedBytes)}`
                      : `${preview.files.length} 个文件 · ${formatKb(preview.totalBytes)}`}
                </small>
                {canSelectFiles && !allSelected && (
                  <button
                    type="button"
                    className="candidate-select-all"
                    onClick={() => {
                      setError("");
                      setSelectedPaths(preview.files.map((item) => item.path));
                    }}
                  >
                    全选
                  </button>
                )}
              </span>
            </div>
            {files(preview, canSelectFiles)}
            {canSelectFiles && selectedCount === 0 && (
              <p className="candidate-selection-warn" role="alert">请至少保留 1 个文件</p>
            )}
            <p className="digest-impact">
              {digest ? <>当前仍使用 <strong title={digest.target || digest.sourceRef}>{projectName(digest.sourceType, digest.sourceRef)}</strong>（{includeFullDigest ? (digest.sourceType === "doc" ? "附带正文" : "附带源码") : "仅索引"}）。使用后替换本机缓存并移除旧引用。</>
                : previewKind === "doc" ? "选择「使用此文档」后才会在本机缓存。" : "选择「使用此项目」后才会在本机缓存。"}
              {previewKind === "doc" ? "原网页不变，导师默认仅附带索引。" : "源文件不变，导师默认仅附带索引。"}
            </p>
            <footer>
              <small>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <circle cx="10" cy="10" r="8"/><path d="M10 5v5l3 2"/>
                </svg>
                预览有效期 2 分钟
              </small>
              <div className="actions">
                <button type="button" data-first onClick={cancel}>放弃预览</button>
                <button type="button" className="primary" disabled={canSelectFiles && selectedCount === 0} onClick={commit}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2"><path d="m3 10 5 5 9-10"/></svg>
                  {previewKind === "doc" ? "使用此文档" : "使用此项目"}
                </button>
              </div>
            </footer>
          </div>}
          {stage === "clear" && <div className="digest-step">
            <strong>{isDocDigest ? "清除文档缓存？" : "清除项目缓存？"}</strong><p>移除本机缓存和当前文件引用，不删除源文件，也不会撤回历史对话。</p>
            <div className="actions"><button type="button" data-first onClick={cancel}>返回</button>
              <button type="button" className="danger-ghost" onClick={commit}>确认清除</button></div>
          </div>}
          {stage === "saving" && <span role="status">正在更新缓存…</span>}
          {digest && stage === "idle" && (
            <details className="project-digest-details">
              <summary>{isDocDigest ? "查看已提取文档" : "查看已读文件清单"}</summary>
              <p><span title={digest.target || digest.sourceRef}>{selectedName}</span> · {digest.fetchedAt}</p>
              {files(digest)}
              {onIncludeFullDigestChange && <div className="project-digest-optin-group">
                <label className="project-digest-optin">
                  <input type="checkbox" checked={includeFullDigest} onChange={e => onIncludeFullDigestChange(e.target.checked)}/>
                  {isDocDigest ? "每轮附带文档正文" : "每轮附带全部核心源码摘要"}
                </label>
                <small className="project-digest-optin-hint">
                  {isDocDigest
                    ? "省上下文默认仅传索引；平时建议点击「引用提问」或用 @ 点读文档，需要每轮通读时再勾选。"
                    : "省上下文默认仅传索引；平时建议在右侧用 @ 点读具体文件，需要通读多文件时再勾选。"}
                </small>
              </div>}
            </details>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
