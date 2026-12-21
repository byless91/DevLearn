export const MAX_CHAPTERS = 12;
export const MAX_TITLE_CHARS = 80;
export const MAX_OBJECTIVE_CHARS = 500;
export const MAX_CHAPTER_OBJECTIVE_CHARS = 200;
export const MAX_CHAPTER_CHARS = 16_000;
export const MAX_CHAPTER_BYTES = 65_536;
export const MAX_TOTAL_BYTES = 240 * 1024;
export const MAX_IMPORT_FILE_BYTES = 192 * 1024;
const SHORT_PREAMBLE_THRESHOLD = 800;

export type PreambleMode = "merge_first" | "as_chapter" | "as_objective";

export interface SplitChapter {
  key: string;
  title: string;
  objective: string;
  markdown: string;
}

export interface ParsedSection {
  title: string;
  markdown: string;
}

export interface ParsedMarkdown {
  suggestedTitle: string;
  preamble: string;
  hasH2: boolean;
  sections: ParsedSection[];
  defaultPreambleMode: PreambleMode;
}

export interface SplitDraft {
  title: string;
  objective: string;
  chapters: SplitChapter[];
  hasPreamble: boolean;
  preambleMode: PreambleMode;
  preambleTruncatedChars: number;
  preambleHostKey?: string;
}

export type SplitIssueCode =
  | "empty_input"
  | "too_many_chapters"
  | "title_too_long"
  | "objective_too_long"
  | "empty_chapter_title"
  | "chapter_title_too_long"
  | "chapter_objective_too_long"
  | "empty_chapter_markdown"
  | "chapter_markdown_too_long"
  | "chapter_bytes_too_large"
  | "total_bytes_too_large"
  | "null_byte"
  | "duplicate_chapter_title"
  | "preamble_truncated";

export interface SplitIssue {
  severity: "error" | "warning";
  scope: "document" | "title" | "objective" | "chapter";
  chapterIndex?: number;
  field?: "title" | "objective" | "markdown";
  code: SplitIssueCode;
  message: string;
}

export interface SplitValidation {
  valid: boolean;
  errors: SplitIssue[];
  warnings: SplitIssue[];
  totalBytes: number;
  chapterBytes: number[];
}

const textEncoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

export function normalizeMarkdownLineEndings(raw: string): string {
  const withoutBom = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  return withoutBom.replace(/\r\n?/g, "\n");
}

function cleanHeadingText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /^#+$/.test(trimmed)) return "";
  return trimmed.replace(/[ \t]+#+[ \t]*$/, "").trim();
}

function trimBlankEdgeLines(lines: string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end).join("\n");
}

function matchOpeningFence(line: string): { char: "`" | "~"; len: number } | null {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if (!match) return null;
  const marker = match[1];
  const info = match[2];
  const char = marker[0] as "`" | "~";
  if (char === "`" && info.includes("`")) {
    return null;
  }
  return { char, len: marker.length };
}

function isClosingFence(line: string, fence: { char: "`" | "~"; len: number }): boolean {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!match) return false;
  const marker = match[1];
  return marker[0] === fence.char && marker.length >= fence.len;
}

