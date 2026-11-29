import { useState } from "react";
import Markdown from "react-markdown";
import type { components } from "./schema";

const markdownElements = ["h2", "h3", "p", "ol", "ul", "li", "code", "pre", "strong", "em", "blockquote"];
type Question = components["schemas"]["SelfTest"];

type MarkdownNode = { type: string; depth?: number; value?: string; children?: MarkdownNode[]; data?: { hName: string; hProperties?: { className: string } } };

type ParsedHints = {
  before: string;
  hints: string[];
  after: string;
};

const viewedHintsByLesson = new Map<string, number>();

export function extractProgressiveHints(markdown: string): ParsedHints | null {
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  let headingIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^###\s+分级提示\s*$/.test(trimmed)) {
      headingIndex = i;
      break;
    }
  }
  if (headingIndex < 0) return null;

  let cursor = headingIndex + 1;
  while (cursor < lines.length && !lines[cursor].trim()) cursor++;

  const hints: string[] = [];
  while (cursor < lines.length) {
    const line = lines[cursor];
    const match = line.match(/^\s*\d+\.\s+(.*)$/);
    if (match) {
      hints.push(match[1]);
      cursor++;
      continue;
    }
    if (!line.trim()) {
      let next = cursor + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      if (next < lines.length && /^\s*\d+\.\s+/.test(lines[next])) {
        cursor = next;
        continue;
      }
      break;
    }
    if (hints.length > 0 && /^\s+\S/.test(line) && !/^#{1,6}\s/.test(line.trim())) {
      hints[hints.length - 1] += "\n" + line.trim();
      cursor++;
      continue;
    }
    break;
  }

  if (hints.length === 0) return null;
  return {
    before: lines.slice(0, headingIndex).join("\n").trimEnd(),
    hints,
    after: lines.slice(cursor).join("\n").trimStart(),
  };
}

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

export function LessonReading({ children, exercise, editorial = false, chapterKey }: {
  children: string; exercise?: Question | null; editorial?: boolean; chapterKey?: string;
}) {
  const parsed = editorial ? null : extractProgressiveHints(children);
  return <>
    {parsed ? <>
      {parsed.before && <Markdown skipHtml allowedElements={markdownElements} unwrapDisallowed>{parsed.before}</Markdown>}
      <ProgressiveHints hints={parsed.hints} chapterKey={chapterKey} />
      {parsed.after && <Markdown skipHtml allowedElements={markdownElements} unwrapDisallowed>{parsed.after}</Markdown>}
    </> : <Markdown skipHtml remarkPlugins={editorial ? [readingSections] : undefined}
      allowedElements={editorial ? [...markdownElements, "aside", "details", "summary", "h4", "h5", "h6"] : markdownElements}
      unwrapDisallowed>{children}</Markdown>}
    {exercise && <SelfTest exercise={exercise} />}
  </>;
}

function ProgressiveHints({ hints, chapterKey }: { hints: string[]; chapterKey?: string }) {
  const [revealed, setRevealed] = useState(0);
  const [viewed, setViewed] = useState(() => (chapterKey ? viewedHintsByLesson.get(chapterKey) ?? 0 : 0));

  function revealNext() {
    const next = Math.min(hints.length, revealed + 1);
    setRevealed(next);
    setViewed((prev) => {
      const updated = Math.max(prev, next);
      if (chapterKey) viewedHintsByLesson.set(chapterKey, updated);
      return updated;
    });
  }

  return <section className="progressive-hints" aria-label="分级提示">
    <div className="progressive-hints-head">
      <h3>分级提示</h3>
      <small className="progressive-hints-count">已查看 {viewed} / {hints.length} 级</small>
    </div>
    {revealed > 0 && <ol className="progressive-hints-list">
      {hints.slice(0, revealed).map((item, idx) => (
        <li key={idx}>
          <Markdown skipHtml allowedElements={markdownElements} unwrapDisallowed>{item}</Markdown>
        </li>
      ))}
    </ol>}
    <div className="progressive-hints-actions">
      {revealed < hints.length ? (
        <button type="button" onClick={revealNext}>显示提示 {revealed + 1} / {hints.length}</button>
      ) : (
        <span className="progressive-hints-done" role="status">已查看全部 {hints.length} 级提示</span>
      )}
      {revealed > 0 && (
        <button type="button" className="progressive-hints-collapse" onClick={() => setRevealed(0)}>收起提示</button>
      )}
    </div>
  </section>;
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
