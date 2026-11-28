import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "./api";
import type { components } from "./schema";
import type { Draft } from "./Author";

export type Pack = components["schemas"]["PackInfo"];
type Preview = components["schemas"]["PackPreview"];
type TutorSettings = components["schemas"]["TutorSettings"];
type Preferences = components["schemas"]["Preferences"];
const traceCourse = "agent-trace";

export function LocalContent({ packs, update, openProject, openGraph, openDraft, draftReload }: {
  packs: Pack[];
  update: () => Promise<void>;
  openProject: (id: string) => void;
  openGraph: (id: string) => void;
  openDraft: (draft: Draft) => void;
  draftReload: number;
}) {
  const [root, setRoot] = useState("");
  const [kind, setKind] = useState<Pack["kind"]>("project");
  const [preview, setPreview] = useState<Preview>();
  const previewPanel = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [settings, setSettings] = useState<TutorSettings>();
  const [settingsDraft, setSettingsDraft] = useState<Preferences>();
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsNotice, setSettingsNotice] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftError, setDraftError] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftRetry, setDraftRetry] = useState(0);

  useEffect(() => {
    let current = true;
    void api("/author/drafts").then((loaded: Draft[]) => {
      if (current) { setDrafts(loaded); setDraftError(""); }
    }).catch((cause: Error) => { if (current) setDraftError(cause.message); });
    return () => { current = false; };
  }, [draftReload, draftRetry]);

  async function editDraft(id?: string, copy = false) {
    setDraftBusy(true);
    setDraftError("");
    try {
      const url = id ? `/author/drafts/${id}${copy ? "/copy" : ""}` : "/author/drafts";
      openDraft(await (id && !copy ? api(url) : api(url, {})));
    }
    catch (cause) { setDraftError(cause instanceof Error ? cause.message : "无法打开草稿"); }
    finally { setDraftBusy(false); }
  }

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
  useEffect(() => { if (preview) previewPanel.current?.focus(); }, [preview]);

  async function act(action: "preview" | "bundled" | "confirm" | "cancel") {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "preview") setPreview(await api("/packs/preview", { root, kind }));
      else if (action === "bundled") setPreview(await api("/packs/preview", { bundled: traceCourse }));
      else if (preview) {
        await api("/packs/" + action, { token: preview.token });
        if (action === "confirm") {
          await update();
          setNotice("已安装 " + preview.pack.title);
          setRoot("");
          if (preview.pack.id === traceCourse) openProject(traceCourse);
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

  const courses = packs.filter((item) => item.kind === "project");
  return <section className="local-content" aria-label="课程与内容">
    <h1>课程与内容</h1>
    <div className="author-launch actions">
      <button className="primary" id="new-reading-course" disabled={draftBusy} onClick={() => void editDraft()}>新建阅读课</button>
    </div>
    {drafts.length > 0 && <section aria-label="阅读课草稿">
      <h2>阅读课草稿</h2>
      <ul className="pack-list">{drafts.map((draft) => <li key={draft.id} className="course-row">
        <div><strong>{draft.document.title || "未命名阅读课"}</strong>
          <small>{draft.publishedId ? "已发布到本机" : `修订 ${draft.revision}`}</small></div>
        <button disabled={draftBusy} onClick={() => void editDraft(draft.id, Boolean(draft.publishedId))}>
          {draft.publishedId ? "另存为新课" : "继续编课"}
        </button>
      </li>)}</ul>
    </section>}
    {draftError && <p role="alert">{draftError} <button onClick={() => setDraftRetry(draftRetry + 1)}>重试读取草稿</button></p>}
    <ul className="pack-list">
      {courses.map((item) =>
        <li className="course-row" key={item.id}>
          <div><strong>{item.title}</strong>
            <small>{item.builtIn ? "代码练习" : "阅读课"} · {item.version}</small></div>
          <button onClick={() => openProject(item.id)}>继续学习</button>
        </li>)}
      {!courses.some((course) => course.id === traceCourse) && <li className="course-row">
        <div><strong>读懂一次 Agent 调用轨迹</strong><small>阅读课 · 2 章</small></div>
        <button disabled={busy || Boolean(preview)} onClick={() => void act("bundled")}>预览轨迹课</button>
      </li>}
    </ul>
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
    </details>
    {preview && <div className="pack-preview" tabIndex={-1} ref={previewPanel}>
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
        <div className="actions">
          <button className="primary" disabled={settingsBusy}>保存导师设置</button>
          <button type="button" disabled={settingsBusy} onClick={() => void tutorSettings()}>检查本地配置</button>
        </div>
      </form>}
      {!settings && <button type="button" disabled={settingsBusy} onClick={() => void tutorSettings()}>检查本地配置</button>}
      {settingsNotice && <p role="status">{settingsNotice}</p>}
      {settingsError && <p role="alert">{settingsError}</p>}
    </section>
    </details>
  </section>;
}
