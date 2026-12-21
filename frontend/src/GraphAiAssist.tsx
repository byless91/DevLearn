import { useEffect, useMemo, useRef, useState } from "react";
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
import type { Knowledge } from "./Graph";
import type { components } from "./schema";

type EditableNode = components["schemas"]["FlexibleNode"];
type NodeType = EditableNode["type"];
type EdgeKind = components["schemas"]["FlexibleEdge"]["kind"];
type DraftView = components["schemas"]["DraftView"];
type ExtractRunView = components["schemas"]["ZoneGraphExtractRunView"];
type ExtractResult = components["schemas"]["GraphExtractResult"];

const MAX_MATERIAL_CHARS = 6000;
const MAX_INTENT_CHARS = 300;
const MAX_SELECT_COURSES = 4;
const MAX_SELECT_DRAFTS = 4;

const nodeTypeOptions: [NodeType, string][] = [
  ["domain", "领域"],
  ["concept", "概念"],
  ["framework", "框架"],
  ["library", "库"],
  ["architecture", "架构"],
  ["pattern", "模式"],
  ["tool", "工具与语言"],
  ["project", "项目"],
];

const edgeKindOptions: [EdgeKind, string][] = [
  ["contains", "包含"],
  ["requires", "依赖"],
  ["uses", "使用"],
  ["implements", "实现"],
  ["extends", "扩展"],
  ["alternative_to", "可替代"],
  ["teaches", "教授"],
  ["related_to", "关联"],
];

export type GraphAiEndpointRef =
  | { kind: "existing"; id: string; fallbackTitle: string }
  | { kind: "candidate"; key: string };

export type GraphAiApplyNode = {
  key: string;
  title: string;
  type: NodeType;
  summary: string;
};

export type GraphAiApplyEdge = {
  source: GraphAiEndpointRef;
  target: GraphAiEndpointRef;
  kind: EdgeKind;
  reason: string;
};

export type GraphAiApplyPayload = {
  nodes: GraphAiApplyNode[];
  edges: GraphAiApplyEdge[];
};

type CandidateNodeDraft = {
  key: string;
  originalTitle: string;
  checked: boolean;
  title: string;
  type: NodeType;
  summary: string;
  quote: string;
};

type CandidateEdgeDraft = {
  key: string;
  checked: boolean;
  source: GraphAiEndpointRef;
  target: GraphAiEndpointRef;
  kind: EdgeKind;
  reason: string;
  quote: string;
};

