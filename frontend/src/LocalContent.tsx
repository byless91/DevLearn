import { useState, type FormEvent } from "react";
import { api } from "./api";
import type { components } from "./schema";

export type Pack = components["schemas"]["PackInfo"];
type Preview = components["schemas"]["PackPreview"];

export function LocalContent({ packs, update, openProject, openGraph }: {
  packs: Pack[];
  update: () => Promise<void>;
  openProject: (id: string) => void;
  openGraph: (id: string) => void;
}) {
  const [root, setRoot] = useState("");
  const [kind, setKind] = useState<Pack["kind"]>("project");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function act(action: "preview" | "confirm" | "cancel") {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "preview") setPreview(await api("/packs/preview", { root, kind }));
      else if (preview) {
        await api("/packs/" + action, { token: preview.token });
        if (action === "confirm") {
          await update();
          setNotice("已安装 " + preview.pack.title);
          setRoot("");
        }
        setPreview(undefined);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (action === "confirm") setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void act("preview");
  }

  return <section className="local-content" aria-label="本地内容与设置">
    <h2>本地内容</h2>
    {packs.length ? <ul className="pack-list">{packs.map((item) =>
      <li key={item.kind + "/" + item.id}>
        <strong>{item.title}</strong><small>{item.version} · {item.builtIn ? "内置" : "已导入"}</small>
        <p>{item.source}。{item.rights}</p>
        <button onClick={() => item.kind === "project" ? openProject(item.id) : openGraph(item.id)}>
          {item.kind === "project" ? "打开项目" : "打开知识包"}
        </button>
      </li>)}</ul> : <p>尚无可显示的内容。</p>}
    <h3>导入本机目录</h3>
    <form onSubmit={submit}>
      <label>内容类型<select disabled={busy || Boolean(preview)} value={kind} onChange={(e) => setKind(e.target.value as Pack["kind"])}>
        <option value="project">项目包</option><option value="knowledge">知识包</option>
      </select></label>
      <label>内容包绝对路径<input required disabled={busy || Boolean(preview)} value={root} onChange={(e) => setRoot(e.target.value)} /></label>
      {!preview && <button disabled={busy}>预览导入</button>}
    </form>
    {preview && <div className="pack-preview">
      <strong>{preview.pack.title}</strong>
      <p>{preview.pack.kind === "project" ? "项目包" : "知识包"} · {preview.pack.id} · 版本 {preview.pack.version}</p>
      <p>{preview.pack.source}。{preview.pack.rights}</p>
      <p>{preview.pack.kind === "project" ? "阅读、静态原稿、离线指导和进度记录" : "浏览节点、关系与引用"}</p>
      <div className="actions">
        <button disabled={busy} onClick={() => void act("confirm")}>确认导入</button>
        <button disabled={busy} onClick={() => void act("cancel")}>取消导入</button>
      </div>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
