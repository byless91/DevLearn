import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "./api";
import type { components } from "./schema";

type TutorSettings = components["schemas"]["TutorSettings"];
type Preferences = components["schemas"]["Preferences"];
type ProviderId = Preferences["provider"];
type ConnectionTestResult = components["schemas"]["TutorConnectionTestResult"];

export interface TutorSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (settings: TutorSettings) => void;
  onSessionsCleared?: () => void;
}

function credentialBadgeText(settings: TutorSettings): { text: string; tone: "ok" | "local" | "warn"; title?: string } {
  const mask = settings.credentialMask ? `（${settings.credentialMask}）` : "";
  switch (settings.credentialSource) {
    case "saved":
      return { text: `已保存密钥${mask}`, tone: "ok" };
    case "env":
      return {
        text: "已从环境变量读取密钥",
        tone: "ok",
        title: settings.credentialMask ? `环境变量密钥 ${settings.credentialMask}` : undefined,
      };
    case "pi_config":
      return { text: `兼容配置已加载${mask}`, tone: "ok" };
    case "optional_local":
      return { text: "本机服务无需密钥", tone: "local" };
    default:
      return { text: "尚未配置 API Key", tone: "warn" };
  }
}

export function TutorSettingsDialog({ open, onClose, onSaved, onSessionsCleared }: TutorSettingsDialogProps) {
  const [settings, setSettings] = useState<TutorSettings>();
  const [draft, setDraft] = useState<Preferences>();
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  async function loadSettings() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const current: TutorSettings = await api("/settings/tutor");
      setSettings(current);
      setDraft(current.preferences);
      setApiKeyInput("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings(options?: { clearApiKey?: boolean }) {
    if (!draft || busy || clearing || testing) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const trimmedKey = apiKeyInput.trim();
      const payload = {
        ...draft,
        ...(options?.clearApiKey
          ? { clearApiKey: true }
          : trimmedKey
            ? { apiKey: trimmedKey }
            : {}),
      };
      const current: TutorSettings = await api("/settings/tutor", payload);
      setSettings(current);
      setDraft(current.preferences);
      setApiKeyInput("");
      setNotice(options?.clearApiKey ? "已清除该服务商已保存的 API Key。" : "导师设置已保存。");
      onSaved?.(current);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runConnectionTest() {
    if (!draft || busy || clearing || testing) return;
    setTesting(true);
    setError("");
    setNotice("");
    setTestResult(null);
    try {
      const trimmedKey = apiKeyInput.trim();
      const result: ConnectionTestResult = await api(
        "/settings/tutor/test",
        {
          provider: draft.provider,
          baseUrl: draft.baseUrl,
          modelId: draft.modelId,
          ...(trimmedKey ? { apiKey: trimmedKey } : {}),
        },
        "POST",
        { timeoutMs: 35_000 },
      );
      setTestResult(result);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setTesting(false);
    }
  }

  async function clearAllSessions() {
    if (clearing || busy || testing) return;
    setClearing(true);
    setError("");
    setNotice("");
    try {
      await api("/sessions/clear", {});
      setConfirmingClear(false);
      setNotice("已清空全部导师对话缓存（进度、代码与笔记均已保留）。");
      onSessionsCleared?.();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setClearing(false);
    }
  }

  function handleProviderChange(nextProvider: ProviderId) {
    if (!settings || !draft) return;
    const preset = settings.presets.find((item) => item.id === nextProvider);
    const sameAsSaved = settings.preferences.provider === nextProvider;
    setDraft({
      ...draft,
      provider: nextProvider,
      baseUrl: sameAsSaved ? settings.preferences.baseUrl : (preset?.baseUrl ?? ""),
      modelId: sameAsSaved ? settings.preferences.modelId : (preset?.defaultModel ?? ""),
      contextWindow: sameAsSaved
        ? settings.preferences.contextWindow
        : (preset?.defaultContextWindow ?? 32768),
    });
    setApiKeyInput("");
    setTestResult(null);
    setError("");
    setNotice("");
  }

  useEffect(() => {
    if (!open) {
      setConfirmingClear(false);
      setTestResult(null);
      setApiKeyInput("");
      return;
    }
    headingRef.current?.focus({ preventScroll: true });
    void loadSettings();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy && !clearing && !testing) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, clearing, testing, onClose]);

  if (!open) return null;

  const activePreset = settings?.presets.find((item) => item.id === draft?.provider);
  const sameProviderAsSaved = Boolean(settings && draft && settings.preferences.provider === draft.provider);
  const badge = settings ? credentialBadgeText(settings) : null;
  const locked = busy || clearing || testing;

  return (
    <div
      className="app-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !locked) onClose();
      }}
    >
      <div className="app-dialog is-settings" role="dialog" aria-modal="true" aria-label="导师设置">
        <header className="app-dialog-header">
          <h2 ref={headingRef} tabIndex={-1}>导师设置</h2>
          <button type="button" disabled={locked} onClick={onClose}>关闭设置</button>
        </header>

        {settings && draft ? (
          <form
            className="settings-dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              void saveSettings();
            }}
          >
            <div className="settings-provider-row">
              <label>
                模型服务商
                <select
                  value={draft.provider}
                  disabled={locked}
                  onChange={(event) => handleProviderChange(event.target.value as ProviderId)}
                >
                  {settings.presets.map((preset) => (
                    <option key={preset.id} value={preset.id}>{preset.label}</option>
                  ))}
                </select>
              </label>
              <div className="settings-credential-bar">
                {sameProviderAsSaved && badge ? (
                  <>
                    <span className={`settings-credential-pill is-${badge.tone}`} title={badge.title}>{badge.text}</span>
                    {settings.credentialSource === "saved" && (
                      <button
                        type="button"
                        className="settings-clear-key-btn"
                        disabled={locked}
                        onClick={() => void saveSettings({ clearApiKey: true })}
                      >
                        清除已保存密钥
                      </button>
                    )}
                  </>
                ) : (
                  <span className="settings-credential-pill is-local">
                    {activePreset?.id === "ollama"
                      ? "本机 Ollama 默认无需 API Key"
                      : activePreset?.requiresApiKey
                        ? `保存后将切换至 ${activePreset.label}`
                        : "远端 HTTPS 需密钥，本机回环可留空"}
                  </span>
                )}
              </div>
            </div>

            <label>
              Base URL
              <input
                type="text"
                className="settings-mono-input"
                value={draft.baseUrl}
                disabled={locked}
                spellCheck={false}
                placeholder="https://api.openai.com/v1 或 http://127.0.0.1:11434/v1"
                onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
              />
            </label>

            <div className="settings-model-field">
              <label>
                模型名称
                <input
                  type="text"
                  className="settings-mono-input"
                  value={draft.modelId}
                  disabled={locked}
                  maxLength={120}
                  spellCheck={false}
                  placeholder={activePreset?.defaultModel || "输入模型名称，如 gpt-4.1-mini"}
                  onChange={(event) => setDraft({ ...draft, modelId: event.target.value })}
                />
              </label>
              {activePreset && activePreset.suggestedModels.length > 0 && (
                <div className="settings-model-chips" role="group" aria-label="推荐模型快捷选择">
                  {activePreset.suggestedModels.map((modelName) => (
                    <button
                      key={modelName}
                      type="button"
                      className="settings-model-chip"
                      aria-pressed={draft.modelId === modelName}
                      disabled={locked}
                      onClick={() => setDraft({ ...draft, modelId: modelName })}
                    >
                      {modelName}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="settings-two-col">
              <label>
                API Key
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKeyInput}
                  disabled={locked}
                  maxLength={512}
                  placeholder={
                    sameProviderAsSaved && settings.credentialMask
                      ? `已配置 ${settings.credentialMask}（留空保持不变）`
                      : draft.provider === "ollama"
                        ? "本机 Ollama 可留空"
                        : "输入新的 API Key（仅存本机服务端）"
                  }
                  onChange={(event) => setApiKeyInput(event.target.value)}
                />
              </label>
              <label>
                上下文窗口
                <input
                  type="number"
                  min={4096}
                  max={2000000}
                  step={1024}
                  value={draft.contextWindow}
                  disabled={locked}
                  onChange={(event) => {
                    const parsed = Number(event.target.value);
                    if (Number.isFinite(parsed)) {
                      setDraft({ ...draft, contextWindow: Math.round(parsed) });
                    }
                  }}
                />
              </label>
            </div>
            <small className="settings-key-hint">
              密钥独立保存于本机应用目录 <code>provider-credentials.json</code>，不写入学习数据库，也不向浏览器回传明文。
            </small>

            <div className="actions settings-primary-actions">
              <button type="submit" className="primary" disabled={locked}>
                {busy ? "正在保存…" : "保存导师设置"}
              </button>
              <button type="button" disabled={locked} onClick={() => void runConnectionTest()}>
                {testing ? "测试连接中…" : "测试连接"}
              </button>
              <button type="button" className="btn-ghost" disabled={locked} onClick={() => void loadSettings()}>
                重新检测配置
              </button>
            </div>

            {testResult && (
              <div
                className={`settings-test-result ${testResult.ok ? "is-ok" : "is-fail"}`}
                role={testResult.ok ? "status" : "alert"}
              >
                <p>{testResult.message}</p>
                {(testResult.sampleModels ?? []).length > 0 && (
                  <div className="settings-model-chips" role="group" aria-label="接口返回的可用模型">
                    {(testResult.sampleModels ?? []).map((modelName) => (
                      <button
                        key={modelName}
                        type="button"
                        className="settings-model-chip"
                        aria-pressed={draft.modelId === modelName}
                        disabled={locked}
                        onClick={() => setDraft({ ...draft, modelId: modelName })}
                      >
                        {modelName}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="settings-skill-section">
              <label className="skill-toggle">
                <input
                  type="checkbox"
                  checked={draft.skillEnabled}
                  disabled={locked}
                  onChange={(event) => setDraft({ ...draft, skillEnabled: event.target.checked })}
                />
                启用{settings.skill.name} Skill
              </label>
              <small className="settings-skill-meta">
                版本 {settings.skill.version} · {settings.skill.purpose}
              </small>
            </div>
          </form>
        ) : (
          <div className="actions">
            <button type="button" disabled={locked} onClick={() => void loadSettings()}>重新检测配置</button>
          </div>
        )}
        <div className="settings-cache-section">
          {!confirmingClear ? (
            <button
              type="button"
              className="danger-ghost settings-cache-btn"
              disabled={locked}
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
        {notice && <p className="settings-feedback" role="status">{notice}</p>}
        {error && <p className="settings-feedback" role="alert">{error}</p>}
      </div>
    </div>
  );
}

