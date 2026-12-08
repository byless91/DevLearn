import { useState, type FormEvent, type ReactNode } from "react";
import { api, errorMessage } from "./api";
import type { components } from "./schema";

export type CourseResource = components["schemas"]["CourseResource"];
export type ProjectDigest = components["schemas"]["ProjectDigestView"];
type FolderSelection = components["schemas"]["FolderSelection"];

export const resourceKindLabels: Record<CourseResource["kind"], string> = {
  github: "GitHub",
  video: "视频",
  doc: "文档",
};

export function inferResourceKind(url: string): CourseResource["kind"] {
  const lower = url.trim().toLowerCase();
  if (/^https:\/\/(?:www\.)?github\.com\//.test(lower)) return "github";
  if (/^https:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|bilibili\.com|vimeo\.com)\//.test(lower)) return "video";
  return "doc";
}

function formatKb(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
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

function formatSyncTargetLabel(kind: "github" | "local", rawTarget: string): string {
  const clean = rawTarget.trim();
  if (kind === "github") {
    try {
      const parsed = new URL(clean);
      if (/^(?:www\.)?github\.com$/i.test(parsed.hostname)) {
        const segments = parsed.pathname.split("/").filter(Boolean);
        if (segments.length >= 2) {
          const owner = segments[0];
          const repo = segments[1].replace(/\.git$/i, "");
          if ((segments[2] === "tree" || segments[2] === "blob") && segments.length >= 5) {
            return `${owner}/${repo}/${segments.slice(4).join("/")}`;
          }
          return `${owner}/${repo}`;
        }
      }
    } catch {
      // Fall through to trimmed fallback when URL parsing fails.
    }
    return clean.replace(/[\\/]+$/, "") || clean;
  }
  return formatDisplaySourceRef("local", clean);
}

interface DigestNotice {
  kind: "success" | "info";
  title: string;
  titleTooltip?: string;
  detail?: string;
}

interface SyncingTarget {
  kind: "github" | "local";
  label: string;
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
  onDigestChange: (digest: ProjectDigest | null) => void;
}

export function ProjectResourcesPanel({
  projectId,
  digestBasePath,
  resources,
  digest,
  includeFullDigest = false,
  onIncludeFullDigestChange,
  leading,
  onDigestChange,
}: ProjectResourcesPanelProps) {
  const basePath = digestBasePath ?? `/projects/${projectId}`;
  const firstGithub = resources.find((item) => item.kind === "github")?.url ?? "";
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [digestOpen, setDigestOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [syncKind, setSyncKind] = useState<"github" | "local">(firstGithub ? "github" : "local");
  const [target, setTarget] = useState(firstGithub);
  const [busy, setBusy] = useState(false);
  const [syncingTarget, setSyncingTarget] = useState<SyncingTarget | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<DigestNotice | null>(null);
  const isSyncing = busy && syncingTarget !== null;

  async function runSync(kind: "github" | "local", rawTarget: string) {
    const clean = rawTarget.trim();
    if (!clean) {
      setDigestOpen(true);
      setNotice(null);
      setError(kind === "github" ? "请填写 GitHub 项目链接。" : "请填写本机项目目录的绝对路径。");
      return;
    }
    setSyncingTarget({ kind, label: formatSyncTargetLabel(kind, clean) });
    setBusy(true);
    setDigestOpen(true);
    setError("");
    setNotice(null);
    try {
      const updated: ProjectDigest = await api(
        `${basePath}/digest/sync`,
        { kind, target: clean },
        "POST",
        { timeoutMs: 35_000 },
      );
      onDigestChange(updated);
      setPanelOpen(false);
      setDigestOpen(true);
      const sourceKindLabel = updated.sourceType === "github" ? "开源项目" : "本机目录";
      const displayRef = formatDisplaySourceRef(updated.sourceType, updated.sourceRef);
      setNotice({
        kind: "success",
        title: `已成功读取${sourceKindLabel}「${displayRef}」· 共 ${updated.files.length} 个核心文件（${formatKb(updated.totalBytes)}）`,
        titleTooltip: updated.sourceRef,
        detail: "右侧 AI 导师已接入目录索引，可直接提问，或在右侧输入框输入 @文件名 点读具体源码。",
      });
    } catch (cause) {
      setDigestOpen(true);
      setError(errorMessage(cause, "读取项目失败，请重试"));
    } finally {
      setBusy(false);
      setSyncingTarget(null);
    }
  }

  async function pickLocalFolder() {
    if (picking || busy) return;
    setPicking(true);
    setError("");
    try {
      const selection: FolderSelection = await api("/workspaces/folder-picker", {});
      if (selection.path !== null) {
        setSyncKind("local");
        setTarget(selection.path);
      }
    } catch (cause) {
      setError(errorMessage(cause, "无法打开文件夹选择器，请手动粘贴绝对路径"));
    } finally {
      setPicking(false);
    }
  }

  async function clearDigest() {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice(null);
    try {
      await api(`${basePath}/digest`, {}, "DELETE");
      onDigestChange(null);
      setNotice({
        kind: "info",
        title: "已清除本项目源码读取缓存。",
        detail: "如需重新让 AI 导师结合项目源码讲解，可随时重新读取 GitHub 项目或本机目录。",
      });
    } catch (cause) {
      setError(errorMessage(cause, "清除缓存失败，请重试"));
    } finally {
      setBusy(false);
    }
  }

  function submitForm(event: FormEvent) {
    event.preventDefault();
    void runSync(syncKind, target);
  }

  return (
    <div className="project-resources-area">
      <div className="lesson-meta-strip">
        {leading}
        <div className="lesson-meta-triggers">
          {resources.length > 0 && (
            <button
              type="button"
              className="meta-strip-trigger"
              aria-expanded={resourcesOpen}
              onClick={() => setResourcesOpen((value) => !value)}
            >
              <svg
                className="meta-strip-icon"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3.2 2.4h6.6l3 3v8.2H3.2z" />
                <path d="M9.8 2.4v3h3" />
                <path d="M5.6 8.6h4.8M5.6 11h3.2" />
              </svg>
              <span>参考资源 ({resources.length})</span>
              <span className="meta-strip-caret" aria-hidden="true">{resourcesOpen ? "▴" : "▾"}</span>
            </button>
          )}
          <button
            type="button"
            className={"meta-strip-trigger" + (isSyncing ? " is-busy" : digest ? " is-synced" : "")}
            aria-expanded={digestOpen}
            onClick={() => {
              setDigestOpen((value) => !value);
              setError("");
            }}
          >
            {isSyncing ? (
              <>
                <span className="project-digest-spinner is-inline" aria-hidden="true" />
                <span>正在读取项目…</span>
              </>
            ) : digest ? (
              <>
                <i className="meta-strip-dot" aria-hidden="true" />
                <span>已读 {digest.files.length} 文件</span>
              </>
            ) : (
              <>
                <svg
                  className="meta-strip-icon"
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5.4 5 2.4 8l3 3" />
                  <path d="M10.6 5 13.6 8l-3 3" />
                  <path d="M8.8 3.6 7.2 12.4" />
                </svg>
                <span>项目读码</span>
              </>
            )}
            <span className="meta-strip-caret" aria-hidden="true">{digestOpen ? "▴" : "▾"}</span>
          </button>
        </div>
      </div>

      {resourcesOpen && resources.length > 0 && (
        <div className="resource-strip" role="region" aria-label="外部参考资源">
          {resources.map((item) => (
            <a
              key={item.url}
              className="resource-pill"
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              title={item.note ? `${item.title} · ${item.note}` : item.url}
            >
              <span className="resource-pill-kind" data-kind={item.kind}>{resourceKindLabels[item.kind]}</span>
              <span className="resource-pill-title">{item.title}</span>
              <span className="resource-pill-ext" aria-hidden="true">↗</span>
            </a>
          ))}
        </div>
      )}

      {digestOpen && (
        <div className="project-digest-bar" role="region" aria-label="Agent 项目读码">
          {busy && syncingTarget && (
            <div className="project-digest-feedback is-loading" role="status" aria-live="polite">
              <span className="project-digest-spinner" aria-hidden="true" />
              <div className="project-digest-feedback-body">
                <strong>
                  {syncingTarget.kind === "github"
                    ? `正在读取开源项目「${syncingTarget.label}」…`
                    : `正在读取本机目录「${syncingTarget.label}」…`}
                </strong>
                <p>正在拉取目录结构与核心源码，通常需要几秒，请稍候…</p>
              </div>
            </div>
          )}

          {error && (
            <div className="project-digest-feedback is-error" role="alert">
              <svg
                className="project-digest-feedback-icon"
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="8" cy="8" r="6.2" />
                <path d="M8 4.8v3.6" />
                <circle cx="8" cy="11.2" r="0.6" fill="currentColor" stroke="none" />
              </svg>
              <div className="project-digest-feedback-body">
                <strong>{error}</strong>
              </div>
              <button
                type="button"
                className="project-digest-feedback-dismiss"
                aria-label="关闭提示"
                onClick={() => setError("")}
              >
                ×
              </button>
            </div>
          )}

          {notice && (
            <div
              className={"project-digest-feedback " + (notice.kind === "success" ? "is-success" : "is-info")}
              role="status"
              aria-live="polite"
            >
              {notice.kind === "success" ? (
                <svg
                  className="project-digest-feedback-icon"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="8" r="6.2" />
                  <path d="m5.4 8.2 1.8 1.8 3.6-3.8" />
                </svg>
              ) : (
                <svg
                  className="project-digest-feedback-icon"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="8" r="6.2" />
                  <path d="M8 7.4v3.4" />
                  <circle cx="8" cy="5.2" r="0.6" fill="currentColor" stroke="none" />
                </svg>
              )}
              <div className="project-digest-feedback-body">
                <strong title={notice.titleTooltip}>{notice.title}</strong>
                {notice.detail && <p>{notice.detail}</p>}
              </div>
              <button
                type="button"
                className="project-digest-feedback-dismiss"
                aria-label="关闭提示"
                onClick={() => setNotice(null)}
              >
                ×
              </button>
            </div>
          )}

          <div className="project-digest-row">
            {digest ? (
              <>
                <span className="project-digest-badge">
                  已读取 {digest.files.length} 个文件
                </span>
                <span className="project-digest-size">{formatKb(digest.totalBytes)}</span>
                <span className="project-digest-ref" title={digest.sourceRef}>
                  {digest.sourceType === "github" ? "GitHub" : "本机只读"} · {formatDisplaySourceRef(digest.sourceType, digest.sourceRef)}
                </span>
                <div className="project-digest-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const retryTarget = digest.sourceType === "github"
                        ? (target.startsWith("https://github.com/")
                          ? target
                          : firstGithub || `https://github.com/${digest.sourceRef}`)
                        : digest.sourceRef;
                      void runSync(digest.sourceType, retryTarget);
                    }}
                  >
                    {busy ? "正在同步…" : "重新同步"}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    aria-expanded={panelOpen}
                    disabled={busy}
                    onClick={() => { setPanelOpen((value) => !value); setError(""); }}
                  >
                    切换来源
                  </button>
                  <button type="button" className="danger-ghost" disabled={busy} onClick={() => void clearDigest()}>
                    清除缓存
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="project-digest-actions">
                  {firstGithub ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runSync("github", firstGithub)}
                    >
                      {busy ? "正在读取项目…" : "让 Agent 读取项目"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-expanded={panelOpen}
                      disabled={busy}
                      onClick={() => { setPanelOpen((value) => !value); setError(""); }}
                    >
                      让 Agent 读取项目
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-ghost"
                    aria-expanded={panelOpen}
                    disabled={busy}
                    onClick={() => {
                      setPanelOpen((value) => !value);
                      if (!panelOpen && !target && firstGithub) {
                        setSyncKind("github");
                        setTarget(firstGithub);
                      }
                      setError("");
                    }}
                  >
                    {panelOpen ? "收起项目来源" : "读取本机目录 / 自定义链接"}
                  </button>
                </div>
              </>
            )}
          </div>

          {panelOpen && (
            <form className="project-digest-form" onSubmit={submitForm}>
              <div className="project-digest-kind" role="group" aria-label="项目来源方式">
                <button
                  type="button"
                  aria-pressed={syncKind === "github"}
                  onClick={() => {
                    setSyncKind("github");
                    if (!target && firstGithub) setTarget(firstGithub);
                    setError("");
                  }}
                >
                  GitHub 公开链接
                </button>
                <button
                  type="button"
                  aria-pressed={syncKind === "local"}
                  onClick={() => {
                    setSyncKind("local");
                    if (target.startsWith("https://")) setTarget("");
                    setError("");
                  }}
                >
                  本机只读目录
                </button>
              </div>
              <label>
                {syncKind === "github" ? "GitHub 项目或子目录链接" : "本机只读目录路径"}
                <div className="binding-path-row">
                  <input
                    required
                    disabled={busy}
                    value={target}
                    placeholder={syncKind === "github" ? "https://github.com/owner/repo" : "例如 D:\\projects\\demo"}
                    onChange={(e) => { setTarget(e.target.value); setError(""); }}
                  />
                  {syncKind === "local" && (
                    <button type="button" disabled={busy || picking} onClick={() => void pickLocalFolder()}>
                      {picking ? "正在打开…" : "选择文件夹"}
                    </button>
                  )}
                </div>
              </label>
              <div className="actions">
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? "正在精选核心文件…" : "开始读取项目"}
                </button>
                <button type="button" disabled={busy} onClick={() => setPanelOpen(false)}>取消</button>
              </div>
            </form>
          )}

          {digest && onIncludeFullDigestChange && (
            <div className="project-digest-mode">
              <label className="project-digest-optin">
                <input
                  type="checkbox"
                  checked={includeFullDigest}
                  onChange={(event) => onIncludeFullDigestChange(event.target.checked)}
                />
                <span>每轮附带全部核心源码摘要</span>
              </label>
              <small className="project-digest-hint">
                默认仅注入目录树与文件索引；需细读具体源码时可在右侧输入 @文件名 点读
              </small>
            </div>
          )}

          {digest && (
            <details className="project-digest-details">
              <summary>查看已读文件清单（{digest.files.length} 个文件 · 同步于 {digest.fetchedAt.replace("T", " ").replace("Z", " UTC")}）</summary>
              <ul className="project-digest-files">
                {digest.files.map((item) => (
                  <li key={item.path}>
                    <code>{item.path}</code>
                    <span className="project-digest-meta">{item.reason} · {formatKb(item.bytes)}</span>
                  </li>
                ))}
              </ul>
              {digest.tree && (
                <details className="project-digest-tree">
                  <summary>精简目录树</summary>
                  <pre>{digest.tree}</pre>
                </details>
              )}
            </details>
          )}
        </div>
      )}
    </div>
  );
}
