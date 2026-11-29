import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "./api";
import type { components } from "./schema";
import type { Draft } from "./Author";

export type Pack = components["schemas"]["PackInfo"];
type Preview = components["schemas"]["PackPreview"];
const traceCourse = "agent-trace";

export function LocalContent({
  packs, update, openProject, openGraph, openDraft, draftReload, onRemovedProject, onRemovedGraph,
}: {
  packs: Pack[];
  update: () => Promise<void>;
  openProject: (id: string) => void;
  openGraph: (id: string) => void;
  openDraft: (draft: Draft) => void;
  draftReload: number;
  onRemovedProject?: (id: string) => void;
  onRemovedGraph?: (id: string) => void;
}) {
  const [importOpen, setImportOpen] = useState(false);
  const [root, setRoot] = useState("");
  const [kind, setKind] = useState<Pack["kind"]>("project");
  const [preview, setPreview] = useState<Preview>();
  const previewPanel = useRef<HTMLDivElement>(null);
  const importTrigger = useRef<HTMLButtonElement>(null);
  const importPathInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftError, setDraftError] = useState("");
  const [draftNotice, setDraftNotice] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftRetry, setDraftRetry] = useState(0);
  const [confirmDraftId, setConfirmDraftId] = useState<string>();
  const [confirmPackId, setConfirmPackId] = useState<string>();

  useEffect(() => {
    let current = true;
    void api("/author/drafts").then((loaded: Draft[]) => {
      if (current) { setDrafts(loaded); setDraftError(""); }
    }).catch((cause: Error) => { if (current) setDraftError(cause.message); });
    return () => { current = false; };
  }, [draftReload, draftRetry]);

  useEffect(() => {
    if (preview) previewPanel.current?.focus();
  }, [preview]);

  useEffect(() => {
    if (importOpen) requestAnimationFrame(() => importPathInput.current?.focus());
  }, [importOpen]);

  function closeImport() {
    setImportOpen(false);
    importTrigger.current?.focus({ preventScroll: true });
  }

  async function editDraft(id?: string, copy = false) {
    setDraftBusy(true);
    setDraftError("");
    setDraftNotice("");
    setConfirmDraftId(undefined);
    try {
      const url = id ? `/author/drafts/${id}${copy ? "/copy" : ""}` : "/author/drafts";
      openDraft(await (id && !copy ? api(url) : api(url, {})));
    } catch (cause) {
      setDraftError(cause instanceof Error ? cause.message : "无法打开草稿");
    } finally {
      setDraftBusy(false);
    }
  }

  async function deleteDraft(draft: Draft) {
    if (draftBusy) return;
    setDraftBusy(true);
    setDraftError("");
    setDraftNotice("");
    try {
      await api(`/author/drafts/${draft.id}/delete`, { revision: draft.revision });
      setConfirmDraftId(undefined);
      setDraftNotice("草稿已删除。");
      setDraftRetry((value) => value + 1);
    } catch (cause) {
      setDraftError(cause instanceof Error ? cause.message : "无法删除草稿");
    } finally {
      setDraftBusy(false);
    }
  }

  async function removePack(item: Pack) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/packs/${item.id}/remove`, { kind: item.kind, version: item.version });
      setConfirmPackId(undefined);
      if (item.kind === "project") {
        onRemovedProject?.(item.id);
        setDraftRetry((value) => value + 1);
      } else {
        onRemovedGraph?.(item.id);
      }
      await update();
      setNotice(item.kind === "project" ? `已移除课程「${item.title}」。` : `已移除知识包「${item.title}」。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法移除内容包");
    } finally {
      setBusy(false);
    }
  }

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
  const knowledgePacks = packs.filter((item) => item.kind === "knowledge");

  return (
    <section
      className="local-content"
      aria-label="课程与内容"
      onKeyDown={(event) => {
        if (event.key === "Escape" && importOpen && !busy) {
          event.preventDefault();
          closeImport();
        }
      }}
    >
      <header className="content-page-head">
        <div>
          <h1>课程与内容</h1>
          <p className="content-page-sub">管理本机学习课程、自编阅读课草稿与知识图谱包。</p>
        </div>
        <div className="content-head-actions">
          <button
            className="primary"
            id="new-reading-course"
            disabled={draftBusy}
            onClick={() => void editDraft()}
          >
            新建阅读课
          </button>
          <button
            type="button"
            ref={importTrigger}
            aria-expanded={importOpen}
            disabled={busy}
            onClick={() => (importOpen ? closeImport() : setImportOpen(true))}
          >
            导入本机目录
          </button>
        </div>
      </header>

      {importOpen && (
        <section className="content-import-panel" aria-label="导入本机目录">
          <div className="content-import-head">
            <h2>导入本机目录</h2>
            <button type="button" disabled={busy} onClick={closeImport}>收起</button>
          </div>
          <form onSubmit={submit}>
            <label>
              内容类型
              <select
                disabled={busy || Boolean(preview)}
                value={kind}
                onChange={(e) => setKind(e.target.value as Pack["kind"])}
              >
                <option value="project">项目包</option>
                <option value="knowledge">知识包</option>
              </select>
            </label>
            <label>
              内容包绝对路径
              <input
                ref={importPathInput}
                required
                disabled={busy || Boolean(preview)}
                value={root}
                placeholder="例如 D:\courses\my-pack"
                onChange={(e) => setRoot(e.target.value)}
              />
            </label>
            {!preview && (
              <div className="actions">
                <button className="primary" disabled={busy}>预览导入</button>
              </div>
            )}
          </form>
        </section>
      )}

      {preview && (
        <div className="pack-preview" tabIndex={-1} ref={previewPanel}>
          <strong>{preview.pack.title}</strong>
          <p>{preview.pack.kind === "project" ? "项目包" : "知识包"} · {preview.pack.id} · 版本 {preview.pack.version}</p>
          <p>{preview.pack.source}。{preview.pack.rights}</p>
          <p>{preview.pack.kind === "project" ? "阅读、静态原稿、离线指导和进度记录" : "浏览节点、关系与引用"}</p>
          <div className="actions">
            <button className="primary" disabled={busy} onClick={() => void act("confirm")}>确认导入</button>
            <button disabled={busy} onClick={() => void act("cancel")}>取消导入</button>
          </div>
        </div>
      )}

      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {draftNotice && <p role="status">{draftNotice}</p>}
      {draftError && (
        <p role="alert">
          {draftError}{" "}
          <button onClick={() => setDraftRetry(draftRetry + 1)}>重试读取草稿</button>
        </p>
      )}

      <section className="content-group" aria-label="我的课程">
        <div className="content-group-head">
          <h2>我的课程</h2>
          <small>{courses.length} 门</small>
        </div>
        <ul className="pack-list content-cards">
          {courses.map((item) => {
            const confirming = confirmPackId === item.id;
            return (
              <li className="course-row content-card" key={item.id}>
                <div className="content-card-main">
                  <div className="content-card-title-row">
                    <strong>{item.title}</strong>
                    <span className="content-badge" data-kind={item.builtIn ? "code" : "reading"}>
                      {item.builtIn ? "代码练习" : "阅读课"}
                    </span>
                  </div>
                  <small>版本 {item.version} · {item.source}</small>
                </div>
                <div className="course-row-actions">
                  <button className="primary" onClick={() => openProject(item.id)}>继续学习</button>
                  {!item.builtIn && (
                    <button
                      type="button"
                      className="danger-ghost"
                      disabled={busy}
                      aria-expanded={confirming}
                      onClick={() => { setError(""); setConfirmPackId(confirming ? undefined : item.id); }}
                    >
                      移除课程
                    </button>
                  )}
                </div>
                {!item.builtIn && confirming && (
                  <div className="inline-confirm" role="group" aria-label="确认移除课程">
                    <p>确认移除课程「{item.title}」？移除后将从本机课程列表清除，无法恢复。</p>
                    <div className="actions">
                      <button type="button" className="danger" disabled={busy} onClick={() => void removePack(item)}>
                        确认移除课程
                      </button>
                      <button type="button" disabled={busy} onClick={() => setConfirmPackId(undefined)}>
                        取消移除
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
          {!courses.some((course) => course.id === traceCourse) && (
            <li className="course-row content-card content-card-bundled">
              <div className="content-card-main">
                <div className="content-card-title-row">
                  <strong>读懂一次 Agent 调用轨迹</strong>
                  <span className="content-badge" data-kind="reading">内置体验阅读课</span>
                </div>
                <small>2 章 · 离线轨迹分析与调用 ID 配对练习</small>
              </div>
              <div className="course-row-actions">
                <button disabled={busy || Boolean(preview)} onClick={() => void act("bundled")}>
                  预览轨迹课
                </button>
              </div>
            </li>
          )}
        </ul>
      </section>

      {drafts.length > 0 && (
        <section className="content-group" aria-label="阅读课草稿">
          <div className="content-group-head">
            <h2>阅读课草稿</h2>
            <small>{drafts.length} 份</small>
          </div>
          <ul className="pack-list content-cards">
            {drafts.map((draft) => {
              const title = draft.document.title || "未命名阅读课";
              const confirming = confirmDraftId === draft.id;
              return (
                <li key={draft.id} className="course-row content-card">
                  <div className="content-card-main">
                    <div className="content-card-title-row">
                      <strong>{title}</strong>
                      <span className="content-badge" data-kind={draft.publishedId ? "published" : "draft"}>
                        {draft.publishedId ? "已发布到本机" : `修订 ${draft.revision}`}
                      </span>
                    </div>
                    <small>{draft.document.chapters.length} 章</small>
                  </div>
                  <div className="course-row-actions">
                    <button disabled={draftBusy} onClick={() => void editDraft(draft.id, Boolean(draft.publishedId))}>
                      {draft.publishedId ? "另存为新课" : "继续编课"}
                    </button>
                    <button
                      type="button"
                      className="danger-ghost"
                      disabled={draftBusy}
                      aria-expanded={confirming}
                      onClick={() => { setDraftError(""); setConfirmDraftId(confirming ? undefined : draft.id); }}
                    >
                      删除草稿
                    </button>
                  </div>
                  {confirming && (
                    <div className="inline-confirm" role="group" aria-label="确认删除草稿">
                      <p>
                        {draft.publishedId
                          ? `确认删除「${title}」的草稿记录？已发布到本机的课程会保留。`
                          : `确认删除草稿「${title}」？删除后无法恢复。`}
                      </p>
                      <div className="actions">
                        <button type="button" className="danger" disabled={draftBusy} onClick={() => void deleteDraft(draft)}>
                          确认删除草稿
                        </button>
                        <button type="button" disabled={draftBusy} onClick={() => setConfirmDraftId(undefined)}>
                          取消删除
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="content-group" aria-label="知识包">
        <div className="content-group-head">
          <h2>知识包</h2>
          <small>{knowledgePacks.length} 个</small>
        </div>
        <ul className="pack-list content-cards">
          {knowledgePacks.map((item) => {
            const confirming = confirmPackId === item.id;
            return (
              <li className="course-row content-card" key={item.id}>
                <div className="content-card-main">
                  <div className="content-card-title-row">
                    <strong>{item.title}</strong>
                    <span className="content-badge" data-kind={item.builtIn ? "builtin" : "imported"}>
                      {item.builtIn ? "内置" : "已导入"}
                    </span>
                  </div>
                  <small>版本 {item.version} · {item.source}</small>
                </div>
                <div className="course-row-actions">
                  <button onClick={() => openGraph(item.id)}>打开知识包</button>
                  {!item.builtIn && (
                    <button
                      type="button"
                      className="danger-ghost"
                      disabled={busy}
                      aria-expanded={confirming}
                      onClick={() => { setError(""); setConfirmPackId(confirming ? undefined : item.id); }}
                    >
                      移除知识包
                    </button>
                  )}
                </div>
                {!item.builtIn && confirming && (
                  <div className="inline-confirm" role="group" aria-label="确认移除知识包">
                    <p>确认移除知识包「{item.title}」？移除后将从本机知识包列表清除。</p>
                    <div className="actions">
                      <button type="button" className="danger" disabled={busy} onClick={() => void removePack(item)}>
                        确认移除知识包
                      </button>
                      <button type="button" disabled={busy} onClick={() => setConfirmPackId(undefined)}>
                        取消移除
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </section>
  );
}
