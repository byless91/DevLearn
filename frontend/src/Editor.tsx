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
  buffers: Map<string, BufferState>;
  onSelection: (text: string, version: number) => void;
}
export function Editor({ scope, file, starter, compareTo, fileRevision, diff, revealChanges, readOnly = false, buffers, onSelection }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const notify = useRef(onSelection);
  notify.current = onSelection;
  const reading = readOnly && !file.endsWith(".py") && !diff;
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
      minimap: { enabled: false },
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
    function selection() {
      const range = editor.getSelection();
      notify.current(range ? model.getValueInRange(range) : "", buffer.version);
    }
    const changed = model.onDidChangeContent(() => {
      buffer.text = model.getValue();
      buffer.version++;
      selection();
    });
    const selected = editor.onDidChangeCursorSelection(selection);
    selection();
    return () => {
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
  return (
    <div
      className="editor code-editor"
      data-editor-surface={reading ? "reading" : "code"}
      aria-label={diff ? "代码差异" : file.endsWith(".py") ? "Python 代码编辑器" : "课程原稿"}
      ref={host}
    />
  );
}
