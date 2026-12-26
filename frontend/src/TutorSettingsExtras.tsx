import { useState } from "react";
import { api, errorMessage } from "./api";
import type { components } from "./schema";

type Preferences = components["schemas"]["Preferences"];
type ProviderId = Preferences["provider"];
type OllamaProbeResult = components["schemas"]["OllamaProbeResult"];
type PriceCurrency = NonNullable<Preferences["priceCurrency"]>;

function parseOptionalPrice(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.min(10000, num);
}

export function OllamaProbeSection({
  disabled,
  activeProvider,
  activeModelId,
  onPickModel,
}: {
  disabled: boolean;
  activeProvider: ProviderId;
  activeModelId: string;
  onPickModel: (modelName: string, baseUrl: string) => void;
}) {
  const [probing, setProbing] = useState(false);
  const [result, setResult] = useState<OllamaProbeResult | null>(null);
  const [probeError, setProbeError] = useState("");

  async function runProbe() {
    if (disabled || probing) return;
    setProbing(true);
    setProbeError("");
    try {
      const res: OllamaProbeResult = await api(
        "/settings/tutor/ollama-probe",
        {},
        "POST",
        { timeoutMs: 5_000 },
      );
      setResult(res);
    } catch (cause) {
      setResult(null);
      setProbeError(errorMessage(cause));
    } finally {
      setProbing(false);
    }
  }

  return (
    <div className="settings-ollama-probe">
      <div className="settings-ollama-probe-head">
        <span className="settings-ollama-probe-copy">
          使用本机免费模型？点击按需探测已运行的 Ollama 服务。
        </span>
        <button
          type="button"
          className="settings-ollama-probe-btn"
          disabled={disabled || probing}
          onClick={() => void runProbe()}
        >
          {probing ? "正在探测…" : "探测本机 Ollama"}
        </button>
      </div>
      {probeError && (
        <p className="settings-feedback" role="alert">{probeError}</p>
      )}
      {result && (
        <div
          className={`settings-test-result ${result.ok ? "is-ok" : "is-fail"}`}
          role={result.ok ? "status" : "alert"}
        >
          <p>{result.message}</p>
          {(result.models ?? []).length > 0 && (
            <div className="settings-model-chips" role="group" aria-label="已发现的本机 Ollama 模型">
              {(result.models ?? []).map((modelName) => (
                <button
                  key={modelName}
                  type="button"
                  className="settings-model-chip"
                  aria-pressed={activeProvider === "ollama" && activeModelId === modelName}
                  disabled={disabled}
                  onClick={() => onPickModel(modelName, result.baseUrl ?? "http://127.0.0.1:11434/v1")}
                >
                  {modelName}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function PricingSettingsSection({
  draft,
  disabled,
  onChange,
}: {
  draft: Preferences;
  disabled: boolean;
  onChange: (patch: Partial<Preferences>) => void;
}) {
  const currency: PriceCurrency = draft.priceCurrency ?? "CNY";
  const hasPrice = draft.inputPricePer1M != null && draft.outputPricePer1M != null;
  const unit = currency === "USD" ? "$ / 1M tokens" : "¥ / 1M tokens";

  return (
    <details className="settings-pricing-details">
      <summary className="settings-pricing-summary">
        <span>可选：模型单价与费用估算</span>
        {hasPrice && <span className="settings-pricing-tag">已配置</span>}
      </summary>
      <div className="settings-pricing-body">
        <div className="settings-pricing-grid">
          <label>
            费用币种
            <select
              aria-label="费用币种"
              disabled={disabled}
              value={currency}
              onChange={(event) => onChange({ priceCurrency: event.target.value as PriceCurrency })}
            >
              <option value="CNY">人民币（CNY ¥）</option>
              <option value="USD">美元（USD $）</option>
            </select>
          </label>
          <label>
            输入单价（{unit}）
            <input
              type="number"
              aria-label="输入单价（每百万 Token）"
              min={0}
              max={10000}
              step="any"
              disabled={disabled}
              placeholder="留空不估算"
              value={draft.inputPricePer1M ?? ""}
              onChange={(event) => onChange({ inputPricePer1M: parseOptionalPrice(event.target.value) })}
            />
          </label>
          <label>
            输出单价（{unit}）
            <input
              type="number"
              aria-label="输出单价（每百万 Token）"
              min={0}
              max={10000}
              step="any"
              disabled={disabled}
              placeholder="留空不估算"
              value={draft.outputPricePer1M ?? ""}
              onChange={(event) => onChange({ outputPricePer1M: parseOptionalPrice(event.target.value) })}
            />
          </label>
        </div>
        <small className="settings-skill-meta">
          填齐输入和输出单价后，才会按当轮 Token 用量在本机估算费用。任一项留空，调用详情显示 —。不会联网查询账单。
        </small>
      </div>
    </details>
  );
}
