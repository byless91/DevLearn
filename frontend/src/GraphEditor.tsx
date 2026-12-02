import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api";
import type { Knowledge } from "./Graph";
import type { components } from "./schema";

type EditableNode = components["schemas"]["FlexibleNode"];
type EditableEdge = components["schemas"]["FlexibleEdge"];
type EditableSource = components["schemas"]["FlexibleSource"];
type NodeType = EditableNode["type"];
type EdgeKind = EditableEdge["kind"];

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

function allocateSlug(base: string, existing: Set<string>, prefix = "node"): string {
  const normalized = base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  let seed = normalized && /^[a-z]/.test(normalized) ? normalized.slice(0, 28) : `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
  seed = seed.replace(/-+$/g, "") || prefix;
  if (!existing.has(seed)) return seed;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${seed.slice(0, 32)}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${prefix}-${Date.now().toString(36)}`;
}

export interface GraphEditorProps {
  data: Knowledge;
  selectedNodeId: string;
  zoneCourses: { id: string; title: string }[];
  onSelectNode: (id: string) => void;
  onSaved: (updated: Knowledge) => void;
  onCloneZone?: () => void;
  cloning?: boolean;
  onClose: () => void;
}

export function GraphEditor({
  data,
  selectedNodeId,
  zoneCourses,
  onSelectNode,
  onSaved,
  onCloneZone,
  cloning = false,
  onClose,
}: GraphEditorProps) {
  const [title, setTitle] = useState(data.title);
  const [summary, setSummary] = useState(data.summary ?? "");
  const [nodes, setNodes] = useState<EditableNode[]>(() => data.nodes.map((item) => ({ ...item, evidence: [...(item.evidence ?? [])] })));
  const [edges, setEdges] = useState<EditableEdge[]>(() => data.edges.map((item) => ({ ...item, evidence: [...(item.evidence ?? [])] })));
  const [sources, setSources] = useState<Record<string, EditableSource>>(() => ({ ...data.sources }));
  const [editingId, setEditingId] = useState(() => selectedNodeId || data.nodes[0]?.id || "");
  const [addingNode, setAddingNode] = useState(false);
  const [newNodeTitle, setNewNodeTitle] = useState("");
  const [newNodeType, setNewNodeType] = useState<NodeType>("concept");
  const [newNodeSummary, setNewNodeSummary] = useState("");
  const [newNodeProjectId, setNewNodeProjectId] = useState("");
  const [newNodeSourceUrl, setNewNodeSourceUrl] = useState("");
  const [newNodeSourceTitle, setNewNodeSourceTitle] = useState("");

  const [edgeSource, setEdgeSource] = useState(() => selectedNodeId || data.nodes[0]?.id || "");
  const [edgeKind, setEdgeKind] = useState<EdgeKind>("related_to");
  const [edgeTarget, setEdgeTarget] = useState(() => data.nodes[1]?.id || data.nodes[0]?.id || "");
  const [edgeReason, setEdgeReason] = useState("");

  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [sourceTitleInput, setSourceTitleInput] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [needsDraftPrune, setNeedsDraftPrune] = useState(false);

  useEffect(() => {
    setTitle(data.title);
    setSummary(data.summary ?? "");
    setNodes(data.nodes.map((item) => ({ ...item, evidence: [...(item.evidence ?? [])] })));
    setEdges(data.edges.map((item) => ({ ...item, evidence: [...(item.evidence ?? [])] })));
    setSources({ ...data.sources });
    setNeedsDraftPrune(false);
  }, [data.packId, data.revision]);

  useEffect(() => {
    if (selectedNodeId && nodes.some((item) => item.id === selectedNodeId)) {
      setEditingId(selectedNodeId);
    }
  }, [selectedNodeId, nodes]);

  const lockedNodeSet = useMemo(() => new Set(data.lockedNodeIds ?? []), [data.lockedNodeIds]);
  const lockedEdgeSet = useMemo(() => new Set(data.lockedEdgeIds ?? []), [data.lockedEdgeIds]);
  const isBuiltinLocked = data.zoneKind === "builtin" || lockedNodeSet.size > 0;
  const activeNode = nodes.find((item) => item.id === editingId) ?? nodes[0];
  const activeNodeLocked = Boolean(activeNode && lockedNodeSet.has(activeNode.id));
  const nodeTitle = (id: string) => nodes.find((item) => item.id === id)?.title ?? id;
  const nodeOptionLabel = (item: EditableNode, withId = false) => {
    const suffix = isBuiltinLocked && !lockedNodeSet.has(item.id) ? "（新增）" : "";
    return withId ? `${item.title}${suffix}（${item.id}）` : `${item.title}${suffix}`;
  };

  useEffect(() => {
    const firstKey = activeNode?.evidence?.[0];
    const existing = firstKey ? sources[firstKey] : undefined;
    setSourceUrlInput(existing?.url ?? "");
    setSourceTitleInput(existing?.title ?? "");
  }, [activeNode?.id]);

  function updateNodeField<K extends keyof EditableNode>(id: string, key: K, value: EditableNode[K]) {
    if (lockedNodeSet.has(id)) return;
    setNodes((prev) => prev.map((item) => {
      if (item.id !== id) return item;
      const next = { ...item, [key]: value };
      if (key === "type" && value !== "project") next.projectId = null;
      return next;
    }));
    setError("");
    setNotice("");
    setNeedsDraftPrune(false);
  }

  function applyNodeSource() {
    if (!activeNode || lockedNodeSet.has(activeNode.id)) return;
    const url = sourceUrlInput.trim();
    const label = sourceTitleInput.trim() || activeNode.title;
    if (!url) {
      updateNodeField(activeNode.id, "evidence", []);
      return;
    }
    const key = activeNode.evidence?.[0] ?? allocateSlug(activeNode.id + "-src", new Set(Object.keys(sources)), "src");
    setSources((prev) => ({
      ...prev,
      [key]: {
        title: label,
        url,
        version: "自定义",
        rights: "用户自建引证",
      },
    }));
    updateNodeField(activeNode.id, "evidence", [key]);
  }

  function handleAddNode() {
    const cleanTitle = newNodeTitle.trim();
    const cleanSummary = newNodeSummary.trim();
    if (!cleanTitle || !cleanSummary) {
      setError("新增节点请填写节点名称与简介。");
      return;
    }
    const existingIds = new Set(nodes.map((item) => item.id));
    const id = allocateSlug(cleanTitle, existingIds, "node");
    const nextSources = { ...sources };
    const evidence: string[] = [];
    if (newNodeSourceUrl.trim()) {
      const srcKey = allocateSlug(id + "-src", new Set(Object.keys(nextSources)), "src");
      nextSources[srcKey] = {
        title: newNodeSourceTitle.trim() || cleanTitle,
        url: newNodeSourceUrl.trim(),
        version: "自定义",
        rights: "用户自建引证",
      };
      evidence.push(srcKey);
    }
    const created: EditableNode = {
      id,
      title: cleanTitle,
      type: newNodeType,
      summary: cleanSummary,
      evidence,
      projectId: newNodeType === "project" && newNodeProjectId ? newNodeProjectId : null,
    };
    setSources(nextSources);
    setNodes((prev) => [...prev, created]);
    setEditingId(id);
    onSelectNode(id);
    setEdgeTarget(id);
    setAddingNode(false);
    setNewNodeTitle("");
    setNewNodeSummary("");
    setNewNodeProjectId("");
    setNewNodeSourceUrl("");
    setNewNodeSourceTitle("");
    setError("");
    setNotice(`已添加待保存节点「${cleanTitle}」，点击「保存图谱」生效。`);
  }

  function handleDeleteNode(id: string) {
    if (lockedNodeSet.has(id)) {
      setError("内置知识点不可删除或修改。");
      return;
    }
    if (nodes.length <= 1) {
      setError("专区图谱至少需要保留 1 个知识点。");
      return;
    }
    const remaining = nodes.filter((item) => item.id !== id);
    setNodes(remaining);
    setEdges((prev) => prev.filter((edge) => edge.source !== id && edge.target !== id));
    const fallback = remaining[0]?.id ?? "";
    setEditingId(fallback);
    if (fallback) onSelectNode(fallback);
    setError("");
    setNeedsDraftPrune(false);
    setNotice("已移除该节点及关联边，点击「保存图谱」生效。");
  }

  function handleAddEdge() {
    const src = edgeSource || nodes[0]?.id || "";
    const tgt = edgeTarget || nodes[1]?.id || "";
    const reason = edgeReason.trim();
    if (!src || !tgt || src === tgt) {
      setError("请选择两个不同的节点建立关系。");
      return;
    }
    if (lockedNodeSet.has(src) && lockedNodeSet.has(tgt)) {
      setError("内置知识点之间不可新增或更改关系，请至少选择一个你新增的知识点。");
      return;
    }
    if (!reason) {
      setError("请填写这条关系的简要理由。");
      return;
    }
    const id = `${src}.${edgeKind}.${tgt}`;
    if (edges.some((edge) => edge.id === id)) {
      setError("相同的关系已存在。");
      return;
    }
    setEdges((prev) => [...prev, { id, source: src, target: tgt, kind: edgeKind, reason, evidence: [] }]);
    setEdgeReason("");
    setError("");
    setNotice("已添加待保存关系，点击「保存图谱」生效。");
  }

  function handleDeleteEdge(id: string) {
    if (lockedEdgeSet.has(id)) {
      setError("内置知识关系不可删除或修改。");
      return;
    }
    setEdges((prev) => prev.filter((edge) => edge.id !== id));
    setError("");
    setNotice("已移除该关系，点击「保存图谱」生效。");
  }

  async function save(pruneDraftRefs = false) {
    if (busy || !data.revision) return;
    if (!title.trim()) {
      setError("专区名称不能为空。");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const usedSourceKeys = new Set<string>();
      for (const item of nodes) {
        for (const key of item.evidence ?? []) usedSourceKeys.add(key);
      }
      for (const item of edges) {
        for (const key of item.evidence ?? []) usedSourceKeys.add(key);
      }
      const trimmedSources: Record<string, EditableSource> = {};
      for (const key of usedSourceKeys) {
        if (sources[key]) trimmedSources[key] = sources[key];
      }
      const updated: Knowledge = await api(
        `/zones/${data.packId}`,
        {
          revision: data.revision,
          title: title.trim(),
          summary: summary.trim(),
          sources: trimmedSources,
          nodes: nodes.map((item) => ({
            ...item,
            evidence: item.evidence ?? [],
            projectId: item.type === "project" ? (item.projectId ?? null) : null,
          })),
          edges: edges.map((item) => ({
            ...item,
            evidence: item.evidence ?? [],
          })),
          pruneDraftRefs,
        },
        "PUT",
      );
      setNeedsDraftPrune(false);
      setNotice("图谱已保存。");
      onSaved(updated);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "保存失败，请重试";
      setError(message);
      if (cause instanceof ApiError && cause.status === 409 && message.includes("草稿")) {
        setNeedsDraftPrune(true);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="graph-editor" aria-label="编辑专区图谱">
      <header className="graph-detail-head">
        <small>编辑图谱 · 修订 {data.revision ?? 1}</small>
        <button type="button" className="graph-detail-close" onClick={onClose}>
          完成编辑
        </button>
      </header>

      {isBuiltinLocked && (
        <div className="graph-editor-lock-banner" role="note" aria-label="内置专区增量编辑说明">
          <p>当前为内置专区：已有知识点与原有关系已锁定；你可以自由新增个人知识点，并将其关联到任意已有或新增节点。</p>
          {onCloneZone && (
            <button type="button" disabled={cloning || busy} onClick={onCloneZone}>
              {cloning ? "正在复制…" : "复制为我的专区"}
            </button>
          )}
        </div>
      )}

      <div className="graph-editor-section">
        <label>
          专区名称
          <input value={title} maxLength={64} disabled={isBuiltinLocked || busy} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          专区简介
          <textarea rows={2} value={summary} maxLength={240} disabled={isBuiltinLocked || busy} onChange={(e) => setSummary(e.target.value)} />
        </label>
      </div>

      <div className="graph-editor-section">
        <div className="graph-editor-head">
          <h3>知识点（{nodes.length}）</h3>
          <button
            type="button"
            aria-expanded={addingNode}
            onClick={() => { setAddingNode((value) => !value); setError(""); }}
          >
            {addingNode ? "取消新增" : "+ 新增节点"}
          </button>
        </div>

        {addingNode && (
          <div className="graph-editor-subform" role="group" aria-label="新增知识点">
            <label>
              新节点名称
              <input value={newNodeTitle} maxLength={64} placeholder="例如 提示词测试"
                onChange={(e) => setNewNodeTitle(e.target.value)} />
            </label>
            <label>
              新节点类型
              <select value={newNodeType} onChange={(e) => setNewNodeType(e.target.value as NodeType)}>
                {nodeTypeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>
              新节点简介
              <textarea rows={2} value={newNodeSummary} maxLength={200} placeholder="一句话说明这个知识点的核心作用"
                onChange={(e) => setNewNodeSummary(e.target.value)} />
            </label>
            {newNodeType === "project" && (
              <label>
                绑定本专区课程（可选）
                <select value={newNodeProjectId} onChange={(e) => setNewNodeProjectId(e.target.value)}>
                  <option value="">暂不绑定课程</option>
                  {zoneCourses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
                </select>
              </label>
            )}
            <label>
              来源链接（可选 HTTPS）
              <input type="url" value={newNodeSourceUrl} placeholder="https://..."
                onChange={(e) => setNewNodeSourceUrl(e.target.value)} />
            </label>
            {newNodeSourceUrl.trim() && (
              <label>
                来源标题
                <input value={newNodeSourceTitle} placeholder="可选标题"
                  onChange={(e) => setNewNodeSourceTitle(e.target.value)} />
              </label>
            )}
            <div className="actions">
              <button type="button" className="primary" onClick={handleAddNode}>加入画布</button>
            </div>
          </div>
        )}

        <label>
          当前编辑节点
          <select
            value={activeNode?.id ?? ""}
            onChange={(e) => { setEditingId(e.target.value); onSelectNode(e.target.value); }}
          >
            {nodes.map((item) => <option key={item.id} value={item.id}>{nodeOptionLabel(item, true)}</option>)}
          </select>
        </label>

        {activeNode && (
          <div className="graph-editor-subform">
            {activeNodeLocked && (
              <div className="graph-editor-lock-head">
                <span className="graph-editor-lock-badge">内置锁定</span>
                <span className="graph-editor-lock-note">这是内置知识点，不可删除或修改；可点击上方「+ 新增节点」添加你的想法。</span>
              </div>
            )}
            <label>
              节点名称
              <input
                value={activeNode.title}
                maxLength={64}
                disabled={activeNodeLocked || busy}
                onChange={(e) => updateNodeField(activeNode.id, "title", e.target.value)}
              />
            </label>
            <label>
              节点类型
              <select
                value={activeNode.type}
                disabled={activeNodeLocked || busy}
                onChange={(e) => updateNodeField(activeNode.id, "type", e.target.value as NodeType)}
              >
                {nodeTypeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>
              节点简介
              <textarea
                rows={2}
                value={activeNode.summary}
                maxLength={200}
                disabled={activeNodeLocked || busy}
                onChange={(e) => updateNodeField(activeNode.id, "summary", e.target.value)}
              />
            </label>
            {activeNode.type === "project" && (
              <label>
                绑定课程（可选）
                <select
                  value={activeNode.projectId ?? ""}
                  disabled={activeNodeLocked || busy}
                  onChange={(e) => updateNodeField(activeNode.id, "projectId", e.target.value || null)}
                >
                  <option value="">暂不绑定课程</option>
                  {zoneCourses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
                </select>
              </label>
            )}
            <label>
              参考来源链接（可选 HTTPS）
              <input
                type="url"
                value={sourceUrlInput}
                placeholder="https://..."
                disabled={activeNodeLocked || busy}
                onChange={(e) => setSourceUrlInput(e.target.value)}
                onBlur={applyNodeSource}
              />
            </label>
            {sourceUrlInput.trim() && (
              <label>
                参考来源标题
                <input
                  value={sourceTitleInput}
                  placeholder="来源标题"
                  disabled={activeNodeLocked || busy}
                  onChange={(e) => setSourceTitleInput(e.target.value)}
                  onBlur={applyNodeSource}
                />
              </label>
            )}
            {!activeNodeLocked && (
              <div className="actions">
                <button
                  type="button"
                  className="danger-ghost"
                  disabled={nodes.length <= 1 || busy}
                  onClick={() => handleDeleteNode(activeNode.id)}
                >
                  删除当前节点
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="graph-editor-section">
        <div className="graph-editor-head">
          <h3>关系边（{edges.length}）</h3>
        </div>
        <div className="graph-editor-subform" role="group" aria-label="添加知识关系">
          <label>
            起点节点
            <select value={edgeSource} onChange={(e) => setEdgeSource(e.target.value)}>
              {nodes.map((item) => <option key={item.id} value={item.id}>{nodeOptionLabel(item)}</option>)}
            </select>
          </label>
          <label>
            关系类型
            <select value={edgeKind} onChange={(e) => setEdgeKind(e.target.value as EdgeKind)}>
              {edgeKindOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>
            终点节点
            <select value={edgeTarget} onChange={(e) => setEdgeTarget(e.target.value)}>
              {nodes.map((item) => <option key={item.id} value={item.id}>{nodeOptionLabel(item)}</option>)}
            </select>
          </label>
          <label>
            关系理由
            <input value={edgeReason} maxLength={200} placeholder="说明为什么存在这条关系"
              onChange={(e) => setEdgeReason(e.target.value)} />
          </label>
          <div className="actions">
            <button type="button" disabled={nodes.length < 2} onClick={handleAddEdge}>添加关系</button>
          </div>
        </div>
        {edges.length > 0 && (
          <ul className="graph-editor-edges">
            {edges.map((edge) => {
              const label = edgeKindOptions.find(([k]) => k === edge.kind)?.[1] ?? edge.kind;
              const edgeLocked = lockedEdgeSet.has(edge.id);
              return (
                <li key={edge.id}>
                  <span>{nodeTitle(edge.source)} · {label} → {nodeTitle(edge.target)}</span>
                  {edgeLocked ? (
                    <span className="graph-editor-lock-badge">内置锁定</span>
                  ) : (
                    <button
                      type="button"
                      className="danger-ghost"
                      aria-label={`删除关系 ${nodeTitle(edge.source)} 到 ${nodeTitle(edge.target)}`}
                      onClick={() => handleDeleteEdge(edge.id)}
                    >
                      删除
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {error && <p role="alert">{error}</p>}
      {notice && <p className="hint" role="status">{notice}</p>}

      <div className="actions graph-editor-savebar">
        <button type="button" className="primary" disabled={busy} onClick={() => void save(false)}>
          {busy ? "正在保存…" : "保存图谱"}
        </button>
        {needsDraftPrune && (
          <button type="button" className="danger" disabled={busy} onClick={() => void save(true)}>
            清理草稿引用并保存
          </button>
        )}
      </div>
    </div>
  );
}
