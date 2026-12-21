import { useEffect, useMemo, useRef, useState } from "react";
import {
  AuthorModeControl,
  formatAuthorMetrics,
  taskError,
  useAuthorStream,
  type AssistantMode,
  type AuthorReply,
  type AuthorTutorConfig,
} from "./AuthorAssistant";
import type { components } from "./schema";

type ChapterAssistResult = components["schemas"]["ChapterAssistResult"];
type ChapterAssistRequest = components["schemas"]["AuthorChapterAssist"];

const MAX_EXCERPT_CHARS = 4000;
const MAX_INTENT_CHARS = 300;
const MAX_CHAPTER_KNOWLEDGE_LINKS = 30;

export interface ChapterAiApplyPayload {
  objective?: string;
  addKnowledgeIds: string[];
}

export interface ChapterAiApplyResult {
  objectiveApplied: boolean;
  addedKnowledgeCount: number;
}

export interface ChapterAiAssistProps {
  draftId: string;
  revision: number;
  chapterId: string;
  chapterMarkdown: string;
  currentObjective: string;
  existingKnowledgeIds: string[];
  dirty: boolean;
  saving: boolean;
  externalBusy: boolean;
  mode: AssistantMode;
  onModeChange: (next: AssistantMode) => void;
  tutorConfig: AuthorTutorConfig;
  onOpenSettings?: () => void;
  getSelectionExcerpt?: () => string;
  onSaveDraft: () => Promise<string | void>;
  onApply: (payload: ChapterAiApplyPayload) => ChapterAiApplyResult;
  onClose: () => void;
}

