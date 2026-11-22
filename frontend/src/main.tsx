import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { api, pair } from "./api";
import { Workspace } from "./Workspace";
import "./style.css";

function App() {
  const [message, status] = useState("请输入启动终端中的配对码");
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
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const code = new FormData(e.currentTarget).get("code");
          try {
            await pair(String(code));
            await api("/health");
            connect(true);
          } catch (error) {
            status(String(error));
          }
        }}
      >
        <label>
          一次性配对码 <input name="code" required autoComplete="off" />
        </label>
        <button>连接</button>
      </form>
      <p role="status">{message}</p>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
