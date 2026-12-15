import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import module from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "../frontend/node_modules/typescript/lib/typescript.js";
import React from "../frontend/node_modules/react/index.js";
import { renderToStaticMarkup } from "../frontend/node_modules/react-dom/server.js";
import Markdown from "../frontend/node_modules/react-markdown/index.js";

module.registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".tsx")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      const transpiled = ts.transpileModule(source, {
        fileName: fileURLToPath(url),
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
        },
      });
      return {
        format: "module",
        shortCircuit: true,
        source: transpiled.outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  chatMarkdownComponents,
  chatMarkdownElements,
  editorialReadingMarkdownElements,
  markdownRemarkPlugins,
  readingMarkdownComponents,
  readingMarkdownElements,
} = await import("../frontend/src/markdown.tsx");

function renderChat(source) {
  return renderToStaticMarkup(
    React.createElement(
      Markdown,
      {
        skipHtml: true,
        unwrapDisallowed: true,
        remarkPlugins: markdownRemarkPlugins,
        allowedElements: chatMarkdownElements,
        components: chatMarkdownComponents,
      },
      source,
    ),
  );
}

function renderReading(source, editorial = false) {
  return renderToStaticMarkup(
    React.createElement(
      Markdown,
      {
        skipHtml: true,
        unwrapDisallowed: true,
        remarkPlugins: markdownRemarkPlugins,
        allowedElements: editorial ? editorialReadingMarkdownElements : readingMarkdownElements,
        components: readingMarkdownComponents,
      },
      source,
    ),
  );
}

test("P27-A: CJK punctuation adjacent to **bold** renders cleanly with zero U+200B", () => {
  const screenshotCase = "验收条件里最容易漏掉的是**“看起来正常”式的模糊表述**；";
  const html = renderChat(screenshotCase);
  assert.equal(html, "<p>验收条件里最容易漏掉的是<strong>“看起来正常”式的模糊表述</strong>；</p>");
  assert.ok(!html.includes("\u200B"), "Must not inject zero-width spaces into rendered DOM");

  assert.equal(renderChat("在**（可选）**中"), "<p>在<strong>（可选）</strong>中</p>");
  assert.equal(renderChat("是**「关键」**步骤"), "<p>是<strong>「关键」</strong>步骤</p>");
  assert.equal(renderChat("确认**【边界】**条件"), "<p>确认<strong>【边界】</strong>条件</p>");
});

test("P27-A: multiple CJK bold pairs and inline-sibling bold spans render accurately", () => {
  assert.equal(
    renderChat("用**“非目标”与 `spec.md`**来约束"),
    "<p>用<strong>“非目标”与 <code>spec.md</code></strong>来约束</p>",
  );
  assert.equal(
    renderChat("先**“定义边界”**再**“写验收”**最后**（复核）**。"),
    "<p>先<strong>“定义边界”</strong>再<strong>“写验收”</strong>最后<strong>（复核）</strong>。</p>",
  );
  assert.equal(
    renderChat("**“foo”**和**“bar”**"),
    "<p><strong>“foo”</strong>和<strong>“bar”</strong></p>",
  );
  assert.equal(
    renderChat("**“A”**与**（B）**的对比"),
    "<p><strong>“A”</strong>与<strong>（B）</strong>的对比</p>",
  );
  assert.equal(
    renderChat("前文**“A”**和**B**后文"),
    "<p>前文<strong>“A”</strong>和<strong>B</strong>后文</p>",
  );
  assert.equal(
    renderChat("- 列表项里的**（边界）**校验"),
    "<ul>\n<li>列表项里的<strong>（边界）</strong>校验</li>\n</ul>",
  );
});

