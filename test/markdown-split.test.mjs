import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSplitDraft,
  MAX_CHAPTER_CHARS,
  MAX_CHAPTERS,
  MAX_OBJECTIVE_CHARS,
  MAX_TITLE_CHARS,
  mergeChapterWithPrevious,
  parseMarkdownSource,
  planPreambleModeSwitch,
  removeChapterAt,
  splitMarkdownToDraft,
  summarizeMarkdownExcerpt,
  utf8ByteLength,
  validateSplitDraft,
} from "../frontend/src/markdownSplit.ts";

const HTTP_SAMPLE_MARKDOWN = `# 如何读懂一次 HTTP 请求

受众是第一次看到浏览器网络记录的学习者。

## 先找方法和目标

\`\`\`http
GET /guide?lang=zh HTTP/1.1
# 这是代码围栏内的注释，绝不能被识别为一级标题
## 这也不是新章节
Host: learning.example
Accept: text/html
\`\`\`

### 三级标题应留在正文内

先圈出第一行开头的 \`GET\`。中间的 \`/guide?lang=zh\` 是请求目标，问号前为路径。

## 用状态码决定下一步

~~~markdown
# 嵌套波浪线围栏里的标题
## 同样绝不能拆章
HTTP/1.1 404 Not Found
~~~

状态行 \`HTTP/1.1 404 Not Found\` 中的 \`404\` 表示服务端未找到目标资源的当前表示。
`;

