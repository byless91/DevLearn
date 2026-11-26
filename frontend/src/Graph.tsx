import { useEffect, useRef, useState } from "react";
import cytoscape from "cytoscape";
import type { components } from "./schema";

export type Knowledge = components["schemas"]["GraphView"];
type Edge = Knowledge["edges"][number];
type Node = Knowledge["nodes"][number];

const types: Record<Node["type"], [string, string]> = {
  domain: ["领域", "#51d1bb"],
  concept: ["概念", "#a99de8"],
  framework: ["框架", "#80b0d6"],
  library: ["库", "#80b0d6"],
  architecture: ["架构", "#8bb7b3"],
  pattern: ["模式", "#8bb7b3"],
  tool: ["工具与语言", "#a1afbc"],
  project: ["项目", "#eab16c"],
};

const directions: Record<Edge["kind"], string> = {
  contains: "包含", requires: "依赖", uses: "使用", implements: "实现",
  extends: "扩展", alternative_to: "可替代", teaches: "教授", related_to: "关联",
};

const matchesTitle = (item: Node, value: string) =>
  item.title.toLowerCase().includes(value.trim().toLowerCase());

function defaultPositions(nodes: Node[]) {
  return new Map(nodes.map((item, index) => {
    const inner = index < 9;
    const angle = (index - (inner ? 1 : 9)) * Math.PI * 2 / (inner ? 8 : nodes.length - 9);
    const radius = index === 0 ? 0 : inner ? 154 : 300;
    return [item.id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.75 }];
  }));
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

type Props = {
  data: Knowledge;
  open: (step: string, project: string, packVersion: string) => void;
  target?: { id: string };
  explaining: boolean;
  explain: (relation: { id: string; graphVersion: string; graphId?: string }) => void;
};

