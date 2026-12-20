import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "./api";
import type { components } from "./schema";

type TutorSettings = components["schemas"]["TutorSettings"];
type Preferences = components["schemas"]["Preferences"];
type ProviderId = Preferences["provider"];
type ExpressionStyle = NonNullable<Preferences["expressionStyle"]>;
type ConnectionTestResult = components["schemas"]["TutorConnectionTestResult"];

const EXPRESSION_STYLE_OPTIONS: readonly {
  value: ExpressionStyle;
  label: string;
  description: string;
}[] = [
  {
    value: "plain",
    label: "通俗易懂（默认）",
    description: "先用大白话和当前教材里的具体例子建立直觉，再引出术语。",
  },
  {
    value: "concise",
    label: "只看重点",
    description: "先给结论再用 2–3 条短要点列出关键事实或检查项，省去铺垫与类比。",
  },
  {
    value: "deep",
    label: "深入原理",
    description: "在清晰分段的前提下补充底层机理与边界条件（练习与自检仍严格防泄题）。",
  },
];

export interface TutorSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (settings: TutorSettings) => void;
  onSessionsCleared?: () => void;
}

function credentialBadgeText(settings: TutorSettings): { text: string; tone: "ok" | "local" | "warn"; title?: string } {
  const mask = settings.credentialMask ? `（${settings.credentialMask}）` : "";
  switch (settings.credentialSource) {
    case "temporary":
      return { text: `本次服务密钥${mask}`, tone: "ok" };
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
  const [rememberKey, setRememberKey] = useState(false);
  const [addresses, setAddresses] = useState<Record<string,string>>({});
  const [clearLegacy, setClearLegacy] = useState(false);
  function resetKey() {
    setApiKeyInput("");
    setRememberKey(false);
    setTestResult(null);
  }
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
      resetKey();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleLegacy(clearAll: boolean) {
    setBusy(true);
    setError("");
    try {
      const current: TutorSettings = await api("/settings/tutor/legacy", { clearAll, endpoints: addresses });
      setSettings(current);
      setClearLegacy(false);
      setAddresses({});
      setNotice(clearAll ? "已清除全部旧密钥。" : "旧密钥已加密保存。");
      onSaved?.(current);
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
            ? { apiKey: trimmedKey, rememberKey }
            : {}),
      };
      const current: TutorSettings = await api("/settings/tutor", payload);
      setSettings(current);
      setDraft(current.preferences);
      resetKey();
      setNotice(options?.clearApiKey ? "已清除此地址的临时和已保存密钥。" : "导师设置已保存。");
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
    resetKey();
    setError("");
    setNotice("");
  }

  useEffect(() => {
    if (!open) {
      setConfirmingClear(false);
      setClearLegacy(false);
      setAddresses({});
      setTestResult(null);
      resetKey();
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
  const activeExpression =
    EXPRESSION_STYLE_OPTIONS.find((item) => item.value === (draft?.expressionStyle ?? "plain"))
    ?? EXPRESSION_STYLE_OPTIONS[0];
  const sameProviderAsSaved = Boolean(settings && draft && settings.preferences.provider === draft.provider && settings.preferences.baseUrl === draft.baseUrl);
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
                    {(settings.credentialSource === "saved" || settings.credentialSource === "temporary") && (
                      <button
                        type="button"
                        className="settings-clear-key-btn"
                        disabled={locked}
                        onClick={() => void saveSettings({ clearApiKey: true })}
                      >
                        清除此地址密钥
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
                onChange={(event) => { resetKey(); setNotice(""); setDraft({ ...draft, baseUrl: event.target.value }); }}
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
            {apiKeyInput && <label>
              新密钥保存方式
              <select disabled={locked} value={rememberKey ? "saved" : "temporary"}
                onChange={event => setRememberKey(event.target.value === "saved")}>
                <option value="temporary">仅本次服务运行</option>
                <option value="saved">在此 Windows 账户保存</option>
              </select>
            </label>}
            <small className="settings-key-hint">
              密钥只用于上方服务商和完整地址。临时密钥随服务退出失效，原有保存项仍保留。长期保存由 Windows 加密，同账户运行的程序仍需信任。
            </small>
            {settings.credentialWarning && <p role="alert">{settings.credentialWarning}</p>}
            {Boolean(settings.legacyProviders?.length) && <fieldset>
              <legend>旧文件仍为明文，尚未启用</legend>
              <p>请为每项填写并核对原服务的完整地址。若不确定，可清除后重新输入。</p>
              {settings.legacyProviders.map(id => <label key={id}>{id} 的原地址
                <input value={addresses[id] ?? ""} disabled={locked} maxLength={512}
                  onChange={event => setAddresses({...addresses, [id]:event.target.value})} />
              </label>)}
              <div className="actions">
                <button type="button" disabled={locked} onClick={() => void handleLegacy(false)}>确认地址并加密迁移</button>
                <button type="button" disabled={locked} onClick={() => clearLegacy ? void handleLegacy(true) : setClearLegacy(true)}>
                  {clearLegacy ? "确认删除全部旧密钥" : "清除全部旧密钥"}
                </button>
                {clearLegacy && <button type="button" onClick={() => setClearLegacy(false)}>取消删除</button>}
              </div>
            </fieldset>}

            <div className="settings-expression-section">
              <label>
                表达偏好
                <select
                  value={draft.expressionStyle ?? "plain"}
                  disabled={locked}
                  onChange={(event) =>
                    setDraft({ ...draft, expressionStyle: event.target.value as ExpressionStyle })
                  }
                >
                  {EXPRESSION_STYLE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <small className="settings-skill-meta">
                {activeExpression.description} 与「分级引导 / 直接讲解」互不影响，保存后下轮生效，不清空当前对话。
              </small>
            </div>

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

