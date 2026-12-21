import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { api, apiUploadBinary, errorMessage } from "./api";
import type { components } from "./schema";

type BundlePreview = components["schemas"]["ZoneBundlePreview"];
export type BundleInstalled = components["schemas"]["ZoneBundleInstalled"];
type BundleConfirmRequest = components["schemas"]["ZoneBundleConfirmRequest"];

const MAX_ZIP_BYTES = 2 * 1024 * 1024;

export interface ZoneBundleImportPanelProps {
  update: () => Promise<void>;
  onInstalled?: (installed: BundleInstalled) => Promise<void> | void;
  openGraph: (zoneId: string) => void;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
}

export function ZoneBundleImportPanel({
  update,
  onInstalled,
  openGraph,
  onClose,
  onBusyChange,
}: ZoneBundleImportPanelProps) {
  const [sourceTab, setSourceTab] = useState<"zip" | "github">("zip");
  const [githubUrl, setGithubUrl] = useState("");
  const [selectedFileName, setSelectedFileName] = useState("");
  const [preview, setPreview] = useState<BundlePreview | null>(null);
  const [conflictMode, setConflictMode] = useState<"upgrade" | "copy">("copy");
  const [importMaterials, setImportMaterials] = useState<boolean | null>(null);
  const [replaceMaterials, setReplaceMaterials] = useState(false);
  const [installed, setInstalled] = useState<BundleInstalled | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [error, setError] = useState("");

  const fileInputRef = useRef<HTMLInputElement>(null);
  const githubInputRef = useRef<HTMLInputElement>(null);
  const previewCardRef = useRef<HTMLDivElement>(null);
  const activeTokenRef = useRef<string | null>(null);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  useEffect(() => {
    activeTokenRef.current = preview?.token ?? null;
  }, [preview]);

  useEffect(() => {
    return () => {
      const token = activeTokenRef.current;
      if (token) {
        void api("/zones/bundles/cancel", { token }).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    if (preview) {
      requestAnimationFrame(() => previewCardRef.current?.focus({ preventScroll: true }));
    }
  }, [preview]);

  useEffect(() => {
    if (sourceTab === "github" && !preview) {
      requestAnimationFrame(() => githubInputRef.current?.focus({ preventScroll: true }));
    }
  }, [sourceTab, preview]);

  function discardPreviewSilently(token?: string | null) {
    if (!token) return;
    void api("/zones/bundles/cancel", { token }).catch(() => {});
  }

  function switchTab(nextTab: "zip" | "github") {
    if (busy || nextTab === sourceTab) return;
    setError("");
    if (preview) {
      discardPreviewSilently(preview.token);
      setPreview(null);
    }
    setSourceTab(nextTab);
  }

  async function handleZipFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Reset input value so re-selecting the same file after error/cancel fires onChange again.
    event.target.value = "";
    if (!file || busy) return;
    setError("");
    setInstalled(null);
    setSelectedFileName(file.name);

    if (file.size === 0) {
      setError("所选文件为空，请选择有效的 .zip 专区包。");
      return;
    }
    if (file.size > MAX_ZIP_BYTES) {
      setError("上传的专区包超过 2 MiB 上限，请精简后再试。");
      return;
    }

    if (preview) {
      discardPreviewSilently(preview.token);
      setPreview(null);
    }

    setBusy(true);
    setBusyLabel("正在校验并解析专区包…");
    try {
      const loaded: BundlePreview = await apiUploadBinary("/zones/bundles/preview/zip", file);
      setPreview(loaded);
      setConflictMode("copy");
      setReplaceMaterials(false);
      setImportMaterials(null);
    } catch (cause) {
      setError(errorMessage(cause, "专区包解析失败，请确认文件格式有效。"));
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  }

  async function handleGithubPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const trimmed = githubUrl.trim();
    if (!trimmed) {
      setError("请粘贴公开 GitHub 仓库或子目录链接。");
      return;
    }
    setError("");
    setInstalled(null);
    if (preview) {
      discardPreviewSilently(preview.token);
      setPreview(null);
    }
    setBusy(true);
    setBusyLabel("正在从 GitHub 拉取并校验专区包…");
    try {
      const loaded: BundlePreview = await api(
        "/zones/bundles/preview/github",
        { url: trimmed },
        "POST",
        { timeoutMs: 35_000 },
      );
      setPreview(loaded);
      setConflictMode("copy");
      setReplaceMaterials(false);
      setImportMaterials(null);
    } catch (cause) {
      setError(errorMessage(cause, "无法从该 GitHub 链接读取专区包，请核对仓库地址与路径。"));
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  }

  async function handleConfirm() {
    if (!preview || busy) return;
    setBusy(true);
    setBusyLabel("正在原子安装专区与课程…");
    setError("");
    try {
      const mode: BundleConfirmRequest["mode"] =
        preview.conflict === "existing_custom"
          ? conflictMode
          : preview.conflict === "builtin"
            ? "copy"
            : "auto";
      const payload: BundleConfirmRequest = { token: preview.token, mode, importMaterials, replaceMaterials: mode === "upgrade" && !!importMaterials && replaceMaterials };
      const result: BundleInstalled = await api("/zones/bundles/confirm", payload);
      activeTokenRef.current = null;
      setPreview(null);
      if (onInstalled) {
        await onInstalled(result);
      } else {
        await update();
      }
      setInstalled(result);
      setGithubUrl("");
      setSelectedFileName("");
    } catch (cause) {
      setError(errorMessage(cause, "专区包安装失败，请重新预览后重试。"));
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  }

  async function handleCancelPreview() {
    if (!preview || busy) return;
    const token = preview.token;
    setBusy(true);
    setError("");
    try {
      await api("/zones/bundles/cancel", { token });
    } catch {
      /* best effort cancel */
    } finally {
      activeTokenRef.current = null;
      setPreview(null);
      setSelectedFileName("");
      setBusy(false);
    }
  }

  function handleClosePanel() {
    if (busy) return;
    if (preview) {
      discardPreviewSilently(preview.token);
      activeTokenRef.current = null;
      setPreview(null);
    }
    onClose();
  }

  const manifestTags = preview?.manifest.tags ?? [];
  const externalLinks = preview
    ? [
        preview.manifest.homepage ? { label: "专区主页", url: preview.manifest.homepage } : null,
        preview.manifest.repository && preview.manifest.repository !== preview.manifest.homepage
          ? { label: "源码仓库", url: preview.manifest.repository }
          : null,
      ].filter((item): item is { label: string; url: string } => item !== null)
    : [];

  return (
    <section className="content-import-panel bundle-import-panel" aria-label="导入专区包">
      <div className="content-import-head">
        <div>
          <h2>导入专区包</h2>
          <p className="bundle-import-sub">
            从本地 <code>.zip</code> 压缩包或公开 GitHub 仓库一键导入学习专区，先只读预览再确认安装。
          </p>
        </div>
        <button type="button" disabled={busy} onClick={handleClosePanel}>收起</button>
      </div>

      <div className="bundle-import-tabs" role="group" aria-label="专区包导入方式">
        <button
          type="button"
          aria-pressed={sourceTab === "zip"}
          disabled={busy}
          onClick={() => switchTab("zip")}
        >
          上传 .zip 专区包
        </button>
        <button
          type="button"
          aria-pressed={sourceTab === "github"}
          disabled={busy}
          onClick={() => switchTab("github")}
        >
          粘贴 GitHub 链接
        </button>
      </div>

      {sourceTab === "zip" && (
        <div className="bundle-import-source-box">
          <label className="bundle-import-file-label">
            <span>选择 .zip 专区包（≤ 2 MiB）</span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,application/zip"
              disabled={busy}
              onChange={(event) => void handleZipFileChange(event)}
            />
          </label>
          <p className="bundle-import-hint">
            支持 DevLearn 导出的 <code>.devlearn-zone.zip</code> 标准压缩包，上传后会自动完成完整性与 SHA-256 校验。
            {selectedFileName && (
              <>
                {" "}已选择：<code>{selectedFileName}</code>
              </>
            )}
          </p>
        </div>
      )}

      {sourceTab === "github" && (
        <form className="bundle-import-github-form" onSubmit={(event) => void handleGithubPreview(event)}>
          <label>
            公开 GitHub 仓库或子目录链接
            <div className="bundle-import-github-row">
              <input
                ref={githubInputRef}
                type="url"
                className="settings-mono-input"
                required
                disabled={busy}
                spellCheck={false}
                value={githubUrl}
                placeholder="https://github.com/owner/repo 或 /tree/main/zones/xxx"
                onChange={(event) => setGithubUrl(event.target.value)}
              />
              <button type="submit" className="primary" disabled={busy}>
                拉取并预览
              </button>
            </div>
          </label>
          <p className="bundle-import-hint">
            仅从受信任的 GitHub 公开仓库读取白名单文件（<code>bundle.json</code>、图谱、微课与课程），单包上限 4 MiB。
          </p>
        </form>
      )}

      {busy && busyLabel && (
        <p className="bundle-import-loading" role="status">{busyLabel}</p>
      )}

      {error && <p className="bundle-import-error" role="alert">{error}</p>}

      {preview && (
        <div
          className="bundle-import-preview"
          tabIndex={-1}
          ref={previewCardRef}
          aria-label="专区包只读预览"
        >
          <div className="bundle-export-summary">
            <div className="bundle-export-title-row">
              <strong>{preview.manifest.title}</strong>
              <span className="bundle-export-zone-id">{preview.manifest.zoneId}</span>
              <span className="bundle-import-version">v{preview.manifest.version}</span>
              <span className="content-badge" data-kind={preview.sourceKind === "github" ? "code" : "custom"}>
                {preview.sourceKind === "github" ? "GitHub 仓库" : "本地 ZIP"}
              </span>
            </div>
            {preview.manifest.summary && (
              <p className="bundle-export-desc">{preview.manifest.summary}</p>
            )}
            <div className="bundle-import-meta-line">
              <span>作者：{preview.manifest.author}</span>
              <span>协议：{preview.manifest.license}</span>
              <span className="bundle-import-source-ref">来源：{preview.sourceRef}</span>
            </div>
            {(manifestTags.length > 0 || externalLinks.length > 0) && (
              <div className="bundle-import-tags-row">
                {manifestTags.map((tag) => (
                  <span key={tag} className="bundle-import-tag">#{tag}</span>
                ))}
                {externalLinks.map((link) => (
                  <a
                    key={link.url}
                    className="bundle-import-link"
                    href={link.url}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {link.label}
                  </a>
                ))}
              </div>
            )}
            <dl className="bundle-export-metrics">
              <div>
                <dt>知识点</dt>
                <dd>{preview.nodeCount} 个</dd>
              </div>
              <div>
                <dt>含微课正文</dt>
                <dd>{preview.notedNodeCount} 个</dd>
              </div>
              <div>
                <dt>包含课程</dt>
                <dd>{preview.courses.length} 门</dd>
              </div>
            </dl>
          </div>

          {preview.courses.length > 0 && (
            <div className="bundle-import-courses">
              <h3>包含的已发布课程</h3>
              <ul className="bundle-import-course-list">
                {preview.courses.map((course) => (
                  <li key={course.id}>
                    <strong>{course.title}</strong>
                    <small>
                      {course.id} · v{course.version} · {course.lessonCount} 章
                      {course.hasPythonExercise ? " · 含 Python 代码题" : ""}
                    </small>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {preview.pythonExerciseCount > 0 && (
            <p className="bundle-export-python-note" role="note">
              此专区包包含 {preview.pythonExerciseCount} 道外部 Python 代码自测题；导入后不会自动执行任何代码，学习时须显式确认来源可信才会运行。
            </p>
          )}

          {preview.notedNodeCount > 0 && (
            <fieldset className="bundle-import-conflict" disabled={busy}>
              <legend>如何处理正文和链接？旧包可能含私人内容，教材可分享并供导师读取。</legend>
              {[true, false].map((include) => (
                <label className="bundle-import-radio" key={String(include)}>
                  <input type="radio" name="bundle-materials" checked={importMaterials === include}
                    onChange={() => { setImportMaterials(include); setReplaceMaterials(false); }} />
                  <span>{include ? "作为教材导入正文和链接" : "仅导入结构与课程"}</span>
                </label>
              ))}
            </fieldset>
          )}

          {preview.conflict === "existing_custom" && (
            <fieldset className="bundle-import-conflict">
              <legend>
                本地已存在同 ID 专区（{preview.existingTitle ?? preview.manifest.zoneId}
                {preview.existingVersion ? ` · v${preview.existingVersion}` : ""}），请选择导入方式
              </legend>
              <label className="bundle-import-radio">
                <input
                  type="radio"
                  name="bundle-conflict-mode"
                  value="upgrade"
                  checked={conflictMode === "upgrade"}
                  disabled={busy || preview.removedNotes.length > 0}
                  onChange={() => setConflictMode("upgrade")}
                />
                <span>覆盖升级（保留已有章节进度与个人标签）</span>
              </label>
              <label className="bundle-import-radio">
                <input
                  type="radio"
                  name="bundle-conflict-mode"
                  value="copy"
                  checked={conflictMode === "copy"}
                  disabled={busy}
                  onChange={() => { setConflictMode("copy"); setReplaceMaterials(false); }}
                />
                <span>另存为新专区副本</span>
              </label>
              {preview.removedNotes.length > 0 && <p role="alert">
                升级会移除 {preview.removedNotes.length} 个有教材或笔记的节点（{preview.removedNotes.join("、")}），请另存副本。
              </p>}
              {importMaterials && conflictMode === "upgrade" && preview.conflictingNotes.length > 0 && <>
                <p>以下 {preview.conflictingNotes.length} 个节点的教材有差异，默认保留本地内容。{preview.conflictingNotes.join("、")}</p>
                <label className="bundle-import-radio">
                  <input type="checkbox" checked={replaceMaterials} disabled={busy}
                    onChange={(event) => setReplaceMaterials(event.target.checked)} />
                  <span>用包内正文和参考资料替换上述本地教材，保留我的笔记</span>
                </label>
              </>}
            </fieldset>
          )}

          {preview.conflict === "builtin" && (
            <p className="bundle-import-info-note" role="note">
              与内置专区「{preview.existingTitle ?? preview.manifest.zoneId}」同名；导入时将自动另存为新的自定义专区副本，不会覆盖内置专区与内置课程。
            </p>
          )}

          <div className="actions bundle-import-actions">
            <button type="button" className="primary" disabled={busy || (preview.notedNodeCount > 0 && importMaterials === null)} onClick={() => void handleConfirm()}>
              确认导入专区
            </button>
            <button type="button" disabled={busy} onClick={() => void handleCancelPreview()}>
              取消
            </button>
          </div>
        </div>
      )}

      {installed && (
        <div className="bundle-import-success" role="status">
          <div className="bundle-import-success-text">
            <strong>
              {installed.upgraded ? "专区已升级" : "专区已导入"}：{installed.title}
            </strong>
            <small>
              {installed.zoneId} · v{installed.version} · {installed.nodeCount} 个知识点 · {installed.notedNodeCount} 篇微课 · {installed.courseIds.length} 门课程
            </small>
          </div>
          <button
            type="button"
            className="primary"
            onClick={() => openGraph(installed.zoneId)}
          >
            立即进入图谱
          </button>
        </div>
      )}
    </section>
  );
}
