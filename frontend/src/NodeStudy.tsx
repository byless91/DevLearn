import { useEffect, useRef, useState } from "react";
import { useUnsavedEdits, type EditGuard } from "./useHashRoute";
import { api, ApiError } from "./api";
import { LessonReading, ReadingSelectionPopover, useReadingSelectionAsk } from "./LessonReading";
import {
  ProjectResourcesPanel,
  ResourceLinksEditor,
  type CourseResource,
  type ProjectDigest,
} from "./ResourceLinks";
import type { components } from "./schema";

export type NodeStudyData = components["schemas"]["NodeStudyView"];
export type NodeMentorContext = components["schemas"]["NodeContextBrief"];

const nodeTypeMeta: Record<NodeStudyData["type"], { label: string; color: string }> = {
  domain: { label: "领域", color: "#0f766e" },
  concept: { label: "概念", color: "#6d28d9" },
  framework: { label: "框架", color: "#2563eb" },
  library: { label: "库", color: "#2563eb" },
  architecture: { label: "架构", color: "#0284c7" },
  pattern: { label: "模式", color: "#0284c7" },
  tool: { label: "工具与语言", color: "#475569" },
  project: { label: "项目", color: "#c2410c" },
};

export interface NodeStudyRailProps {
  node: NodeStudyData | null;
  loading: boolean;
  onSelectNeighbor: (nodeId: string) => void;
  onOpenLesson: (step: string, project: string, packVersion: string) => void;
}