export function ChapterAiAssist({
  draftId,
  revision,
  chapterId,
  chapterMarkdown,
  currentObjective,
  existingKnowledgeIds,
  dirty,
  saving,
  externalBusy,
  mode,
  onModeChange,
  tutorConfig,
  onOpenSettings,
  getSelectionExcerpt,
  onSaveDraft,
  onApply,
  onClose,
}: ChapterAiAssistProps) {
  const scopeKey = `${draftId}:${revision}:${chapterId}`;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const markdownRef = useRef(chapterMarkdown);
  markdownRef.current = chapterMarkdown;
  const currentObjectiveRef = useRef(currentObjective);
  currentObjectiveRef.current = currentObjective;
  const lastObjectiveRef = useRef(currentObjective);
  const objectiveCheckedAtRef = useRef<string | null>(null);
  const existingKnowledgeIdsRef = useRef(existingKnowledgeIds);
  existingKnowledgeIdsRef.current = existingKnowledgeIds;
  const requestSeqRef = useRef(0);
  const runningRef = useRef(false);
  const stream = useAuthorStream();

  const [intent, setIntent] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [replyMeta, setReplyMeta] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<ChapterAssistResult | null>(null);
  const [adoptObjective, setAdoptObjective] = useState(false);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [appliedNotice, setAppliedNotice] = useState("");

  // Strictly bind to (draftId, revision, chapterId) and chapter markdown:
  // switching chapters, changing revision, or modifying body invalidates in-flight/stale suggestions.
  useEffect(() => {
    requestSeqRef.current += 1;
    setResult(null);
    setAdoptObjective(false);
    objectiveCheckedAtRef.current = null;
    lastObjectiveRef.current = currentObjectiveRef.current;
    setSelectedNodeIds([]);
    setError("");
    setReplyMeta(undefined);
    setAppliedNotice("");
    if (runningRef.current) {
      runningRef.current = false;
      setRunning(false);
      void stream.cancel();
    }
  }, [scopeKey, chapterMarkdown]);

  // Any manual edit to currentObjective immediately clears objective adoption so hand-written goals are never silently overwritten.
  useEffect(() => {
    if (currentObjective !== lastObjectiveRef.current) {
      lastObjectiveRef.current = currentObjective;
      setAdoptObjective(false);
      objectiveCheckedAtRef.current = null;
    }
  }, [currentObjective]);

  // Cancel any in-flight request if panel closes or unmounts.
  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      if (runningRef.current) {
        runningRef.current = false;
        void stream.cancel();
      }
    };
  }, []);

  const existingSet = useMemo(() => new Set(existingKnowledgeIds), [existingKnowledgeIds]);
  const remainingLinkSlots = Math.max(0, MAX_CHAPTER_KNOWLEDGE_LINKS - existingSet.size);
  const realBlocked = mode === "real" && tutorConfig.credentialConfigured !== true;
  const hasBody = Boolean(chapterMarkdown.trim());

  // Keep selectedNodeIds strictly within available remaining slots and exclude newly linked items.
  useEffect(() => {
    setSelectedNodeIds((prev) => {
      const next = prev.filter((id) => !existingSet.has(id)).slice(0, remainingLinkSlots);
      return next.length === prev.length && next.every((id, idx) => id === prev[idx]) ? prev : next;
    });
  }, [existingSet, remainingLinkSlots]);

  const newSelectedNodeIds = useMemo(
    () => selectedNodeIds.filter((id) => !existingSet.has(id)).slice(0, remainingLinkSlots),
    [selectedNodeIds, existingSet, remainingLinkSlots],
  );

  const canApply = Boolean(
    !saving
    && !running
    && !externalBusy
    && result
    && result.kind === "suggestion"
    && ((adoptObjective && Boolean(result.objective?.trim())) || newSelectedNodeIds.length > 0),
  );

  async function runAssist() {
    if (running || externalBusy || saving) return;
    if (dirty) {
      setError("当前草稿有未保存修改，请先保存草稿再生成建议。");
      return;
    }
    if (!hasBody) {
      setError("请先补充并保存本章正文后再生成建议。");
      return;
    }
    const rawSelection = getSelectionExcerpt?.() ?? "";
    const excerpt = rawSelection.trim() ? rawSelection : "";
    if (excerpt && excerpt.length > MAX_EXCERPT_CHARS) {
      setError("当前选中文本超过 4,000 字上限，请缩小选区后重试。");
      return;
    }
    if (!excerpt && chapterMarkdown.length > MAX_EXCERPT_CHARS) {
      setError("本章正文超过 4,000 字上限，请先在正文中选中一段不超过 4,000 字的片段后再试。");
      return;
    }

    const startScope = scopeKeyRef.current;
    const startMarkdown = markdownRef.current;
    const reqSeq = ++requestSeqRef.current;
    runningRef.current = true;
    setRunning(true);
    setError("");
    setAppliedNotice("");
    setResult(null);
    setAdoptObjective(false);
    objectiveCheckedAtRef.current = null;
    setSelectedNodeIds([]);
    setReplyMeta(undefined);

    const requestBody: ChapterAssistRequest = {
      kind: "chapter_assist",
      revision,
      mode,
      chapterId,
      excerpt,
      intent: intent.trim(),
    };

    try {
      const reply = await stream.start<AuthorReply>(
        `/author/drafts/${draftId}/tasks`,
        (runId) => `/author/drafts/${draftId}/tasks/${runId}`,
        requestBody,
        {
          busyMessage: "当前已有执行中的 AI 任务，请等待或先取消。",
          unmountedMessage: "已关闭章节 AI 辅助面板",
        },
      );
      if (
        requestSeqRef.current !== reqSeq
        || scopeKeyRef.current !== startScope
        || markdownRef.current !== startMarkdown
      ) {
        return;
      }
      const assistResult = reply.chapterAssistResult;
      if (reply.status !== "completed" || !assistResult) {
        setError(
          taskError(reply, {
            fallback: "章节目标与关联建议暂不可用，请重试。",
            invalidMessage: "模型返回的建议格式不完整、原文依据未命中或无有效建议，请调整正文后重试。",
          }),
        );
        return;
      }
      setReplyMeta(formatAuthorMetrics(reply));
      setResult(assistResult);
      if (assistResult.kind === "suggestion") {
        const hasSuggestedObjective = Boolean(assistResult.objective?.trim());
        const latestObjective = currentObjectiveRef.current;
        // Never silently overwrite an existing hand-written objective: inspect latest ref, pre-check only when empty.
        const shouldAdoptObjective = hasSuggestedObjective && !latestObjective.trim();
        setAdoptObjective(shouldAdoptObjective);
        objectiveCheckedAtRef.current = shouldAdoptObjective ? latestObjective : null;
        const latestExisting = new Set(existingKnowledgeIdsRef.current);
        const latestSlots = Math.max(0, MAX_CHAPTER_KNOWLEDGE_LINKS - latestExisting.size);
        const initialNewIds = (assistResult.knowledgeLinks ?? [])
          .filter((link) => !latestExisting.has(link.nodeId))
          .map((link) => link.nodeId)
          .slice(0, latestSlots);
        setSelectedNodeIds(initialNewIds);
      }
    } catch (cause) {
      if (
        requestSeqRef.current !== reqSeq
        || scopeKeyRef.current !== startScope
        || markdownRef.current !== startMarkdown
      ) {
        return;
      }
      setError(cause instanceof Error ? cause.message : "生成章节建议失败，请重试。");
    } finally {
      if (requestSeqRef.current === reqSeq && scopeKeyRef.current === startScope) {
        runningRef.current = false;
        setRunning(false);
      }
    }
  }

  async function cancelAssist() {
    if (!running) return;
    setError("");
    try {
      await stream.cancel();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? `取消失败：${cause.message}，可再次点击「取消」重试。` : "取消请求失败，请再次点击「取消」重试。");
    }
  }

  function toggleNode(nodeId: string) {
    if (existingSet.has(nodeId)) return;
    setSelectedNodeIds((prev) => {
      const valid = prev.filter((id) => !existingSet.has(id));
      if (valid.includes(nodeId)) return valid.filter((id) => id !== nodeId);
      if (valid.length >= remainingLinkSlots) return valid;
      return [...valid, nodeId];
    });
  }

  function handleApply() {
    if (saving || running || externalBusy || !result || result.kind !== "suggestion") return;
    const objectiveMatchesCheckSnapshot = Boolean(
      adoptObjective
      && result.objective?.trim()
      && objectiveCheckedAtRef.current !== null
      && currentObjectiveRef.current === objectiveCheckedAtRef.current,
    );
    if (adoptObjective && !objectiveMatchesCheckSnapshot) {
      setAdoptObjective(false);
      objectiveCheckedAtRef.current = null;
    }
    const objectiveToApply = objectiveMatchesCheckSnapshot ? result.objective!.trim() : undefined;
    const idsToAdd = newSelectedNodeIds.slice(0, remainingLinkSlots);
    if (!objectiveToApply && idsToAdd.length === 0) return;

    const applied = onApply({
      objective: objectiveToApply,
      addKnowledgeIds: idsToAdd,
    });
    const parts: string[] = [];
    if (applied.objectiveApplied) parts.push("已更新本章目标");
    if (applied.addedKnowledgeCount > 0) parts.push(`已补充 ${applied.addedKnowledgeCount} 个知识点关联`);
    if (parts.length > 0) {
      setAppliedNotice(`${parts.join("，")}（正文未改动），请核对后点击「保存草稿」。`);
    }
    setAdoptObjective(false);
    objectiveCheckedAtRef.current = null;
    setSelectedNodeIds([]);
  }

  const hasSuggestedObjective = Boolean(result?.kind === "suggestion" && result.objective?.trim());
  const hasExistingObjective = Boolean(currentObjective.trim());

  return (
    <section className="chapter-ai-panel" aria-label="AI 补目标与知识点关联">
      <div className="chapter-ai-head">
        <h3>AI 补目标与知识点关联</h3>
        <button type="button" className="chapter-ai-close" onClick={onClose}>
          收起
        </button>
      </div>

      <AuthorModeControl
        mode={mode}
        setMode={onModeChange}
        disabled={running || externalBusy}
        config={tutorConfig}
        onOpenSettings={onOpenSettings}
        offlineNote="离线演示模式 · 仅做材料检查，不自动生成目标或知识点关联"
        realNote="将向模型发送本章标题、当前学习目标、已保存正文（或选区）、聚焦方向与目标专区已有知识点列表，不会向模型发送私人笔记与学习进度；首字可能需要 10–30 秒，可随时取消。"
      />

      {dirty && (
        <div className="chapter-ai-dirty" role="status">
          <span>当前草稿有未保存修改，请先保存草稿再生成建议。</span>
          <button
            type="button"
            disabled={saving || running || externalBusy}
            onClick={() => void onSaveDraft()}
          >
            {saving ? "保存中…" : "立即保存草稿"}
          </button>
        </div>
      )}

      {!dirty && !hasBody && (
        <p className="chapter-ai-hint">请先在下方编写并保存本章正文，再让 AI 提炼学习目标与知识点关联。</p>
      )}

      <label className="chapter-ai-intent">
        <span>补充聚焦方向（可选，最多 {MAX_INTENT_CHARS} 字）</span>
        <input
          maxLength={MAX_INTENT_CHARS}
          disabled={running || externalBusy}
          value={intent}
          placeholder="例如：侧重排错场景目标，并优先匹配本专区核心概念节点"
          onChange={(event) => setIntent(event.target.value)}
        />
      </label>

      <div className="actions chapter-ai-actions">
        <button
          type="button"
          className="primary"
          disabled={running || externalBusy || saving || dirty || !hasBody || realBlocked}
          onClick={() => void runAssist()}
        >
          {running ? "正在分析本章…" : "生成目标与关联建议"}
        </button>
        {running && (
          <button type="button" onClick={() => void cancelAssist()}>
            取消
          </button>
        )}
      </div>

      {running && (
        <p className="chapter-ai-status" role="status">
          {mode === "real"
            ? `正在由 ${tutorConfig.providerLabel} 分析本章正文并核对专区知识点，可能需要 10–30 秒，可随时取消…`
            : "正在核对本章材料与模式设置…"}
        </p>
      )}

      {error && <p className="chapter-ai-error" role="alert">{error}</p>}
      {appliedNotice && <p className="chapter-ai-applied" role="status">{appliedNotice}</p>}

      {result && result.kind === "insufficient" && (
        <div className="chapter-ai-result is-insufficient" role="status">
          <p className="chapter-ai-feedback">{result.feedback}</p>
          {mode === "simulated" && onOpenSettings && (
            <button type="button" className="author-offline-config-btn" onClick={onOpenSettings}>
              配置模型
            </button>
          )}
        </div>
      )}

      {result && result.kind === "suggestion" && (
        <div className="chapter-ai-result" aria-label="章节目标与关联建议预览">
          <div className="chapter-ai-result-head">
            <strong>建议预览</strong>
            {replyMeta && <small className="author-metrics">{replyMeta}</small>}
          </div>
          <p className="chapter-ai-feedback">{result.feedback}</p>
          {(result.filteredCount ?? 0) > 0 && (
            <p className="chapter-ai-note">
              后端已自动过滤 {result.filteredCount} 条不在当前专区或原文依据未命中的候选项。
            </p>
          )}

          {hasSuggestedObjective && (
            <div className="chapter-ai-block">
              <label className="chapter-ai-check-head">
                <input
                  type="checkbox"
                  checked={adoptObjective}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setAdoptObjective(checked);
                    objectiveCheckedAtRef.current = checked ? currentObjectiveRef.current : null;
                  }}
                />
                <span>采纳建议学习目标</span>
              </label>
              {hasExistingObjective ? (
                <div className="chapter-ai-diff" role="group" aria-label="学习目标对比">
                  <div className="chapter-ai-diff-item is-current">
                    <span className="chapter-ai-diff-label">当前目标</span>
                    <p>{currentObjective}</p>
                  </div>
                  <div className="chapter-ai-diff-item is-suggested">
                    <span className="chapter-ai-diff-label">建议目标</span>
                    <p>{result.objective}</p>
                  </div>
                </div>
              ) : (
                <p className="chapter-ai-objective-preview">{result.objective}</p>
              )}
            </div>
          )}

          {(result.knowledgeLinks?.length ?? 0) > 0 && (() => {
            const unlinkedCount = result.knowledgeLinks!.filter((link) => !existingSet.has(link.nodeId)).length;
            const showSlotNote = remainingLinkSlots === 0 || unlinkedCount > remainingLinkSlots;
            return (
              <div className="chapter-ai-block">
                <h4>推荐关联知识点（{result.knowledgeLinks!.length}）</h4>
                {showSlotNote && (
                  <p className="chapter-ai-note" role="status">
                    {remainingLinkSlots === 0
                      ? `本章已达 ${MAX_CHAPTER_KNOWLEDGE_LINKS} 个关联知识点上限，无法继续新增。`
                      : `本章最多关联 ${MAX_CHAPTER_KNOWLEDGE_LINKS} 个知识点，当前最多还可新增 ${remainingLinkSlots} 个。`}
                  </p>
                )}
                <ul className="chapter-ai-links" aria-label="推荐知识点列表">
                  {result.knowledgeLinks!.map((link) => {
                    const alreadyLinked = existingSet.has(link.nodeId);
                    const checked = !alreadyLinked && newSelectedNodeIds.includes(link.nodeId);
                    const slotDisabled = !alreadyLinked && !checked && newSelectedNodeIds.length >= remainingLinkSlots;
                    return (
                      <li
                        key={link.nodeId}
                        className={"chapter-ai-link-item" + (alreadyLinked || slotDisabled ? " is-linked" : "")}
                        data-already-linked={alreadyLinked ? "true" : undefined}
                      >
                        <label className="chapter-ai-link-toggle">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={alreadyLinked || slotDisabled}
                            aria-label={`勾选推荐知识点 ${link.title}`}
                            onChange={() => toggleNode(link.nodeId)}
                          />
                          <span className="chapter-ai-link-title">{link.title}</span>
                          <span className={"chapter-ai-badge" + (alreadyLinked ? " is-linked" : "")}>
                            {alreadyLinked ? "已关联" : slotDisabled ? "名额已满" : "待关联"}
                          </span>
                        </label>
                        <p className="chapter-ai-link-reason">{link.reason}</p>
                        <p className="chapter-ai-quote">原文依据：「{link.quote}」</p>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })()}

          {(result.missingConcepts?.length ?? 0) > 0 && (
            <div className="chapter-ai-missing" role="note" aria-label="建议前往图谱补充的新概念">
              <h4>建议前往图谱补充的新概念（仅提示，不自动写入图谱）</h4>
              <ul>
                {result.missingConcepts!.map((concept) => (
                  <li key={concept.title}>
                    <strong>{concept.title}</strong>：{concept.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="actions chapter-ai-applybar">
            <button
              type="button"
              className="primary"
              disabled={!canApply}
              onClick={handleApply}
            >
              填入本章草稿
            </button>
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setAdoptObjective(false);
                objectiveCheckedAtRef.current = null;
                setSelectedNodeIds([]);
                setReplyMeta(undefined);
                setAppliedNotice("");
              }}
            >
              清除建议
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