test("splits HTTP sample markdown into 2 chapters while keeping backtick and tilde fences intact", () => {
  const parsed = parseMarkdownSource(HTTP_SAMPLE_MARKDOWN);
  assert.equal(parsed.suggestedTitle, "如何读懂一次 HTTP 请求");
  assert.equal(parsed.hasH2, true);
  assert.equal(parsed.preamble, "受众是第一次看到浏览器网络记录的学习者。");
  assert.equal(parsed.defaultPreambleMode, "merge_first");
  assert.equal(parsed.sections.length, 2);
  assert.equal(parsed.sections[0].title, "先找方法和目标");
  assert.match(parsed.sections[0].markdown, /## 这也不是新章节/);
  assert.match(parsed.sections[0].markdown, /### 三级标题应留在正文内/);
  assert.equal(parsed.sections[1].title, "用状态码决定下一步");
  assert.match(parsed.sections[1].markdown, /## 同样绝不能拆章/);

  const draft = buildSplitDraft(parsed);
  assert.equal(draft.title, "如何读懂一次 HTTP 请求");
  assert.equal(draft.hasPreamble, true);
  assert.equal(draft.preambleMode, "merge_first");
  assert.equal(draft.chapters.length, 2);
  assert.ok(draft.chapters[0].markdown.startsWith("受众是第一次看到浏览器网络记录的学习者。\n\n"));
  const validation = validateSplitDraft(draft);
  assert.equal(validation.valid, true);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.warnings, []);
});

test("handles CRLF, BOM, indented fences, longer fences, and inline backtick code", () => {
  const source = [
    "\uFEFF# CRLF 课程 #",
    "",
    "   ~~~~markdown",
    "```http",
    "## 四波浪围栏里的反引号与二级标题都不应拆章",
    "~~~",
    "## 三波浪不能关闭四波浪围栏",
    "   ~~~~",
    "",
    "行内代码 ```not a fence``` 不应开启围栏。",
    "",
    "## 第一章 ##",
    "正文包含 C# 语言说明。",
    "",
    "## 第二章",
    "第二章正文。",
  ].join("\r\n");

  const draft = splitMarkdownToDraft(source);
  assert.equal(draft.title, "CRLF 课程");
  assert.equal(draft.chapters.length, 2);
  assert.equal(draft.chapters[0].title, "第一章");
  assert.match(draft.chapters[0].markdown, /## 三波浪不能关闭四波浪围栏/);
  assert.match(draft.chapters[0].markdown, /行内代码 ```not a fence```/);
  assert.equal(draft.chapters[1].title, "第二章");
  assert.equal(draft.chapters[1].markdown, "第二章正文。");
  assert.equal(validateSplitDraft(draft).valid, true);
});

test("supports all three preamble modes without silently losing preamble text", () => {
  const longPreamble = "导语段落。".repeat(120); // 600 chars > 500 MAX_OBJECTIVE_CHARS
  const markdown = `# 导语测试\n\n${longPreamble}\n\n## 第一章\n\n正文一。\n\n## 第二章\n\n正文二。`;
  const parsed = parseMarkdownSource(markdown);
  assert.equal(parsed.preamble, longPreamble);

  const merged = buildSplitDraft(parsed, "merge_first");
  assert.equal(merged.chapters.length, 2);
  assert.ok(merged.chapters[0].markdown.startsWith(longPreamble));
  assert.equal(merged.objective, "");
  assert.equal(merged.preambleTruncatedChars, 0);

  const asChapter = buildSplitDraft(parsed, "as_chapter");
  assert.equal(asChapter.chapters.length, 3);
  assert.equal(asChapter.chapters[0].title, "导语");
  assert.equal(asChapter.chapters[0].markdown, longPreamble);
  assert.equal(asChapter.chapters[1].title, "第一章");
  assert.equal(asChapter.preambleTruncatedChars, 0);

  const asObjective = buildSplitDraft(parsed, "as_objective");
  assert.equal(asObjective.chapters.length, 2);
  assert.equal(asObjective.objective.length, MAX_OBJECTIVE_CHARS);
  assert.equal(asObjective.preambleTruncatedChars, longPreamble.length - MAX_OBJECTIVE_CHARS);
  const objectiveValidation = validateSplitDraft(asObjective);
  assert.equal(objectiveValidation.valid, true);
  assert.ok(
    objectiveValidation.warnings.some((issue) => issue.code === "preamble_truncated"),
    "Truncated preamble must emit explicit non-silent warning",
  );

  // Very long preamble (> 800 chars) defaults to standalone chapter.
  const veryLong = "长导语内容。".repeat(160);
  const parsedLong = parseMarkdownSource(`# 课程\n\n${veryLong}\n\n## 章节一\n\n正文。`);
  assert.equal(parsedLong.defaultPreambleMode, "as_chapter");
});

test("handles markdown without any H2 headings as a single editable chapter", () => {
  const plain = "这是一段没有二级标题的纯文本笔记。\n第二行内容。";
  const plainDraft = splitMarkdownToDraft(plain);
  assert.equal(plainDraft.title, "");
  assert.equal(plainDraft.hasPreamble, false);
  assert.equal(plainDraft.chapters.length, 1);
  assert.equal(plainDraft.chapters[0].title, "");
  assert.equal(plainDraft.chapters[0].markdown, plain);
  const plainValidation = validateSplitDraft(plainDraft);
  assert.equal(plainValidation.valid, false);
  assert.ok(plainValidation.errors.some((e) => e.code === "empty_chapter_title" && e.chapterIndex === 0));

  // Filling chapter title makes it valid immediately.
  plainDraft.chapters[0].title = "手动补填章名";
  assert.equal(validateSplitDraft(plainDraft).valid, true);

  const h1Only = "# 单章课程\n\n仅有正文没有二级标题。";
  const h1Draft = splitMarkdownToDraft(h1Only);
  assert.equal(h1Draft.title, "单章课程");
  assert.equal(h1Draft.chapters.length, 1);
  assert.equal(h1Draft.chapters[0].title, "单章课程");
  assert.equal(h1Draft.chapters[0].markdown, "仅有正文没有二级标题。");
  assert.equal(validateSplitDraft(h1Draft).valid, true);
});

test("detects empty input, empty chapters, duplicate titles, >12 chapters, oversize fields, and fixes via merge/remove", () => {
  // Empty input
  const emptyValidation = validateSplitDraft(splitMarkdownToDraft("   \n\n  "));
  assert.equal(emptyValidation.valid, false);
  assert.ok(emptyValidation.errors.some((e) => e.code === "empty_input"));

  // Empty chapter + duplicate title + long title + long markdown
  const messy = [
    "# " + "课".repeat(MAX_TITLE_CHARS + 5),
    "## 重名章",
    "正文一。",
    "## 空章",
    "",
    "## 重名章",
    "正".repeat(MAX_CHAPTER_CHARS + 10),
  ].join("\n\n");
  const messyDraft = splitMarkdownToDraft(messy);
  const messyCheck = validateSplitDraft(messyDraft);
  assert.equal(messyCheck.valid, false);
  assert.ok(messyCheck.errors.some((e) => e.code === "title_too_long"));
  assert.ok(messyCheck.errors.some((e) => e.code === "empty_chapter_markdown" && e.chapterIndex === 1));
  assert.ok(messyCheck.errors.some((e) => e.code === "chapter_markdown_too_long" && e.chapterIndex === 2));
  assert.ok(messyCheck.warnings.some((w) => w.code === "duplicate_chapter_title" && w.chapterIndex === 2));

  // 13 chapters blocked -> merge fixes down to 12 chapters
  const thirteen = Array.from({ length: MAX_CHAPTERS + 1 }, (_, i) => `## 第 ${i + 1} 章\n\n内容 ${i + 1}`).join("\n\n");
  const overDraft = splitMarkdownToDraft(thirteen);
  assert.equal(overDraft.chapters.length, 13);
  assert.ok(validateSplitDraft(overDraft).errors.some((e) => e.code === "too_many_chapters"));

  const mergedChapters = mergeChapterWithPrevious(overDraft.chapters, 12);
  assert.equal(mergedChapters.length, 12);
  assert.match(mergedChapters[11].markdown, /### 第 13 章/);
  assert.match(mergedChapters[11].markdown, /内容 13/);
  assert.equal(validateSplitDraft({ ...overDraft, chapters: mergedChapters }).valid, true);

  const removedChapters = removeChapterAt(overDraft.chapters, 12);
  assert.equal(removedChapters.length, 12);
  assert.equal(validateSplitDraft({ ...overDraft, chapters: removedChapters }).valid, true);
});

test("detects total UTF-8 byte overflow and null bytes", () => {
  // 10 chapters * 10,000 Chinese chars = 100,000 chars * 3 bytes = 300,000 bytes > 240 KiB
  const chapters = Array.from({ length: 10 }, (_, i) => ({
    key: `ch-${i + 1}`,
    title: `章节 ${i + 1}`,
    objective: "",
    markdown: "中".repeat(10_000),
  }));
  const check = validateSplitDraft({ title: "大容量课", objective: "", chapters });
  assert.equal(check.valid, false);
  assert.ok(check.totalBytes > 240 * 1024);
  assert.ok(check.errors.some((e) => e.code === "total_bytes_too_large"));
  assert.equal(utf8ByteLength("中"), 3);

  const nullCheck = validateSplitDraft({
    title: "含空字符",
    objective: "",
    chapters: [{ key: "ch-1", title: "一", objective: "", markdown: "abc\0def" }],
  });
  assert.equal(nullCheck.valid, false);
  assert.ok(nullCheck.errors.some((e) => e.code === "null_byte"));

  assert.equal(summarizeMarkdownExcerpt("第一行\n\n第二行", 10), "第一行 第二行");
  assert.equal(summarizeMarkdownExcerpt("a".repeat(20), 10), "aaaaaaaaaa…");
});

test("planPreambleModeSwitch preserves unrelated chapter edits, merges, and deletions and warns only when affected preamble content was modified", () => {
  const md = [
    "# HTTP 排错课",
    "",
    "这是原始导语段落。",
    "",
    "## 第一章",
    "",
    "第一章原始正文。",
    "",
    "## 第二章",
    "",
    "第二章原始正文。",
    "",
    "## 第三章",
    "",
    "第三章原始正文。",
  ].join("\n");
  const parsed = parseMarkdownSource(md);
  const initial = buildSplitDraft(parsed, "merge_first");
  assert.equal(initial.chapters.length, 3);

  // 1. Edit Ch2 title & body, delete Ch3, then switch merge_first -> as_chapter -> zero confirmation needed, Ch2 edits & Ch3 deletion preserved!
  const edited = {
    ...initial,
    title: "手改课名",
    chapters: removeChapterAt(initial.chapters, 2).map((ch, idx) =>
      idx === 1 ? { ...ch, title: "手改的新章名", markdown: "这是作者改过的第二章。" } : ch,
    ),
  };
  const plan1 = planPreambleModeSwitch(parsed, edited, "as_chapter");
  assert.equal(plan1.needsConfirm, false);
  assert.equal(plan1.nextDraft.title, "手改课名");
  assert.equal(plan1.nextDraft.chapters.length, 3);
  assert.equal(plan1.nextDraft.chapters[0].title, "导语");
  assert.equal(plan1.nextDraft.chapters[0].markdown, "这是原始导语段落。");
  assert.equal(plan1.nextDraft.chapters[1].title, "第一章");
  assert.equal(plan1.nextDraft.chapters[1].markdown, "第一章原始正文。");
  assert.equal(plan1.nextDraft.chapters[2].title, "手改的新章名");
  assert.equal(plan1.nextDraft.chapters[2].markdown, "这是作者改过的第二章。");

  // 2. Merge Ch2 into Ch1 in merge_first, then switch to as_chapter -> preamble stripped cleanly, merged content preserved!
  const mergedCh1 = {
    ...initial,
    chapters: mergeChapterWithPrevious(initial.chapters, 1),
  };
  const planMerge = planPreambleModeSwitch(parsed, mergedCh1, "as_chapter");
  assert.equal(planMerge.needsConfirm, false);
  assert.equal(planMerge.nextDraft.chapters.length, 3);
  assert.equal(planMerge.nextDraft.chapters[0].title, "导语");
  assert.match(planMerge.nextDraft.chapters[1].markdown, /第一章原始正文。/);
  assert.match(planMerge.nextDraft.chapters[1].markdown, /### 第二章/);
  assert.equal(planMerge.nextDraft.chapters[2].title, "第三章");

  // 3. Edit inside preamble of Ch1 in merge_first -> needsConfirm = true, unrelated Ch2 edit STILL preserved!
  const editedPreambleInCh1 = {
    ...edited,
    chapters: edited.chapters.map((ch, idx) =>
      idx === 0 ? { ...ch, title: "手改第一章名", markdown: "我改坏了开头导语\n\n第一章原始正文。" } : ch,
    ),
  };
  const planDirtyCh1 = planPreambleModeSwitch(parsed, editedPreambleInCh1, "as_chapter");
  assert.equal(planDirtyCh1.needsConfirm, true);
  assert.match(planDirtyCh1.impactMessage, /第 1 章/);
  assert.equal(planDirtyCh1.nextDraft.chapters[1].title, "手改第一章名");
  assert.equal(planDirtyCh1.nextDraft.chapters[2].title, "手改的新章名");
  assert.equal(planDirtyCh1.nextDraft.chapters[2].markdown, "这是作者改过的第二章。");

  // 4. Merge Ch1 into ch-preamble while in as_chapter -> switching away sets needsConfirm = true & preserves Ch2 edit!
  const mergedIntoPreamble = {
    ...plan1.nextDraft,
    chapters: mergeChapterWithPrevious(plan1.nextDraft.chapters, 1),
  };
  const planDirtyPreamble = planPreambleModeSwitch(parsed, mergedIntoPreamble, "as_objective");
  assert.equal(planDirtyPreamble.needsConfirm, true);
  assert.match(planDirtyPreamble.impactMessage, /导语/);
  assert.equal(planDirtyPreamble.nextDraft.chapters.length, 1);
  assert.equal(planDirtyPreamble.nextDraft.chapters[0].title, "手改的新章名");
  assert.equal(planDirtyPreamble.nextDraft.chapters[0].markdown, "这是作者改过的第二章。");

  // 5. Manually edit objective in as_objective -> switching away sets needsConfirm = true & preserves chapters!
  const asObj = planPreambleModeSwitch(parsed, plan1.nextDraft, "as_objective").nextDraft;
  const editedObj = { ...asObj, objective: "作者自己重写过的课程目标" };
  const planDirtyObj = planPreambleModeSwitch(parsed, editedObj, "merge_first");
  assert.equal(planDirtyObj.needsConfirm, true);
  assert.match(planDirtyObj.impactMessage, /课程目标/);
  assert.equal(planDirtyObj.nextDraft.chapters[1].title, "手改的新章名");
  assert.equal(planDirtyObj.nextDraft.chapters[1].markdown, "这是作者改过的第二章。");

  // 6. Round-trip after deleting original ch-1: preambleHostKey tracks current host chapter so preamble NEVER duplicates!
  let rt = buildSplitDraft(parsed, "as_chapter");
  // Delete original ch-1 (index 1), edit ch-2 (now index 1)
  rt = {
    ...rt,
    chapters: removeChapterAt(rt.chapters, 1).map((ch, idx) =>
      idx === 1 ? { ...ch, title: "手改剩余章", markdown: "剩余章自定义正文。" } : ch,
    ),
  };
  for (let round = 0; round < 2; round += 1) {
    const toMerge = planPreambleModeSwitch(parsed, rt, "merge_first");
    assert.equal(toMerge.needsConfirm, false);
    assert.equal(toMerge.nextDraft.preambleHostKey, "ch-2");
    assert.equal(toMerge.nextDraft.chapters[0].markdown, "这是原始导语段落。\n\n剩余章自定义正文。");
    const backToChapter = planPreambleModeSwitch(parsed, toMerge.nextDraft, "as_chapter");
    assert.equal(backToChapter.needsConfirm, false);
    assert.equal(backToChapter.nextDraft.chapters.length, 3);
    assert.equal(backToChapter.nextDraft.chapters[0].title, "导语");
    assert.equal(backToChapter.nextDraft.chapters[0].markdown, "这是原始导语段落。");
    assert.equal(backToChapter.nextDraft.chapters[1].title, "手改剩余章");
    assert.equal(backToChapter.nextDraft.chapters[1].markdown, "剩余章自定义正文。");
    rt = backToChapter.nextDraft;
  }
});
