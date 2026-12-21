import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { api, errorMessage } from "./api";
import type { Draft } from "./Author";
import {
  buildSplitDraft,
  MAX_CHAPTER_BYTES,
  MAX_CHAPTER_CHARS,
  MAX_CHAPTERS,
  MAX_IMPORT_FILE_BYTES,
  MAX_OBJECTIVE_CHARS,
  MAX_TITLE_CHARS,
  mergeChapterWithPrevious,
  parseMarkdownSource,
  planPreambleModeSwitch,
  removeChapterAt,
  summarizeMarkdownExcerpt,
  validateSplitDraft,
  type ParsedMarkdown,
  type PreambleMode,
  type PreambleSwitchPlan,
  type SplitDraft,
} from "./markdownSplit";
import type { components } from "./schema";

type DraftCreatePayload = components["schemas"]["DraftCreate"];

export interface MarkdownImportDialogProps {
  open: boolean;
  zoneId: string;
  zoneTitle: string;
  onClose: () => void;
  onCreated: (draft: Draft) => void;
}

const PREAMBLE_OPTIONS: ReadonlyArray<{ mode: PreambleMode; label: string; hint: string }> = [
  { mode: "merge_first", label: "并入第 1 章开头", hint: "保留完整导语，置于第 1 章正文前" },
  { mode: "as_chapter", label: "作为独立「导语」章", hint: "新增第 1 章「导语」，保留全文" },
  { mode: "as_objective", label: "填入课程目标", hint: "写入课程目标（超 500 字提示）" },
];