export function Graph({ data, open, target, explaining, explain }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const graph = useRef<cytoscape.Core | null>(null);
  const restoreLayout = useRef<() => void>(null);
  const [hasPositions, setHasPositions] = useState(false);
  const [layoutStatus, setLayoutStatus] = useState("");
  const [selected, select] = useState(data.nodes.find((item) => item.id === "agent")?.id ?? data.nodes[0].id);
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [local, setLocal] = useState(false);
  const [relation, setRelation] = useState("");
  const edges = data.edges.filter((edge) => edge.source === selected || edge.target === selected);
  const neighbors = new Set([selected, ...edges.flatMap((edge) => [edge.source, edge.target])]);
  const matches = data.nodes.filter((item) =>
    (!local || !selected || neighbors.has(item.id)) && (!type || item.type === type)
    && matchesTitle(item, query),
  );
  const node = matches.find((item) => item.id === selected);
  const current = node && edges.find((edge) => edge.id === relation);
  const title = (id: string) => data.nodes.find((item) => item.id === id)?.title ?? id;

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const key = `devlearn.graph.positions.${data.packId}.${data.version}`;
    const defaults = defaultPositions(data.nodes);
    const saved = savedPositions(key, data.nodes);
    setHasPositions(saved.size > 0);
    setLayoutStatus("");
    const cy = cytoscape({
      container: element,
      layout: { name: "preset", fit: false },
      autounselectify: true,
      minZoom: 0.22,
      maxZoom: 2.5,
      elements: [
        ...data.nodes.map((item) => ({
          data: { id: item.id, label: item.title, color: types[item.type][1] },
          position: { ...(saved.get(item.id) ?? defaults.get(item.id)!) },
        })),
        ...data.edges.map((edge) => ({ data: { ...edge, label: directions[edge.kind] } })),
      ],
      style: [
        { selector: "node", style: {
          "background-color": "data(color)", label: "data(label)", color: "#e4ebf0",
          "font-size": 16, width: 23, height: 23, "text-margin-y": 6,
          "text-valign": "bottom", "text-outline-width": 2, "text-outline-color": "#141b23",
        } },
        { selector: "edge", style: {
          width: 1.2, "line-color": "#647087", "target-arrow-color": "#647087",
          "target-arrow-shape": "triangle", "curve-style": "bezier",
        } },
        { selector: "node.focus", style: { "border-width": 4, "border-color": "#b0ffe9" } },
        { selector: "edge.near", style: {
          label: "data(label)", "line-color": "#51d1bb", "target-arrow-color": "#51d1bb",
          width: 2.5, color: "#d8fff6", "font-size": 13, "text-background-color": "#141b23",
          "text-background-opacity": 1, "text-background-padding": "2px",
        } },
        { selector: "edge.chosen", style: { width: 4, "line-color": "#a8ffe8", "target-arrow-color": "#a8ffe8" } },
        { selector: ".dim", style: { opacity: 0.22 } },
        { selector: ".filtered", style: { display: "none" } },
      ],
    });
    graph.current = cy;
    cy.on("mouseover", "node", () => { element.style.cursor = "grab"; });
    cy.on("mouseout", "node", () => { element.style.cursor = ""; });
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
    });
    cy.on("tap", "edge", (event) => {
      const source = event.target.source().id();
      const endpoint = event.target.target().id();
      select((value) => value === endpoint ? value : source);
      setRelation(event.target.id());
    });
    cy.on("tap", (event) => { if (event.target === cy) { select(""); setRelation(""); } });
    let firstFit = true;
    const observer = new ResizeObserver(() => {
      if (!element.clientWidth || !element.clientHeight) return;
      cy.resize();
      if (firstFit) { cy.fit(undefined, 26); firstFit = false; }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cy.destroy();
      graph.current = null;
      restoreLayout.current = null;
    };
  }, [data.packId, data.version]);

  useEffect(() => {
    if (!target) return;
    const item = data.nodes.find((entry) => entry.id === target.id);
    if (!item) return;
    setQuery((value) => matchesTitle(item, value) ? value : "");
    setType((value) => item.type === value ? value : "");
    select(target.id);
    setRelation("");
    const center = requestAnimationFrame(() => {
      const cy = graph.current;
      if (cy) { cy.resize(); cy.center(cy.getElementById(target.id)); }
    });
    return () => cancelAnimationFrame(center);
  }, [data, target]);

  useEffect(() => {
    const cy = graph.current;
    if (!cy) return;
    const visible = new Set(matches.map((item) => item.id));
    if (node) {
      for (const id of neighbors) visible.add(id);
    }
    cy.batch(() => {
      cy.elements().removeClass("focus near chosen dim filtered");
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

  function focus(id: string) {
    select(id);
    setRelation("");
    const cy = graph.current;
    if (cy) cy.center(cy.getElementById(id));
  }

  function clear() {
    setQuery("");
    setType("");
    select("");
    setRelation("");
    setLocal(false);
  }

  function evidence(refs: string[]) {
    return <ul className="graph-sources">{refs.map((ref) => {
      const source = data.sources[ref];
      return <li key={ref}>
        <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
        <small>{source.version} · 核验 {source.verifiedAt} · {source.rights}</small>
      </li>;
    })}</ul>;
  }

  return <>
    <div className="graph-controls">
      <label>搜索知识<input type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      <label>节点类型<select value={type} onChange={(e) => setType(e.target.value)}>
        <option value="">全部类型</option>
        {Object.entries(types).filter(([id]) => data.nodes.some((item) => item.type === id)).map(([id, [label]]) =>
          <option key={id} value={id}>{label}</option>)}
      </select></label>
      <div className="actions">
        <button disabled={!selected && !local} aria-pressed={local} onClick={() => setLocal(!local)}>局部探索</button>
        <button onClick={clear}>清除筛选与选择</button>
        <button onClick={() => {
          const cy = graph.current;
          if (cy) cy.fit(cy.elements(":visible"), 26);
        }}>适应视图</button>
        <button disabled={!hasPositions} onClick={() => restoreLayout.current?.()}>恢复默认布局</button>
      </div>
    </div>
    {layoutStatus && <p className="hint" role="status">{layoutStatus}</p>}
    {matches.length === 0 && <p role="status">无匹配知识点，请调整筛选。</p>}
    <div hidden={matches.length === 0} className="graph" ref={container} role="img" aria-label="知识关系画布，节点也可在下方列表选择" />
    <div className="graph-legend" aria-label="节点图例" hidden={matches.length === 0}>
      {Object.entries(types).filter(([id]) => data.nodes.some((item) => item.type === id)).map(([id, [label, color]]) =>
        <span key={id}><i style={{ background: color }} />{label}</span>)}
      <span>箭头指向关系终点</span>
      {node && (query || type) && <span>画布同时显示所选知识的直接邻居</span>}
    </div>
    <section aria-label="图谱详情" className="graph-detail" hidden={matches.length === 0}>
      {node ? <>
        <small>{types[node.type][0]}</small>
        <h2>{node.title}</h2>
        <p>{node.summary}</p>
        <div className="actions graph-lessons">
          {data.lessons[node.id]?.map((lesson) =>
            <button key={lesson.project + "/" + lesson.id}
              onClick={() => open(lesson.id, lesson.project, lesson.packVersion)}>
              {lesson.projectTitle}／学习：{lesson.title}
            </button>)}
        </div>
        <details><summary>节点来源与版本</summary>{evidence(node.evidence)}</details>
        {edges.length > 0 && <details>
          <summary>直接关系（{edges.length}）</summary>
          <ul className="graph-relations">{edges.map((edge) => <li key={edge.id}>
            <button aria-pressed={edge.id === relation} onClick={() => setRelation(edge.id)}>
              {title(edge.source)} · {directions[edge.kind]} → {title(edge.target)}
            </button>
          </li>)}</ul>
        {current && <section className="graph-edge" aria-label="关系依据">
          <p>{current.reason}</p>
          {evidence(current.evidence)}
          <button disabled={explaining} onClick={() => explain({
            id: current.id, graphVersion: data.version,
            ...(data.packId === "agent-development" ? {} : { graphId: data.packId }),
          })}>
            解释这条关系
          </button>
        </section>}
        </details>}
      </> : matches.length > 0 && <p>选择一个知识点以浏览关系、依据及关联课程。</p>}
    </section>
    {matches.length > 0 && <details className="graph-results" open={Boolean(query || type || local)}>
      <summary>节点列表（{matches.length}）</summary>
      <div className="actions">
        {matches.map((item) =>
          <button key={item.id} aria-pressed={selected === item.id} onClick={() => focus(item.id)}>{item.title}</button>)}
      </div>
    </details>}
  </>;
}
