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
type CourseView = components["schemas"]["CourseView"];
type ExtractRunView = components["schemas"]["ZoneGraphExtractRunView"];
type ExtractResult = components["schemas"]["GraphExtractResult"];

const MAX_MATERIAL_CHARS = 6000;
const MAX_INTENT_CHARS = 300;
const MAX_SELECT_CHAPTERS = 12;

type SourceChapterItem = {
  key: string;
  parentId: string;
  chapterId: string;
  title: string;
  sectionChars: number;
};

type SourceGroup = {
  id: string;
  title: string;
  chapters: SourceChapterItem[];
};

function chapterKey(parentId: string, chapterId: string): string {
  return `${parentId}::${chapterId}`;
}

function estimateSectionChars(prefix: string, title: string, chapterTitle: string, objective: string, markdown: string): number {
  const lines = [`# ${prefix}：${title} · 章节：${chapterTitle}`];
  const obj = objective.trim();
  if (obj) lines.push(`目标：${obj}`);
  const body = markdown.replace(/\r\n/g, "\n").trim();
  if (body) lines.push(body);
  return lines.join("\n\n").length;
}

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
  const currentNodesRef = useRef(currentNodes);
  currentNodesRef.current = currentNodes;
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

  const [courseGroups, setCourseGroups] = useState<SourceGroup[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(false);
  const [draftGroups, setDraftGroups] = useState<SourceGroup[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [selectedCourseChapters, setSelectedCourseChapters] = useState<string[]>([]);
  const [selectedDraftChapters, setSelectedDraftChapters] = useState<string[]>([]);
  const [material, setMaterial] = useState("");
  const [intent, setIntent] = useState("");
  const [confirmTrim, setConfirmTrim] = useState(false);
  const [serverOverLimit, setServerOverLimit] = useState(false);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [applyError, setApplyError] = useState("");
  const [replyMeta, setReplyMeta] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<ExtractResult | null>(null);
  const [candidateNodes, setCandidateNodes] = useState<CandidateNodeDraft[]>([]);
  const [candidateEdges, setCandidateEdges] = useState<CandidateEdgeDraft[]>([]);
  const [ambiguousInfo, setAmbiguousInfo] = useState<{ count: number; titles: string[] } | null>(null);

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

  const zoneCourseIdsKey = useMemo(() => zoneCourses.map((c) => c.id).join(","), [zoneCourses]);

  useEffect(() => {
    let active = true;
    setSelectedCourseChapters([]);
    setConfirmTrim(false);
    setServerOverLimit(false);
    if (zoneCourses.length === 0) {
      setCourseGroups([]);
      setCoursesLoading(false);
      return () => { active = false; };
    }
    setCoursesLoading(true);
    void Promise.all(
      zoneCourses.map(async (course): Promise<SourceGroup> => {
        try {
          const loaded: CourseView = await api(`/projects/${encodeURIComponent(course.id)}?workspace=practice-a`);
          return {
            id: course.id,
            title: loaded.title || course.title,
            chapters: loaded.lessons.map((lesson, idx) => ({
              key: chapterKey(course.id, lesson.id),
              parentId: course.id,
              chapterId: lesson.id,
              title: lesson.title || `第 ${idx + 1} 章`,
              sectionChars: estimateSectionChars(
                "课程",
                loaded.title || course.title,
                lesson.title || `第 ${idx + 1} 章`,
                lesson.objective || "",
                lesson.markdown || "",
              ),
            })),
          };
        } catch {
          return { id: course.id, title: course.title, chapters: [] };
        }
      }),
    )
      .then((groups) => {
        if (active) setCourseGroups(groups);
      })
      .finally(() => {
        if (active) setCoursesLoading(false);
      });
    return () => { active = false; };
  }, [data.packId, zoneCourseIdsKey]);

  useEffect(() => {
    let active = true;
    setDraftsLoading(true);
    setSelectedDraftChapters([]);
    setConfirmTrim(false);
    setServerOverLimit(false);
    void api("/author/drafts")
      .then((loaded: DraftView[]) => {
        if (!active) return;
        const matched: SourceGroup[] = loaded
          .filter((item) => item.document.knowledgePack === data.packId)
          .map((item) => {
            const draftTitle = item.document.title.trim() || "未命名草稿";
            return {
              id: item.id,
              title: draftTitle,
              chapters: item.document.chapters.map((ch, idx) => {
                const chTitle = ch.title.trim() || `第 ${idx + 1} 章`;
                return {
                  key: chapterKey(item.id, ch.id),
                  parentId: item.id,
                  chapterId: ch.id,
                  title: chTitle,
                  sectionChars: estimateSectionChars(
                    "草稿",
                    draftTitle,
                    chTitle,
                    ch.objective || "",
                    ch.markdown || "",
                  ),
                };
              }),
            };
          });
        setDraftGroups(matched);
      })
      .catch(() => {
        if (active) setDraftGroups([]);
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
    setAmbiguousInfo(null);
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
    const existingGroups = new Map<string, EditableNode[]>();
    for (const item of baseNodes) {
      const nt = normTitle(item.title);
      const group = existingGroups.get(nt) ?? [];
      group.push(item);
      existingGroups.set(nt, group);
    }

    const ambiguousTitleSet = new Set<string>();
    const resolveRef = (rawTitle: string): { ref: GraphAiEndpointRef | null; ambiguous: boolean } => {
      const nt = normTitle(rawTitle);
      const key = candByNorm.get(nt);
      if (key) return { ref: { kind: "candidate", key }, ambiguous: false };
      const existing = existingGroups.get(nt);
      if (existing && existing.length > 1) {
        ambiguousTitleSet.add(existing[0].title);
        return { ref: null, ambiguous: true };
      }
      if (existing && existing.length === 1) {
        return {
          ref: { kind: "existing", id: existing[0].id, fallbackTitle: existing[0].title },
          ambiguous: false,
        };
      }
      return { ref: null, ambiguous: false };
    };

    const nextEdges: CandidateEdgeDraft[] = [];
    let ambiguousCount = 0;
    (extracted.edges ?? []).forEach((item, idx) => {
      const sourceRes = resolveRef(item.sourceTitle);
      const targetRes = resolveRef(item.targetTitle);
      if (sourceRes.ambiguous || targetRes.ambiguous) {
        ambiguousCount += 1;
        return;
      }
      if (!sourceRes.ref || !targetRes.ref) return;
      nextEdges.push({
        key: `edge-${idx}`,
        checked: true,
        source: sourceRes.ref,
        target: targetRes.ref,
        kind: item.kind,
        reason: item.reason,
        quote: item.quote,
      });
    });
    setCandidateNodes(nextNodes);
    setCandidateEdges(nextEdges);
    setAmbiguousInfo(
      ambiguousCount > 0 ? { count: ambiguousCount, titles: Array.from(ambiguousTitleSet) } : null,
    );
  }

  function resetTrimConfirmation() {
    setConfirmTrim(false);
    setServerOverLimit(false);
    setError("");
  }

  function toggleCourseChapter(key: string) {
    setSelectedCourseChapters((prev) => {
      if (prev.includes(key)) return prev.filter((item) => item !== key);
      if (prev.length >= MAX_SELECT_CHAPTERS) return prev;
      return [...prev, key];
    });
    resetTrimConfirmation();
  }

  function toggleCourseGroup(group: SourceGroup) {
    const keys = group.chapters.map((ch) => ch.key);
    if (keys.length === 0) return;
    setSelectedCourseChapters((prev) => {
      const allSelected = keys.every((k) => prev.includes(k));
      if (allSelected) {
        return prev.filter((k) => !keys.includes(k));
      }
      const next = [...prev];
      for (const k of keys) {
        if (!next.includes(k) && next.length < MAX_SELECT_CHAPTERS) {
          next.push(k);
        }
      }
      return next;
    });
    resetTrimConfirmation();
  }

  function toggleDraftChapter(key: string) {
    setSelectedDraftChapters((prev) => {
      if (prev.includes(key)) return prev.filter((item) => item !== key);
      if (prev.length >= MAX_SELECT_CHAPTERS) return prev;
      return [...prev, key];
    });
    resetTrimConfirmation();
  }

  function toggleDraftGroup(group: SourceGroup) {
    const keys = group.chapters.map((ch) => ch.key);
    if (keys.length === 0) return;
    setSelectedDraftChapters((prev) => {
      const allSelected = keys.every((k) => prev.includes(k));
      if (allSelected) {
        return prev.filter((k) => !keys.includes(k));
      }
      const next = [...prev];
      for (const k of keys) {
        if (!next.includes(k) && next.length < MAX_SELECT_CHAPTERS) {
          next.push(k);
        }
      }
      return next;
    });
    resetTrimConfirmation();
  }

  const courseChapterLookup = useMemo(() => {
    const map = new Map<string, SourceChapterItem>();
    for (const group of courseGroups) {
      for (const ch of group.chapters) map.set(ch.key, ch);
    }
    return map;
  }, [courseGroups]);

  const draftChapterLookup = useMemo(() => {
    const map = new Map<string, SourceChapterItem>();
    for (const group of draftGroups) {
      for (const ch of group.chapters) map.set(ch.key, ch);
    }
    return map;
  }, [draftGroups]);

  const estimatedTotalChars = useMemo(() => {
    const lens: number[] = [];
    for (const key of selectedCourseChapters) {
      const item = courseChapterLookup.get(key);
      if (item && item.sectionChars > 0) lens.push(item.sectionChars);
    }
    for (const key of selectedDraftChapters) {
      const item = draftChapterLookup.get(key);
      if (item && item.sectionChars > 0) lens.push(item.sectionChars);
    }
    const pasted = material.replace(/\r\n/g, "\n").trim();
    if (pasted) lens.push(pasted.length);
    if (lens.length === 0) return 0;
    return lens.reduce((acc, n) => acc + n, 0) + 7 * (lens.length - 1);
  }, [selectedCourseChapters, selectedDraftChapters, courseChapterLookup, draftChapterLookup, material]);

  const pastedTooLong = material.length > MAX_MATERIAL_CHARS;
  const overBudget = !pastedTooLong && (estimatedTotalChars > MAX_MATERIAL_CHARS || serverOverLimit);
  const hasMaterialInput =
    selectedCourseChapters.length > 0
    || selectedDraftChapters.length > 0
    || Boolean(material.trim());
  const realBlocked = mode === "real" && tutorConfig.credentialConfigured !== true;

  async function runExtract() {
    if (running || !data.revision) return;
    if (!hasMaterialInput) {
      setError("请至少勾选一节本专区课程/草稿章节，或在下方粘贴一段提取材料。");
      return;
    }
    if (pastedTooLong) {
      setError(`粘贴材料已达 ${material.length.toLocaleString("en-US")} 字，超过 6,000 字上限；已保留全文未截断，请精简至 6,000 字以内后再发送。`);
      return;
    }
    if (overBudget && !confirmTrim) {
      setError(`当前所选材料合计约 ${estimatedTotalChars.toLocaleString("en-US")} 字，超过 6,000 字上限；请减少勾选章节、精简粘贴内容，或勾选下方确认按各来源均衡截取后继续。`);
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
    setAmbiguousInfo(null);
    setReplyMeta(undefined);

    const courseChapters = selectedCourseChapters
      .map((key) => courseChapterLookup.get(key))
      .filter((item): item is SourceChapterItem => Boolean(item))
      .map((item) => ({ courseId: item.parentId, stepId: item.chapterId }));

    const draftChapters = selectedDraftChapters
      .map((key) => draftChapterLookup.get(key))
      .filter((item): item is SourceChapterItem => Boolean(item))
      .map((item) => ({ draftId: item.parentId, chapterId: item.chapterId }));

    const requestBody: components["schemas"]["ZoneGraphExtractRequest"] = {
      revision: data.revision,
      mode,
      material,
      courseIds: [],
      draftIds: [],
      courseChapters,
      draftChapters,
      confirmTrim,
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
        hydrateCandidates(reply.result, currentNodesRef.current);
      }
    } catch (cause) {
      if (requestSeqRef.current !== reqSeq || scopeKeyRef.current !== startScope) {
        return;
      }
      const message = cause instanceof Error ? cause.message : "图谱提取失败，请重试。";
      if (message.includes("6,000 字上限") || message.includes("均衡截取")) {
        setServerOverLimit(true);
      }
      setError(message);
    } finally {
      if (requestSeqRef.current === reqSeq && scopeKeyRef.current === startScope) {
        runningRef.current = false;
        setRunning(false);
      }
    }
  }

  async function cancelExtract() {
    if (!running) return;
    setError("");
    try {
      await stream.cancel();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? `取消失败：${cause.message}，可再次点击「取消」重试。` : "取消请求失败，请再次点击「取消」重试。");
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
    const titleCounts = new Map<string, number>();
    for (const node of currentNodesRef.current) {
      const nt = normTitle(node.title);
      titleCounts.set(nt, (titleCounts.get(nt) ?? 0) + 1);
    }
    for (const edge of effectiveEdges) {
      for (const endpoint of [edge.source, edge.target]) {
        if (endpoint.kind === "existing") {
          const existing = currentNodesById.get(endpoint.id);
          const nt = normTitle(existing?.title ?? endpoint.fallbackTitle);
          if ((titleCounts.get(nt) ?? 0) > 1) {
            setApplyError(`当前图谱中存在多个同名节点「${existing?.title ?? endpoint.fallbackTitle}」，请先取消勾选对应关系或重新提取后再填入。`);
            return;
          }
        }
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
        realNote="将向模型发送所选课程/草稿的标题、章节名、章节目标与正文、粘贴材料、聚焦方向及当前专区图谱结构（专区名称、简介与已有节点/关系），不会向模型发送私人笔记与学习进度；首字可能需要 10–30 秒，可随时取消。"
      />

      {(coursesLoading || courseGroups.length > 0) && (
        <fieldset className="graph-ai-source-group" disabled={running}>
          <legend>本专区课程章节（已选 {selectedCourseChapters.length} / {MAX_SELECT_CHAPTERS}）</legend>
          {coursesLoading ? (
            <p className="graph-ai-hint">正在读取本专区课程章节…</p>
          ) : (
            <div className="graph-ai-check-list">
              {courseGroups.map((group) => {
                const keys = group.chapters.map((ch) => ch.key);
                const selectedInGroup = keys.filter((k) => selectedCourseChapters.includes(k)).length;
                const allSelected = keys.length > 0 && selectedInGroup === keys.length;
                const groupDisabled =
                  keys.length === 0
                  || (!allSelected && selectedCourseChapters.length >= MAX_SELECT_CHAPTERS);
                return (
                  <div key={group.id} className="graph-ai-source-tree" role="group" aria-label={`${group.title} 章节列表`}>
                    <label className={"graph-ai-check-row graph-ai-group-row" + (groupDisabled ? " is-muted" : "")}>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        disabled={groupDisabled}
                        aria-label={group.title}
                        onChange={() => toggleCourseGroup(group)}
                      />
                      <span>
                        <strong>{group.title}</strong>
                        <small className="graph-ai-chapter-meta" aria-hidden="true">（{selectedInGroup}/{keys.length} 章）</small>
                      </span>
                    </label>
                    {group.chapters.length > 0 && (
                      <div className="graph-ai-chapter-children">
                        {group.chapters.map((chapter, idx) => {
                          const checked = selectedCourseChapters.includes(chapter.key);
                          const limitReached = !checked && selectedCourseChapters.length >= MAX_SELECT_CHAPTERS;
                          return (
                            <label key={chapter.key} className={"graph-ai-check-row is-child" + (limitReached ? " is-muted" : "")}>
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={limitReached}
                                aria-label={`选择章节 ${chapter.title}`}
                                onChange={() => toggleCourseChapter(chapter.key)}
                              />
                              <span>
                                {String(idx + 1).padStart(2, "0")} {chapter.title}
                                <small className="graph-ai-chapter-meta"> · {chapter.sectionChars.toLocaleString("en-US")} 字</small>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </fieldset>
      )}

      {(draftsLoading || draftGroups.length > 0) && (
        <fieldset className="graph-ai-source-group" disabled={running}>
          <legend>本专区编课草稿章节（已选 {selectedDraftChapters.length} / {MAX_SELECT_CHAPTERS}）</legend>
          {draftsLoading ? (
            <p className="graph-ai-hint">正在读取本专区草稿…</p>
          ) : (
            <div className="graph-ai-check-list">
              {draftGroups.map((group) => {
                const keys = group.chapters.map((ch) => ch.key);
                const selectedInGroup = keys.filter((k) => selectedDraftChapters.includes(k)).length;
                const allSelected = keys.length > 0 && selectedInGroup === keys.length;
                const groupDisabled =
                  keys.length === 0
                  || (!allSelected && selectedDraftChapters.length >= MAX_SELECT_CHAPTERS);
                return (
                  <div key={group.id} className="graph-ai-source-tree" role="group" aria-label={`${group.title} 章节列表`}>
                    <label className={"graph-ai-check-row graph-ai-group-row" + (groupDisabled ? " is-muted" : "")}>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        disabled={groupDisabled}
                        aria-label={group.title}
                        onChange={() => toggleDraftGroup(group)}
                      />
                      <span>
                        <strong>{group.title}</strong>
                        <small className="graph-ai-chapter-meta" aria-hidden="true">（{selectedInGroup}/{keys.length} 章）</small>
                      </span>
                    </label>
                    {group.chapters.length > 0 && (
                      <div className="graph-ai-chapter-children">
                        {group.chapters.map((chapter, idx) => {
                          const checked = selectedDraftChapters.includes(chapter.key);
                          const limitReached = !checked && selectedDraftChapters.length >= MAX_SELECT_CHAPTERS;
                          return (
                            <label key={chapter.key} className={"graph-ai-check-row is-child" + (limitReached ? " is-muted" : "")}>
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={limitReached}
                                aria-label={`选择章节 ${chapter.title}`}
                                onChange={() => toggleDraftChapter(chapter.key)}
                              />
                              <span>
                                {String(idx + 1).padStart(2, "0")} {chapter.title}
                                <small className="graph-ai-chapter-meta"> · {chapter.sectionChars.toLocaleString("en-US")} 字</small>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </fieldset>
      )}

      <label className="graph-ai-field">
        <span className="graph-ai-field-head">
          <span>粘贴大纲或教程材料</span>
          <span className={"graph-ai-counter" + (pastedTooLong ? " is-over" : "")}>
            {material.length.toLocaleString("en-US")} / {MAX_MATERIAL_CHARS.toLocaleString("en-US")} 字
          </span>
        </span>
        <textarea
          rows={4}
          disabled={running}
          value={material}
          placeholder="可直接粘贴课程大纲、文档章节或知识点说明（单段及总材料预算 6,000 字）"
          onChange={(event) => { setMaterial(event.target.value); resetTrimConfirmation(); }}
        />
      </label>

      {pastedTooLong && (
        <p className="graph-ai-error" role="alert">
          粘贴材料已达 {material.length.toLocaleString("en-US")} 字，超过 {MAX_MATERIAL_CHARS.toLocaleString("en-US")} 字上限；已保留完整粘贴内容未截断，请精简至 {MAX_MATERIAL_CHARS.toLocaleString("en-US")} 字以内后再发送。
        </p>
      )}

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

      {hasMaterialInput && (
        <p className={"graph-ai-budget" + (overBudget ? " is-over" : "")} role="status">
          当前已选材料合计约 {estimatedTotalChars.toLocaleString("en-US")} / {MAX_MATERIAL_CHARS.toLocaleString("en-US")} 字
        </p>
      )}

      {overBudget && (
        <div className="graph-ai-trim-confirm" role="group" aria-label="材料超限确认">
          <p className="graph-ai-warn">
            当前所选材料合计约 {estimatedTotalChars.toLocaleString("en-US")} 字，超过 {MAX_MATERIAL_CHARS.toLocaleString("en-US")} 字上限。建议减少勾选章节或精简粘贴内容；如仍需继续，系统将按各来源均衡截取后发送（不静默丢弃任一来源）。
          </p>
          <label className="graph-ai-check-row">
            <input
              type="checkbox"
              checked={confirmTrim}
              disabled={running}
              onChange={(event) => { setConfirmTrim(event.target.checked); setError(""); }}
            />
            <span>我已知晓超限，确认按各来源均衡截取至 6,000 字后发送</span>
          </label>
        </div>
      )}

      <p className="graph-ai-privacy" role="note">
        将向模型发送所选课程/草稿的标题、章节名、章节目标与正文、粘贴材料、聚焦方向及当前专区图谱结构（专区名称、简介与已有节点/关系），不会向模型发送私人笔记与学习进度。
      </p>

      <div className="actions graph-ai-actions">
        <button
          type="button"
          className="primary"
          disabled={running || !hasMaterialInput || realBlocked || !data.revision || pastedTooLong || (overBudget && !confirmTrim)}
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
          {ambiguousInfo && (
            <p className="graph-ai-warn" role="status">
              当前图谱存在同名已有节点（{ambiguousInfo.titles.join("、")}），已自动跳过 {ambiguousInfo.count} 条存在歧义的候选关系，如需关联请在图谱编辑器中按具体节点手动添加。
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
                setAmbiguousInfo(null);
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
