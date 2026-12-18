import { useEffect, useRef } from "react";
import type { Binding } from "./LessonPane";
import type { components } from "./schema";

type Preview = components["schemas"]["Preview"];

export interface BindingDialogProps {
  open: boolean;
  binding?: Binding;
  root: string;
  action: string;
  preview?: Preview;
  error: string;
  busy: boolean;
  pickingFolder: boolean;
  onRootChange: (value: string) => void;
  onActionChange: (value: string) => void;
  onChooseFolder: () => void;
  onPreview: () => void;
  onConfirm: () => void;
  onUnbind: () => void;
  onClose: () => void;
}

export function BindingDialog({
  open,
  binding,
  root,
  action,
  preview,
  error,
  busy,
  pickingFolder,
  onRootChange,
  onActionChange,
  onChooseFolder,
  onPreview,
  onConfirm,
  onUnbind,
  onClose,
}: BindingDialogProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (open) headingRef.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div
      className="app-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="app-dialog" role="dialog" aria-modal="true" aria-labelledby="binding-dialog-title">
        <header className="app-dialog-header">
          <h2 id="binding-dialog-title" ref={headingRef} tabIndex={-1}>进阶：本机目录练习</h2>
          <button type="button" disabled={busy} onClick={onClose}>关闭</button>
        </header>
        <p>默认使用页面内练习即可。需要操作本机文件时再绑定练习目录。</p>

        {binding && (
          <div className="binding-current-card">
            <div className="binding-current-info">
              <strong title={binding.root}>{binding.file} · {binding.writable ? "已初始化" : "只读"}</strong>
              <small className="binding-root-path">{binding.root}</small>
            </div>
            <button type="button" className="danger-ghost" disabled={busy} onClick={onUnbind}>
              解除绑定
            </button>
          </div>
        )}

        <form
          className="binding-form"
          onSubmit={(event) => {
            event.preventDefault();
            onPreview();
          }}
        >
          <label>
            本机绝对路径
            <div className="binding-path-row">
              <input
                required
                disabled={pickingFolder}
                value={root}
                placeholder="例如 D:\work\mini-agent-practice"
                onChange={(event) => onRootChange(event.target.value)}
              />
              <button type="button" disabled={busy} onClick={onChooseFolder}>选择文件夹</button>
            </div>
          </label>
          {pickingFolder && (
            <small role="status">请在 Windows 窗口选择文件夹，或取消后手动输入。</small>
          )}
          <label>
            绑定方式
            <select
              value={action}
              onChange={(event) => onActionChange(event.target.value)}
            >
              <option value="read">只读接入已有练习</option>
              <option value="initialize">在空目录初始化练习</option>
            </select>
          </label>
          <div className="actions">
            <button className="primary" disabled={busy}>预览绑定</button>
          </div>
          {preview && (
            <div className="binding-info binding-preview-card">
              <p>{preview.root}</p>
              <p>{preview.file} · {preview.writable ? "初始化可写副本" : "只读接入"}</p>
              <div className="actions">
                <button type="button" className="primary" disabled={busy} onClick={onConfirm}>确认绑定</button>
              </div>
            </div>
          )}
        </form>

        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  );
}
