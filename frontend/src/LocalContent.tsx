import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import type { components } from "./schema";

export type Pack = components["schemas"]["PackInfo"];
type Preview = components["schemas"]["PackPreview"];
type TutorSettings = components["schemas"]["TutorSettings"];
type Preferences = components["schemas"]["Preferences"];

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
  const [settings, setSettings] = useState<TutorSettings>();
  const [settingsDraft, setSettingsDraft] = useState<Preferences>();
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsNotice, setSettingsNotice] = useState("");

  async function tutorSettings(save = false) {
    setSettingsBusy(true);
    setSettingsError("");
    setSettingsNotice("");
    try {
      const current: TutorSettings = await api("/settings/tutor", save ? settingsDraft : undefined);
      setSettings(current);
      setSettingsDraft(current.preferences);
      if (save) setSettingsNotice("导师设置已保存。");
    } catch (e) {
      setSettingsError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingsBusy(false);
    }
  }
  useEffect(() => { void tutorSettings(); }, []);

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

  return <section className="local-content" aria-label="课程与内容">
    <h1>课程与内容</h1>
    {packs.some((item) => item.kind === "project") ? <ul className="pack-list">{packs.filter((item) => item.kind === "project").map((item) =>
      <li className="course-row" key={item.id}>
        <div><strong>{item.title}</strong>
          <small>{item.builtIn ? "代码练习" : "阅读课"} · {item.version}</small></div>
        <button onClick={() => openProject(item.id)}>继续学习</button>
      </li>)}</ul> : <p>尚无可显示的内容。</p>}
    <details className="content-disclosure">
      <summary>知识包</summary>
      <ul className="pack-list">{packs.filter((item) => item.kind === "knowledge").map((item) =>
        <li className="course-row" key={item.id}>
          <div><strong>{item.title}</strong><small>{item.version} · {item.builtIn ? "内置" : "已导入"}</small></div>
          <button onClick={() => openGraph(item.id)}>打开知识包</button>
        </li>)}</ul>
    </details>
    <details className="content-disclosure">
    <summary>导入本机目录</summary>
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
        <button className="primary" disabled={busy} onClick={() => void act("confirm")}>确认导入</button>
        <button disabled={busy} onClick={() => void act("cancel")}>取消导入</button>
      </div>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    </details>
    <details className="content-disclosure">
    <summary>导师设置</summary>
    <section aria-label="导师设置">
      {settings && settingsDraft && <form onSubmit={(event) => {
        event.preventDefault();
        void tutorSettings(true);
      }}>
        <label>DoCode 模型<select value={settingsDraft.modelId} disabled={settingsBusy} onChange={(event) =>
          setSettingsDraft({ ...settingsDraft, modelId: event.target.value as Preferences["modelId"] })}>
          {settings.models.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
        </select></label>
        <p>{settings.credentialConfigured ? "服务端凭据已配置" : "服务端凭据未配置"}</p>
        <ul>{settings.models.map((item) => <li key={item.id}>{item.id} · 网关未实测</li>)}</ul>
        <label className="skill-toggle">
          <input type="checkbox" checked={settingsDraft.skillEnabled} disabled={settingsBusy}
            onChange={(event) => setSettingsDraft({ ...settingsDraft, skillEnabled: event.target.checked })} />
          启用{settings.skill.name} Skill
        </label>
        <small>版本 {settings.skill.version} · {settings.skill.purpose}</small>
        <button disabled={settingsBusy}>保存导师设置</button>
      </form>}
      <button type="button" disabled={settingsBusy} onClick={() => void tutorSettings()}>检查本地配置</button>
      {settingsNotice && <p role="status">{settingsNotice}</p>}
      {settingsError && <p role="alert">{settingsError}</p>}
    </section>
    </details>
  </section>;
}
