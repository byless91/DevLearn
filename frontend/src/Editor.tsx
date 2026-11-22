import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
export const ORIGINAL =
  "async def execute_tool(tool, args):\n    return await tool(**args)\n";
interface BufferState {
  text: string;
  version: number;
}
interface Props {
  workspace: string;
  diff: boolean;
  buffers: Map<string, BufferState>;
  onSelection: (text: string, version: number) => void;
}
export function Editor({ workspace, diff, buffers, onSelection }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const notify = useRef(onSelection);
  notify.current = onSelection;
  useEffect(() => {
    if (!host.current) return;
    const buffer = buffers.get(workspace) ?? { text: ORIGINAL, version: 1 };
    buffers.set(workspace, buffer);
    const uri = monaco.Uri.parse("inmemory://" + workspace + "/loop.py");
    const model = monaco.editor.createModel(buffer.text, "python", uri);
    const options: monaco.editor.IStandaloneEditorConstructionOptions = {
      automaticLayout: true,
      theme: "vs-dark",
      occurrencesHighlight: "off",
      minimap: { enabled: false },
      fontSize: 14,
      scrollBeyondLastLine: false,
    };
    const original = diff
      ? monaco.editor.createModel(ORIGINAL, "python")
      : null;
    const compare = diff
      ? monaco.editor.createDiffEditor(host.current, {
          ...options,
          renderSideBySide: false,
        })
      : null;
    if (compare && original) compare.setModel({ original, modified: model });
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
  }, [workspace, diff, buffers]);
  return (
    <div
      className="editor"
      aria-label={diff ? "代码差异" : "Python 代码编辑器"}
      ref={host}
    />
  );
}
