import { useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import { api } from "./api";
import {
  AuthorModeControl,
  formatAuthorMetrics,
  readStoredAssistantMode,
  taskError,
  useAuthorStream,
  writeStoredAssistantMode,
  type AssistantMode,
  type AuthorTutorConfig,
} from "./AuthorAssistant";
import {
  markdownRemarkPlugins,
  readingMarkdownComponents,
  readingMarkdownElements,
} from "./markdown";
import type { components } from "./schema";

type NodeStudyData = components["schemas"]["NodeStudyView"];
type NodeMaterialDraftRunView = components["schemas"]["NodeMaterialDraftRunView"];
type NodeMaterialDraftResult = components["schemas"]["NodeMaterialDraftResult"];
type NodeMaterialDraftRequest = components["schemas"]["NodeMaterialDraftRequest"];

const MAX_SELECT_LESSONS = 4;
const MAX_MATERIAL_CHARS = 6000;
const MAX_INTENT_CHARS = 300;

function lessonKey(project: string, step: string): string {
  return `${project}::${step}`;
}

export interface NodeMaterialAiAssistProps {
  node: NodeStudyData;
  currentMarkdown: string;
  disabled?: boolean;
  settingsVersion?: number;
  onOpenSettings?: () => void;
  onApply: (action: "replace" | "append", markdown: string) => void;
  onClose: () => void;
}

export function NodeMaterialAiAssist({
  node,
  currentMarkdown,
  disabled = false,
  settingsVersion = 0,
  onOpenSettings,
  onApply,
  onClose,
}: NodeMaterialAiAssistProps) {
  const scopeKey = `${node.packId}:${node.nodeId}`;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const requestSeqRef = useRef(0);
  const runningRef = useRef(false);
  const assistantModeTouched = useRef(false);
  const stream = useAuthorStream();

  const [mode, setMode] = useState<AssistantMode>(() => readStoredAssistantMode());
  const [tutorConfig, setTutorConfig] = useState<AuthorTutorConfig>({
    providerLabel: "DoCode",
    modelId: "deepseek-v4.1-flash",
    credentialConfigured: null,
  });

  const uniqueLessons = useMemo(() => {
    const seen = new Set<string>();
    const list: { key: string; project: string; step: string; title: string; projectTitle: string }[] = [];
    for (const lesson of node.lessons) {
      const key = lessonKey(lesson.project, lesson.id);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        key,
        project: lesson.project,
        step: lesson.id,
        title: lesson.title,
        projectTitle: lesson.projectTitle,
      });
    }
    return list;
  }, [node.lessons]);

  const [selectedLessons, setSelectedLessons] = useState<string[]>(() =>
    uniqueLessons.slice(0, 2).map((item) => item.key),
  );
  const [material, setMaterial] = useState("");
  const [intent, setIntent] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [replyMeta, setReplyMeta] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<NodeMaterialDraftResult | null>(null);
  const [confirmingReplace, setConfirmingReplace] = useState(false);

  function chooseMode(next: AssistantMode) {
    assistantModeTouched.current = true;
    setMode(next);
    writeStoredAssistantMode(next);
  }

  useEffect(() => {
    let active = true;
    void api("/settings/tutor")
      .then((loaded: components["schemas"]["TutorSettings"]) => {
        if (!active) return;
        setTutorConfig({
          providerLabel: loaded.providerLabel || loaded.provider,
          modelId: loaded.preferences.modelId,
          credentialConfigured: loaded.credentialConfigured,
        });
        if (!loaded.credentialConfigured && !assistantModeTouched.current) {
          setMode("simulated");
        }
      })
      .catch(() => {
        if (active) {
          setTutorConfig((prev) => ({ ...prev, credentialConfigured: null }));
        }
      });
    return () => { active = false; };
  }, [settingsVersion]);

  // Strictly bind to (node.packId, node.nodeId): cancel in-flight & discard stale preview when node changes.
  useEffect(() => {
    requestSeqRef.current += 1;
    setSelectedLessons(uniqueLessons.slice(0, 2).map((item) => item.key));
    setResult(null);
    setError("");
    setReplyMeta(undefined);
    setConfirmingReplace(false);
    if (runningRef.current) {
      runningRef.current = false;
      setRunning(false);
      void stream.cancel();
    }
  }, [scopeKey]);

  // Cancel in-flight task when panel closes, exits edit mode, or unmounts.
  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      if (runningRef.current) {
        runningRef.current = false;
        void stream.cancel();
      }
    };
  }, []);

  function toggleLesson(key: string) {
    setSelectedLessons((prev) => {
      if (prev.includes(key)) return prev.filter((item) => item !== key);
      if (prev.length >= MAX_SELECT_LESSONS) return prev;
      return [...prev, key];
    });
    setError("");
  }

  const hasMaterialInput = selectedLessons.length > 0 || Boolean(material.trim());
  const realBlocked = mode === "real" && tutorConfig.credentialConfigured !== true;
  const hasExistingEditorContent = Boolean(currentMarkdown.trim());

  async function runDraft() {
    if (running || disabled) return;
    if (!hasMaterialInput) {
      setError("请至少勾选一节本节点关联课程章节，或在下方粘贴一段参考材料。");
      return;
    }

    const startScope = scopeKeyRef.current;
    const reqSeq = ++requestSeqRef.current;
    runningRef.current = true;
    setRunning(true);
    setError("");
    setResult(null);
    setReplyMeta(undefined);
    setConfirmingReplace(false);

    const lessonRefs = uniqueLessons
      .filter((item) => selectedLessons.includes(item.key))
      .slice(0, MAX_SELECT_LESSONS)
      .map((item) => ({ project: item.project, step: item.step }));

    const requestBody: NodeMaterialDraftRequest = {
      mode,
      lessonRefs,
      material,
      intent: intent.trim(),
    };

    try {
      const reply = await stream.start<NodeMaterialDraftRunView>(
        `/knowledge/nodes/${node.packId}/${node.nodeId}/ai/draft-material`,
        (runId) => `/knowledge/nodes/${node.packId}/${node.nodeId}/ai/tasks/${runId}`,
        requestBody,
        {
          busyMessage: "当前已有执行中的 AI 任务，请等待或先取消。",
          unmountedMessage: "已关闭微课 AI 起草面板",
        },
      );
      if (requestSeqRef.current !== reqSeq || scopeKeyRef.current !== startScope) {
        return;
      }
      if (reply.status !== "completed" || !reply.result) {
        setError(
          taskError(reply, {
            fallback: "微课起草暂不可用，请重试。",
            invalidMessage: "模型返回的微课格式不完整、原文依据未命中或超出篇幅限制，请调整参考材料后重试。",
          }),
        );
        return;
      }
      setReplyMeta(formatAuthorMetrics(reply));
      setResult(reply.result);
    } catch (cause) {
      if (requestSeqRef.current !== reqSeq || scopeKeyRef.current !== startScope) {
        return;
      }
      setError(cause instanceof Error ? cause.message : "微课起草失败，请重试。");
    } finally {
      if (requestSeqRef.current === reqSeq && scopeKeyRef.current === startScope) {
        runningRef.current = false;
        setRunning(false);
      }
    }
  }

  async function cancelDraft() {
    if (!running) return;
    try {
      await stream.cancel();
    } catch {
      // Ignore transient cancel failure; stream completion handles final state.
    }
  }

  function applyResult(action: "replace" | "append") {
    if (!result || result.kind !== "suggestion" || !result.markdown?.trim()) return;
    onApply(action, result.markdown);
    setConfirmingReplace(false);
  }

  return (
    <section className="node-ai-panel" aria-label="AI 起草微课教材">
      <div className="node-ai-head">
        <h3>AI 起草微课教材</h3>
        <button type="button" className="node-ai-close" onClick={onClose}>
          收起
        </button>
      </div>

      <AuthorModeControl
        mode={mode}
        setMode={chooseMode}
        disabled={running || disabled}
        config={tutorConfig}
        onOpenSettings={onOpenSettings}
        offlineNote="离线演示模式 · 仅做材料检查，不自动起草可采纳的微课教材"
      />

      {uniqueLessons.length > 0 && (
        <fieldset className="node-ai-source-group" disabled={running || disabled}>
          <legend>本节点关联课程章节（已选 {selectedLessons.length} / {MAX_SELECT_LESSONS}）</legend>
          <div className="node-ai-check-list">
            {uniqueLessons.map((lesson) => {
              const checked = selectedLessons.includes(lesson.key);
              const limitReached = !checked && selectedLessons.length >= MAX_SELECT_LESSONS;
              return (
                <label key={lesson.key} className={"node-ai-check-row" + (limitReached ? " is-muted" : "")}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={limitReached}
                    onChange={() => toggleLesson(lesson.key)}
                  />
                  <span>
                    {lesson.title}
                    <small className="node-ai-lesson-course">（{lesson.projectTitle}）</small>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      <label className="node-ai-field">
        <span className="node-ai-field-head">
          <span>补充参考材料（可选）</span>
          <span className="node-ai-counter">{material.length} / {MAX_MATERIAL_CHARS} 字</span>
        </span>
        <textarea
          rows={4}
          maxLength={MAX_MATERIAL_CHARS}
          disabled={running || disabled}
          value={material}
          placeholder="可粘贴教程段落、规范摘录或示例说明（与所选章节合计上限 6,000 字）"
          onChange={(event) => { setMaterial(event.target.value); setError(""); }}
        />
      </label>

      <label className="node-ai-field">
        <span>编写侧重（可选，最多 {MAX_INTENT_CHARS} 字）</span>
        <input
          maxLength={MAX_INTENT_CHARS}
          disabled={running || disabled}
          value={intent}
          placeholder="例如：突出常见误区与排查边界，便于后续知识点自检"
          onChange={(event) => setIntent(event.target.value)}
        />
      </label>

      <p className="node-ai-privacy" role="note">
        仅发送所选课程章节与粘贴材料，绝不读取私人笔记。
      </p>

      <div className="actions node-ai-actions">
        <button
          type="button"
          className="primary"
          disabled={running || disabled || !hasMaterialInput || realBlocked}
          onClick={() => void runDraft()}
        >
          {running ? "正在起草微课…" : "开始起草微课"}
        </button>
        {running && (
          <button type="button" onClick={() => void cancelDraft()}>
            取消
          </button>
        )}
      </div>

      {running && (
        <p className="node-ai-status" role="status">
          {mode === "real"
            ? `正在由 ${tutorConfig.providerLabel} 基于所选材料起草微课并核对原文依据，可能需要 10–30 秒，可随时取消…`
            : "正在核对参考材料与模式设置…"}
        </p>
      )}

      {error && <p className="node-ai-error" role="alert">{error}</p>}

      {result && result.kind === "insufficient" && (
        <div className="node-ai-result is-insufficient" role="status">
          <p className="node-ai-feedback">{result.feedback}</p>
          {(result.gaps?.length ?? 0) > 0 && (
            <ul className="node-ai-gaps">
              {result.gaps!.map((gap, idx) => <li key={idx}>{gap}</li>)}
            </ul>
          )}
          {mode === "simulated" && onOpenSettings && (
            <button type="button" className="author-offline-config-btn" onClick={onOpenSettings}>
              配置模型
            </button>
          )}
        </div>
      )}

      {result && result.kind === "suggestion" && (
        <div className="node-ai-result" aria-label="微课起草预览">
          <div className="node-ai-result-head">
            <strong>微课起草预览</strong>
            {replyMeta && <small className="author-metrics">{replyMeta}</small>}
          </div>
          <p className="node-ai-feedback">{result.feedback}</p>

          <div className="node-ai-preview-md" aria-label="生成微课 Markdown 预览">
            <Markdown
              skipHtml
              remarkPlugins={markdownRemarkPlugins}
              allowedElements={readingMarkdownElements}
              components={readingMarkdownComponents}
              unwrapDisallowed
            >
              {result.markdown ?? ""}
            </Markdown>
          </div>

          {result.quote && (
            <p className="node-ai-quote">原文依据：「{result.quote}」</p>
          )}

          {(result.gaps?.length ?? 0) > 0 && (
            <div className="node-ai-block">
              <h4>材料缺口与待补充说明</h4>
              <ul className="node-ai-gaps">
                {result.gaps!.map((gap, idx) => <li key={idx}>{gap}</li>)}
              </ul>
            </div>
          )}

          {confirmingReplace && hasExistingEditorContent && (
            <div className="inline-confirm node-ai-replace-confirm" role="group" aria-label="确认替换当前教材内容">
              <p>当前教材编辑框已有内容，确认用 AI 起草的微课替换当前编辑内容？未保存的手写修改将被覆盖。</p>
              <div className="actions">
                <button
                  type="button"
                  className="danger"
                  disabled={disabled}
                  onClick={() => applyResult("replace")}
                >
                  确认替换当前编辑内容
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setConfirmingReplace(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}

          <div className="actions node-ai-applybar">
            {!hasExistingEditorContent ? (
              <button
                type="button"
                className="primary"
                disabled={disabled}
                onClick={() => applyResult("replace")}
              >
                填入教材编辑框
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="primary"
                  disabled={disabled}
                  onClick={() => applyResult("append")}
                >
                  追加到末尾
                </button>
                <button
                  type="button"
                  disabled={disabled || confirmingReplace}
                  onClick={() => setConfirmingReplace(true)}
                >
                  替换当前内容
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setReplyMeta(undefined);
                setConfirmingReplace(false);
              }}
            >
              清除预览
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
