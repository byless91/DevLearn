import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { api, pair } from "./api";
import { Workspace } from "./Workspace";
import "./style.css";

// Pairing generates 12 random bytes as an unpadded URL-safe token.
const PAIR_CODE = /^[A-Za-z0-9_-]{16}$/;

function App() {
  const [message, status] = useState("");
  const [connected, connect] = useState(false);
  useEffect(() => {
    void api("/health")
      .then(() => connect(true))
      .catch(() => {});
  }, []);
  if (connected) return <Workspace />;
  return (
    <main className="pair">
      <h1>DevLearn 本机配对</h1>
      <p id="pair-help" className="muted">
        从启动 DevLearn 的 PowerShell 窗口复制「一次性配对码」后面的完整 16 个字符。配对码可含字母、数字、短横线（-）和下划线（_）。
      </p>
      <form
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          const input = e.currentTarget.elements.namedItem("code");
          if (!(input instanceof HTMLInputElement)) return;
          const code = input.value.trim();
          if (!PAIR_CODE.test(code)) {
            status("配对码格式有误。请从启动窗口重新复制完整的 16 个字符。");
            input.focus();
            return;
          }
          try {
            await pair(code);
            await api("/health");
            connect(true);
          } catch {
            status("配对未成功。请核对启动窗口中的配对码。若仍无法配对，请重启 DevLearn 并复制新码。");
          }
        }}
      >
        <label>
          一次性配对码
          <input name="code" required autoComplete="off" autoCapitalize="none" spellCheck={false}
            aria-describedby="pair-help pair-status" aria-invalid={message ? true : undefined}
            onChange={() => status("")} />
        </label>
        <button className="primary" type="submit">连接</button>
      </form>
      <p id="pair-status" role="status">{message}</p>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