export function parseMarkdownSource(raw: string): ParsedMarkdown {
  const normalized = normalizeMarkdownLineEndings(raw);
  const lines = normalized.split("\n");

  let fence: { char: "`" | "~"; len: number } | null = null;
  let suggestedTitle = "";
  let capturedH1 = false;
  const preambleLines: string[] = [];
  const rawSections: Array<{ title: string; lines: string[] }> = [];

  for (const line of lines) {
    if (fence) {
      if (isClosingFence(line, fence)) {
        fence = null;
      }
      if (rawSections.length > 0) {
        rawSections[rawSections.length - 1].lines.push(line);
      } else {
        preambleLines.push(line);
      }
      continue;
    }

    const opened = matchOpeningFence(line);
    if (opened) {
      fence = opened;
      if (rawSections.length > 0) {
        rawSections[rawSections.length - 1].lines.push(line);
      } else {
        preambleLines.push(line);
      }
      continue;
    }

    if (rawSections.length === 0 && !capturedH1) {
      const h1Match = line.match(/^ {0,3}#(?!#)[ \t]+(.+?)[ \t]*$/);
      if (h1Match) {
        const heading = cleanHeadingText(h1Match[1]);
        if (heading) {
          suggestedTitle = heading;
          capturedH1 = true;
          continue;
        }
      }
    }

    const h2Match = line.match(/^ {0,3}##(?!#)(?:[ \t]+(.*))?$/);
    if (h2Match) {
      const heading = cleanHeadingText(h2Match[1] ?? "");
      rawSections.push({ title: heading, lines: [] });
      continue;
    }

    if (rawSections.length > 0) {
      rawSections[rawSections.length - 1].lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }

  const preamble = trimBlankEdgeLines(preambleLines);
  const sections: ParsedSection[] = rawSections.map((section) => ({
    title: section.title,
    markdown: trimBlankEdgeLines(section.lines),
  }));
  const hasH2 = sections.length > 0;
  const defaultPreambleMode: PreambleMode =
    hasH2 && preamble.length > SHORT_PREAMBLE_THRESHOLD ? "as_chapter" : "merge_first";

  return {
    suggestedTitle,
    preamble,
    hasH2,
    sections,
    defaultPreambleMode,
  };
}

export function buildSplitDraft(
  parsed: ParsedMarkdown,
  preambleMode?: PreambleMode,
  titleOverride?: string,
): SplitDraft {
  const title = titleOverride !== undefined ? titleOverride : parsed.suggestedTitle;

  if (!parsed.hasH2) {
    if (!parsed.preamble && !parsed.suggestedTitle) {
      return {
        title: titleOverride ?? "",
        objective: "",
        chapters: [],
        hasPreamble: false,
        preambleMode: "merge_first",
        preambleTruncatedChars: 0,
      };
    }
    return {
      title,
      objective: "",
      chapters: [
        {
          key: "ch-1",
          title: parsed.suggestedTitle,
          objective: "",
          markdown: parsed.preamble,
        },
      ],
      hasPreamble: false,
      preambleMode: "merge_first",
      preambleTruncatedChars: 0,
    };
  }

  const hasPreamble = parsed.preamble.length > 0;
  const effectiveMode: PreambleMode = hasPreamble
    ? (preambleMode ?? parsed.defaultPreambleMode)
    : "merge_first";

  const chapters: SplitChapter[] = parsed.sections.map((section, index) => ({
    key: `ch-${index + 1}`,
    title: section.title,
    objective: "",
    markdown: section.markdown,
  }));

  if (!hasPreamble) {
    return {
      title,
      objective: "",
      chapters,
      hasPreamble: false,
      preambleMode: "merge_first",
      preambleTruncatedChars: 0,
    };
  }

  if (effectiveMode === "as_chapter") {
    return {
      title,
      objective: "",
      chapters: [
        {
          key: "ch-preamble",
          title: "导语",
          objective: "",
          markdown: parsed.preamble,
        },
        ...chapters,
      ],
      hasPreamble: true,
      preambleMode: "as_chapter",
      preambleTruncatedChars: 0,
    };
  }

  if (effectiveMode === "as_objective") {
    const truncatedChars = Math.max(0, parsed.preamble.length - MAX_OBJECTIVE_CHARS);
    const objective = truncatedChars > 0
      ? parsed.preamble.slice(0, MAX_OBJECTIVE_CHARS)
      : parsed.preamble;
    return {
      title,
      objective,
      chapters,
      hasPreamble: true,
      preambleMode: "as_objective",
      preambleTruncatedChars: truncatedChars,
    };
  }

  const first = chapters[0];
  chapters[0] = {
    ...first,
    markdown: first.markdown ? `${parsed.preamble}\n\n${first.markdown}` : parsed.preamble,
  };
  return {
    title,
    objective: "",
    chapters,
    hasPreamble: true,
    preambleMode: "merge_first",
    preambleTruncatedChars: 0,
    preambleHostKey: chapters[0]?.key,
  };
}

export interface PreambleSwitchPlan {
  nextDraft: SplitDraft;
  needsConfirm: boolean;
  impactMessage: string;
}

function stripUnmodifiedPreamblePrefix(
  markdown: string,
  preamble: string,
  originalFirstBody: string,
): { matched: boolean; stripped: string } {
  if (!preamble) return { matched: true, stripped: markdown };
  if (markdown.startsWith(`${preamble}\n\n`)) {
    return { matched: true, stripped: markdown.slice(preamble.length + 2) };
  }
  if (markdown === preamble && originalFirstBody === "") {
    return { matched: true, stripped: "" };
  }
  return { matched: false, stripped: markdown };
}

export function planPreambleModeSwitch(
  parsed: ParsedMarkdown,
  current: SplitDraft,
  nextMode: PreambleMode,
): PreambleSwitchPlan {
  if (!current.hasPreamble || !parsed.preamble || current.preambleMode === nextMode) {
    return { nextDraft: current, needsConfirm: false, impactMessage: "" };
  }

  let chapters = current.chapters.map((chapter) => ({ ...chapter }));
  let objective = current.objective;
  let preambleTruncatedChars = 0;
  let needsConfirm = false;
  let impactMessage = "";

  if (current.preambleMode === "as_chapter") {
    const idx = chapters.findIndex((chapter) => chapter.key === "ch-preamble");
    if (idx !== -1) {
      const preambleChapter = chapters[idx];
      const untouched =
        preambleChapter.title === "导语"
        && preambleChapter.markdown === parsed.preamble
        && preambleChapter.objective === "";
      if (!untouched) {
        needsConfirm = true;
        impactMessage = "「导语」章已被编辑或合并，切换后该章改动将被移除（其余章节的编辑、合并与删除会保留）。确定切换吗？";
      }
      chapters = [...chapters.slice(0, idx), ...chapters.slice(idx + 1)];
    }
  } else if (current.preambleMode === "merge_first") {
    const hostKey = current.preambleHostKey ?? "ch-1";
    const idx = chapters.findIndex((chapter) => chapter.key === hostKey);
    if (idx !== -1) {
      const host = chapters[idx];
      const sectionMatch = /^ch-(\d+)$/.exec(host.key);
      const originalHostBody = sectionMatch
        ? (parsed.sections[Number(sectionMatch[1]) - 1]?.markdown ?? "")
        : "";
      const stripped = stripUnmodifiedPreamblePrefix(host.markdown, parsed.preamble, originalHostBody);
      if (stripped.matched) {
        chapters[idx] = { ...host, markdown: stripped.stripped };
      } else {
        needsConfirm = true;
        impactMessage = `第 ${idx + 1} 章开头的导语内容已被修改，切换后将重置该章正文以拆分导语（该章标题及其他章节的编辑、合并与删除会保留）。确定切换吗？`;
        chapters[idx] = { ...host, markdown: originalHostBody };
      }
    }
  } else if (current.preambleMode === "as_objective") {
    const expectedObjective = parsed.preamble.length > MAX_OBJECTIVE_CHARS
      ? parsed.preamble.slice(0, MAX_OBJECTIVE_CHARS)
      : parsed.preamble;
    if (current.objective && current.objective !== expectedObjective) {
      needsConfirm = true;
      impactMessage = "课程目标已被手工修改，切换后将清空当前课程目标（各章节的编辑、合并与删除会保留）。确定切换吗？";
    }
    objective = "";
  }

  let nextPreambleHostKey: string | undefined;
  if (nextMode === "as_chapter") {
    chapters = [
      {
        key: "ch-preamble",
        title: "导语",
        objective: "",
        markdown: parsed.preamble,
      },
      ...chapters,
    ];
  } else if (nextMode === "merge_first") {
    if (chapters.length > 0) {
      const first = chapters[0];
      nextPreambleHostKey = first.key;
      chapters[0] = {
        ...first,
        markdown: first.markdown ? `${parsed.preamble}\n\n${first.markdown}` : parsed.preamble,
      };
    } else {
      nextPreambleHostKey = "ch-1";
      chapters = [
        {
          key: "ch-1",
          title: parsed.sections[0]?.title || "导语",
          objective: "",
          markdown: parsed.preamble,
        },
      ];
    }
  } else if (nextMode === "as_objective") {
    preambleTruncatedChars = Math.max(0, parsed.preamble.length - MAX_OBJECTIVE_CHARS);
    objective = preambleTruncatedChars > 0
      ? parsed.preamble.slice(0, MAX_OBJECTIVE_CHARS)
      : parsed.preamble;
  }

  return {
    nextDraft: {
      ...current,
      objective,
      chapters,
      preambleMode: nextMode,
      preambleTruncatedChars,
      preambleHostKey: nextPreambleHostKey,
    },
    needsConfirm,
    impactMessage,
  };
}

export function splitMarkdownToDraft(raw: string, preambleMode?: PreambleMode): SplitDraft {
  return buildSplitDraft(parseMarkdownSource(raw), preambleMode);
}

export function mergeChapterWithPrevious(chapters: SplitChapter[], index: number): SplitChapter[] {
  if (index <= 0 || index >= chapters.length) return chapters;
  const previous = chapters[index - 1];
  const current = chapters[index];
  const currentHeading = current.title.trim() ? `### ${current.title.trim()}` : "";
  const currentBody = current.markdown.trim();
  const currentBlock = [currentHeading, currentBody].filter(Boolean).join("\n\n");
  const mergedMarkdown = [previous.markdown.trim(), currentBlock].filter(Boolean).join("\n\n");
  const mergedObjective = previous.objective.trim()
    ? previous.objective
    : current.objective.slice(0, MAX_CHAPTER_OBJECTIVE_CHARS);

  return [
    ...chapters.slice(0, index - 1),
    {
      ...previous,
      objective: mergedObjective,
      markdown: mergedMarkdown,
    },
    ...chapters.slice(index + 1),
  ];
}

export function removeChapterAt(chapters: SplitChapter[], index: number): SplitChapter[] {
  if (index < 0 || index >= chapters.length) return chapters;
  return [...chapters.slice(0, index), ...chapters.slice(index + 1)];
}

export function summarizeMarkdownExcerpt(markdown: string, maxChars = 140): string {
  const compact = markdown
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  if (compact.length <= maxChars) return compact;
  return compact.slice(0, maxChars).trimEnd() + "…";
}

export function validateSplitDraft(
  draft: Pick<SplitDraft, "title" | "objective" | "chapters"> & {
    preambleTruncatedChars?: number;
  },
): SplitValidation {
  const errors: SplitIssue[] = [];
  const warnings: SplitIssue[] = [];

  if (draft.title.includes("\0")) {
    errors.push({
      severity: "error",
      scope: "title",
      field: "title",
      code: "null_byte",
      message: "课程名称不能包含空字符。",
    });
  }
  if (draft.objective.includes("\0")) {
    errors.push({
      severity: "error",
      scope: "objective",
      field: "objective",
      code: "null_byte",
      message: "课程目标不能包含空字符。",
    });
  }

  if (draft.title.length > MAX_TITLE_CHARS) {
    errors.push({
      severity: "error",
      scope: "title",
      field: "title",
      code: "title_too_long",
      message: `课程名称超过 ${MAX_TITLE_CHARS} 字符上限（当前 ${draft.title.length} 字符）。`,
    });
  }

  if (draft.objective.length > MAX_OBJECTIVE_CHARS) {
    errors.push({
      severity: "error",
      scope: "objective",
      field: "objective",
      code: "objective_too_long",
      message: `课程目标超过 ${MAX_OBJECTIVE_CHARS} 字符上限（当前 ${draft.objective.length} 字符）。`,
    });
  }

  if (draft.chapters.length === 0) {
    errors.push({
      severity: "error",
      scope: "document",
      code: "empty_input",
      message: "未识别到可创建的章节，请先粘贴或选择包含正文的 Markdown 内容。",
    });
  } else if (draft.chapters.length > MAX_CHAPTERS) {
    errors.push({
      severity: "error",
      scope: "document",
      code: "too_many_chapters",
      message: `当前拆出 ${draft.chapters.length} 章，超过最多 ${MAX_CHAPTERS} 章的上限；请合并相邻章节或删除多余章节后再创建。`,
    });
  }

  const chapterBytes: number[] = [];
  let totalBytes = utf8ByteLength(draft.title) + utf8ByteLength(draft.objective);
  const seenTitles = new Map<string, number>();

  draft.chapters.forEach((chapter, index) => {
    const label = `第 ${index + 1} 章`;
    const bodyBytes = utf8ByteLength(chapter.markdown);
    chapterBytes.push(bodyBytes);
    totalBytes += utf8ByteLength(chapter.title) + utf8ByteLength(chapter.objective) + bodyBytes;

    if (chapter.title.includes("\0") || chapter.objective.includes("\0") || chapter.markdown.includes("\0")) {
      errors.push({
        severity: "error",
        scope: "chapter",
        chapterIndex: index,
        field: "markdown",
        code: "null_byte",
        message: `${label}包含空字符，无法创建草稿。`,
      });
    }

    const trimmedTitle = chapter.title.trim();
    if (!trimmedTitle) {
      errors.push({
        severity: "error",
        scope: "chapter",
        chapterIndex: index,
        field: "title",
        code: "empty_chapter_title",
        message: `${label}缺少章节名称，请补充标题或合并/删除该章。`,
      });
    } else if (chapter.title.length > MAX_TITLE_CHARS) {
      errors.push({
        severity: "error",
        scope: "chapter",
        chapterIndex: index,
        field: "title",
        code: "chapter_title_too_long",
        message: `${label}名称超过 ${MAX_TITLE_CHARS} 字符上限（当前 ${chapter.title.length} 字符）。`,
      });
    } else {
      const existingIndex = seenTitles.get(trimmedTitle);
      if (existingIndex !== undefined) {
        warnings.push({
          severity: "warning",
          scope: "chapter",
          chapterIndex: index,
          field: "title",
          code: "duplicate_chapter_title",
          message: `${label}与第 ${existingIndex + 1} 章重名（「${trimmedTitle}」），建议修改以便学习者区分。`,
        });
      } else {
        seenTitles.set(trimmedTitle, index);
      }
    }

    if (chapter.objective.length > MAX_CHAPTER_OBJECTIVE_CHARS) {
      errors.push({
        severity: "error",
        scope: "chapter",
        chapterIndex: index,
        field: "objective",
        code: "chapter_objective_too_long",
        message: `${label}目标超过 ${MAX_CHAPTER_OBJECTIVE_CHARS} 字符上限（当前 ${chapter.objective.length} 字符）。`,
      });
    }

    if (!chapter.markdown.trim()) {
      errors.push({
        severity: "error",
        scope: "chapter",
        chapterIndex: index,
        field: "markdown",
        code: "empty_chapter_markdown",
        message: `${label}正文为空，请补充正文、与上一章合并或删除空章。`,
      });
    } else {
      if (chapter.markdown.length > MAX_CHAPTER_CHARS) {
        errors.push({
          severity: "error",
          scope: "chapter",
          chapterIndex: index,
          field: "markdown",
          code: "chapter_markdown_too_long",
          message: `${label}正文超过 ${MAX_CHAPTER_CHARS.toLocaleString("en-US")} 字符上限（当前 ${chapter.markdown.length.toLocaleString("en-US")} 字符），请精简或拆分。`,
        });
      }
      if (bodyBytes > MAX_CHAPTER_BYTES) {
        errors.push({
          severity: "error",
          scope: "chapter",
          chapterIndex: index,
          field: "markdown",
          code: "chapter_bytes_too_large",
          message: `${label}正文超过 64 KiB 容量上限（当前 ${(bodyBytes / 1024).toFixed(1)} KiB），请精简正文。`,
        });
      }
    }
  });

  if (totalBytes > MAX_TOTAL_BYTES) {
    errors.push({
      severity: "error",
      scope: "document",
      code: "total_bytes_too_large",
      message: `全部章节总容量超过 240 KiB 上限（当前 ${(totalBytes / 1024).toFixed(1)} KiB），请精简正文或拆分为多门课程。`,
    });
  }

  if ((draft.preambleTruncatedChars ?? 0) > 0) {
    warnings.push({
      severity: "warning",
      scope: "objective",
      field: "objective",
      code: "preamble_truncated",
      message: `导语超出课程目标 ${MAX_OBJECTIVE_CHARS} 字符限制，已截取前 ${MAX_OBJECTIVE_CHARS} 字符（另有 ${draft.preambleTruncatedChars} 字符未包含）；如需保留全文，请改选「并入第 1 章开头」或「作为独立导语章」。`,
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    totalBytes,
    chapterBytes,
  };
}
