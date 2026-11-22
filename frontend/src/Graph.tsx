import { useEffect, useRef, useState } from "react";
import cytoscape from "cytoscape";

const nodes = [
  {
    id: "agent",
    label: "Agent 开发",
    kind: "领域",
    color: "#38bcae",
    step: "loop",
    x: 240,
    y: 160,
  },
  {
    id: "loop",
    label: "Agent Loop",
    kind: "概念",
    color: "#a093df",
    step: "loop",
    x: 125,
    y: 66,
  },
  {
    id: "tools",
    label: "工具调用",
    kind: "概念",
    color: "#a093df",
    step: "tools",
    x: 360,
    y: 84,
  },
  {
    id: "mini",
    label: "Mini Agent",
    kind: "项目",
    color: "#e9a751",
    step: "tools",
    x: 245,
    y: 278,
  },
];
export function Graph({ open }: { open: (step: string) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const graph = useRef<cytoscape.Core | null>(null);
  const [selected, select] = useState("agent");
  useEffect(() => {
    if (!container.current) return;
    const cy = cytoscape({
      container: container.current,
      layout: { name: "preset" },
      elements: [
        ...nodes.map((n) => ({ data: n, position: { x: n.x, y: n.y } })),
        ...[
          ["agent", "loop", "包含"],
          ["agent", "tools", "包含"],
          ["mini", "tools", "教授"],
        ].map(([source, target, label]) => ({
          data: { source, target, label },
        })),
      ],
      style: [
        {
          selector: "node",
          style: {
            "background-color": "data(color)",
            label: "data(label)",
            color: "#edf1fa",
            "font-size": 14,
            width: 29,
            height: 29,
            "text-margin-y": 7,
            "text-valign": "bottom",
          },
        },
        {
          selector: "edge",
          style: {
            width: 1.5,
            "line-color": "#647087",
            "target-arrow-color": "#647087",
            "target-arrow-shape": "triangle",
            "curve-style": "bezier",
            label: "data(label)",
            color: "#ccd5e4",
            "font-size": 10,
            "text-background-color": "#181d27",
            "text-background-opacity": 1,
          },
        },
        {
          selector: ".focus",
          style: { "border-width": 4, "border-color": "#c8fff0" },
        },
        {
          selector: ".near",
          style: {
            "line-color": "#49c6ac",
            "target-arrow-color": "#49c6ac",
            width: 3,
          },
        },
      ],
    });
    graph.current = cy;
    cy.on("tap", "node", (e) => select(e.target.id()));
    cy.on("tap", (e) => {
      if (e.target === cy) select("");
    });
    const observer = new ResizeObserver(() => cy.resize());
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      cy.destroy();
      graph.current = null;
    };
  }, []);
  useEffect(() => {
    const cy = graph.current;
    if (!cy) return;
    cy.elements().removeClass("focus near");
    const n = cy.getElementById(selected);
    n.addClass("focus");
    n.connectedEdges().addClass("near");
  }, [selected]);
  const node = nodes.find((n) => n.id === selected);
  return (
    <>
      <h1>知识关系图谱</h1>
      <div className="graph" ref={container} />
      <div className="actions">
        {nodes.map((n) => (
          <button
            key={n.id}
            aria-pressed={selected === n.id}
            onClick={() => select(n.id)}
          >
            {n.label}
          </button>
        ))}
        <button onClick={() => graph.current?.fit(undefined, 36)}>
          适应视图
        </button>
      </div>
      {node && (
        <section>
          <p>
            {node.kind} · {node.label}
          </p>
          <button onClick={() => open(node.step)}>进入关联步骤</button>
        </section>
      )}
    </>
  );
}