export function MarkdownImportDialog({
  open,
  zoneId,
  zoneTitle,
  onClose,
  onCreated,
}: MarkdownImportDialogProps) {
  const [step, setStep] = useState<"input" | "preview">("input");
  const [rawMarkdown, setRawMarkdown] = useState("");
  const [sourceFilename, setSourceFilename] = useState("");
  const [inputError, setInputError] = useState("");
  const [parsed, setParsed] = useState<ParsedMarkdown | null>(null);
  const [draft, setDraft] = useState<SplitDraft | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [pendingPreambleSwitch, setPendingPreambleSwitch] = useState<{
    mode: PreambleMode;
    plan: PreambleSwitchPlan;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const submitLockRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [step, open]);

  useEffect(() => {
    if (!open) return;
    setStep("input");
    setRawMarkdown("");
    setSourceFilename("");
    setInputError("");
    setParsed(null);
    setDraft(null);
    setExpandedKeys({});
    setPendingPreambleSwitch(null);
    setSubmitting(false);
    setSubmitError("");
    submitLockRef.current = false;
    requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, submitting, onClose]);

  const validation = useMemo(
    () => (draft ? validateSplitDraft(draft) : null),
    [draft],
  );

  if (!open) return null;

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || submitting) return;
    setInputError("");

    if (file.size === 0) {
      setInputError("所选文件为空，请选择包含正文的 .md 或 .txt 文件。");
      return;
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setInputError(
        `所选文件超过 192 KiB 上限（当前 ${(file.size / 1024).toFixed(1)} KiB），请精简或拆分为多门课程后再导入。`,
      );
      return;
    }
    try {
      const text = await file.text();
      if (text.includes("\0")) {
        setInputError("所选文件包含空字符，请选择纯文本 .md 或 .txt 文件。");
        return;
      }
      if (!text.trim()) {
        setInputError("所选文件内容为空白，请确认文件包含正文后再试。");
        return;
      }
      setRawMarkdown(text);
      setSourceFilename(file.name);
    } catch {
      setInputError("无法读取所选本地文件，请重试或直接粘贴正文。");
    }
  }

  function handlePreview() {
    setInputError("");
    setSubmitError("");
    if (!rawMarkdown.trim()) {
      setInputError("请先粘贴 Markdown 原文，或选择本地 .md / .txt 文件。");
      textareaRef.current?.focus();
      return;
    }
    if (rawMarkdown.includes("\0")) {
      setInputError("原文包含空字符，无法拆章。");
      return;
    }
    const nextParsed = parseMarkdownSource(rawMarkdown);
    const nextDraft = buildSplitDraft(nextParsed);
    setParsed(nextParsed);
    setDraft(nextDraft);
    setExpandedKeys({});
    setPendingPreambleSwitch(null);
    setStep("preview");
    requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
  }

  function applyPreambleSwitch(plan: PreambleSwitchPlan) {
    const survivingKeys = new Set(plan.nextDraft.chapters.map((chapter) => chapter.key));
    setDraft((previous) => (
      previous ? { ...plan.nextDraft, title: previous.title } : plan.nextDraft
    ));
    setExpandedKeys((previous) => {
      const next: Record<string, boolean> = {};
      for (const [key, isOpen] of Object.entries(previous)) {
        if (isOpen && survivingKeys.has(key)) next[key] = true;
      }
      return next;
    });
    setPendingPreambleSwitch(null);
  }

  function handlePreambleModeChange(nextMode: PreambleMode) {
    if (!parsed || !draft || submitting) return;
    if (draft.preambleMode === nextMode) {
      setPendingPreambleSwitch(null);
      return;
    }
    setSubmitError("");
    const plan = planPreambleModeSwitch(parsed, draft, nextMode);
    if (plan.needsConfirm) {
      setPendingPreambleSwitch({ mode: nextMode, plan });
      return;
    }
    applyPreambleSwitch(plan);
  }

  function updateCourseTitle(nextTitle: string) {
    setSubmitError("");
    setDraft((previous) => (previous ? { ...previous, title: nextTitle } : previous));
  }

  function updateCourseObjective(nextObjective: string) {
    setSubmitError("");
    setPendingPreambleSwitch(null);
    setDraft((previous) =>
      previous
        ? {
            ...previous,
            objective: nextObjective,
            preambleTruncatedChars: 0,
          }
        : previous,
    );
  }

  function updateChapterField(index: number, field: "title" | "markdown", value: string) {
    setSubmitError("");
    setPendingPreambleSwitch(null);
    setDraft((previous) => {
      if (!previous) return previous;
      const chapters = previous.chapters.map((chapter, itemIndex) =>
        itemIndex === index ? { ...chapter, [field]: value } : chapter,
      );
      return { ...previous, chapters };
    });
  }

  function handleMergeWithPrevious(index: number) {
    if (submitting) return;
    setSubmitError("");
    setPendingPreambleSwitch(null);
    setDraft((previous) =>
      previous
        ? { ...previous, chapters: mergeChapterWithPrevious(previous.chapters, index) }
        : previous,
    );
  }

  function handleRemoveChapter(index: number) {
    if (submitting) return;
    setSubmitError("");
    setPendingPreambleSwitch(null);
    setDraft((previous) =>
      previous
        ? { ...previous, chapters: removeChapterAt(previous.chapters, index) }
        : previous,
    );
  }

  function toggleChapterExpand(key: string) {
    setExpandedKeys((previous) => ({ ...previous, [key]: !previous[key] }));
  }

  async function handleCreateDraft() {
    if (submitLockRef.current || submitting || !draft || !validation?.valid) return;
    submitLockRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      const payload: DraftCreatePayload = {
        knowledgePack: zoneId,
        title: draft.title.trim(),
        objective: draft.objective.trim(),
        chapters: draft.chapters.map((chapter) => ({
          title: chapter.title.trim(),
          objective: chapter.objective.trim(),
          markdown: chapter.markdown,
        })),
      };
      const created: Draft = await api("/author/drafts", payload);
      onCreated(created);
    } catch (cause) {
      setSubmitError(errorMessage(cause, "创建草稿失败，请核对内容后重试。"));
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div
      className="app-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="app-dialog is-markdown-import"
        role="dialog"
        aria-modal="true"
        aria-label="从 Markdown 创建阅读课"
      >
        <header className="app-dialog-header md-import-header">
          <div className="md-import-title-group">
            <h2 ref={headingRef} tabIndex={-1}>
              {step === "input" ? "从 Markdown 创建阅读课" : "预览拆章结果"}
            </h2>
            <span className="md-import-zone-pill">目标专区：{zoneTitle}</span>
          </div>
          <button type="button" disabled={submitting} onClick={onClose}>
            关闭
          </button>
        </header>

        <div ref={bodyRef} className="md-import-body">
          {step === "input" ? (
            <>
              <div className="md-import-file-row">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".md,.markdown,.txt,text/markdown,text/plain"
                  className="md-import-file-input"
                  aria-label="选择本地 Markdown 文件"
                  onChange={(event) => void handleFileChange(event)}
                />
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => fileInputRef.current?.click()}
                >
                  选择本地 .md / .txt 文件
                </button>
                <span className="md-import-file-hint">
                  {sourceFilename
                    ? `已载入：${sourceFilename}`
                    : "单文件 ≤ 192 KiB · 仅在浏览器本地读取，不扫描磁盘"}
                </span>
                {sourceFilename && (
                  <button
                    type="button"
                    className="md-import-clear-file"
                    disabled={submitting}
                    onClick={() => {
                      setSourceFilename("");
                      setRawMarkdown("");
                      setInputError("");
                      textareaRef.current?.focus();
                    }}
                  >
                    清空
                  </button>
                )}
              </div>

              <label className="md-import-field">
                <span>Markdown 原文</span>
                <textarea
                  ref={textareaRef}
                  className="md-import-textarea"
                  rows={14}
                  value={rawMarkdown}
                  placeholder={"# 课程名称\n\n导语或课程简介（可选）\n\n## 第一章标题\n\n章节正文，支持代码块与 ### 小节标题…"}
                  onChange={(event) => {
                    setRawMarkdown(event.target.value);
                    if (inputError) setInputError("");
                  }}
                />
              </label>

              <p className="md-import-rule-note">
                拆章规则：首个一级标题（<code># </code>）作建议课名，每个二级标题（<code>## </code>）拆为一章，三级及更深标题与代码块内 <code>#</code> 保留在正文；无二级标题时默认作为单章草稿。
              </p>

              {inputError && (
                <p className="md-import-alert" role="alert">
                  {inputError}
                </p>
              )}
            </>
          ) : draft && validation ? (
            <>
              <div className="md-import-meta-bar">
                <label className="md-import-field md-import-title-field">
                  <span>
                    课程名称
                    <small className="md-import-field-counter">
                      {draft.title.length} / {MAX_TITLE_CHARS}
                    </small>
                  </span>
                  <input
                    type="text"
                    value={draft.title}
                    disabled={submitting}
                    placeholder="填写课程名称（可留空，发布前必填）"
                    onChange={(event) => updateCourseTitle(event.target.value)}
                  />
                </label>
                <dl className="md-import-stats">
                  <div>
                    <dt>章节数</dt>
                    <dd data-over={draft.chapters.length > MAX_CHAPTERS ? "true" : undefined}>
                      {draft.chapters.length} / {MAX_CHAPTERS} 章
                    </dd>
                  </div>
                  <div>
                    <dt>预估容量</dt>
                    <dd data-over={validation.totalBytes > 240 * 1024 ? "true" : undefined}>
                      {(validation.totalBytes / 1024).toFixed(1)} / 240 KiB
                    </dd>
                  </div>
                </dl>
              </div>

              {draft.hasPreamble && (
                <fieldset className="md-import-preamble" disabled={submitting}>
                  <legend>首个 ## 之前的导语处理方式</legend>
                  <div className="md-import-preamble-options">
                    {PREAMBLE_OPTIONS.map((option) => (
                      <label
                        key={option.mode}
                        className="md-import-preamble-option"
                        data-selected={draft.preambleMode === option.mode ? "true" : undefined}
                      >
                        <input
                          type="radio"
                          name="md-import-preamble-mode"
                          checked={draft.preambleMode === option.mode}
                          onChange={() => handlePreambleModeChange(option.mode)}
                        />
                        <span>
                          <strong>{option.label}</strong>
                          <small>{option.hint}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                  {pendingPreambleSwitch && (
                    <div className="inline-confirm md-import-preamble-confirm" role="group" aria-label="确认切换导语处理方式">
                      <p>{pendingPreambleSwitch.plan.impactMessage}</p>
                      <div className="actions">
                        <button
                          type="button"
                          className="danger"
                          disabled={submitting}
                          onClick={() => applyPreambleSwitch(pendingPreambleSwitch.plan)}
                        >
                          确认切换
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => setPendingPreambleSwitch(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </fieldset>
              )}

              {(draft.preambleMode === "as_objective" || draft.objective.length > 0) && (
                <label className="md-import-field md-import-objective-field">
                  <span>
                    课程目标
                    <small className="md-import-field-counter">
                      {draft.objective.length} / {MAX_OBJECTIVE_CHARS}
                    </small>
                  </span>
                  <textarea
                    rows={3}
                    value={draft.objective}
                    disabled={submitting}
                    onChange={(event) => updateCourseObjective(event.target.value)}
                  />
                </label>
              )}

              {validation.errors.length > 0 && (
                <div className="md-import-issues is-error" role="alert">
                  <strong>请先修正以下 {validation.errors.length} 项问题后再创建草稿：</strong>
                  <ul>
                    {validation.errors.map((issue, idx) => (
                      <li key={`${issue.code}-${issue.chapterIndex ?? "doc"}-${idx}`}>
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {validation.warnings.length > 0 && (
                <div className="md-import-issues is-warning" role="status">
                  <ul>
                    {validation.warnings.map((issue, idx) => (
                      <li key={`${issue.code}-${issue.chapterIndex ?? "doc"}-${idx}`}>
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {draft.chapters.length === 0 ? (
                <div className="md-import-empty-chapters">
                  <p>当前没有保留的章节，请返回修改原文重新拆章。</p>
                </div>
              ) : (
                <ol className="md-import-chapters" aria-label="拆章预览列表">
                  {draft.chapters.map((chapter, index) => {
                    const expanded = Boolean(expandedKeys[chapter.key]);
                    const chapterErrors = validation.errors.filter((item) => item.chapterIndex === index);
                    const chapterWarnings = validation.warnings.filter((item) => item.chapterIndex === index);
                    const chapterByteCount = validation.chapterBytes[index] ?? 0;
                    const isOverSize =
                      chapter.markdown.length > MAX_CHAPTER_CHARS || chapterByteCount > MAX_CHAPTER_BYTES;
                    const excerpt = summarizeMarkdownExcerpt(chapter.markdown, 180);

                    return (
                      <li
                        key={chapter.key}
                        className="md-import-chapter"
                        data-invalid={chapterErrors.length > 0 ? "true" : undefined}
                      >
                        <div className="md-import-chapter-head">
                          <span className="md-import-chapter-num" aria-hidden="true">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <input
                            type="text"
                            className="md-import-chapter-title"
                            aria-label={`第 ${index + 1} 章标题`}
                            placeholder="填写章节名称"
                            value={chapter.title}
                            disabled={submitting}
                            onChange={(event) => updateChapterField(index, "title", event.target.value)}
                          />
                          <span
                            className="md-import-chapter-count"
                            data-over={isOverSize ? "true" : undefined}
                          >
                            {chapter.markdown.length.toLocaleString("en-US")} 字
                          </span>
                          <div className="md-import-chapter-actions">
                            {index > 0 && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleMergeWithPrevious(index)}
                              >
                                合并到上一章
                              </button>
                            )}
                            <button
                              type="button"
                              aria-expanded={expanded}
                              disabled={submitting}
                              onClick={() => toggleChapterExpand(chapter.key)}
                            >
                              {expanded ? "收起正文" : "展开编辑"}
                            </button>
                            <button
                              type="button"
                              className="danger-ghost"
                              aria-label={`删除第 ${index + 1} 章`}
                              disabled={submitting}
                              onClick={() => handleRemoveChapter(index)}
                            >
                              删除
                            </button>
                          </div>
                        </div>

                        {chapterErrors.length > 0 && (
                          <ul className="md-import-chapter-notes is-error">
                            {chapterErrors.map((item, errIdx) => (
                              <li key={`${item.code}-${errIdx}`}>{item.message}</li>
                            ))}
                          </ul>
                        )}

                        {chapterWarnings.length > 0 && (
                          <ul className="md-import-chapter-notes is-warning">
                            {chapterWarnings.map((item, warnIdx) => (
                              <li key={`${item.code}-${warnIdx}`}>{item.message}</li>
                            ))}
                          </ul>
                        )}

                        {expanded ? (
                          <textarea
                            className="md-import-chapter-editor"
                            aria-label={`第 ${index + 1} 章正文`}
                            rows={8}
                            value={chapter.markdown}
                            disabled={submitting}
                            onChange={(event) => updateChapterField(index, "markdown", event.target.value)}
                          />
                        ) : (
                          <p className="md-import-chapter-excerpt">
                            {excerpt || <span className="md-import-empty-text">（本章正文为空）</span>}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}

              {submitError && (
                <p className="md-import-alert" role="alert">
                  {submitError}
                </p>
              )}
            </>
          ) : null}
        </div>

        <footer className="md-import-footer">
          {step === "input" ? (
            <>
              <span className="md-import-footer-note">纯本地解析，预览阶段不写入学习库</span>
              <div className="md-import-footer-actions">
                <button type="button" disabled={submitting} onClick={onClose}>
                  取消
                </button>
                <button type="button" className="primary" onClick={handlePreview}>
                  预览拆章
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setSubmitError("");
                  setPendingPreambleSwitch(null);
                  setStep("input");
                  requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
                }}
              >
                返回修改原文
              </button>
              <div className="md-import-footer-actions">
                <button type="button" disabled={submitting} onClick={onClose}>
                  取消
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={submitting || !validation?.valid}
                  onClick={() => void handleCreateDraft()}
                >
                  {submitting
                    ? "正在创建草稿…"
                    : `创建草稿${draft ? `（${draft.chapters.length} 章）` : ""}`}
                </button>
              </div>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