test("P27-A: GFM 3-column table, strikethrough, and compact chat headings render safely", () => {
  const markdown = [
    "# 总览",
    "## 常见漏项如下",
    "",
    "| 漏项类型 | 典型写法 | 改写建议 |",
    "|---|---|---|",
    "| **“模糊表述”** | 页面看起来正常 | 断言 `status === 200` |",
    "| 边界缺失 | ~~不处理空输入~~ | 空串返回 422 |",
  ].join("\n");

  const chatHtml = renderChat(markdown);
  assert.ok(chatHtml.includes('<h3 class="md-heading-1">总览</h3>'));
  assert.ok(chatHtml.includes('<h3 class="md-heading-2">常见漏项如下</h3>'));
  assert.ok(!chatHtml.includes("<h1") && !chatHtml.includes("<h2"), "Chat headings must not emit h1/h2");
  assert.ok(chatHtml.includes('<div class="md-table-wrap"><table>'));
  assert.ok(chatHtml.includes("<thead><tr><th>漏项类型</th><th>典型写法</th><th>改写建议</th></tr></thead>"));
  assert.ok(chatHtml.includes("<td><strong>“模糊表述”</strong></td>"));
  assert.ok(chatHtml.includes("<code>status === 200</code>"));
  assert.ok(chatHtml.includes("<del>不处理空输入</del>"));
  assert.ok(!chatHtml.includes("|---|---|---|"));
  assert.ok(!chatHtml.includes("\u200B"));

  const readingHtml = renderReading(markdown);
  assert.ok(readingHtml.includes("<h2>常见漏项如下</h2>"));
  assert.ok(readingHtml.includes('<div class="md-table-wrap"><table>'));
  assert.ok(readingHtml.includes("<del>不处理空输入</del>"));
});

test("P27-A: fenced code blocks, inline code, unmatched math, whitespace, and cross-line ** stay protected", () => {
  const fenced = [
    "```python",
    'msg = "**not_bold** and **“quoted”**"',
    "x = 2**3",
    "```",
  ].join("\n");
  const fencedHtml = renderChat(fenced);
  assert.ok(fencedHtml.includes("**not_bold** and **“quoted”**"));
  assert.ok(!fencedHtml.includes("<strong>"));

  const inlineCodeHtml = renderChat("行内代码 `**x**` 与 `**“y”**` 不应加粗");
  assert.equal(inlineCodeHtml, "<p>行内代码 <code>**x**</code> 与 <code>**“y”**</code> 不应加粗</p>");

  assert.equal(renderChat("只出现一次 2**3 幂运算"), "<p>只出现一次 2**3 幂运算</p>");
  assert.equal(renderChat("2**3 和 **重点**"), "<p>2**3 和 <strong>重点</strong></p>");
  assert.equal(renderChat("2**3 和 **“重点”**"), "<p>2**3 和 <strong>“重点”</strong></p>");
  assert.equal(
    renderChat("空白 ** ** 和 ** foo** 和 **foo ** 不应误伤"),
    "<p>空白 ** ** 和 ** foo** 和 **foo ** 不应误伤</p>",
  );
  assert.equal(
    renderChat("在**“第一行\n第二行”**里"),
    "<p>在**“第一行\n第二行”**里</p>",
  );
});

test("P27-A: raw HTML, scripts, images, and disallowed links are strictly stripped", () => {
  const malicious = [
    "安全正文",
    "<script>\nalert(1)\n</script>",
    '前文<script>alert(1)</script>后文',
    '<img src="x" onerror="alert(1)" />',
    "[恶意链接](javascript:alert(1))",
    '<div onclick="alert(1)">危险片段</div>',
  ].join("\n\n");

  for (const html of [renderChat(malicious), renderReading(malicious), renderReading(malicious, true)]) {
    assert.ok(!html.includes("<script"), "Must strip <script>");
    assert.ok(!html.includes("<img"), "Must strip <img>");
    assert.ok(!html.includes("<a "), "Must not allow raw <a>");
    assert.ok(!html.includes("<div"), "Must strip raw <div>");
    assert.ok(!html.includes("onerror"), "Must strip inline event handlers");
    assert.ok(!html.includes("onclick"), "Must strip onclick handlers");
    assert.ok(!html.includes("javascript:"), "Must strip javascript: links");
    assert.ok(html.includes("<p>安全正文</p>"));
    assert.ok(html.includes("恶意链接"), "unwrapDisallowed keeps plain label text without <a>");
  }
});
