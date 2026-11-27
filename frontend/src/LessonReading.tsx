import { useState } from "react";
import Markdown from "react-markdown";
import type { components } from "./schema";

const markdownElements = ["h2", "h3", "p", "ol", "ul", "li", "code", "pre", "strong", "em", "blockquote"];
type Question = components["schemas"]["SelfTest"];

type MarkdownNode = { type: string; depth?: number; value?: string; children?: MarkdownNode[]; data?: { hName: string; hProperties?: { className: string } } };

function readingSections() {
  return (root: MarkdownNode) => {
    const nodes = root.children ?? [];
    const result: MarkdownNode[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const title = node.children?.length === 1 && node.children[0].type === "text" ? node.children[0].value : undefined;
      if (node.type !== "heading" || !node.depth || (title !== "提示" && title !== "自查与参考答案")) {
        result.push(node);
        continue;
      }
      const isTip = title === "提示";
      const children: MarkdownNode[] = [{ type: "paragraph", children: node.children,
        data: { hName: isTip ? "strong" : "summary" } }];
      while (i + 1 < nodes.length && !(nodes[i + 1].type === "heading" && (nodes[i + 1].depth ?? 0) <= node.depth)) {
        children.push(nodes[++i]);
      }
      result.push({ type: "paragraph", children, data: { hName: isTip ? "aside" : "details",
        hProperties: { className: isTip ? "author-tip" : "author-reference" } } });
    }
    root.children = result;
  };
}

export function LessonReading({ children, exercise, editorial = false }: {
  children: string; exercise?: Question | null; editorial?: boolean;
}) {
  return <>
    <Markdown skipHtml remarkPlugins={editorial ? [readingSections] : undefined}
      allowedElements={editorial ? [...markdownElements, "aside", "details", "summary", "h4", "h5", "h6"] : markdownElements}
      unwrapDisallowed>{children}</Markdown>
    {exercise && <SelfTest exercise={exercise} />}
  </>;
}

function SelfTest({ exercise }: { exercise: Question }) {
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState("");
  return <section className="self-test" aria-label="本章自测">
    <h2>本章自测</h2>
    <div className="self-test-text">{exercise.prompt}</div>
    <label>我的作答<textarea rows={3} value={attempt} onChange={(event) => setAttempt(event.target.value)} /></label>
    <button aria-expanded={visible} onClick={() => setVisible(!visible)}>
      {visible ? "收起参考答案" : "查看参考答案"}
    </button>
    {visible && <div aria-label="答案与依据" role="region">
      <h3>参考答案</h3><div className="self-test-text">{exercise.answer}</div>
      <h3>判断依据</h3><div className="self-test-text">{exercise.rationale}</div>
    </div>}
  </section>;
}
