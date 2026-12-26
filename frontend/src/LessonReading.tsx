import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import Markdown from "react-markdown";
import {
  editorialReadingMarkdownElements,
  markdownRemarkPlugins,
  readingMarkdownComponents,
  readingMarkdownElements,
} from "./markdown";
import type { components } from "./schema";

export type ReadingSelectionPopoverState = {
  text: string;
  top: number;
  left: number;
};

const MIN_SELECTION_ASK_CHARS = 2;
const MAX_SELECTION_ASK_CHARS = 1200;

function isInsideIgnoredSelectionTarget(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement;
  return Boolean(el?.closest("textarea, input, button, .monaco-editor, .reading-ask-popover"));
}

export function useReadingSelectionAsk(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  resetKey: string,
): {
  popover: ReadingSelectionPopoverState | null;
  dismiss: () => void;
} {
  const [popover, setPopover] = useState<ReadingSelectionPopoverState | null>(null);

  useEffect(() => {
    setPopover(null);
  }, [enabled, resetKey]);

  useEffect(() => {
    if (!enabled) return;

    function syncSelection() {
      const container = containerRef.current;
      if (!container) {
        setPopover(null);
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setPopover(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (
        !container.contains(range.commonAncestorContainer)
        || isInsideIgnoredSelectionTarget(range.startContainer)
        || isInsideIgnoredSelectionTarget(range.endContainer)
      ) {
        setPopover(null);
        return;
      }
      const trimmed = sel.toString().trim();
      const charLen = [...trimmed].length;
      if (charLen < MIN_SELECTION_ASK_CHARS || charLen > MAX_SELECTION_ASK_CHARS) {
        setPopover(null);
        return;
      }
      const containerRect = container.getBoundingClientRect();
      if (containerRect.width <= 0) {
        setPopover(null);
        return;
      }
      let rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        const firstRect = range.getClientRects()[0];
        if (!firstRect) {
          setPopover(null);
          return;
        }
        rect = firstRect;
      }
      const halfWidth = 48;
      const rawLeft = rect.left - containerRect.left + rect.width / 2;
      const minLeft = Math.min(halfWidth, containerRect.width / 2);
      const maxLeft = Math.max(minLeft, containerRect.width - halfWidth);
      const left = Math.round(Math.max(minLeft, Math.min(maxLeft, rawLeft)));
      const aboveTop = rect.top - containerRect.top - 36;
      const top = Math.round(aboveTop >= 4 ? aboveTop : rect.bottom - containerRect.top + 6);
      setPopover({ text: trimmed, top, left });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPopover(null);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      syncSelection();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".reading-ask-popover")) return;
      const container = containerRef.current;
      if (!container || !(target instanceof Node) || !container.contains(target)) {
        setPopover(null);
      }
    };

    document.addEventListener("selectionchange", syncSelection);
    document.addEventListener("mouseup", syncSelection);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("selectionchange", syncSelection);
      document.removeEventListener("mouseup", syncSelection);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [containerRef, enabled, resetKey]);

  return {
    popover,
    dismiss: () => setPopover(null),
  };
}

export function ReadingSelectionPopover({
  popover,
  onAsk,
  onDismiss,
}: {
  popover: ReadingSelectionPopoverState | null;
  onAsk?: (snippet: string) => void;
  onDismiss: () => void;
}) {
  if (!popover || !onAsk) return null;
  return (
    <button
      type="button"
      className="reading-ask-popover"
      style={{ top: `${popover.top}px`, left: `${popover.left}px` }}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => {
        const snippet = popover.text.slice(0, MAX_SELECTION_ASK_CHARS);
        onDismiss();
        window.getSelection()?.removeAllRanges();
        onAsk(snippet);
      }}
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6" />
        <polygon points="10.4,5.6 9.1,9.1 5.6,10.4 6.9,6.9" fill="currentColor" stroke="none" />
      </svg>
      <span>问导师</span>
    </button>
  );
}

type Question = components["schemas"]["SelfTest"];

type MarkdownNode = { type: string; depth?: number; value?: string; children?: MarkdownNode[]; data?: { hName: string; hProperties?: { className: string } } };

type ParsedHints = {
  before: string;
  hints: string[];
  after: string;
};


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

export interface LessonReadingProps {
  children: string;
  exercise?: Question | null;
  editorial?: boolean;
  revealedHints?: number;
  onRevealedHintsChange?: (next: number) => void;
  onReviewSelfTest?: (attempt: string) => void;
  tutorBusy?: boolean;
}