export function NodeStudyRail({
  node,
  loading,
  onSelectNeighbor,
  onOpenLesson,
}: NodeStudyRailProps) {
  const meta = node ? nodeTypeMeta[node.type] : undefined;

  return (
    <section className="node-rail" aria-label="知识点导航">
      {loading && !node ? (
        <p className="hint" role="status">正在加载知识点…</p>
      ) : node ? (
        <>
          <div className="node-rail-current">
            <div className="node-rail-type">
              <i className="knowledge-pill-dot" style={{ background: meta?.color ?? "#0f766e" }} aria-hidden="true" />
              <span>{meta?.label ?? node.type}</span>
              <span aria-hidden="true">·</span>
              <span>{node.packTitle}</span>
            </div>
            <h2>{node.title}</h2>
          </div>

          {node.neighbors.length > 0 && (
            <div className="node-rail-group">
              <h3>关联知识点（{node.neighbors.length}）</h3>
              <ul className="node-rail-list" aria-label="关联知识点">
                {node.neighbors.map((neighbor) => {
                  const nMeta = nodeTypeMeta[neighbor.type];
                  const dirLabel = neighbor.direction === "outgoing"
                    ? `${neighbor.edgeLabel} →`
                    : `← ${neighbor.edgeLabel}`;
                  return (
                    <li key={`${neighbor.direction}/${neighbor.edgeKind}/${neighbor.id}`}>
                      <button
                        type="button"
                        className="node-rail-neighbor"
                        title={neighbor.reason}
                        onClick={() => onSelectNeighbor(neighbor.id)}
                      >
                        <span className="node-rail-neighbor-title">
                          <i className="knowledge-pill-dot" style={{ background: nMeta.color }} aria-hidden="true" />
                          <span className="node-rail-neighbor-name">{neighbor.title}</span>
                        </span>
                        <small className="node-rail-rel">{dirLabel}</small>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {node.lessons.length > 0 && (
            <div className="node-rail-group">
              <h3>关联课程（{node.lessons.length}）</h3>
              <ul className="node-rail-list" aria-label="关联课程">
                {node.lessons.map((lesson) => (
                  <li key={`${lesson.project}/${lesson.id}`}>
                    <button
                      type="button"
                      className="node-rail-lesson"
                      onClick={() => onOpenLesson(lesson.id, lesson.project, lesson.packVersion)}
                    >
                      <span>{lesson.title}</span>
                      <small>{lesson.projectTitle}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}

export interface NodeStudyMainProps {
  guard: EditGuard;
  node: NodeStudyData | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onUpdated: (next: NodeStudyData) => void;
  onDigestChange: (digest: ProjectDigest | null) => void;
  includeFullProjectDigest?: boolean;
  onIncludeFullProjectDigestChange?: (include: boolean) => void;
  onFocusTutor?: () => void;
  onReferenceProjectFile?: (filePath: string) => "added" | "exists" | "full" | "unavailable";
  onQuoteToTutor?: (snippet: string) => void;
}

export function NodeStudyMain({
  guard,
  node,
  loading,
  error,
  onRetry,
  onUpdated,
  onDigestChange,
  includeFullProjectDigest,
  onIncludeFullProjectDigestChange,
  onFocusTutor,
  onReferenceProjectFile,
  onQuoteToTutor,
}: NodeStudyMainProps) {
  const [base, setBase] = useState<Pick<NodeStudyData, "markdown" | "resources" | "revision">>();
  const [personal, setPersonal] = useState(false);
  const editing = Boolean(base);
  const [conflict, setConflict] = useState(false);
  const [draftMarkdown, setDraftMarkdown] = useState("");
  const [draftResources, setDraftResources] = useState<CourseResource[]>([]);
  const [busy, setBusy] = useState(false);
  const [masteryBusy, setMasteryBusy] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState<string>();
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const dirty = Boolean(base && (draftMarkdown !== base.markdown
    || JSON.stringify(draftResources) !== JSON.stringify(base.resources)));
  const chars = [...draftMarkdown].length;
  const bytes = new TextEncoder().encode(draftMarkdown).length;
  const limits = [chars > 32000 && "32000 字符", bytes > 32768 && "UTF-8 32 KiB"].filter(Boolean);
  const sizeError = limits.length ? `正文超过${limits.join("和")}上限，请精简后再保存。` : "";
  useUnsavedEdits(guard, dirty, busy, saveEdit);
  const readingRef = useRef<HTMLElement | null>(null);
  const readingAsk = useReadingSelectionAsk(
    readingRef,
    Boolean(onQuoteToTutor && !editing && !loading && !error && node),
    `${node?.packId ?? ""}/${node?.nodeId ?? ""}/${editing}`,
  );

  useEffect(() => {
    setBase(undefined);
    setConflict(false);
    setConfirmingReset(undefined);
    setSaveError("");
    setNotice("");
  }, [node?.packId, node?.nodeId]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!confirmingReset) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        setConfirmingReset(undefined);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmingReset, busy]);

  if (error) {
    return (
      <div className="operation-alert" role="alert">
        <p>{error}</p>
        <button type="button" onClick={onRetry}>重新加载知识点</button>
      </div>
    );
  }

  if (loading || !node) {
    return <p role="status">正在加载知识点学习页…</p>;
  }

  const meta = nodeTypeMeta[node.type];
  const nodePath = `/knowledge/nodes/${node.packId}/${node.nodeId}`;

  function beginEdit(isPersonal: boolean) {
    if (!node) return;
    const source = isPersonal ? node.personal : node;
    setPersonal(isPersonal);
    setDraftMarkdown(source.markdown);
    setDraftResources(source.resources);
    setConfirmingReset(undefined);
    setSaveError("");
    setNotice("");
    setConflict(false);
    setBase(source);
  }

  async function saveEdit() {
    if (sizeError) return sizeError;
    if (busy || !base) return "当前无法保存，请稍后重试。";
    setBusy(true);
    setSaveError("");
    setNotice("");
    try {
      const updated: NodeStudyData = await api(
        nodePath,
        { target: personal ? "personal" : "material", revision: base.revision, markdown: draftMarkdown, resources: draftResources },
        "PUT",
      );
      onUpdated(updated);
      setBase(undefined);
      setNotice(personal ? "笔记已保存。" : "教材已保存。");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "保存知识点内容失败，请重试";
      setConflict(cause instanceof ApiError && cause.status === 409);
      setSaveError(message);
      return message;
    } finally {
      setBusy(false);
    }
  }

  async function reloadLatest() {
    setBusy(true);
    try {
      onUpdated(await api(nodePath));
      setBase(undefined);
      setConflict(false);
      setSaveError("");
      setConfirmingReset(undefined);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "重新载入失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function resetToDefault() {
    if (busy || !node || !node.hasOverride) return;
    setBusy(true);
    setSaveError("");
    setNotice("");
    try {
      const restored: NodeStudyData = await api(nodePath, { target: "material", revision: confirmingReset }, "DELETE");
      onUpdated(restored);
      setBase(undefined);
      setConfirmingReset(undefined);
      setNotice(restored.hasDefault ? "已恢复内置默认教材。" : "已恢复默认知识点摘要。");
    } catch (cause) {
      setConflict(cause instanceof ApiError && cause.status === 409);
      setConfirmingReset(undefined);
      setSaveError(cause instanceof Error ? cause.message : "恢复默认内容失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function toggleMastery() {
    if (busy || masteryBusy || !node) return;
    setMasteryBusy(true);
    setSaveError("");
    setNotice("");
    try {
      const updated: NodeStudyData = await api(
        `${nodePath}/mastery`,
        { mastered: !node.mastered },
        "POST",
      );
      onUpdated(updated);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "更新知识点已学状态失败，请重试");
    } finally {
      setMasteryBusy(false);
    }
  }

  const masteryControl = node.mastered ? (
    <button
      type="button"
      className="node-mastery-btn is-mastered"
      aria-pressed="true"
      disabled={busy || masteryBusy}
      title="点击可取消已学标记"
      onClick={() => void toggleMastery()}
    >
      {masteryBusy ? "正在更新…" : "✓ 已学"}
    </button>
  ) : node.courseMastered ? (
    <span
      className="node-mastery-badge is-course"
      title="该知识点关联的所有课程章节均已学完"
    >
      ✓ 已学 · 课程达成
    </span>
  ) : (
    <button
      type="button"
      className="node-mastery-btn"
      aria-pressed="false"
      disabled={busy || masteryBusy}
      onClick={() => void toggleMastery()}
    >
      {masteryBusy ? "正在更新…" : "标记为已学"}
    </button>
  );

  return (
    <section className="node-study" aria-label={`知识点学习：${node.title}`}>
      <header className="chapter-heading node-study-head">
        <div className="node-study-head-top">
          <small>
            <i className="knowledge-pill-dot" style={{ background: meta.color }} aria-hidden="true" />
            {node.packTitle} · {meta.label}
          </small>
          <div className="node-study-actions">
            {editing ? (
              <>
                <button type="button" className="primary" disabled={busy || Boolean(sizeError)} onClick={() => void saveEdit()}>
                  {busy ? "正在保存…" : personal ? "保存笔记" : "保存教材"}
                </button>
                <button type="button" disabled={busy} onClick={() => { setBase(undefined); setSaveError(""); }}>
                  {dirty ? "放弃修改" : "取消"}
                </button>
              </>
            ) : (
              <>
                {masteryControl}
                <button type="button" disabled={busy || masteryBusy} onClick={() => beginEdit(false)}>
                  编辑教材
                </button>
                {node.hasOverride && (
                  <button
                    type="button"
                    className="danger-ghost node-study-reset-btn"
                    disabled={busy || masteryBusy}
                    aria-expanded={Boolean(confirmingReset)}
                    onClick={() => {
                      setSaveError("");
                      setConfirmingReset((value) => value ? undefined : node.revision);
                    }}
                  >
                    恢复默认
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        <h1>{node.title}</h1>
        <p className="chapter-objective"><strong>核心简介</strong>{node.summary}</p>
      </header>

      {confirmingReset && node.hasOverride && !editing && (
        <div className="inline-confirm" role="group" aria-label="确认恢复默认内容">
          <p>确认恢复默认教材和教材链接？此操作无法撤销。我的笔记不受影响。</p>
          <div className="actions">
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => void resetToDefault()}
            >
              {busy ? "正在恢复…" : "确认恢复默认"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmingReset(undefined)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className="node-study-notice" role="status" aria-live="polite">
          <span>{notice}</span>
          <button
            type="button"
            className="node-study-notice-close"
            aria-label="关闭提示"
            onClick={() => setNotice("")}
          >
            ×
          </button>
        </div>
      )}
      {saveError && <p role="alert">{saveError}</p>}
      {conflict && <button disabled={busy} onClick={() => void reloadLatest()}>{dirty ? "放弃修改并重新载入" : "重新载入最新内容"}</button>}

      {editing ? (
        <div className="node-study-editor">
          <div className="node-study-editor-bar">
            <span>{personal ? "我的笔记 · 不随专区导出" : "教材 · 可随专区分享"}</span>
            <small><span>{chars} / 32000 字符</span><span>UTF-8 {bytes} / 32768 字节</span></small>
          </div>
          {sizeError && <p role="alert">{sizeError}</p>}
          <textarea
            autoFocus
            aria-label={personal ? "笔记正文" : "知识点正文"}
            className="node-study-textarea"
            rows={16}
            disabled={busy}
            value={draftMarkdown}
            placeholder="使用 Markdown 记录这个知识点的通俗理解、代码示例与避坑清单"
            onChange={(event) => { setDraftMarkdown(event.target.value); setSaveError(""); }}
          />
          <ResourceLinksEditor
            label={personal ? "个人链接" : "知识点学习链接"}
            resources={draftResources}
            disabled={busy}
            onChange={setDraftResources}
          />
        </div>
      ) : (
        <>
          <ProjectResourcesPanel
            key={`${node.packId}/${node.nodeId}`}
            projectId={node.nodeId}
            digestBasePath={nodePath}
            resources={node.resources}
            digest={node.digest ?? null}
            includeFullDigest={includeFullProjectDigest}
            onIncludeFullDigestChange={onIncludeFullProjectDigestChange}
            onDigestChange={onDigestChange}
            onFocusTutor={onFocusTutor}
            onReferenceProjectFile={onReferenceProjectFile}
          />
          <article className="lesson-guide node-study-reading" ref={readingRef}>
            <ReadingSelectionPopover
              popover={readingAsk.popover}
              onAsk={onQuoteToTutor}
              onDismiss={readingAsk.dismiss}
            />
            <LessonReading key={`${node.packId}/${node.nodeId}/${node.updatedAt ?? "default"}`}>
              {node.markdown}
            </LessonReading>
            <section className="node-study-personal" aria-label="我的笔记">
              <div className="node-study-head-top">
                <h2>我的笔记</h2>
                <button type="button" disabled={busy || masteryBusy} onClick={() => beginEdit(true)}>编辑笔记</button>
              </div>
              {node.personal.legacy && <p className="hint">原有内容，仅自己可见</p>}
              {node.personal.markdown && <LessonReading>{node.personal.markdown}</LessonReading>}
              {node.personal.resources.map((link) => (
                <p key={link.url}><a href={link.url} target="_blank" rel="noopener noreferrer">{link.title}</a> {link.note}</p>
              ))}
            </section>
          </article>
          <footer className="lesson-footer-meta node-study-footer">
            <span>
              {node.hasOverride && node.updatedAt
                ? `教材已保存 · 更新于 ${node.updatedAt.replace("T", " ").replace("Z", " UTC")}`
                : node.hasDefault
                  ? "内置知识点教材 · 可随时点击「编辑教材」自定义"
                  : "由图谱摘要生成 · 可随时点击「编辑教材」补充教材"}
            </span>
            <div className="node-study-footer-actions">{masteryControl}</div>
          </footer>
        </>
      )}
    </section>
  );
}
