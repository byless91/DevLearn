import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
monaco.editor.defineTheme("devlearn", {
  base: "vs-dark", inherit: true, rules: [],
  colors: {
    "editor.background": "#141923",
    "editorLineNumber.foreground": "#94A3B8",
    "diffEditor.insertedLineBackground": "#0f766e26",
    "diffEditor.insertedTextBackground": "#14b8a638",
    "diffEditor.removedLineBackground": "#be123c24",
    "diffEditor.removedTextBackground": "#f43f5e36",
    "diffEditorGutter.insertedLineBackground": "#0f766e40",
    "diffEditorGutter.removedLineBackground": "#be123c40",
  },
});
monaco.editor.defineTheme("devlearn-reading", {
  base: "vs", inherit: true, rules: [],
  colors: { "editor.background": "#FFFFFF", "editor.foreground": "#18181B", "editorLineNumber.foreground": "#6B7280" },
});
interface BufferState {
  text: string;
  version: number;
}
interface Props {
  scope: string;
  file: string;
  starter: string;
  compareTo?: string;
  fileRevision?: string;
  diff: boolean;
  revealChanges?: boolean;
  readOnly?: boolean;
  focusPattern?: string;
  focusRef?: React.RefObject<(() => void) | null>;
  buffers: Map<string, BufferState>;
  onTextChange?: (text: string) => void;
  onRunShortcut?: () => void;
  onSelection: (text: string, version: number) => void;
}
export function Editor({
  scope,
  file,
  starter,
  compareTo,
  fileRevision,
  diff,
  revealChanges,
  readOnly = false,
  focusPattern,
  focusRef,
  buffers,
  onTextChange,
  onRunShortcut,
  onSelection,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const notify = useRef(onSelection);
  notify.current = onSelection;
  const textChangeRef = useRef(onTextChange);
  textChangeRef.current = onTextChange;
  const runShortcutRef = useRef(onRunShortcut);
  runShortcutRef.current = onRunShortcut;
  const focusPatternRef = useRef(focusPattern);
  focusPatternRef.current = focusPattern;
  const instanceRef = useRef<{
    editor: monaco.editor.IStandaloneCodeEditor;
    model: monaco.editor.ITextModel;
    decorations: monaco.editor.IEditorDecorationsCollection;
    timer?: number;
    raf?: number;
  } | null>(null);
  const reading = readOnly && !file.endsWith(".py") && !diff;

  function applyFocusPattern(pattern: string | undefined) {
    const active = instanceRef.current;
    if (!active) return;
    if (active.timer !== undefined) {
      window.clearTimeout(active.timer);
      active.timer = undefined;
    }
    if (active.raf !== undefined) {
      window.cancelAnimationFrame(active.raf);
      active.raf = undefined;
    }
    if (!pattern) {
      active.decorations.clear();
      return;
    }
    const matches = active.model.findMatches(pattern, true, false, false, null, false, 1);
    if (matches.length === 0) {
      active.decorations.clear();
      return;
    }
    const lineNumber = matches[0].range.startLineNumber;
    active.raf = window.requestAnimationFrame(() => {
      active.raf = undefined;
      if (instanceRef.current !== active) return;
      active.editor.layout();
      active.editor.revealLineInCenter(lineNumber, monaco.editor.ScrollType.Immediate);
    });
    active.decorations.set([
      {
        range: new monaco.Range(lineNumber, 1, lineNumber, 1),
        options: {
          isWholeLine: true,
          className: "code-editor-focus-line",
        },
      },
    ]);
    active.timer = window.setTimeout(() => {
      active.decorations.clear();
      active.timer = undefined;
    }, 2200);
  }

  useEffect(() => {
    if (!host.current) return;
    const buffer = buffers.get(scope) ?? { text: starter, version: 1 };
    buffers.set(scope, buffer);
    const uri = monaco.Uri.parse("inmemory://devlearn/" + scope + "/" + file);
    const language = file.endsWith(".py") ? "python" : "plaintext";
    const model = monaco.editor.createModel(buffer.text, language, uri);
    const options: monaco.editor.IStandaloneEditorConstructionOptions = {
      automaticLayout: true,
      theme: reading ? "devlearn-reading" : "devlearn",
      occurrencesHighlight: "off",
      unicodeHighlight: { ambiguousCharacters: false },
      minimap: { enabled: false },
      stickyScroll: { enabled: false },
      fontSize: 14,
      fontFamily: '"JetBrains Mono", Consolas, monospace',
      scrollBeyondLastLine: false,
      readOnly,
    };
    const original = diff
      ? monaco.editor.createModel(compareTo ?? starter, language)
      : null;
    const compare = diff
      ? monaco.editor.createDiffEditor(host.current, {
          ...options,
          renderSideBySide: false,
        })
      : null;
    if (compare && original) {
      compare.setModel({ original, modified: model });
      if (revealChanges) void compare.revealFirstDiff();
    }
    const editor = compare
      ? compare.getModifiedEditor()
      : monaco.editor.create(host.current, { ...options, model });
    if (!compare) {
      if (focusRef) focusRef.current = () => {
        host.current?.scrollIntoView({ block: "nearest" });
        editor.focus();
      };
      const standalone = editor as monaco.editor.IStandaloneCodeEditor;
      standalone.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
        runShortcutRef.current?.();
      });
      instanceRef.current = {
        editor: standalone,
        model,
        decorations: standalone.createDecorationsCollection(),
      };
      if (focusPatternRef.current) {
        applyFocusPattern(focusPatternRef.current);
      }
    }
    function selection() {
      const range = editor.getSelection();
      notify.current(range ? model.getValueInRange(range) : "", buffer.version);
    }
    const changed = model.onDidChangeContent(() => {
      buffer.text = model.getValue();
      buffer.version++;
      textChangeRef.current?.(buffer.text);
      selection();
    });
    const selected = editor.onDidChangeCursorSelection(selection);
    selection();
    return () => {
      if (instanceRef.current) {
        if (instanceRef.current.timer !== undefined) {
          window.clearTimeout(instanceRef.current.timer);
        }
        if (instanceRef.current.raf !== undefined) {
          window.cancelAnimationFrame(instanceRef.current.raf);
        }
        instanceRef.current.decorations.clear();
        instanceRef.current = null;
      }
      if (focusRef) focusRef.current = null;
      changed.dispose();
      selected.dispose();
      if (compare) {
        compare.setModel(null);
        compare.dispose();
      } else {
        editor.setModel(null);
        editor.dispose();
      }
      model.dispose();
      original?.dispose();
    };
  }, [scope, file, starter, compareTo, fileRevision, diff, revealChanges, readOnly, reading, buffers]);

  useEffect(() => {
    if (!diff) applyFocusPattern(focusPattern);
  }, [focusPattern, diff]);

  return (
    <div
      className="editor code-editor"
      data-editor-surface={reading ? "reading" : "code"}
      aria-label={diff ? "代码差异" : file.endsWith(".py") ? "Python 代码编辑器" : "课程原稿"}
      ref={host}
    />
  );
}