export function LessonReading({
  children,
  exercise,
  editorial = false,
  revealedHints,
  onRevealedHintsChange,
  onReviewSelfTest,
  tutorBusy = false,
}: LessonReadingProps) {
  const parsed = editorial ? null : extractProgressiveHints(children);
  return <>
    {parsed ? <>
      {parsed.before && (
        <Markdown
          skipHtml
          remarkPlugins={markdownRemarkPlugins}
          allowedElements={readingMarkdownElements}
          components={readingMarkdownComponents}
          unwrapDisallowed
        >{parsed.before}</Markdown>
      )}
      <ProgressiveHints
        hints={parsed.hints}
        revealed={revealedHints}
        onRevealedChange={onRevealedHintsChange}
      />
      {parsed.after && (
        <Markdown
          skipHtml
          remarkPlugins={markdownRemarkPlugins}
          allowedElements={readingMarkdownElements}
          components={readingMarkdownComponents}
          unwrapDisallowed
        >{parsed.after}</Markdown>
      )}
    </> : (
      <Markdown
        skipHtml
        remarkPlugins={editorial ? [...markdownRemarkPlugins, readingSections] : markdownRemarkPlugins}
        allowedElements={editorial ? editorialReadingMarkdownElements : readingMarkdownElements}
        components={readingMarkdownComponents}
        unwrapDisallowed
      >{children}</Markdown>
    )}
    {exercise && (
      <SelfTest
        exercise={exercise}
        editorial={editorial}
        onReviewSelfTest={onReviewSelfTest}
        tutorBusy={tutorBusy}
      />
    )}
  </>;
}

function ProgressiveHints({
  hints,
  revealed: controlledRevealed,
  onRevealedChange,
}: {
  hints: string[];
  revealed?: number;
  onRevealedChange?: (next: number) => void;
}) {
  const [uncontrolledRevealed, setUncontrolledRevealed] = useState(0);
  const revealed = controlledRevealed !== undefined
    ? Math.max(0, Math.min(hints.length, controlledRevealed))
    : uncontrolledRevealed;
  function revealNext() {
    const next = Math.min(hints.length, revealed + 1);
    if (onRevealedChange) onRevealedChange(next);
    else setUncontrolledRevealed(next);
  }

  return <details className="progressive-hints">
    <summary>分级提示 <small className="progressive-hints-count">已查看 {revealed} / {hints.length} 级</small></summary>
    {revealed > 0 && <ol className="progressive-hints-list">
      {hints.slice(0, revealed).map((item, idx) => (
        <li key={idx}>
          <Markdown
            skipHtml
            remarkPlugins={markdownRemarkPlugins}
            allowedElements={readingMarkdownElements}
            components={readingMarkdownComponents}
            unwrapDisallowed
          >{item}</Markdown>
        </li>
      ))}
    </ol>}
    <div className="progressive-hints-actions">
      {revealed < hints.length ? (
        <button type="button" onClick={revealNext}>显示提示 {revealed + 1} / {hints.length}</button>
      ) : (
        <span className="progressive-hints-done" role="status">已查看全部 {hints.length} 级提示</span>
      )}
    </div>
  </details>;
}

function applyCodeTabIndent(
  event: ReactKeyboardEvent<HTMLTextAreaElement>,
  value: string,
  apply: (next: string) => void,
) {
  if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  const textarea = event.currentTarget;
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const indent = "    ";
  if (!event.shiftKey && start === end) {
    const next = value.slice(0, start) + indent + value.slice(end);
    const caret = start + indent.length;
    textarea.value = next;
    textarea.setSelectionRange(caret, caret);
    apply(next);
    return;
  }
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const blockEnd = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const nextNewline = value.indexOf("\n", blockEnd);
  const lineEnd = nextNewline === -1 ? value.length : nextNewline;
  const lines = value.slice(lineStart, lineEnd).split("\n");
  if (!event.shiftKey) {
    const updated = lines.map((line) => indent + line);
    const next = value.slice(0, lineStart) + updated.join("\n") + value.slice(lineEnd);
    const nextStart = start + indent.length;
    const nextEnd = end + updated.length * indent.length;
    textarea.value = next;
    textarea.setSelectionRange(nextStart, nextEnd);
    apply(next);
    return;
  }
  const removed = lines.map((line) => line.match(/^(?: {1,4}|\t)/)?.[0].length ?? 0);
  const totalRemoved = removed.reduce((sum, count) => sum + count, 0);
  if (!totalRemoved) return;
  const updated = lines.map((line, idx) => (removed[idx] ? line.slice(removed[idx]) : line));
  const next = value.slice(0, lineStart) + updated.join("\n") + value.slice(lineEnd);
  const nextStart = Math.max(lineStart, start - removed[0]);
  const nextEnd = Math.max(nextStart, end - totalRemoved);
  textarea.value = next;
  textarea.setSelectionRange(nextStart, nextEnd);
  apply(next);
}