function normTitle(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export interface GraphAiAssistProps {
  data: Knowledge;
  currentNodes: EditableNode[];
  zoneCourses: { id: string; title: string }[];
  settingsVersion?: number;
  onOpenSettings?: () => void;
  onApply: (payload: GraphAiApplyPayload) => string | null;
  onClose: () => void;
}

export function GraphAiAssist({
  data,
  currentNodes,
  zoneCourses,
  settingsVersion = 0,
  onOpenSettings,
  onApply,
  onClose,
}: GraphAiAssistProps) {
  const scopeKey = `${data.packId}:${data.revision ?? 0}`;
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

  const [zoneDrafts, setZoneDrafts] = useState<{ id: string; title: string }[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [selectedCourses, setSelectedCourses] = useState<string[]>([]);
  const [selectedDrafts, setSelectedDrafts] = useState<string[]>([]);
  const [material, setMaterial] = useState("");
  const [intent, setIntent] = useState("");

  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [applyError, setApplyError] = useState("");
  const [replyMeta, setReplyMeta] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<ExtractResult | null>(null);
  const [candidateNodes, setCandidateNodes] = useState<CandidateNodeDraft[]>([]);
  const [candidateEdges, setCandidateEdges] = useState<CandidateEdgeDraft[]>([]);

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

  useEffect(() => {
    let active = true;
    setDraftsLoading(true);
    setSelectedCourses([]);
    setSelectedDrafts([]);
    void api("/author/drafts")
      .then((loaded: DraftView[]) => {
        if (!active) return;
        const matched = loaded
          .filter((item) => item.document.knowledgePack === data.packId)
          .map((item) => ({ id: item.id, title: item.document.title.trim() || "未命名草稿" }));
        setZoneDrafts(matched);
      })
      .catch(() => {
        if (active) setZoneDrafts([]);
      })
      .finally(() => {
        if (active) setDraftsLoading(false);
      });
    return () => { active = false; };
  }, [data.packId]);

  // Late-response protection: invalidate stale results & cancel in-flight task when zone or revision changes.
  useEffect(() => {
    requestSeqRef.current += 1;
    setResult(null);
    setCandidateNodes([]);
    setCandidateEdges([]);
    setError("");
    setApplyError("");
    setReplyMeta(undefined);
    if (runningRef.current) {
      runningRef.current = false;
      setRunning(false);
      void stream.cancel();
    }
  }, [scopeKey]);

  // Cancel any in-flight extraction if panel closes or unmounts.
  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      if (runningRef.current) {
        runningRef.current = false;
        void stream.cancel();
      }
    };
  }, []);

  const currentNodesById = useMemo(
    () => new Map(currentNodes.map((item) => [item.id, item])),
    [currentNodes],
  );
  const candidateNodesByKey = useMemo(
    () => new Map(candidateNodes.map((item) => [item.key, item])),
    [candidateNodes],
  );

  function resolveEndpointTitle(ref: GraphAiEndpointRef): string {
    if (ref.kind === "candidate") {
      const node = candidateNodesByKey.get(ref.key);
      return node?.title.trim() || node?.originalTitle || ref.key;
    }
    return currentNodesById.get(ref.id)?.title ?? ref.fallbackTitle;
  }

  function edgeBlockedBy(edge: CandidateEdgeDraft): string[] {
    const blocked: string[] = [];
    for (const ref of [edge.source, edge.target]) {
      if (ref.kind === "candidate") {
        const node = candidateNodesByKey.get(ref.key);
        if (!node || !node.checked) {
          blocked.push(node?.title.trim() || node?.originalTitle || ref.key);
        }
      }
    }
    return blocked;
  }

  function hydrateCandidates(extracted: ExtractResult, baseNodes: EditableNode[]) {
    const nextNodes: CandidateNodeDraft[] = (extracted.nodes ?? []).map((item, idx) => ({
      key: `cand-${idx}`,
      originalTitle: item.title,
      checked: true,
      title: item.title,
      type: item.type,
      summary: item.summary,
      quote: item.quote,
    }));
    const candByNorm = new Map(nextNodes.map((item) => [normTitle(item.originalTitle), item.key]));
    const existingByNorm = new Map(baseNodes.map((item) => [normTitle(item.title), item]));

    const resolveRef = (rawTitle: string): GraphAiEndpointRef | null => {
      const key = candByNorm.get(normTitle(rawTitle));
      if (key) return { kind: "candidate", key };
      const existing = existingByNorm.get(normTitle(rawTitle));
      if (existing) return { kind: "existing", id: existing.id, fallbackTitle: existing.title };
      return null;
    };

    const nextEdges: CandidateEdgeDraft[] = [];
    (extracted.edges ?? []).forEach((item, idx) => {
      const source = resolveRef(item.sourceTitle);
      const target = resolveRef(item.targetTitle);
      if (!source || !target) return;
      nextEdges.push({
        key: `edge-${idx}`,
        checked: true,
        source,
        target,
        kind: item.kind,
        reason: item.reason,
        quote: item.quote,
      });
    });
    setCandidateNodes(nextNodes);
    setCandidateEdges(nextEdges);
  }

  function toggleCourse(id: string) {
    setSelectedCourses((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= MAX_SELECT_COURSES) return prev;
      return [...prev, id];
    });
    setError("");
  }

  function toggleDraft(id: string) {
    setSelectedDrafts((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= MAX_SELECT_DRAFTS) return prev;
      return [...prev, id];
    });
    setError("");
  }

  const hasMaterialInput = selectedCourses.length > 0 || selectedDrafts.length > 0 || Boolean(material.trim());
  const realBlocked = mode === "real" && tutorConfig.credentialConfigured !== true;

  async function runExtract() {
    if (running || !data.revision) return;
    if (!hasMaterialInput) {
      setError("请至少勾选一门本专区课程/草稿，或在下方粘贴一段提取材料。");
      return;
    }
    const startScope = scopeKeyRef.current;
    const reqSeq = ++requestSeqRef.current;
    runningRef.current = true;
    setRunning(true);
    setError("");
    setApplyError("");
    setResult(null);
    setCandidateNodes([]);
    setCandidateEdges([]);
    setReplyMeta(undefined);

    const requestBody: components["schemas"]["ZoneGraphExtractRequest"] = {
      revision: data.revision,
      mode,
      material,
      courseIds: selectedCourses,
      draftIds: selectedDrafts,
      intent: intent.trim(),
    };

    try {
      const reply = await stream.start<ExtractRunView>(
        `/zones/${data.packId}/ai/extract`,
        (runId) => `/zones/${data.packId}/ai/tasks/${runId}`,
        requestBody,
        {
          busyMessage: "当前已有执行中的 AI 任务，请等待或先取消。",
          unmountedMessage: "已关闭 AI 提取面板",
        },
      );
      if (requestSeqRef.current !== reqSeq || scopeKeyRef.current !== startScope) {
        return;
      }
      if (reply.status !== "completed" || !reply.result) {
        setError(
          taskError(reply, {
            fallback: "图谱提取暂不可用，请重试。",
            invalidMessage: "模型返回的结果格式不完整、原文依据未命中或无有效新节点/关系，请调整材料后重试。",
          }),
        );
        return;
      }
      setReplyMeta(formatAuthorMetrics(reply));
      setResult(reply.result);
      if (reply.result.kind === "suggestion") {
        hydrateCandidates(reply.result, currentNodes);
      }
    } catch (cause) {
      if (requestSeqRef.current !== reqSeq || scopeKeyRef.current !== startScope) {
        return;
      }
      setError(cause instanceof Error ? cause.message : "图谱提取失败，请重试。");
    } finally {
      if (requestSeqRef.current === reqSeq && scopeKeyRef.current === startScope) {
        runningRef.current = false;
        setRunning(false);
      }
    }
  }

  async function cancelExtract() {
    if (!running) return;
    try {
      await stream.cancel();
    } catch {
      // Ignore transient cancel failure; stream completion handles final state.
    }
  }

  function updateCandidateNode<K extends keyof CandidateNodeDraft>(key: string, field: K, value: CandidateNodeDraft[K]) {
    setCandidateNodes((prev) => prev.map((item) => (item.key === key ? { ...item, [field]: value } : item)));
    setApplyError("");
  }

  function updateCandidateEdge<K extends keyof CandidateEdgeDraft>(key: string, field: K, value: CandidateEdgeDraft[K]) {
    setCandidateEdges((prev) => prev.map((item) => (item.key === key ? { ...item, [field]: value } : item)));
    setApplyError("");
  }

  const checkedNodes = candidateNodes.filter((item) => item.checked);
  const effectiveEdges = candidateEdges.filter((item) => item.checked && edgeBlockedBy(item).length === 0);

  function handleApply() {
    if (checkedNodes.length === 0 && effectiveEdges.length === 0) {
      setApplyError("请至少勾选 1 个候选节点或 1 条候选关系。");
      return;
    }
    for (const node of checkedNodes) {
      if (!node.title.trim() || !node.summary.trim()) {
        setApplyError("已勾选的候选节点必须填写名称和简介。");
        return;
      }
    }
    for (const edge of effectiveEdges) {
      if (!edge.reason.trim()) {
        setApplyError("已勾选的候选关系必须填写关系理由。");
        return;
      }
    }
    const err = onApply({
      nodes: checkedNodes.map((item) => ({
        key: item.key,
        title: item.title.trim(),
        type: item.type,
        summary: item.summary.trim(),
      })),
      edges: effectiveEdges.map((item) => ({
        source: item.source,
        target: item.target,
        kind: item.kind,
        reason: item.reason.trim(),
      })),
    });
    if (err) {
      setApplyError(err);
    }
  }

  return (
    <section className="graph-ai-panel" aria-label="AI 提取节点与关系">
      <div className="graph-ai-head">
        <h3>AI 提取节点与关系</h3>
        <button type="button" className="graph-ai-close" onClick={onClose}>
          收起
        </button>
      </div>

      <AuthorModeControl
        mode={mode}
        setMode={chooseMode}
        disabled={running}
        config={tutorConfig}
        onOpenSettings={onOpenSettings}
        offlineNote="离线演示模式 · 仅做材料检查，不自动生成节点或关系"
      />

      {zoneCourses.length > 0 && (
        <fieldset className="graph-ai-source-group" disabled={running}>
          <legend>本专区课程（已选 {selectedCourses.length} / {MAX_SELECT_COURSES}）</legend>
          <div className="graph-ai-check-list">
            {zoneCourses.map((course) => {
              const checked = selectedCourses.includes(course.id);
              const limitReached = !checked && selectedCourses.length >= MAX_SELECT_COURSES;
              return (
                <label key={course.id} className={"graph-ai-check-row" + (limitReached ? " is-muted" : "")}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={limitReached}
                    onChange={() => toggleCourse(course.id)}
                  />
                  <span>{course.title}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      {(draftsLoading || zoneDrafts.length > 0) && (
        <fieldset className="graph-ai-source-group" disabled={running}>
          <legend>本专区编课草稿（已选 {selectedDrafts.length} / {MAX_SELECT_DRAFTS}）</legend>
          {draftsLoading ? (
            <p className="graph-ai-hint">正在读取本专区草稿…</p>
          ) : (
            <div className="graph-ai-check-list">
              {zoneDrafts.map((draft) => {
                const checked = selectedDrafts.includes(draft.id);
                const limitReached = !checked && selectedDrafts.length >= MAX_SELECT_DRAFTS;
                return (
                  <label key={draft.id} className={"graph-ai-check-row" + (limitReached ? " is-muted" : "")}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={limitReached}
                      onChange={() => toggleDraft(draft.id)}
                    />
                    <span>{draft.title}</span>
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>
      )}

      <label className="graph-ai-field">
        <span className="graph-ai-field-head">
          <span>粘贴大纲或教程材料</span>
          <span className="graph-ai-counter">{material.length} / {MAX_MATERIAL_CHARS} 字</span>
        </span>
        <textarea
          rows={4}
          maxLength={MAX_MATERIAL_CHARS}
          disabled={running}
          value={material}
          placeholder="可直接粘贴课程大纲、文档章节或知识点说明（总材料预算 6,000 字）"
          onChange={(event) => { setMaterial(event.target.value); setError(""); }}
        />
      </label>

      <label className="graph-ai-field">
        <span>聚焦方向（可选，最多 {MAX_INTENT_CHARS} 字）</span>
        <input
          maxLength={MAX_INTENT_CHARS}
          disabled={running}
          value={intent}
          placeholder="例如：侧重核心概念、协议组件与上下游依赖"
          onChange={(event) => setIntent(event.target.value)}
        />
      </label>

      <p className="graph-ai-privacy" role="note">
        仅发送所选课程/草稿正文与粘贴内容，绝不读取私人笔记。
      </p>

      <div className="actions graph-ai-actions">
        <button
          type="button"
          className="primary"
          disabled={running || !hasMaterialInput || realBlocked || !data.revision}
          onClick={() => void runExtract()}
        >
          {running ? "正在提取…" : "开始提取"}
        </button>
        {running && (
          <button type="button" onClick={() => void cancelExtract()}>
            取消
          </button>
        )}
      </div>

      {running && (
        <p className="graph-ai-status" role="status">
          {mode === "real"
            ? `正在由 ${tutorConfig.providerLabel} 分析材料并核对原文依据，可能需要 10–30 秒，可随时取消…`
            : "正在核对提取材料与模式设置…"}
        </p>
      )}

      {error && <p className="graph-ai-error" role="alert">{error}</p>}

      {result && result.kind === "insufficient" && (
        <div className="graph-ai-result is-insufficient" role="status">
          <p className="graph-ai-feedback">{result.feedback}</p>
          {(result.gaps?.length ?? 0) > 0 && (
            <ul className="graph-ai-gaps">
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
        <div className="graph-ai-result" aria-label="提取结果预览">
          <div className="graph-ai-result-head">
            <strong>提取结果预览</strong>
            <span>
              已选 {checkedNodes.length} 个节点 · {effectiveEdges.length} 条关系
            </span>
          </div>
          <p className="graph-ai-feedback">{result.feedback}</p>
          {replyMeta && <small className="author-metrics">{replyMeta}</small>}

          {result.capacityNote && (
            <p className="graph-ai-warn" role="status">{result.capacityNote}</p>
          )}
          {(result.existingMatches?.length ?? 0) > 0 && (
            <p className="graph-ai-note">
              已跳过与当前图谱同名的节点：{result.existingMatches!.join("、")}
            </p>
          )}
          {(result.filteredCount ?? 0) > 0 && (
            <p className="graph-ai-note">
              后端已自动过滤 {result.filteredCount} 条未命中原文、重复或不符合图谱规则的候选。
            </p>
          )}

          {candidateNodes.length > 0 && (
            <div className="graph-ai-block">
              <h4>候选知识点（{checkedNodes.length} / {candidateNodes.length}）</h4>
              <ul className="graph-ai-list" aria-label="候选知识点列表">
                {candidateNodes.map((node, index) => (
                  <li key={node.key} className={"graph-ai-item" + (node.checked ? "" : " is-unchecked")}>
                    <label className="graph-ai-item-toggle">
                      <input
                        type="checkbox"
                        checked={node.checked}
                        aria-label={`勾选候选节点 ${node.title || node.originalTitle}`}
                        onChange={(event) => updateCandidateNode(node.key, "checked", event.target.checked)}
                      />
                      <span>候选节点 {index + 1}</span>
                    </label>
                    <div className="graph-ai-item-fields">
                      <div className="graph-ai-inline-row">
                        <label>
                          名称
                          <input
                            value={node.title}
                            maxLength={64}
                            disabled={!node.checked}
                            aria-label={`候选节点 ${index + 1} 名称`}
                            onChange={(event) => updateCandidateNode(node.key, "title", event.target.value)}
                          />
                        </label>
                        <label>
                          类型
                          <select
                            value={node.type}
                            disabled={!node.checked}
                            aria-label={`候选节点 ${index + 1} 类型`}
                            onChange={(event) => updateCandidateNode(node.key, "type", event.target.value as NodeType)}
                          >
                            {nodeTypeOptions.map(([val, label]) => (
                              <option key={val} value={val}>{label}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <label>
                        简介
                        <textarea
                          rows={2}
                          value={node.summary}
                          maxLength={200}
                          disabled={!node.checked}
                          aria-label={`候选节点 ${index + 1} 简介`}
                          onChange={(event) => updateCandidateNode(node.key, "summary", event.target.value)}
                        />
                      </label>
                      <p className="graph-ai-quote">原文依据：「{node.quote}」</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {candidateEdges.length > 0 && (
            <div className="graph-ai-block">
              <h4>候选关系（{effectiveEdges.length} / {candidateEdges.length}）</h4>
              <ul className="graph-ai-list" aria-label="候选关系列表">
                {candidateEdges.map((edge, index) => {
                  const blocked = edgeBlockedBy(edge);
                  const isDisabled = blocked.length > 0;
                  const isChecked = edge.checked && !isDisabled;
                  const srcLabel = resolveEndpointTitle(edge.source);
                  const tgtLabel = resolveEndpointTitle(edge.target);
                  return (
                    <li
                      key={edge.key}
                      className={"graph-ai-item" + (isDisabled ? " is-disabled" : !isChecked ? " is-unchecked" : "")}
                      data-disabled-by-node={isDisabled ? "true" : undefined}
                    >
                      <label className="graph-ai-item-toggle">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={isDisabled}
                          aria-label={`勾选候选关系 ${srcLabel} 到 ${tgtLabel}`}
                          onChange={(event) => updateCandidateEdge(edge.key, "checked", event.target.checked)}
                        />
                        <span className="graph-ai-edge-title">{srcLabel} → {tgtLabel}</span>
                      </label>
                      {isDisabled && (
                        <p className="graph-ai-dep-note">
                          已随节点「{blocked.join("」「")}」取消勾选（重新勾选节点后自动恢复）
                        </p>
                      )}
                      <div className="graph-ai-item-fields">
                        <label>
                          关系类型
                          <select
                            value={edge.kind}
                            disabled={!isChecked}
                            aria-label={`候选关系 ${index + 1} 类型`}
                            onChange={(event) => updateCandidateEdge(edge.key, "kind", event.target.value as EdgeKind)}
                          >
                            {edgeKindOptions.map(([val, label]) => (
                              <option key={val} value={val}>{label}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          关系理由
                          <input
                            value={edge.reason}
                            maxLength={200}
                            disabled={!isChecked}
                            aria-label={`候选关系 ${index + 1} 理由`}
                            onChange={(event) => updateCandidateEdge(edge.key, "reason", event.target.value)}
                          />
                        </label>
                        <p className="graph-ai-quote">原文依据：「{edge.quote}」</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {(result.gaps?.length ?? 0) > 0 && (
            <div className="graph-ai-block">
              <h4>材料缺口提醒</h4>
              <ul className="graph-ai-gaps">
                {result.gaps!.map((gap, idx) => <li key={idx}>{gap}</li>)}
              </ul>
            </div>
          )}

          {applyError && <p className="graph-ai-error" role="alert">{applyError}</p>}

          <div className="actions graph-ai-applybar">
            <button
              type="button"
              className="primary"
              disabled={checkedNodes.length === 0 && effectiveEdges.length === 0}
              onClick={handleApply}
            >
              填入图谱编辑器
            </button>
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setCandidateNodes([]);
                setCandidateEdges([]);
                setApplyError("");
                setReplyMeta(undefined);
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
