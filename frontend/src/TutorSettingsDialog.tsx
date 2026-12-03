import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { components } from "./schema";

type TutorSettings = components["schemas"]["TutorSettings"];
type Preferences = components["schemas"]["Preferences"];

export interface TutorSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (settings: TutorSettings) => void;
  onSessionsCleared?: () => void;
}

export function TutorSettingsDialog({ open, onClose, onSaved, onSessionsCleared }: TutorSettingsDialogProps) {
  const [settings, setSettings] = useState<TutorSettings>();
  const [draft, setDraft] = useState<Preferences>();
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  async function loadOrSave(save = false) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const current: TutorSettings = await api("/settings/tutor", save ? draft : undefined);
      setSettings(current);
      setDraft(current.preferences);
      if (save) {
        setNotice("导师设置已保存。");
        onSaved?.(current);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function clearAllSessions() {
    if (clearing || busy) return;
    setClearing(true);
    setError("");
    setNotice("");
    try {
      await api("/sessions/clear", {});
      setConfirmingClear(false);
      setNotice("已清空全部导师对话缓存（进度、代码与笔记均已保留）。");
      onSessionsCleared?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setClearing(false);
    }
  }

  useEffect(() => {
    if (!open) {
      setConfirmingClear(false);
      return;
    }
    headingRef.current?.focus({ preventScroll: true });
    void loadOrSave(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy && !clearing) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, clearing, onClose]);

  if (!open) return null;

  return (
    <div
      className="app-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy && !clearing) onClose();
      }}
    >
      <div className="app-dialog" role="dialog" aria-modal="true" aria-label="导师设置">
        <header className="app-dialog-header">
          <h2 ref={headingRef} tabIndex={-1}>导师设置</h2>
          <button type="button" disabled={busy || clearing} onClick={onClose}>关闭设置</button>
        </header>

        {settings && draft ? (
          <form
            className="settings-dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              void loadOrSave(true);
            }}
          >
            <label>
              DoCode 模型
              <select
                value={draft.modelId}
                disabled={busy || clearing}
                onChange={(event) =>
                  setDraft({ ...draft, modelId: event.target.value as Preferences["modelId"] })
                }
              >
                {settings.models.map((item) => (
                  <option key={item.id} value={item.id}>{item.id}</option>
                ))}
              </select>
            </label>
            <p className="settings-credential-note">
              {settings.credentialConfigured ? "服务端凭据已配置" : "服务端凭据未配置"}
            </p>
            <ul className="settings-model-list">
              {settings.models.map((item) => (
                <li key={item.id}>{item.id} · 网关未实测</li>
              ))}
            </ul>
            <label className="skill-toggle">
              <input
                type="checkbox"
                checked={draft.skillEnabled}
                disabled={busy || clearing}
                onChange={(event) => setDraft({ ...draft, skillEnabled: event.target.checked })}
              />
              启用{settings.skill.name} Skill
            </label>
            <small className="settings-skill-meta">
              版本 {settings.skill.version} · {settings.skill.purpose}
            </small>
            <div className="actions">
              <button className="primary" disabled={busy || clearing}>保存导师设置</button>
              <button type="button" disabled={busy || clearing} onClick={() => void loadOrSave(false)}>检查本地配置</button>
            </div>
          </form>
        ) : (
          <div className="actions">
            <button type="button" disabled={busy || clearing} onClick={() => void loadOrSave(false)}>检查本地配置</button>
          </div>
        )}
        <div className="settings-cache-section">
          {!confirmingClear ? (
            <button
              type="button"
              className="danger-ghost settings-cache-btn"
              disabled={busy || clearing}
              onClick={() => {
                setError("");
                setNotice("");
                setConfirmingClear(true);
              }}
            >
              清空全部导师对话缓存
            </button>
          ) : (
            <div className="inline-confirm settings-cache-confirm" role="group" aria-label="确认清空导师对话缓存">
              <div className="actions">
                <button
                  type="button"
                  className="danger"
                  disabled={clearing}
                  onClick={() => void clearAllSessions()}
                >
                  {clearing ? "正在清空…" : "确认清空（不影响进度、代码与笔记）"}
                </button>
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => setConfirmingClear(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </div>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  );
}
