import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import cytoscape from "cytoscape";
import { api } from "./api";
import { GraphEditor } from "./GraphEditor";
import type { components } from "./schema";

export type Knowledge = components["schemas"]["GraphView"];
export type GraphMentorRelation = {
  id: string;
  label: string;
  sourceTitle: string;
  targetTitle: string;
  graphVersion: string;
  graphId?: string;
};
export type GraphMentorContext = {
  packTitle: string;
  nodeId: string;
  nodeTitle: string;
  nodeTypeLabel: string;
  nodeSummary: string;
  relations: GraphMentorRelation[];
};
type Edge = Knowledge["edges"][number];
type Node = Knowledge["nodes"][number];
type Tag = components["schemas"]["TagGroup"];
type TaggedNode = Tag["nodes"][number];
type TagAction = components["schemas"]["TagChange"]["action"];
const tagsPath = "/knowledge/tags";
const DRAWER_WIDTH_KEY = "devlearn.graphDrawerWidth";
const DRAWER_MIN = 260;
const DRAWER_MAX = 720;
const CANVAS_MIN = 240;
const MASTERED_CHECK_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">'
  + '<path d="M5.5 12.6L9.9 17L18.5 7.6" stroke="#ffffff" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round"/>'
  + "</svg>",
)}`;

function readStoredDrawerWidth(): number | null {
  try {
    const raw = localStorage.getItem(DRAWER_WIDTH_KEY);
    if (raw === null) return null;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= DRAWER_MIN && parsed <= DRAWER_MAX) {
      return Math.round(parsed);
    }
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return null;
}

function writeStoredDrawerWidth(value: number | null) {
  try {
    if (value === null) localStorage.removeItem(DRAWER_WIDTH_KEY);
    else localStorage.setItem(DRAWER_WIDTH_KEY, String(Math.round(value)));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

const types: Record<Node["type"], [string, string]> = {
  domain: ["领域", "--graph-domain"],
  concept: ["概念", "--graph-concept"],
  framework: ["框架", "--graph-framework"],
  library: ["库", "--graph-framework"],
  architecture: ["架构", "--graph-pattern"],
  pattern: ["模式", "--graph-pattern"],
  tool: ["工具与语言", "--graph-tool"],
  project: ["项目", "--graph-project"],
};

const directions: Record<Edge["kind"], string> = {
  contains: "包含", requires: "依赖", uses: "使用", implements: "实现",
  extends: "扩展", alternative_to: "可替代", teaches: "教授", related_to: "关联",
};

const matchesTitle = (item: Node, value: string) =>
  item.title.toLowerCase().includes(value.trim().toLowerCase());

const typeOrder: Node["type"][] = [
  "domain",
  "concept",
  "architecture",
  "pattern",
  "framework",
  "library",
  "tool",
  "project",
];

function wrapAngleDiff(target: number, base: number) {
  let diff = target - base;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function defaultPositions(nodes: Node[], edges: Edge[] = []) {
  const positions = new Map<string, cytoscape.Position>();
  if (nodes.length === 0) return positions;
  const indexById = new Map(nodes.map((item, idx) => [item.id, idx]));
  const center = nodes.find((item) => item.type === "domain") ?? nodes[0];
  positions.set(center.id, { x: 0, y: 0 });
  const rest = nodes.filter((item) => item.id !== center.id);
  if (rest.length === 0) return positions;

  const adj = new Map<string, Set<string>>();
  for (const item of nodes) adj.set(item.id, new Set());
  for (const edge of edges) {
    if (!adj.has(edge.source) || !adj.has(edge.target) || edge.source === edge.target) continue;
    adj.get(edge.source)!.add(edge.target);
    adj.get(edge.target)!.add(edge.source);
  }

  const centerNeighbors = adj.get(center.id)!;
  let innerRaw = rest.filter((item) => centerNeighbors.has(item.id));
  if (innerRaw.length === 0) {
    innerRaw = rest.slice(0, Math.min(6, rest.length));
  }
  const innerSet = new Set(innerRaw.map((item) => item.id));
  const outerRaw = rest.filter((item) => !innerSet.has(item.id));

  // Order inner-ring nodes by mutual adjacency so connected inner nodes sit side by side.
  const innerOrdered: Node[] = [];
  const remainingInner = new Set(innerRaw.map((item) => item.id));
  const innerById = new Map(innerRaw.map((item) => [item.id, item]));
  const innerDegree = (id: string) =>
    [...(adj.get(id) ?? [])].filter((neighbor) => remainingInner.has(neighbor)).length;

  while (remainingInner.size > 0) {
    let pickId: string | undefined;
    const prev = innerOrdered[innerOrdered.length - 1];
    if (prev) {
      const candidates = [...(adj.get(prev.id) ?? [])].filter((neighbor) => remainingInner.has(neighbor));
      if (candidates.length > 0) {
        candidates.sort((a, b) => innerDegree(a) - innerDegree(b) || (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0));
        pickId = candidates[0];
      }
    }
    if (!pickId) {
      const allLeft = [...remainingInner];
      allLeft.sort((a, b) => {
        const degDiff = innerDegree(a) - innerDegree(b);
        if (degDiff !== 0) return degDiff;
        return (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0);
      });
      pickId = allLeft[0];
    }
    remainingInner.delete(pickId);
    innerOrdered.push(innerById.get(pickId)!);
  }

  const innerAngles = new Map<string, number>();
  const innerRadiusX = Math.max(148, Math.min(182, 130 + innerOrdered.length * 9));
  const innerRadiusY = innerRadiusX * 0.66;
  innerOrdered.forEach((item, idx) => {
    const angle = (idx * Math.PI * 2) / innerOrdered.length - Math.PI / 2;
    innerAngles.set(item.id, angle);
    positions.set(item.id, {
      x: Math.round(Math.cos(angle) * innerRadiusX),
      y: Math.round(Math.sin(angle) * innerRadiusY),
    });
  });

  if (outerRaw.length === 0) return positions;

  // Group outer nodes around the circular mean angle of their parent inner node(s).
  const outerWithTarget = outerRaw.map((item) => {
    const directParents = [...(adj.get(item.id) ?? [])].filter((neighbor) => innerAngles.has(neighbor));
    const parentIds = directParents.length > 0
      ? directParents
      : [...new Set(
        [...(adj.get(item.id) ?? [])].flatMap((neighbor) =>
          [...(adj.get(neighbor) ?? [])].filter((hop2) => innerAngles.has(hop2)),
        ),
      )];
    let targetAngle: number;
    if (parentIds.length > 0) {
      let sumSin = 0;
      let sumCos = 0;
      for (const pid of parentIds) {
        const ang = innerAngles.get(pid)!;
        sumSin += Math.sin(ang);
        sumCos += Math.cos(ang);
      }
      targetAngle = Math.hypot(sumSin, sumCos) > 1e-4
        ? Math.atan2(sumSin, sumCos)
        : innerAngles.get(parentIds[0])!;
    } else {
      const rank = Math.max(0, typeOrder.indexOf(item.type));
      targetAngle = (rank * Math.PI * 2) / typeOrder.length - Math.PI / 2;
    }
    const normalized = ((targetAngle + Math.PI / 2) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
    return {
      item,
      targetAngle,
      normalized,
      typeRank: Math.max(0, typeOrder.indexOf(item.type)),
      originalIndex: indexById.get(item.id) ?? 0,
    };
  });

  outerWithTarget.sort((a, b) => {
    if (Math.abs(a.normalized - b.normalized) > 1e-4) return a.normalized - b.normalized;
    if (a.typeRank !== b.typeRank) return a.typeRank - b.typeRank;
    return a.originalIndex - b.originalIndex;
  });

  const count = outerWithTarget.length;
  const step = (Math.PI * 2) / count;
  let shiftSin = 0;
  let shiftCos = 0;
  outerWithTarget.forEach((entry, idx) => {
    const diff = entry.targetAngle - idx * step;
    shiftSin += Math.sin(diff);
    shiftCos += Math.cos(diff);
  });
  const baseOffset = Math.hypot(shiftSin, shiftCos) > 1e-4
    ? Math.atan2(shiftSin, shiftCos)
    : -Math.PI / 2;

  const outerRadiusX = Math.max(290, Math.min(350, 226 + count * 7.5));
  const outerRadiusY = outerRadiusX * 0.64;
  outerWithTarget.forEach((entry, idx) => {
    const slotAngle = baseOffset + idx * step;
    const nudge = Math.max(-step * 0.24, Math.min(step * 0.24, wrapAngleDiff(entry.targetAngle, slotAngle) * 0.45));
    const angle = slotAngle + nudge;
    const radialScale = count >= 12 ? (idx % 2 === 0 ? 0.94 : 1.04) : 1;
    positions.set(entry.item.id, {
      x: Math.round(Math.cos(angle) * outerRadiusX * radialScale),
      y: Math.round(Math.sin(angle) * outerRadiusY * radialScale),
    });
  });

  return positions;
}

function savedPositions(key: string, nodes: Node[]) {
  const positions = new Map<string, cytoscape.Position>();
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    for (const { id } of nodes) {
      const point = saved?.[id];
      if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) positions.set(id, point);
    }
  } catch {
    // A blocked or invalid cache does not affect the default layout.
  }
  return positions;
}

function NodeTags({ groups, names, busy, change }: {
  groups: Tag[];
  names: string[];
  busy: boolean;
  change: (name: string, action: TagAction) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const namesId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (editing) inputRef.current?.focus(); }, [editing]);

  async function save(name: string, action: TagAction) {
    setError("");
    setFeedback("");
    try {
      await change(name, action);
      if (action === "add") {
        setInput("");
        setFeedback(`已添加「${name}」。`);
      } else {
        (editing ? inputRef.current : addButton.current)?.focus();
        setFeedback(`已移除「${name}」。`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "暂时无法保存标签，请重试");
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const name = input.trim().normalize("NFC");
    setFeedback("");
    if (!name) setError("请输入标签名。");
    else if ([...name].length > 24) setError("标签名最多 24 个字符。");
    else if (/[\p{Cc}\p{Cs}]/u.test(name)) setError("标签名不能包含控制字符。");
    else if (names.includes(name)) setError("这个知识点已有该标签。");
    else void save(name, "add");
  }

  return <div className="node-tags" aria-label="知识点标签" role="group">
    <div className="node-tag-actions">
      {names.map((name) => <span key={name} className="node-tag">
        <span>{name}</span><button type="button" aria-label={`移除标签 ${name}`} disabled={busy}
          onClick={() => void save(name, "remove")}>×</button>
      </span>)}
      <button className="node-tag-add" ref={addButton} aria-expanded={editing}
        onClick={() => { setEditing(!editing); setError(""); }}>
        {editing ? "收起标签输入" : "添加标签"}
      </button>
    </div>
    {editing && <form className="node-tag-form" onSubmit={add}>
      <label>标签名称<input ref={inputRef} autoComplete="off" value={input} list={namesId} readOnly={busy}
        placeholder="例如 待复习" onChange={(event) => { setInput(event.target.value); setError(""); }} /></label>
      <datalist id={namesId}>{groups.filter((group) => !names.includes(group.name)).map((group) =>
        <option key={group.name} value={group.name} />)}</datalist>
      <button disabled={busy}>{busy ? "正在保存…" : "保存标签"}</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {feedback && <p className="hint" role="status">{feedback}</p>}
  </div>;
}

type Props = {
  data: Knowledge;
  tutorOpen?: boolean;
  onToggleTutor?: () => void;
  open: (step: string, project: string, packVersion: string) => void;
  target?: { id: string; fromTag?: boolean };
  openTaggedGraph: (pack: string, id: string) => void;
  explaining: boolean;
  explain: (relation: { id: string; graphVersion: string; graphId?: string }) => void;
  onContextChange?: (context: GraphMentorContext | undefined) => void;
  onCloneZone?: (sourceId: string) => Promise<void>;
  onExportZone?: (zoneId: string, trigger: HTMLElement | null) => void;
  onZoneUpdated?: (updated: Knowledge) => void;
  creatorGuide?: {
    onDismiss: () => void;
    onMarkdown: (trigger: HTMLElement) => void;
    onBlank: () => void;
    busy: boolean;
    error: string;
  };
  onOpenNode?: (packId: string, nodeId: string) => void;
  zoneCourses?: { id: string; title: string }[];
  settingsVersion?: number;
  onOpenSettings?: () => void;
};

export function Graph({
  data, tutorOpen = false, onToggleTutor, open, target, openTaggedGraph, explaining, explain, onContextChange,
  onCloneZone, onExportZone, onZoneUpdated, onOpenNode, zoneCourses = [], settingsVersion = 0, onOpenSettings, creatorGuide,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const graph = useRef<cytoscape.Core | null>(null);
  const [drawerWidth, setDrawerWidth] = useState<number | null>(() => readStoredDrawerWidth());
  const [resizingDrawer, setResizingDrawer] = useState(false);
  const drawerResizeOrigin = useRef<{ startX: number; startWidth: number } | null>(null);
  const drawerWidthRef = useRef<number | null>(drawerWidth);
  drawerWidthRef.current = drawerWidth;
  const restoreLayout = useRef<() => void>(null);
  const fitViewport = useRef<() => void>(null);
  const [hasPositions, setHasPositions] = useState(false);
  const [layoutStatus, setLayoutStatus] = useState("");
  const [selected, select] = useState(
    () => (target?.id && data.nodes.some((item) => item.id === target.id) ? target.id : undefined)
      ?? data.nodes.find((item) => item.id === "agent")?.id
      ?? data.nodes[0]?.id ?? "",
  );
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [local, setLocal] = useState(false);
  const [relation, setRelation] = useState("");
  const [tags, setTags] = useState<Tag[]>();
  const [tagsError, setTagsError] = useState("");
  const [tagsRetry, setTagsRetry] = useState(0);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(true);
  const [zoneMenuOpen, setZoneMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [locateNotice, setLocateNotice] = useState("");
  const tagsButton = useRef<HTMLButtonElement>(null);
  const zoneMenuRef = useRef<HTMLDivElement>(null);
  const zoneMenuButtonRef = useRef<HTMLButtonElement>(null);
  const fullscreenButton = useRef<HTMLButtonElement>(null);
  const tagsHeading = useRef<HTMLHeadingElement>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const guideHeading = useRef<HTMLHeadingElement>(null);
  const showCreatorGuide = Boolean(creatorGuide);
  useEffect(() => {
    if (showCreatorGuide) guideHeading.current?.focus({ preventScroll: true });
  }, [showCreatorGuide]);
  const tagsOpenRef = useRef(false);
  tagsOpenRef.current = tagsOpen;
  const editingRef = useRef(false);
  editingRef.current = editing;
  const onOpenNodeRef = useRef(onOpenNode);
  onOpenNodeRef.current = onOpenNode;
  const mountedFullscreen = useRef(false);
  const lastAppliedTargetRef = useRef<{ packId: string; target: Props["target"] } | null>(null);
  const savingTag = useRef(false);
  const [tagBusy, setTagBusy] = useState(false);
  const masteredIds = useMemo(() => new Set(data.masteredNodeIds ?? []), [data.masteredNodeIds]);
  const exposedIds = useMemo(() => new Set(data.nodes.filter(({ id }) =>
    !masteredIds.has(id) && data.lessons[id]?.some((lesson) => lesson.completed),
  ).map(({ id }) => id)), [data.nodes, data.lessons, masteredIds]);
  const learningStatus = (id: string) => masteredIds.has(id) ? "已学" : exposedIds.has(id) ? "已接触" : "尚未学习";
  const notedIds = useMemo(() => new Set(data.notedNodeIds ?? []), [data.notedNodeIds]);
  const edges = data.edges.filter((edge) => edge.source === selected || edge.target === selected);
  const neighbors = new Set([selected, ...edges.flatMap((edge) => [edge.source, edge.target])]);
  const matches = data.nodes.filter((item) =>
    (!local || !selected || neighbors.has(item.id)) && (!type || item.type === type)
    && matchesTitle(item, query),
  );
  const node = matches.find((item) => item.id === selected);
  const selectedNoted = Boolean(node && notedIds.has(node.id));
  const selectedLessons = node ? (data.lessons[node.id] ?? []) : [];
  const completedSelectedLessons = selectedLessons.filter((lesson) => lesson.completed).length;
  const current = node && edges.find((edge) => edge.id === relation);
  const editorVisible = Boolean(data.editable && editing && !tagsOpen);
  useEffect(() => {
    if (editorVisible) drawerRef.current?.querySelector<HTMLElement>(".graph-editor")?.focus({ preventScroll: true });
  }, [editorVisible]);
  const detailVisible = Boolean(editorVisible || (!tagsOpen && (creatorGuide || (matches.length > 0 && detailOpen && node))));
  const title = (id: string) => data.nodes.find((item) => item.id === id)?.title ?? id;
  const nodeTags = tags?.filter((tag) => tag.nodes.some((member) =>
    member.packId === data.packId && member.packVersion === data.version && member.nodeId === node?.id,
  )).map((tag) => tag.name);

  useEffect(() => {
    let current = true;
    setTagsError("");
    void api(tagsPath).then((result: Tag[]) => { if (current) setTags(result); })
      .catch(() => { if (current) setTagsError("暂时无法读取标签，请重试。"); });
    return () => { current = false; };
  }, [tagsRetry]);

  useEffect(() => {
    if (tagsOpen) tagsHeading.current?.focus({ preventScroll: true });
  }, [tagsOpen]);

  async function changeTag(nodeId: string, name: string, action: TagAction) {
    if (savingTag.current) throw new Error("标签正在保存，请稍后重试。");
    savingTag.current = true;
    setTagBusy(true);
    try {
      const body = { packId: data.packId, packVersion: data.version, nodeId, name, action };
      const result: Tag[] = await api(tagsPath, body);
      setTags(result);
    } finally {
      savingTag.current = false;
      setTagBusy(false);
    }
  }

  // Work in rendered pixels: moving the camera must never update saved node positions.
  function revealSelection() {
    const cy = graph.current;
    const canvas = container.current;
    const stage = stageRef.current;
    if (!cy || !canvas?.clientWidth || !stage || tagsOpenRef.current) return;
    const focus = cy.$("node.focus");
    if (!focus.length) return;
    const rect = canvas.getBoundingClientRect();
    const drawer = drawerRef.current?.parentElement?.getBoundingClientRect();
    const right = drawer?.width && drawer.top < rect.bottom && drawer.bottom > rect.top
      ? drawer.left - rect.left : rect.width;
    let box = focus.renderedBoundingBox();
    if (box.w > right) box = focus.renderedBoundingBox({ includeLabels: false });
    const dx = Math.max(-box.x1, Math.min(0, right - box.x2));
    let top = 0, bottom = rect.height;
    for (const bar of Array.from(stage.querySelectorAll(".graph-canvas-top, .graph-canvas-dock"))) {
      const b = bar.getBoundingClientRect();
      if (box.x2 + dx <= b.left - rect.left || box.x1 + dx >= b.right - rect.left) continue;
      if (bar.classList.contains("graph-canvas-top")) top = Math.max(top, b.bottom - rect.top);
      else bottom = Math.min(bottom, b.top - rect.top);
    }
    const dy = Math.max(top - box.y1, Math.min(0, bottom - box.y2));
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) cy.panBy({ x: dx, y: dy });
  }

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const key = `devlearn.graph.positions.${data.packId}.${data.version}`;
    const defaults = defaultPositions(data.nodes, data.edges);
    const saved = savedPositions(key, data.nodes);
    const theme = getComputedStyle(element);
    const color = (token: string) => theme.getPropertyValue(token).trim();
    const paper = color("--surface");
    const ink = color("--text");
    const accent = color("--accent");
    const emphasis = color("--accent-strong");
    const hoverLine = color("--control-hover-line");
    const detailColor = color("--detail");
    const edgeColor = color("--graph-edge");
    const edgeLabel = color("--graph-edge-label");
    const masteredColor = color("--graph-mastered") || accent;
    const exposedColor = color("--graph-exposed") || accent;
    const notedColor = color("--graph-noted") || emphasis;
    setHasPositions(saved.size > 0);
    setLayoutStatus("");
    const cy = cytoscape({
      container: element,
      layout: { name: "preset", fit: false },
      autounselectify: true,
      minZoom: 0.32,
      maxZoom: 2.5,
      elements: [
        ...data.nodes.map((item) => ({
          data: { id: item.id, label: item.title, nodeType: item.type, color: color(types[item.type][1]) },
          position: { ...(saved.get(item.id) ?? defaults.get(item.id)!) },
        })),
        ...data.edges.map((edge) => ({ data: { ...edge, label: directions[edge.kind] } })),
      ],
      style: [
        { selector: "node", style: {
          "background-color": "data(color)", label: "data(label)", color: ink,
          "font-family": theme.fontFamily, "font-size": 15,
          width: 24, height: 24, "text-margin-y": 7,
          "text-valign": "bottom", "text-outline-width": 3, "text-outline-color": paper,
          "border-width": 1.5, "border-color": paper, "overlay-opacity": 0,
        } },
        { selector: 'node[nodeType = "domain"]', style: {
          width: 36, height: 36, "font-size": 17, "font-weight": 700,
          "underlay-color": accent, "underlay-padding": 8, "underlay-opacity": 0.14, "underlay-shape": "ellipse",
        } },
        { selector: 'node[nodeType = "project"]', style: {
          width: 28, height: 28, shape: "round-rectangle", "font-size": 15.5, "font-weight": 600,
        } },
        { selector: "node.tagged", style: {
          "border-width": 2.5, "border-color": accent, "border-opacity": 0.65, "border-position": "outside",
        } },
        { selector: "node.noted", style: {
          "border-width": 2.5, "border-color": notedColor, "border-opacity": 0.9, "border-position": "outside",
          "underlay-color": notedColor, "underlay-padding": 5, "underlay-opacity": 0.14, "underlay-shape": "ellipse",
        } },
        { selector: "node.mastered", style: {
          "background-image": MASTERED_CHECK_SVG,
          "background-fit": "none",
          "background-width": "58%",
          "background-height": "58%",
          "background-position-x": "50%",
          "background-position-y": "50%",
          "background-image-opacity": 0.96,
          "border-width": 2.5, "border-color": paper, "border-opacity": 1, "border-position": "outside",
          "underlay-color": masteredColor, "underlay-padding": 5, "underlay-opacity": 0.24, "underlay-shape": "ellipse",
        } },
        { selector: 'node[nodeType = "domain"].mastered', style: {
          "background-width": "52%",
          "background-height": "52%",
          "underlay-padding": 6,
        } },
        { selector: 'node[nodeType = "project"].mastered', style: {
          "underlay-shape": "round-rectangle",
        } },
        { selector: "node.mastered.noted", style: {
          "border-width": 2.5, "border-color": paper, "border-opacity": 1, "border-position": "outside",
          "underlay-color": notedColor, "underlay-padding": 6, "underlay-opacity": 0.28, "underlay-shape": "ellipse",
        } },
        { selector: 'node[nodeType = "project"].mastered.noted', style: {
          "underlay-shape": "round-rectangle",
        } },
        { selector: "edge", style: {
          width: 1.25, "line-color": edgeColor, "target-arrow-color": edgeColor,
          "target-arrow-shape": "triangle", "arrow-scale": 0.85, "curve-style": "bezier",
        } },
        { selector: "node.focus", style: {
          "border-width": 2.8, "border-color": emphasis, "border-opacity": 1, "border-position": "outside",
          "font-weight": 700,
          "underlay-color": accent, "underlay-padding": 9, "underlay-opacity": 0.2, "underlay-shape": "ellipse",
        } },
        { selector: "node.focus.mastered", style: {
          "border-width": 2.8, "border-color": emphasis, "border-opacity": 1,
          "underlay-color": masteredColor, "underlay-padding": 8, "underlay-opacity": 0.26, "underlay-shape": "ellipse",
        } },
        { selector: 'node[nodeType = "project"].focus.mastered', style: {
          "underlay-shape": "round-rectangle",
        } },
        { selector: "node.exposed", style: {
          "underlay-color": exposedColor, "underlay-padding": 5, "underlay-opacity": 0.48, "underlay-shape": "ellipse",
        } },
        { selector: "node.exposed.focus", style: {
          "underlay-padding": 7,
        } },
        { selector: 'node[nodeType = "project"].exposed', style: {
          "underlay-shape": "round-rectangle",
        } },
        { selector: "edge.near", style: {
          "line-color": accent, "target-arrow-color": accent,
          width: 2.2, "z-index": 5,
        } },
        { selector: "edge.hovered, edge.chosen", style: {
          label: "data(label)", color: edgeLabel, "font-family": theme.fontFamily, "font-size": 14,
          "text-background-color": paper, "text-background-opacity": 0.97,
          "text-background-shape": "roundrectangle", "text-background-padding": "4px",
          "text-border-width": 1, "text-border-color": hoverLine, "text-border-opacity": 0.85,
        } },
        { selector: "edge.hovered", style: {
          "line-color": accent, "target-arrow-color": accent,
          width: 2.5, "z-index": 8,
        } },
        { selector: "edge.chosen", style: {
          "line-color": emphasis, "target-arrow-color": emphasis,
          width: 3.2, "font-weight": 700, "text-border-color": emphasis, "z-index": 10,
        } },
        { selector: "node.dim, node.hover-dim", style: {
          "background-opacity": 0.45,
          "background-image-opacity": 0.5,
          "border-opacity": 0.45,
          "underlay-opacity": 0,
          "text-opacity": 0.72,
          color: detailColor,
        } },
        { selector: "node.exposed.dim, node.exposed.hover-dim", style: { "underlay-opacity": 0.24 } },
        { selector: "node.overview", style: { label: "" } },
        { selector: 'node.overview.focus, node.overview.match, node.overview[nodeType = "domain"]', style: {
          label: "data(label)", "font-size": 23, color: ink, "text-opacity": 1,
        } },
        { selector: "node.compact", style: { "font-size": 33 } },
        { selector: "edge.dim, edge.hover-dim", style: { opacity: 0.14 } },
        { selector: ".filtered", style: { display: "none" } },
      ],
    });
    graph.current = cy;
    // Use logical zoom so the same labels survive browser zoom and high-DPI screens.
    cy.on("zoom", () => {
      cy.nodes().toggleClass("overview", cy.zoom() < 0.75);
      cy.nodes().toggleClass("compact", cy.zoom() < 0.48);
    });
    let userViewport = false;
    let autoFitting = false;
    let lastWidth = 0;
    const autoFit = (elements = cy.elements(":visible")) => {
      if (elements.empty()) return;
      const canvas = element.getBoundingClientRect();
      const drawer = stageRef.current?.querySelector(".graph-detail-overlay:not([hidden])")
        ?.getBoundingClientRect();
      const width = drawer && drawer.left > canvas.left && drawer.top < canvas.bottom
        ? Math.min(canvas.width, drawer.left - canvas.left) : canvas.width;
      const padding = width < 620 ? 26 : 46;
      const box = elements.boundingBox();
      const zoom = Math.max(cy.minZoom(), Math.min(cy.maxZoom(),
        (width - 2 * padding) / box.w, (canvas.height - 2 * padding) / box.h));
      autoFitting = true;
      try {
        cy.viewport({
          zoom,
          pan: {
            x: width / 2 - zoom * (box.x1 + box.w / 2),
            y: canvas.height / 2 - zoom * (box.y1 + box.h / 2),
          },
        });
      } finally {
        autoFitting = false;
      }
    };
    fitViewport.current = () => {
      userViewport = false;
      autoFit(cy.elements(":visible"));
      revealSelection();
    };
    cy.on("pan zoom", () => {
      if (!autoFitting) userViewport = true;
    });
    cy.on("mouseover", "node", (event) => {
      element.style.cursor = "grab";
      const targetNode = event.target;
      const connected = targetNode.connectedEdges().not(".filtered");
      connected.addClass("hovered");
      if (cy.$("node.focus").length === 0) {
        const direct = targetNode.closedNeighborhood();
        cy.elements().not(direct).not(".filtered").addClass("hover-dim");
      }
    });
    cy.on("mouseout", "node", (event) => {
      element.style.cursor = "";
      event.target.connectedEdges().removeClass("hovered");
      cy.elements(".hover-dim").removeClass("hover-dim");
    });
    cy.on("mouseover", "edge", (event) => {
      element.style.cursor = "pointer";
      event.target.addClass("hovered");
    });
    cy.on("mouseout", "edge", (event) => {
      element.style.cursor = "";
      event.target.removeClass("hovered");
    });
    cy.on("grabon", "node", () => { element.classList.add("graph-dragging"); });
    cy.on("freeon", "node", () => { element.classList.remove("graph-dragging"); });
    cy.on("dragfreeon", "node", (event) => {
      const id = event.target.id();
      const { x, y } = event.target.position();
      const previous = saved.get(id) ?? defaults.get(id);
      if (previous && previous.x === x && previous.y === y) return;
      saved.set(id, { x, y });
      setHasPositions(true);
      try {
        localStorage.setItem(key, JSON.stringify(Object.fromEntries(saved)));
        setLayoutStatus("");
      } catch {
        setLayoutStatus("当前位置仅保留在当前页面，浏览器无法保存布局。");
      }
    });
    restoreLayout.current = () => {
      cy.nodes().positions((item) => defaults.get(item.id()) ?? item.position());
      saved.clear();
      try {
        localStorage.removeItem(key);
        setHasPositions(false);
        setLayoutStatus("已恢复默认布局。");
      } catch {
        setLayoutStatus("当前画布已恢复，浏览器无法清除已保存的布局。");
      }
    };
    cy.on("tap", "node", (event) => {
      const item = data.nodes.find((entry) => entry.id === event.target.id());
      if (!item) return;
      setQuery((value) => matchesTitle(item, value) ? value : "");
      setType((value) => item.type === value ? value : "");
      select(item.id);
      setRelation("");
      setLocateNotice("");
      setDetailOpen(true);
    });
    cy.on("dbltap", "node", (event) => {
      if (editingRef.current) return;
      onOpenNodeRef.current?.(data.packId, event.target.id());
    });
    cy.on("tap", "edge", (event) => {
      const source = event.target.source().id();
      const endpoint = event.target.target().id();
      select((value) => value === endpoint ? value : source);
      setRelation(event.target.id());
      setDetailOpen(true);
    });
    cy.on("tap", (event) => {
      if (event.target === cy) {
        select("");
        setRelation("");
        setDetailOpen(false);
      }
    });
    let firstFit = true;
    const observer = new ResizeObserver(() => {
      if (!element.clientWidth || !element.clientHeight) return;
      cy.resize();
      if (firstFit) {
        autoFit();
        firstFit = false;
      } else if (!userViewport && !tagsOpenRef.current && !cy.$("node.focus").length
        && Math.abs(element.clientWidth - lastWidth) > 40) {
        autoFit(cy.elements(":visible"));
      }
      lastWidth = element.clientWidth;
      revealSelection();
    });
    observer.observe(element);
    if (drawerRef.current) observer.observe(drawerRef.current);
    return () => {
      observer.disconnect();
      cy.destroy();
      graph.current = null;
      restoreLayout.current = null;
      fitViewport.current = null;
    };
  }, [data.packId, data.version, data.revision]);

  useEffect(() => {
    if (!target) {
      lastAppliedTargetRef.current = null;
      return;
    }
    if (
      lastAppliedTargetRef.current?.packId === data.packId
      && lastAppliedTargetRef.current?.target === target
    ) {
      return;
    }
    const item = data.nodes.find((entry) => entry.id === target.id);
    if (!item) return;
    lastAppliedTargetRef.current = { packId: data.packId, target };
    setQuery((value) => matchesTitle(item, value) ? value : "");
    setType((value) => item.type === value ? value : "");
    select(target.id);
    setRelation("");
    setLocateNotice("");
    setDetailOpen(true);
    if (target.fromTag) {
      const frame = requestAnimationFrame(() => detailsHeading.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
  }, [data, target]);

  useEffect(() => {
    if (!mountedFullscreen.current) {
      mountedFullscreen.current = true;
      return;
    }
    const frame = requestAnimationFrame(() => {
      const cy = graph.current;
      if (!cy) return;
      cy.resize();
      fitViewport.current?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [fullscreen]);

  useEffect(() => {
    setZoneMenuOpen(false);
  }, [data.packId]);

  useEffect(() => {
    if (!zoneMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && zoneMenuRef.current?.contains(event.target)) return;
      setZoneMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [zoneMenuOpen]);

  useEffect(() => {
    if (!tagsOpen && !fullscreen && !zoneMenuOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (zoneMenuOpen) {
        setZoneMenuOpen(false);
        zoneMenuButtonRef.current?.focus({ preventScroll: true });
      } else if (tagsOpen) {
        setTagsOpen(false);
        tagsButton.current?.focus({ preventScroll: true });
      } else if (fullscreen) {
        setFullscreen(false);
        requestAnimationFrame(() => fullscreenButton.current?.focus({ preventScroll: true }));
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [tagsOpen, fullscreen, zoneMenuOpen]);

  useEffect(() => {
    const cy = graph.current;
    if (!cy) return;
    const visible = new Set(matches.map((item) => item.id));
    if (node) {
      for (const id of neighbors) visible.add(id);
    }
    const taggedIds = new Set<string>();
    if (tags) {
      for (const tag of tags) {
        for (const member of tag.nodes) {
          if (member.packId === data.packId && member.packVersion === data.version) {
            taggedIds.add(member.nodeId);
          }
        }
      }
    }
    cy.batch(() => {
      cy.elements().removeClass("focus match near chosen dim filtered tagged mastered exposed noted");
      if (query.trim()) {
        for (const match of matches) cy.getElementById(match.id).addClass("match");
      }
      if (taggedIds.size > 0) {
        cy.nodes().filter((item) => taggedIds.has(item.id())).addClass("tagged");
      }
      if (notedIds.size > 0) {
        cy.nodes().filter((item) => notedIds.has(item.id())).addClass("noted");
      }
      if (masteredIds.size > 0) {
        cy.nodes().filter((item) => masteredIds.has(item.id())).addClass("mastered");
      }
      if (exposedIds.size > 0) {
        cy.nodes().filter((item) => exposedIds.has(item.id())).addClass("exposed");
      }
      if (node) {
        cy.nodes().filter((item) => !neighbors.has(item.id())).addClass("dim");
        cy.edges().filter((edge) => !edges.some((item) => item.id === edge.id())).addClass("dim");
        const focused = cy.getElementById(selected);
        focused.addClass("focus");
        focused.connectedEdges().addClass("near");
      }
      if (current) cy.getElementById(current.id).addClass("chosen");
      cy.nodes().filter((item) => !visible.has(item.id())).addClass("filtered");
      cy.edges().filter((edge) => !visible.has(edge.source().id()) || !visible.has(edge.target().id())).addClass("filtered");
    });
  });

  useEffect(revealSelection, [node?.id, detailVisible, tutorOpen]);

  useEffect(() => {
    if (!onContextChange) return;
    if (!node) {
      onContextChange(undefined);
      return;
    }
    onContextChange({
      packTitle: data.title,
      nodeId: node.id,
      nodeTitle: node.title,
      nodeTypeLabel: types[node.type][0],
      nodeSummary: node.summary,
      relations: edges.slice(0, 3).map((edge) => ({
        id: edge.id,
        label: directions[edge.kind],
        sourceTitle: title(edge.source),
        targetTitle: title(edge.target),
        graphVersion: data.version,
        ...(data.packId === "agent-development" ? {} : { graphId: data.packId }),
      })),
    });
  }, [data, node?.id, onContextChange]);

  function zoomBy(factor: number) {
    const cy = graph.current;
    if (!cy) return;
    const next = Math.min(cy.maxZoom(), Math.max(cy.minZoom(), cy.zoom() * factor));
    cy.zoom({ level: next, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
    revealSelection();
  }

  function focus(id: string) {
    select(id);
    setRelation("");
    setLocateNotice("");
    setDetailOpen(true);
    if (selected === id) revealSelection();
    container.current?.scrollIntoView({ block: "nearest" });
  }

  function clear() {
    setQuery("");
    setType("");
    select("");
    setRelation("");
    setLocal(false);
    setDetailOpen(false);
    setLocateNotice("");
  }

  function closeTags() {
    setTagsOpen(false);
    tagsButton.current?.focus({ preventScroll: true });
  }

  function locateTag(member: TaggedNode) {
    if (member.packId !== data.packId) {
      setTagsOpen(false);
      openTaggedGraph(member.packId, member.nodeId);
      return;
    }
    const item = data.nodes.find((entry) => entry.id === member.nodeId);
    if (!item || member.packVersion !== data.version) {
      closeTags();
      setLocateNotice("该标签对应的知识点已变更，请重新加载图谱。");
      return;
    }
    const blocked = !matches.some((entry) => entry.id === item.id);
    if (!matchesTitle(item, query)) setQuery("");
    if (type && type !== item.type) setType("");
    if (local && selected && !neighbors.has(item.id)) setLocal(false);
    setTagsOpen(false);
    focus(item.id);
    if (blocked) setLocateNotice("已清除挡住该知识点的筛选。");
    requestAnimationFrame(() => detailsHeading.current?.focus());
  }

  function evidence(refs?: string[]) {
    const valid = (refs ?? []).filter((ref) => Boolean(data.sources[ref]));
    if (valid.length === 0) return <p className="muted">暂无外部引证。</p>;
    return <ul className="graph-sources">{valid.map((ref) => {
      const source = data.sources[ref];
      return <li key={ref}>
        <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
        <small>{source.version}{source.verifiedAt ? ` · 核验 ${source.verifiedAt}` : ""} · {source.rights}</small>
      </li>;
    })}</ul>;
  }

  async function handleClone() {
    if (!onCloneZone || cloning) return;
    setCloning(true);
    setCloneError("");
    try {
      await onCloneZone(data.packId);
    } catch (cause) {
      setCloneError(cause instanceof Error ? cause.message : "复制专区失败，请重试");
    } finally {
      setCloning(false);
    }
  }

  function maxDrawerLimit() {
    const stageWidth = stageRef.current?.clientWidth ?? 0;
    if (!stageWidth) return DRAWER_MAX;
    const byRatio = Math.min(DRAWER_MAX, Math.max(360, Math.round(stageWidth * 0.7)));
    const byCanvas = Math.max(DRAWER_MIN, stageWidth - CANVAS_MIN);
    return Math.min(byRatio, byCanvas);
  }

  function clampDrawerWidth(value: number) {
    return Math.max(DRAWER_MIN, Math.min(maxDrawerLimit(), Math.round(value)));
  }

  function startDrawerResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const startWidth = drawerRef.current?.getBoundingClientRect().width || drawerWidth || 340;
    drawerResizeOrigin.current = { startX: event.clientX, startWidth };
    setResizingDrawer(true);
    try { event.currentTarget.setPointerCapture(event.pointerId); }
    catch { /* synthetic pointer events without active pointer id */ }
  }

  function moveDrawerResize(event: ReactPointerEvent<HTMLDivElement>) {
    const origin = drawerResizeOrigin.current;
    if (!origin) return;
    const next = clampDrawerWidth(origin.startWidth + (origin.startX - event.clientX));
    drawerWidthRef.current = next;
    setDrawerWidth(next);
  }

  function endDrawerResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (!drawerResizeOrigin.current) return;
    drawerResizeOrigin.current = null;
    setResizingDrawer(false);
    if (drawerWidthRef.current !== null) {
      writeStoredDrawerWidth(drawerWidthRef.current);
    }
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch { /* ignore */ }
  }

  function resetDrawerWidth() {
    drawerWidthRef.current = null;
    setDrawerWidth(null);
    writeStoredDrawerWidth(null);
  }

  function keyDrawerResize(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Home") {
      event.preventDefault();
      resetDrawerWidth();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const base = drawerWidth ?? drawerRef.current?.getBoundingClientRect().width ?? 340;
    const stepPx = event.key === "ArrowLeft" ? 16 : -16;
    const next = clampDrawerWidth(base + stepPx);
    drawerWidthRef.current = next;
    setDrawerWidth(next);
    writeStoredDrawerWidth(next);
  }

  const maxDrawerWidth = maxDrawerLimit();
  const hasActiveFilter = Boolean(query || type || local || selected || relation);
  const hasZoneActions = Boolean(data.editable || onCloneZone || onExportZone);

  return <div className="knowledge-graph">
    {layoutStatus && <p className="hint" role="status">{layoutStatus}</p>}
    {locateNotice && <p className="hint" role="status">{locateNotice}</p>}
    {cloneError && <p role="alert">{cloneError}</p>}
    <div
      ref={stageRef}
      className="graph-stage"
      data-tags-open={tagsOpen}
      data-detail-open={detailVisible}
      data-empty={matches.length === 0}
      data-fullscreen={fullscreen}
      data-drawer-resizing={resizingDrawer || undefined}
      style={drawerWidth !== null ? { ["--graph-drawer-w" as string]: `${drawerWidth}px` } : undefined}
    >
      <div className="graph-canvas-wrap">
        <div className="graph-canvas-top" role="toolbar" aria-label="图谱筛选与操作">
          <input
            className="graph-search-input"
            type="search"
            aria-label="搜索知识"
            placeholder="搜索知识…"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setLocateNotice(""); }}
          />
          <button type="button" disabled={!selected && !local} aria-pressed={local} onClick={() => setLocal(!local)}>
            局部探索
          </button>
          <button
            type="button"
            className="graph-tags-toggle"
            ref={tagsButton}
            aria-expanded={tagsOpen}
            aria-controls="graph-tags-panel"
            onClick={() => tagsOpen ? closeTags() : setTagsOpen(true)}
          >
            我的标签{tags && <span className="graph-tag-count" aria-hidden="true">{tags.length}</span>}
          </button>
          <button
            type="button"
            className="graph-clear-btn"
            disabled={!hasActiveFilter}
            aria-label="清除筛选与选择"
            title="清除筛选与选择"
            onClick={clear}
          >
            清除
          </button>
          {hasZoneActions && (
            <div className="graph-zone-menu-wrap" ref={zoneMenuRef}>
              <button
                ref={zoneMenuButtonRef}
                type="button"
                className="graph-zone-menu-trigger"
                aria-haspopup="menu"
                aria-expanded={zoneMenuOpen}
                onClick={() => setZoneMenuOpen((value) => !value)}
              >
                <span>专区操作</span>
                <span aria-hidden="true">{zoneMenuOpen ? "▴" : "▾"}</span>
              </button>
              {zoneMenuOpen && (
                <div className="graph-zone-menu" role="menu" aria-label="专区操作">
                  {data.editable ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="graph-zone-menu-item"
                      onClick={() => {
                        setZoneMenuOpen(false);
                        creatorGuide?.onDismiss();
                        setEditing((value) => {
                          const next = !value;
                          if (next) {
                            setTagsOpen(false);
                            setDetailOpen(true);
                          }
                          return next;
                        });
                      }}
                    >
                      {editing ? "完成编辑图谱" : "编辑图谱"}
                    </button>
                  ) : onCloneZone ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="graph-zone-menu-item"
                      disabled={cloning}
                      onClick={() => {
                        setZoneMenuOpen(false);
                        void handleClone();
                      }}
                    >
                      {cloning ? "正在复制…" : "复制为我的专区"}
                    </button>
                  ) : null}
                  {onExportZone && (
                    <button
                      type="button"
                      role="menuitem"
                      className="graph-zone-menu-item"
                      onClick={() => {
                        setZoneMenuOpen(false);
                        onExportZone(data.packId, zoneMenuButtonRef.current);
                      }}
                    >
                      导出专区包
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {onToggleTutor && !tutorOpen && (
            <button
              type="button"
              className="graph-tutor-toggle"
              onClick={onToggleTutor}
            >
              打开图谱导师
            </button>
          )}
        </div>
        {matches.length === 0 && <p className="graph-empty-notice" role="status">{data.nodes.length ? "无匹配知识点，请调整筛选。" : "当前图谱暂无知识点。"}</p>}
        <div hidden={matches.length === 0} className="graph" ref={container} role="img"
          aria-label="知识关系画布，节点也可在下方列表选择" />
        <div className="graph-canvas-dock" role="toolbar" aria-label="画布视图控制" hidden={matches.length === 0}>
          <button type="button" className="graph-dock-icon" aria-label="缩小图谱" title="缩小图谱" onClick={() => zoomBy(1 / 1.25)}>−</button>
          <button type="button" className="graph-dock-icon" aria-label="放大图谱" title="放大图谱" onClick={() => zoomBy(1.25)}>+</button>
          <span className="graph-dock-sep" aria-hidden="true" />
          <button type="button" onClick={() => fitViewport.current?.()}>适应视图</button>
          <button type="button" disabled={!hasPositions} onClick={() => restoreLayout.current?.()}>恢复默认布局</button>
          <span className="graph-dock-sep" aria-hidden="true" />
          <button
            type="button"
            ref={fullscreenButton}
            aria-pressed={fullscreen}
            onClick={() => setFullscreen((value) => !value)}
          >
            {fullscreen ? "退出全屏" : "全屏查看"}
          </button>
        </div>
      </div>
      <div className="graph-detail-overlay" hidden={!detailVisible}>
      <div
        className="graph-drawer-splitter"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="调整图谱侧边栏宽度"
        aria-valuemin={DRAWER_MIN}
        aria-valuemax={maxDrawerWidth}
        aria-valuenow={Math.round(drawerWidth ?? drawerRef.current?.getBoundingClientRect().width ?? 340)}
        data-dragging={resizingDrawer || undefined}
        title="拖动调整侧边栏宽度，双击恢复默认"
        onPointerDown={startDrawerResize}
        onPointerMove={moveDrawerResize}
        onPointerUp={endDrawerResize}
        onPointerCancel={endDrawerResize}
        onDoubleClick={resetDrawerWidth}
        onKeyDown={keyDrawerResize}
      />
      <section ref={drawerRef} aria-label="图谱详情" className="graph-detail graph-detail-drawer">
        {editorVisible ? (
          <GraphEditor
            data={data}
            selectedNodeId={selected}
            zoneCourses={zoneCourses}
            settingsVersion={settingsVersion}
            onOpenSettings={onOpenSettings}
            onSelectNode={(id) => { select(id); setRelation(""); }}
            onSaved={(updated) => {
              onZoneUpdated?.(updated);
              if (!updated.nodes.some((entry) => entry.id === selected)) {
                select(updated.nodes[0]?.id ?? "");
                setRelation("");
              }
            }}
            onCloneZone={data.zoneKind === "builtin" && onCloneZone ? () => void handleClone() : undefined}
            cloning={cloning}
            onClose={() => {
              setEditing(false);
              requestAnimationFrame(() => zoneMenuButtonRef.current?.focus());
            }}
          />
        ) : creatorGuide ? (
          <div className="graph-creator-guide">
            <header className="graph-detail-head">
              <h2 ref={guideHeading} tabIndex={-1}>已创建「{data.title}」</h2>
              <button type="button" className="graph-detail-close" onClick={() => {
                creatorGuide.onDismiss();
                requestAnimationFrame(() => detailsHeading.current?.focus());
              }}>关闭引导</button>
            </header>
            <p>可以先建课，知识点稍后再补。</p>
            <button type="button" className="primary" disabled={creatorGuide.busy}
              onClick={event => creatorGuide.onMarkdown(event.currentTarget)}>从 Markdown 创建</button>
            <div className="actions">
              <button type="button" disabled={creatorGuide.busy} onClick={creatorGuide.onBlank}>
                {creatorGuide.busy ? "正在创建…" : "新建阅读课"}
              </button>
              <button type="button" onClick={() => {
                creatorGuide.onDismiss();
                setEditing(true);
                setDetailOpen(true);
              }}>编辑图谱</button>
            </div>
            <button type="button" className="btn-ghost" onClick={() => {
              creatorGuide.onDismiss();
              setType("");
              setQuery("");
              focus(data.nodes.find(item => item.id === "root")?.id ?? data.nodes[0]?.id ?? "");
              requestAnimationFrame(() => detailsHeading.current?.focus());
            }}>查看根节点详情</button>
            {creatorGuide.error && <p role="alert">{creatorGuide.error}</p>}
          </div>
        ) : node && <>
          <header className="graph-detail-head">
            <small>{types[node.type][0]}</small>
            <button type="button" className="graph-detail-close" onClick={() => setDetailOpen(false)}>
              收起详情
            </button>
          </header>
          <h2 ref={detailsHeading} tabIndex={-1}>{node.title}</h2>
          <div className="graph-detail-badges" role="group" aria-label="知识点学习状态">
            {selectedLessons.length > 0 && (
              <span
                className={"graph-status-badge is-lessons" + (completedSelectedLessons === selectedLessons.length ? " is-complete" : "")}
                data-lessons-progress={`${completedSelectedLessons}/${selectedLessons.length}`}
              >
                关联章节 {completedSelectedLessons} / {selectedLessons.length} 已完成
              </span>
            )}
            <span className={"graph-status-badge" + (masteredIds.has(node.id) ? " is-mastered" : "")}
              data-mastered={masteredIds.has(node.id) || undefined} data-learning-status={learningStatus(node.id)}>
              {masteredIds.has(node.id) && "✓ "}{learningStatus(node.id)}
            </span>
            {selectedNoted && (
              <span className="graph-status-badge is-noted" data-noted="true">已记个人笔记</span>
            )}
          </div>
          <p>{node.summary}</p>
          {onOpenNode && (
            <div className="graph-detail-primary">
              <button
                type="button"
                className="primary"
                onClick={() => onOpenNode(data.packId, node.id)}
              >
                打开知识点学习
              </button>
            </div>
          )}
          {tags && nodeTags ? <NodeTags key={node.id} groups={tags} names={nodeTags} busy={tagBusy}
            change={(name, action) => changeTag(node.id, name, action)} /> : tagsError && <div>
            <p role="alert">{tagsError}</p>
            <button onClick={() => setTagsRetry((value) => value + 1)}>重新加载标签</button>
          </div>}
          <div className="actions graph-lessons">
            {selectedLessons.map((lesson) =>
              <button
                key={lesson.project + "/" + lesson.id}
                className={lesson.completed ? "is-completed" : undefined}
                data-completed={lesson.completed ? "true" : undefined}
                title={lesson.completed ? "已完成该章节" : undefined}
                aria-description={lesson.completed ? "已完成" : undefined}
                onClick={() => open(lesson.id, lesson.project, lesson.packVersion)}
              >
                {lesson.completed && <span className="graph-lesson-done" aria-hidden="true">✓</span>}
                <span>{lesson.projectTitle}／学习：{lesson.title}</span>
              </button>)}
          </div>
          {(node.evidence?.length ?? 0) > 0 && (
            <details><summary>节点来源与版本</summary>{evidence(node.evidence)}</details>
          )}
          {edges.length > 0 && <details>
            <summary>直接关系（{edges.length}）</summary>
            <ul className="graph-relations">{edges.map((edge) => <li key={edge.id}>
              <button aria-pressed={edge.id === relation} onClick={() => setRelation(edge.id)}>
                {title(edge.source)} · {directions[edge.kind]} → {title(edge.target)}
              </button>
            </li>)}</ul>
          </details>}
          {current && <section className="graph-edge" aria-label="关系依据">
            <div className="graph-edge-head">
              <strong>{title(current.source)} · {directions[current.kind]} → {title(current.target)}</strong>
            </div>
            <p>{current.reason}</p>
            {(current.evidence?.length ?? 0) > 0 && evidence(current.evidence)}
            <button className="primary" disabled={explaining} onClick={() => explain({
              id: current.id, graphVersion: data.version,
              ...(data.packId === "agent-development" ? {} : { graphId: data.packId }),
            })}>
              解释这条关系
            </button>
          </section>}
        </>}
      </section>
      </div>
      <aside className="graph-tag-panel" id="graph-tags-panel" aria-labelledby="graph-tags-heading" hidden={!tagsOpen}>
        <header>
          <h2 id="graph-tags-heading" ref={tagsHeading} tabIndex={-1}>我的标签</h2>
          <button onClick={closeTags}>关闭标签</button>
        </header>
        {tagsError ? <>
          <p role="alert">{tagsError}</p>
          <button onClick={() => {
            tagsHeading.current?.focus({ preventScroll: true });
            setTagsRetry((value) => value + 1);
          }}>重新加载标签</button>
        </> : !tags ? <p role="status">正在读取标签…</p> : tags.length === 0 ?
          <p className="hint">选中一个知识点，即可添加标签。</p> : tags.map((tag) => <details key={tag.name}>
            <summary>{tag.name}<small>{tag.nodes.length} 个知识点</small></summary>
            <ul>{tag.nodes.map((member) =>
              <li key={`${member.packId}/${member.packVersion}/${member.nodeId}`}>
                <button disabled={tagBusy} onClick={() => locateTag(member)}>
                  {member.nodeTitle}<small>{member.packTitle}</small>
                </button>
              </li>)}</ul>
          </details>)}
      </aside>
    </div>
    <div className="graph-legend" aria-label="节点图例" hidden={matches.length === 0}>
      {Object.entries(types).filter(([id]) => data.nodes.some((item) => item.type === id)).map(([id, [label, color]]) => {
        const count = data.nodes.filter((item) => item.type === id).length;
        return <button key={id} type="button" className="graph-legend-chip" aria-pressed={type === id}
          onClick={() => { setType(type === id ? "" : id); setLocateNotice(""); }}>
          <span><i style={{ background: `var(${color})` }} />{label}</span>
          <small aria-hidden="true">{count}</small>
        </button>;
      })}
      <span
        className="graph-legend-status is-mastered"
        data-has-mastered={masteredIds.size > 0 ? "true" : "false"}
      >
        <span className="graph-legend-check" aria-hidden="true">✓</span>
        <span>已学 ({masteredIds.size} / {data.nodes.length})</span>
      </span>
      <span className="graph-legend-status is-exposed">
        <i aria-hidden="true" />已接触 ({exposedIds.size} / {data.nodes.length})
      </span>
      <span className="graph-legend-status">
        尚未学习 ({data.nodes.length - masteredIds.size - exposedIds.size} / {data.nodes.length})
      </span>
      {notedIds.size > 0 && (
        <span className="graph-legend-status is-noted">
          <i aria-hidden="true" />个人笔记 ({notedIds.size})
        </span>
      )}
      <span className="graph-legend-note">箭头指向关系终点</span>
      {node && (query || type) && <span className="graph-legend-note">画布同时显示所选知识的直接邻居</span>}
    </div>
    {matches.length > 0 && <details className="graph-results" open={Boolean(query || type || local)}>
      <summary>节点列表（{matches.length}）</summary>
      <div className="actions">
        {matches.map((item) => {
          const isMastered = masteredIds.has(item.id);
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={selected === item.id}
              data-mastered={isMastered ? "true" : undefined}
              data-learning-status={learningStatus(item.id)}
              aria-description={learningStatus(item.id)}
              onClick={() => focus(item.id)}
            >
              {isMastered && <span className="graph-node-check" aria-hidden="true">✓</span>}
              <span>{item.title}</span>
              <small aria-hidden="true">{learningStatus(item.id)}</small>
            </button>
          );
        })}
      </div>
    </details>}
  </div>;
}
