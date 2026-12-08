import { useEffect, useRef, useState } from "react";
import { api } from "./api";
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
  node: NodeStudyData | null;
  loading: boolean;
  error: string;
  courseMastered?: boolean;
  onRetry: () => void;
  onUpdated: (next: NodeStudyData) => void;
  onDigestChange: (digest: ProjectDigest | null) => void;
  includeFullProjectDigest?: boolean;
  onIncludeFullProjectDigestChange?: (include: boolean) => void;
  onQuoteToTutor?: (snippet: string) => void;
}

export function NodeStudyMain({
  node,
  loading,
  error,
  courseMastered = false,
  onRetry,
  onUpdated,
  onDigestChange,
  includeFullProjectDigest,
  onIncludeFullProjectDigestChange,
  onQuoteToTutor,
}: NodeStudyMainProps) {
  const [editing, setEditing] = useState(false);
  const [draftMarkdown, setDraftMarkdown] = useState("");
  const [draftResources, setDraftResources] = useState<CourseResource[]>([]);
  const [busy, setBusy] = useState(false);
  const [masteryBusy, setMasteryBusy] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const readingRef = useRef<HTMLElement | null>(null);
  const readingAsk = useReadingSelectionAsk(
    readingRef,
    Boolean(onQuoteToTutor && !editing && !loading && !error && node),
    `${node?.packId ?? ""}/${node?.nodeId ?? ""}/${editing}`,
  );

  useEffect(() => {
    setEditing(false);
    setConfirmingReset(false);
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
        setConfirmingReset(false);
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

  function beginEdit() {
    if (!node) return;
    setDraftMarkdown(node.markdown);
    setDraftResources(node.resources);
    setConfirmingReset(false);
    setSaveError("");
    setNotice("");
    setEditing(true);
  }

  async function saveEdit() {
    if (busy || !node) return;
    setBusy(true);
    setSaveError("");
    setNotice("");
    try {
      const updated: NodeStudyData = await api(
        nodePath,
        { markdown: draftMarkdown, resources: draftResources },
        "PUT",
      );
      onUpdated(updated);
      setEditing(false);
      setNotice("知识点内容已保存。");
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "保存知识点内容失败，请重试");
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
      const restored: NodeStudyData = await api(nodePath, {}, "DELETE");
      onUpdated(restored);
      setEditing(false);
      setConfirmingReset(false);
      setNotice(restored.hasDefault ? "已恢复内置默认教材。" : "已恢复默认知识点摘要。");
    } catch (cause) {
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
  ) : courseMastered ? (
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
                <button type="button" className="primary" disabled={busy} onClick={() => void saveEdit()}>
                  {busy ? "正在保存…" : "保存内容"}
                </button>
                <button type="button" disabled={busy} onClick={() => { setEditing(false); setSaveError(""); }}>
                  取消
                </button>
              </>
            ) : (
              <>
                {masteryControl}
                <button type="button" disabled={busy || masteryBusy} onClick={beginEdit}>
                  编辑内容
                </button>
                {node.hasOverride && (
                  <button
                    type="button"
                    className="danger-ghost node-study-reset-btn"
                    disabled={busy || masteryBusy}
                    aria-expanded={confirmingReset}
                    onClick={() => {
                      setSaveError("");
                      setConfirmingReset((value) => !value);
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
          <p>确认恢复为默认内容？当前的个人笔记与自定义学习链接将被清除，且无法撤销。</p>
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
              onClick={() => setConfirmingReset(false)}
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

      {editing ? (
        <div className="node-study-editor">
          <div className="node-study-editor-bar">
            <span>Markdown 正文</span>
            <small>{draftMarkdown.length} / 32000 字</small>
          </div>
          <textarea
            aria-label="知识点正文"
            className="node-study-textarea"
            rows={16}
            maxLength={32000}
            disabled={busy}
            value={draftMarkdown}
            placeholder="使用 Markdown 记录这个知识点的通俗理解、代码示例与避坑清单"
            onChange={(event) => { setDraftMarkdown(event.target.value); setSaveError(""); }}
          />
          <ResourceLinksEditor
            label="知识点学习链接"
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
          </article>
          <footer className="lesson-footer-meta node-study-footer">
            <span>
              {node.hasOverride && node.updatedAt
                ? `个人笔记已保存 · 更新于 ${node.updatedAt.replace("T", " ").replace("Z", " UTC")}`
                : node.hasDefault
                  ? "内置知识点教材 · 可随时点击「编辑内容」自定义"
                  : "由图谱摘要生成 · 可随时点击「编辑内容」补充笔记"}
            </span>
            <div className="node-study-footer-actions">{masteryControl}</div>
          </footer>
        </>
      )}
    </section>
  );
}
