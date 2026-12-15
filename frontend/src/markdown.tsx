import type { ComponentPropsWithoutRef } from "react";
import type { Components, ExtraProps, Options } from "react-markdown";
import remarkGfm from "remark-gfm";

type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
};

type LineToken =
  | { kind: "delim" }
  | { kind: "strong"; node: MdNode }
  | { kind: "node"; node: MdNode };

const PHRASING_PARENTS = new Set([
  "paragraph",
  "heading",
  "tableCell",
  "emphasis",
  "delete",
  "link",
  "linkReference",
]);

const SKIP_TYPES = new Set([
  "code",
  "inlineCode",
  "html",
  "yaml",
  "toml",
  "definition",
]);

function edgeChar(node: MdNode, side: "start" | "end"): string {
  if (node.type === "text") {
    const text = node.value ?? "";
    if (!text) return "";
    return side === "start" ? text[0] : text[text.length - 1];
  }
  if (node.type === "inlineCode") return "a";
  if (node.type === "break") return "\n";
  if (Array.isArray(node.children) && node.children.length > 0) {
    const items = side === "start" ? node.children : [...node.children].reverse();
    for (const child of items) {
      const ch = edgeChar(child, side);
      if (ch) return ch;
    }
  }
  return "";
}

function segmentEdgesValid(nodes: MdNode[]): boolean {
  if (nodes.length === 0) return false;
  let first = "";
  for (const node of nodes) {
    first = edgeChar(node, "start");
    if (first) break;
  }
  let last = "";
  for (let i = nodes.length - 1; i >= 0; i--) {
    last = edgeChar(nodes[i], "end");
    if (last) break;
  }
  return first !== "" && last !== "" && !/\s/.test(first) && !/\s/.test(last);
}

function hasLineBreak(node: MdNode): boolean {
  if (node.type === "break") return true;
  if (node.type === "text") return Boolean(node.value?.includes("\n"));
  return Array.isArray(node.children) && node.children.some(hasLineBreak);
}

function splitNestedStrong(children: MdNode[]): MdNode[] {
  const out: MdNode[] = [];
  for (const child of children) {
    if (child.type !== "strong" || !Array.isArray(child.children)) {
      out.push(child);
      continue;
    }
    const hasInnerStrong = child.children.some((item) => item.type === "strong");
    if (!hasInnerStrong) {
      out.push(child);
      continue;
    }
    const segments: MdNode[][] = [[]];
    const bridges: MdNode[][] = [];
    for (const item of child.children) {
      if (item.type === "strong" && Array.isArray(item.children) && item.children.length > 0) {
        bridges.push(item.children);
        segments.push([]);
      } else {
        segments[segments.length - 1].push(item);
      }
    }
    if (segments.every(segmentEdgesValid)) {
      for (let i = 0; i < segments.length; i++) {
        out.push({ type: "strong", children: segments[i] });
        if (i < bridges.length) out.push(...bridges[i]);
      }
    } else {
      out.push(child);
    }
  }
  return out;
}

function tokenizeLineText(text: string, into: LineToken[]): void {
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (
      text[i] === "*" &&
      text[i + 1] === "*" &&
      text[i - 1] !== "*" &&
      text[i + 2] !== "*"
    ) {
      if (i > start) into.push({ kind: "node", node: { type: "text", value: text.slice(start, i) } });
      into.push({ kind: "delim" });
      i += 1;
      start = i + 1;
    }
  }
  if (start < text.length) {
    into.push({ kind: "node", node: { type: "text", value: text.slice(start) } });
  }
}

function tokenEdge(token: LineToken | undefined, side: "start" | "end"): string {
  if (!token || token.kind === "delim") return "";
  return edgeChar(token.node, side);
}

function rawNodes(tokens: LineToken[], from: number, to: number): MdNode[] {
  const out: MdNode[] = [];
  for (let i = from; i < to; i++) {
    const tok = tokens[i];
    out.push(tok.kind === "delim" ? { type: "text", value: "**" } : tok.node);
  }
  return out;
}

