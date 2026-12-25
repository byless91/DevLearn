import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, authorizationRejected, pair } from "./api";
import { extractAutoPairCode } from "./hashRoute";
import { Workspace } from "./Workspace";
import "./style.css";
import "./memory.css";

// Pairing generates 12 random bytes as an unpadded URL-safe token.
const PAIR_CODE = /^[A-Za-z0-9_-]{16}$/;

function App() {
  const [screen, setScreen] = useState<"checking" | "unavailable" | "pairing" | "connected">("checking");
  const [expired, setExpired] = useState(false);
  const [message, setMessage] = useState("");
  const [pairing, setPairing] = useState(false);
  const [codeValue, setCodeValue] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);
  const autoPairConsumed = useRef(false);

  async function checkConnection(autoCode: string | null = null) {
    setScreen("checking");
    try {
      await api("/health");
      setScreen("connected");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) {
        if (autoCode) {
          try {
            await pair(autoCode);
            await api("/health");
            setMessage("");
            setScreen("connected");
            return;
          } catch {
            setMessage("自动配对未成功（配对码可能已过期或已使用）。请从启动窗口复制 16 位配对码，或重启 DevLearn。");
          }
        }
        setScreen("pairing");
      } else {
        setScreen("unavailable");
      }
    }
  }

  useEffect(() => {
    let autoCode: string | null = null;
    if (!autoPairConsumed.current) {
      autoPairConsumed.current = true;
      autoCode = extractAutoPairCode(window.location.hash);
      if (autoCode) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    }
    void checkConnection(autoCode);
  }, []);

  useEffect(() => {
    if (screen === "pairing") {
      requestAnimationFrame(() => codeInput.current?.focus());
    }
  }, [screen]);

  useEffect(() => {
    if (screen !== "connected" || expired) return;
    let checking = false;
    let active = true;
    async function confirmExpiry() {
      if (checking) return;
      checking = true;
      try { await api("/health"); }
      catch (cause) {
        if (active && cause instanceof ApiError && cause.status === 403) setExpired(true);
      } finally { checking = false; }
    }
    window.addEventListener(authorizationRejected, confirmExpiry);
    return () => { active = false; window.removeEventListener(authorizationRejected, confirmExpiry); };
  }, [screen, expired]);

  if (screen === "connected") return <>
    {expired && <div className="session-notice">
      <p role="alert">本机会话已失效。请先复制未保存的内容，再重新配对。</p>
      <button onClick={() => window.location.reload()}>重新配对</button>
    </div>}
    <Workspace />
  </>;
  return (
    <main className="pair">
      <div className="brand"><span className="brand-mark" aria-hidden="true" />DevLearn</div>
      {screen === "checking" ? <p role="status">正在检查本机连接…</p> : screen === "unavailable" ? <>
        <h1>无法连接 DevLearn</h1>
        <p role="alert">请确认 DevLearn 服务已在本机启动，再重试。</p>
        <button className="primary" onClick={() => void checkConnection()}>重试连接</button>
      </> : <>
      <h1>DevLearn 本机配对</h1>
      <p id="pair-help" className="muted">
        从启动 DevLearn 的 PowerShell 窗口复制「一次性配对码」后面的完整 16 个字符。配对码可含字母、数字、短横线（-）和下划线（_）。
      </p>
      <form
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (pairing) return;
          const code = codeValue.replace(/\s+/g, "");
          if (!PAIR_CODE.test(code)) {
            setMessage("配对码格式有误。请从启动窗口重新复制完整的 16 个字符。");
            codeInput.current?.focus();
            return;
          }
          setPairing(true);
          setMessage("");
          try {
            await pair(code);
            await api("/health");
            setScreen("connected");
          } catch {
            setMessage("配对未成功。请核对启动窗口中的配对码。若仍无法配对，请重启 DevLearn 并复制新码。");
          } finally { setPairing(false); }
        }}
      >
        <div className="pair-field">
          <div className="pair-label-row">
            <label htmlFor="pair-code-input">一次性配对码</label>
            <span className="pair-count" data-ready={codeValue.length === 16 || undefined}>{codeValue.length} / 16</span>
          </div>
          <input id="pair-code-input" ref={codeInput} className="pair-code-input" name="code" required autoFocus
            autoComplete="off" autoCapitalize="none" spellCheck={false} value={codeValue}
            aria-describedby="pair-help pair-status" aria-invalid={message ? true : undefined}
            readOnly={pairing} onChange={(event) => {
              setCodeValue(event.target.value.replace(/\s+/g, ""));
              setMessage("");
            }} />
        </div>
        <button className="primary" type="submit" disabled={pairing}>{pairing ? "正在配对…" : "连接"}</button>
      </form>
      <p id="pair-status" className="form-error" role="status">{message}</p>
      </>}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
