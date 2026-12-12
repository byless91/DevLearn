import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, apiBlob, errorMessage } from "./api";
import type { components } from "./schema";

type ExportSummary = components["schemas"]["ZoneBundleExportSummary"];
type ExportRequest = components["schemas"]["ZoneBundleExportRequest"];

const LICENSE_PRESETS = ["CC-BY-4.0", "MIT", "Apache-2.0"] as const;

export interface ZoneBundleExportDialogProps {
  zoneId: string | null;
  onClose: () => void;
}

export function ZoneBundleExportDialog({ zoneId, onClose }: ZoneBundleExportDialogProps) {
  const [summary, setSummary] = useState<ExportSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [retryTick, setRetryTick] = useState(0);

  const [author, setAuthor] = useState("DevLearn 创作者");
  const [license, setLicense] = useState("CC-BY-4.0");
  const [version, setVersion] = useState("1.0.0");
  const [homepage, setHomepage] = useState("");
  const [includeNodeNotes, setIncludeNodeNotes] = useState(false);
  const [selectedCourseIds, setSelectedCourseIds] = useState<string[]>([]);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [exportNotice, setExportNotice] = useState("");

  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!zoneId) {
      setSummary(null);
      setLoadError("");
      setExportError("");
      setExportNotice("");
      return;
    }
    let current = true;
    setLoading(true);
    setLoadError("");
    setExportError("");
    setExportNotice("");
    setSummary(null);
    requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));

    void api(`/zones/${zoneId}/bundle/summary`)
      .then((loaded: ExportSummary) => {
        if (!current) return;
        setSummary(loaded);
        setVersion(loaded.version);
        setIncludeNodeNotes(false);
        setSelectedCourseIds(loaded.courses.map((item) => item.id));
      })
      .catch((cause) => {
        if (!current) return;
        setLoadError(errorMessage(cause, "无法读取专区导出摘要，请重试。"));
      })
      .finally(() => {
        if (current) setLoading(false);
      });

    return () => {
      current = false;
    };
  }, [zoneId, retryTick]);

  useEffect(() => {
    if (!zoneId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !exporting) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoneId, exporting, onClose]);

  if (!zoneId) return null;

  function toggleCourse(courseId: string) {
    setSelectedCourseIds((previous) =>
      previous.includes(courseId)
        ? previous.filter((id) => id !== courseId)
        : [...previous, courseId],
    );
  }

  async function handleExport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!zoneId || !summary || exporting) return;
    const trimmedAuthor = author.trim();
    const trimmedLicense = license.trim();
    const trimmedVersion = version.trim();
    const trimmedHomepage = homepage.trim();
    if (!trimmedAuthor) {
      setExportError("请填写作者署名。");
      return;
    }
    if (!trimmedLicense) {
      setExportError("请填写共享协议。");
      return;
    }
    if (trimmedVersion && !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(trimmedVersion)) {
      setExportError("版本号需为 x.y.z 格式（例如 1.0.0）。");
      return;
    }

    setExporting(true);
    setExportError("");
    setExportNotice("");
    try {
      const isGithub = /^https:\/\/github\.com\//i.test(trimmedHomepage);
      const payload: ExportRequest = {
        author: trimmedAuthor,
        license: trimmedLicense,
        version: trimmedVersion || summary.version,
        homepage: trimmedHomepage || null,
        repository: isGithub ? trimmedHomepage : null,
        includeNodeNotes,
        courseIds: selectedCourseIds,
      };
      const { blob, filename } = await apiBlob(`/zones/${zoneId}/bundle/export`, payload);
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
      setExportNotice(`已生成并开始下载 ${filename}`);
    } catch (cause) {
      setExportError(errorMessage(cause, "专区包导出失败，请稍后重试。"));
    } finally {
      setExporting(false);
    }
  }

  const selectedPythonCourses = summary
    ? summary.courses.filter((item) => selectedCourseIds.includes(item.id) && item.hasPythonExercise).length
    : 0;

  return (
    <div
      className="app-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !exporting) onClose();
      }}
    >
      <div className="app-dialog is-bundle-export" role="dialog" aria-modal="true" aria-label="导出专区包">
        <header className="app-dialog-header">
          <h2 ref={headingRef} tabIndex={-1}>导出专区包</h2>
          <button type="button" disabled={exporting} onClick={onClose}>关闭</button>
        </header>

        {loading && !summary && (
          <p className="bundle-export-loading" role="status">正在统计专区资产…</p>
        )}

        {loadError && !summary && (
          <div className="bundle-export-load-error" role="alert">
            <p>{loadError}</p>
            <div className="actions">
              <button type="button" onClick={() => setRetryTick((value) => value + 1)}>重试读取摘要</button>
              <button type="button" onClick={onClose}>关闭</button>
            </div>
          </div>
        )}

        {summary && (
          <form className="settings-dialog-form bundle-export-form" onSubmit={(event) => void handleExport(event)}>
            <div className="bundle-export-summary">
              <div className="bundle-export-title-row">
                <strong>{summary.title}</strong>
                <span className="bundle-export-zone-id">{summary.zoneId}</span>
              </div>
              {summary.summary && <p className="bundle-export-desc">{summary.summary}</p>}
              <dl className="bundle-export-metrics">
                <div>
                  <dt>知识点</dt>
                  <dd>{summary.nodeCount} 个</dd>
                </div>
                <div>
                  <dt>含微课正文</dt>
                  <dd>{summary.notedNodeCount} 个</dd>
                </div>
                <div>
                  <dt>已发布课程</dt>
                  <dd>{summary.courses.length} 门</dd>
                </div>
              </dl>
            </div>

            <fieldset className="bundle-export-courses">
              <legend>打包的已发布课程（未发布草稿不导出）</legend>
              {summary.courses.length === 0 ? (
                <p className="bundle-export-empty">当前没有可导出的已发布课程。</p>
              ) : (
                <ul className="bundle-export-course-list">
                  {summary.courses.map((item) => {
                    const checked = selectedCourseIds.includes(item.id);
                    return (
                      <li key={item.id}>
                        <label className="skill-toggle bundle-export-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={exporting}
                            onChange={() => toggleCourse(item.id)}
                          />
                          <span className="bundle-export-course-meta">
                            <strong>{item.title}</strong>
                            <small>
                              版本 {item.version} · {item.lessonCount} 章
                              {item.hasPythonExercise ? " · 含 Python 代码题" : ""}
                            </small>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              {selectedPythonCourses > 0 && summary.pythonExerciseCount > 0 && (
                <p className="bundle-export-python-note">
                  所选课程含 Python 代码自测题（共 {summary.pythonExerciseCount} 道）；他人导入后须显式确认才会运行代码。
                </p>
              )}
            </fieldset>

            <label className="skill-toggle bundle-export-notes-toggle">
              <input
                type="checkbox"
                checked={includeNodeNotes}
                disabled={exporting}
                onChange={(event) => setIncludeNodeNotes(event.target.checked)}
              />
              <span>
                包含知识点微课正文与参考资料（{summary.notedNodeCount} 个节点）
              </span>
            </label>
            <p className="bundle-export-empty">
              {includeNodeNotes
                ? "将包含个人修改、导师摘记与自定义链接。分享前请检查正文和参考资料。"
                : "不含微课正文与参考资料。已发布课程按上方选择导出。"}
            </p>

            <div className="settings-two-col">
              <label>
                作者署名
                <input
                  type="text"
                  required
                  maxLength={80}
                  disabled={exporting}
                  value={author}
                  placeholder="例如：DevLearn 创作者"
                  onChange={(event) => setAuthor(event.target.value)}
                />
              </label>
              <label>
                版本号
                <input
                  type="text"
                  className="settings-mono-input"
                  required
                  maxLength={24}
                  disabled={exporting}
                  spellCheck={false}
                  value={version}
                  placeholder="1.0.0"
                  onChange={(event) => setVersion(event.target.value)}
                />
              </label>
            </div>

            <div className="bundle-export-license-field">
              <label>
                共享协议
                <input
                  type="text"
                  className="settings-mono-input"
                  required
                  maxLength={64}
                  disabled={exporting}
                  spellCheck={false}
                  value={license}
                  placeholder="CC-BY-4.0 或 MIT"
                  onChange={(event) => setLicense(event.target.value)}
                />
              </label>
              <div className="settings-model-chips" role="group" aria-label="常用共享协议预设">
                {LICENSE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="settings-model-chip"
                    aria-pressed={license === preset}
                    disabled={exporting}
                    onClick={() => setLicense(preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <label>
              仓库主页（可选）
              <input
                type="url"
                className="settings-mono-input"
                maxLength={512}
                disabled={exporting}
                spellCheck={false}
                value={homepage}
                placeholder="https://github.com/owner/repo"
                onChange={(event) => setHomepage(event.target.value)}
              />
            </label>

            <div className="bundle-export-privacy" role="note">
              <strong>导出范围</strong>
              <p>{summary.privacyNotice}</p>
            </div>

            {exportError && <p role="alert">{exportError}</p>}
            {exportNotice && <p className="bundle-export-status" role="status">{exportNotice}</p>}

            <div className="actions bundle-export-actions">
              <button type="submit" className="primary" disabled={exporting}>
                {exporting ? "正在打包…" : "下载专区包（.zip）"}
              </button>
              <button type="button" disabled={exporting} onClick={onClose}>
                取消
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