function transformLineTokens(tokens: LineToken[]): MdNode[] {
  const out: MdNode[] = [];
  let openStart: number | null = null;
  let segments: MdNode[][] = [];
  let bridges: MdNode[][] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind === "delim") {
      const prev = tokenEdge(tokens[i - 1], "end");
      const next = tokenEdge(tokens[i + 1], "start");
      const canOpen = next !== "" && !/\s/.test(next) && next !== "*";
      const canClose = prev !== "" && !/\s/.test(prev) && prev !== "*";

      if (openStart === null) {
        if (canOpen) {
          openStart = i;
          segments = [[]];
          bridges = [];
        } else {
          out.push({ type: "text", value: "**" });
        }
        continue;
      }

      const current = segments[segments.length - 1];
      if (canClose && segmentEdgesValid(current)) {
        for (let s = 0; s < segments.length; s++) {
          out.push({ type: "strong", children: segments[s] });
          if (s < bridges.length) out.push(...bridges[s]);
        }
        openStart = null;
        segments = [];
        bridges = [];
      } else if (canOpen) {
        out.push(...rawNodes(tokens, openStart, i));
        openStart = i;
        segments = [[]];
        bridges = [];
      } else {
        current.push({ type: "text", value: "**" });
      }
      continue;
    }

    if (openStart === null) {
      out.push(tok.node);
      continue;
    }

    if (tok.kind === "strong") {
      const current = segments[segments.length - 1];
      const next = tokenEdge(tokens[i + 1], "start");
      if (
        Array.isArray(tok.node.children) &&
        tok.node.children.length > 0 &&
        !hasLineBreak(tok.node) &&
        segmentEdgesValid(current) &&
        next !== "" &&
        !/\s/.test(next)
      ) {
        bridges.push(tok.node.children);
        segments.push([]);
      } else {
        out.push(...rawNodes(tokens, openStart, i), tok.node);
        openStart = null;
        segments = [];
        bridges = [];
      }
      continue;
    }

    segments[segments.length - 1].push(tok.node);
  }

  if (openStart !== null) {
    out.push(...rawNodes(tokens, openStart, tokens.length));
  }
  return out;
}

function mergeAdjacentText(nodes: MdNode[]): MdNode[] {
  const merged: MdNode[] = [];
  for (const node of nodes) {
    const prev = merged[merged.length - 1];
    if (node.type === "text" && prev?.type === "text") {
      prev.value = (prev.value ?? "") + (node.value ?? "");
    } else {
      merged.push(node);
    }
  }
  return merged;
}

function rewritePhrasingChildren(children: MdNode[]): MdNode[] {
  const normalized = splitNestedStrong(children);
  const out: MdNode[] = [];
  let lineTokens: LineToken[] = [];

  const flushLine = () => {
    if (lineTokens.length === 0) return;
    out.push(...transformLineTokens(lineTokens));
    lineTokens = [];
  };

  for (const child of normalized) {
    if (child.type === "break") {
      flushLine();
      out.push(child);
      continue;
    }
    if (child.type === "text") {
      const text = child.value ?? "";
      if (!text.includes("\n")) {
        tokenizeLineText(text, lineTokens);
      } else {
        const parts = text.split("\n");
        for (let p = 0; p < parts.length; p++) {
          if (parts[p]) tokenizeLineText(parts[p], lineTokens);
          if (p < parts.length - 1) {
            flushLine();
            out.push({ type: "text", value: "\n" });
          }
        }
      }
      continue;
    }
    if (child.type === "strong") {
      lineTokens.push({ kind: "strong", node: child });
    } else {
      lineTokens.push({ kind: "node", node: child });
    }
  }
  flushLine();
  return mergeAdjacentText(out);
}

function visitMdast(node: MdNode): void {
  if (SKIP_TYPES.has(node.type) || !Array.isArray(node.children)) return;
  for (const child of node.children) {
    visitMdast(child);
  }
  if (PHRASING_PARENTS.has(node.type)) {
    node.children = rewritePhrasingChildren(node.children);
  }
}

export function remarkCjkStrong() {
  return (tree: MdNode) => {
    visitMdast(tree);
  };
}

export const markdownRemarkPlugins: NonNullable<Options["remarkPlugins"]> = [
  remarkGfm,
  remarkCjkStrong,
];

export const chatMarkdownElements = [
  "p", "strong", "em", "del", "code", "pre", "ul", "ol", "li", "blockquote",
  "h1", "h2", "h3", "h4", "br", "hr",
  "table", "thead", "tbody", "tr", "th", "td",
] as const;

export const readingMarkdownElements = [
  "h2", "h3", "h4", "p", "ol", "ul", "li", "code", "pre", "strong", "em", "del",
  "blockquote", "br", "hr",
  "table", "thead", "tbody", "tr", "th", "td",
] as const;

export const editorialReadingMarkdownElements = [
  ...readingMarkdownElements,
  "aside", "details", "summary", "h5", "h6",
] as const;

export function MarkdownTable({
  children,
  node: _node,
  ...rest
}: ComponentPropsWithoutRef<"table"> & ExtraProps) {
  return (
    <div className="md-table-wrap">
      <table {...rest}>{children}</table>
    </div>
  );
}

export function CompactH1({
  children,
  className,
  node: _node,
  ...rest
}: ComponentPropsWithoutRef<"h1"> & ExtraProps) {
  return (
    <h3 {...rest} className={className ? `md-heading-1 ${className}` : "md-heading-1"}>
      {children}
    </h3>
  );
}

export function CompactH2({
  children,
  className,
  node: _node,
  ...rest
}: ComponentPropsWithoutRef<"h2"> & ExtraProps) {
  return (
    <h3 {...rest} className={className ? `md-heading-2 ${className}` : "md-heading-2"}>
      {children}
    </h3>
  );
}

export const chatMarkdownComponents: Components = {
  table: MarkdownTable,
  h1: CompactH1,
  h2: CompactH2,
};

export const readingMarkdownComponents: Components = {
  table: MarkdownTable,
};
