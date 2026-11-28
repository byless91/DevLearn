import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import cytoscape from "cytoscape";
import { api } from "./api";
import type { components } from "./schema";

export type Knowledge = components["schemas"]["GraphView"];
type Edge = Knowledge["edges"][number];
type Node = Knowledge["nodes"][number];
type Tag = components["schemas"]["TagGroup"];
type TaggedNode = Tag["nodes"][number];
type TagAction = components["schemas"]["TagChange"]["action"];
const tagsPath = "/knowledge/tags";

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
  open: (step: string, project: string, packVersion: string) => void;
  target?: { id: string; fromTag?: boolean };
  openTaggedGraph: (pack: string, id: string) => void;
  explaining: boolean;
  explain: (relation: { id: string; graphVersion: string; graphId?: string }) => void;
};

export function Graph({ data, open, target, openTaggedGraph, explaining, explain }: Props) {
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
  const [tags, setTags] = useState<Tag[]>();
  const [tagsError, setTagsError] = useState("");
  const [tagsRetry, setTagsRetry] = useState(0);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [locateNotice, setLocateNotice] = useState("");
  const tagsButton = useRef<HTMLButtonElement>(null);
  const tagsHeading = useRef<HTMLHeadingElement>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const savingTag = useRef(false);
  const [tagBusy, setTagBusy] = useState(false);
  const edges = data.edges.filter((edge) => edge.source === selected || edge.target === selected);
  const neighbors = new Set([selected, ...edges.flatMap((edge) => [edge.source, edge.target])]);
  const matches = data.nodes.filter((item) =>
    (!local || !selected || neighbors.has(item.id)) && (!type || item.type === type)
    && matchesTitle(item, query),
  );
  const node = matches.find((item) => item.id === selected);
  const current = node && edges.find((edge) => edge.id === relation);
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

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const key = `devlearn.graph.positions.${data.packId}.${data.version}`;
    const defaults = defaultPositions(data.nodes);
    const saved = savedPositions(key, data.nodes);
    const theme = getComputedStyle(element);
    const color = (token: string) => theme.getPropertyValue(token).trim();
    const paper = color("--surface");
    const ink = color("--text");
    const accent = color("--accent");
    const emphasis = color("--accent-strong");
    const edgeColor = color("--graph-edge");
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
          data: { id: item.id, label: item.title, color: color(types[item.type][1]) },
          position: { ...(saved.get(item.id) ?? defaults.get(item.id)!) },
        })),
        ...data.edges.map((edge) => ({ data: { ...edge, label: directions[edge.kind] } })),
      ],
      style: [
        { selector: "node", style: {
          "background-color": "data(color)", label: "data(label)", color: ink,
          "font-family": theme.fontFamily, "font-size": 16, width: 23, height: 23, "text-margin-y": 6,
          "text-valign": "bottom", "text-outline-width": 2, "text-outline-color": paper,
        } },
        { selector: "edge", style: {
          width: 1.2, "line-color": edgeColor, "target-arrow-color": edgeColor,
          "target-arrow-shape": "triangle", "curve-style": "bezier",
        } },
        { selector: "node.focus", style: {
          "border-width": 2.5, "border-color": emphasis, "border-position": "outside", "font-weight": 700,
        } },
        { selector: "edge.near", style: {
          label: "data(label)", "line-color": accent, "target-arrow-color": accent,
          width: 2, color: emphasis, "font-family": theme.fontFamily, "font-size": 13, "text-background-color": paper,
          "text-background-opacity": 1, "text-background-padding": "2px",
        } },
        { selector: "edge.chosen", style: { width: 3.5, "line-color": emphasis, "target-arrow-color": emphasis, "font-weight": 700 } },
        { selector: "node.dim", style: { opacity: 0.65 } },
        { selector: "edge.dim", style: { opacity: 0.46 } },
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
      setLocateNotice("");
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
      if (firstFit) {
        cy.fit(undefined, 26);
        if (target) cy.center(cy.getElementById(target.id));
        firstFit = false;
      }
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
    setLocateNotice("");
    const center = requestAnimationFrame(() => {
      const cy = graph.current;
      if (cy) { cy.resize(); cy.center(cy.getElementById(target.id)); }
      if (target.fromTag) detailsHeading.current?.focus();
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
    setLocateNotice("");
    const cy = graph.current;
    if (cy) cy.center(cy.getElementById(id));
  }

  function clear() {
    setQuery("");
    setType("");
    select("");
    setRelation("");
    setLocal(false);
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
    requestAnimationFrame(() => {
      const cy = graph.current;
      if (cy) { cy.resize(); cy.center(cy.getElementById(item.id)); }
      detailsHeading.current?.focus();
    });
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

  return <div className="knowledge-graph" onKeyDown={(event) => {
    if (event.key === "Escape" && tagsOpen) {
      event.preventDefault();
      closeTags();
    }
  }}>
    <div className="graph-controls">
      <label>搜索知识<input type="search" value={query} onChange={(e) => {
        setQuery(e.target.value); setLocateNotice("");
      }} /></label>
      <label>节点类型<select value={type} onChange={(e) => { setType(e.target.value); setLocateNotice(""); }}>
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
    {locateNotice && <p className="hint" role="status">{locateNotice}</p>}
    <div className="graph-tagbar">
      <button ref={tagsButton} aria-expanded={tagsOpen} aria-controls="graph-tags-panel"
        onClick={() => tagsOpen ? closeTags() : setTagsOpen(true)}>我的标签</button>
    </div>
    <div className="graph-stage" data-tags-open={tagsOpen}>
      {matches.length === 0 && <p role="status">无匹配知识点，请调整筛选。</p>}
      <div hidden={matches.length === 0} className="graph" ref={container} role="img"
        aria-label="知识关系画布，节点也可在下方列表选择" />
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
      {Object.entries(types).filter(([id]) => data.nodes.some((item) => item.type === id)).map(([id, [label, color]]) =>
        <span key={id}><i style={{ background: `var(${color})` }} />{label}</span>)}
      <span>箭头指向关系终点</span>
      {node && (query || type) && <span>画布同时显示所选知识的直接邻居</span>}
    </div>
    <section aria-label="图谱详情" className="graph-detail" hidden={matches.length === 0}>
      {node ? <>
        <small>{types[node.type][0]}</small>
        <h2 ref={detailsHeading} tabIndex={-1}>{node.title}</h2>
        <p>{node.summary}</p>
        {tags && nodeTags ? <NodeTags key={node.id} groups={tags} names={nodeTags} busy={tagBusy}
          change={(name, action) => changeTag(node.id, name, action)} /> : tagsError && <div>
          <p role="alert">{tagsError}</p>
          <button onClick={() => setTagsRetry((value) => value + 1)}>重新加载标签</button>
        </div>}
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
  </div>;
}