const MAX_SELF_TEST_ANSWER_CHARS = 3000;

export function SelfTest({
  exercise,
  editorial = false,
  onReviewSelfTest,
  tutorBusy = false,
}: {
  exercise: Question;
  editorial?: boolean;
  onReviewSelfTest?: (attempt: string) => void;
  tutorBusy?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState("");
  const [codeMode, setCodeMode] = useState(() => /```/.test(exercise.prompt));
  const canReview = Boolean(!editorial && onReviewSelfTest);
  const trimmedAttempt = attempt.trim();
  const trimmedLen = trimmedAttempt.length;
  const overLimit = trimmedLen > MAX_SELF_TEST_ANSWER_CHARS;
  const hasAttempt = trimmedLen > 0;
  const hasAnswer = Boolean(exercise.answer?.trim());
  return (
    <section className="self-test" aria-label="本章自测">
      <div className="self-test-head">
        <h2>本章自测</h2>
        <span className="self-test-tag">{hasAnswer ? "可选自测" : "开放思考"}</span>
      </div>
      <div className="self-test-prompt">
        <Markdown
          skipHtml
          remarkPlugins={markdownRemarkPlugins}
          allowedElements={readingMarkdownElements}
          components={readingMarkdownComponents}
          unwrapDisallowed
        >{exercise.prompt}</Markdown>
      </div>
      <div className="self-test-composer">
        <div className="self-test-composer-bar">
          <label htmlFor="self-test-attempt-input">我的作答</label>
          <div className="self-test-composer-meta">
            <small className={"self-test-count" + (overLimit ? " is-over" : "")}>
              {trimmedLen.toLocaleString("en-US")} / 3,000 字
            </small>
            <button
              type="button"
              className="self-test-mode-btn"
              aria-pressed={codeMode}
              title="切换为等宽字体并支持 Tab 缩进"
              onClick={() => setCodeMode((prev) => !prev)}
            >
              {codeMode ? "等宽 / 代码输入：开" : "等宽 / 代码输入"}
            </button>
          </div>
        </div>
        <textarea
          id="self-test-attempt-input"
          className={codeMode ? "self-test-input is-code" : "self-test-input"}
          rows={codeMode ? 5 : 3}
          spellCheck={!codeMode}
          aria-invalid={overLimit || undefined}
          placeholder={codeMode ? "输入代码片段、修改方案或排查结论（支持 Tab 缩进）…" : "写下你的思路、判断或改法；也可以跳过继续学习…"}
          value={attempt}
          onKeyDown={(event) => {
            if (codeMode) applyCodeTabIndent(event, attempt, setAttempt);
          }}
          onChange={(event) => setAttempt(event.target.value)}
        />
        {overLimit && (
          <p className="self-test-limit-alert" role="alert">
            当前作答已超过 3,000 字上限，请精简后再请导师点评（已保留你的完整输入）。
          </p>
        )}
      </div>
      <div className="self-test-actions">
        {canReview && (
          <button
            type="button"
            className="primary self-test-review-btn"
            disabled={!hasAttempt || overLimit || tutorBusy}
            title={
              overLimit
                ? "作答超过 3,000 字上限，请精简后再点评"
                : hasAttempt ? "将我的作答发给右侧导师点评" : "请先在「我的作答」中输入你的思考"
            }
            onClick={() => {
              if (!overLimit && hasAttempt) onReviewSelfTest?.(trimmedAttempt);
            }}
          >
            {tutorBusy ? "导师回复中…" : "请导师点评"}
          </button>
        )}
        {hasAnswer && (
          <button type="button" aria-expanded={visible} onClick={() => setVisible(!visible)}>
            {visible ? "收起参考答案" : "查看参考答案"}
          </button>
        )}
        {!editorial && (
          <span className="self-test-skip-note">
            {hasAnswer ? "可随时跳过本题继续学习" : "本题无固定答案，可请导师点评或跳过"}
          </span>
        )}
      </div>
      {hasAnswer && visible && (
        <div aria-label="参考答案与判分要点" role="region" className="self-test-reference">
          <h3>参考答案 / 判分要点</h3>
          <div className="self-test-answer-body">
            <Markdown
              skipHtml
              remarkPlugins={markdownRemarkPlugins}
              allowedElements={readingMarkdownElements}
              components={readingMarkdownComponents}
              unwrapDisallowed
            >{exercise.answer ?? ""}</Markdown>
          </div>
        </div>
      )}
    </section>
  );
}
