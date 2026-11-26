import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Knowledge } from "./Graph";
import type { Pack } from "./LocalContent";
import type { components } from "./schema";

export type Draft = components["schemas"]["DraftView"];
type Document = Draft["document"];
type Chapter = Document["chapters"][number];
const draftsPath = "/author/drafts";

export function Author({ initial, packs, close }: { initial: Draft; packs: Pack[]; close: () => void }) {
  const [saved, setSaved] = useState(initial);
  const [document, setDocument] = useState(initial.document);
  const [active, setActive] = useState(document.chapters[0].id);
  const [knowledge, setKnowledge] = useState<Knowledge>();
  const [knowledgeError, setKnowledgeError] = useState("");
  const [knowledgeRetry, setKnowledgeRetry] = useState(0);
  const [picking, setPicking] = useState<string[]>();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [latest, setLatest] = useState<Draft>();
  const [leaving, setLeaving] = useState(false);
  const [dragging, setDragging] = useState<string>();
  const [dropAt, setDropAt] = useState<number>();
  const [showOutline, setShowOutline] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const dirty = document !== saved.document;
  const index = document.chapters.findIndex((chapter) => chapter.id === active);
  const chapter = document.chapters[index];
  const name = (entry: Chapter, position: number) => entry.title || `第 ${position + 1} 章`;

  useEffect(() => { heading.current?.focus(); }, []);

  useEffect(() => {
    let current = true;
    setKnowledge(undefined);
    setKnowledgeError("");
    void api("/knowledge/graph?pack=" + document.knowledgePack)
      .then((graph: Knowledge) => { if (current) setKnowledge(graph); })
      .catch((cause: Error) => { if (current) setKnowledgeError(cause.message); });
    return () => { current = false; };
  }, [document.knowledgePack, knowledgeRetry]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => { if (picking) searchInput.current?.focus(); }, [picking !== undefined]);

  function patch(data: Partial<Document>) {
    setDocument((previous) => ({ ...previous, ...data }));
    setNotice("");
  }

  function edit(data: Partial<Chapter>) {
    setDocument((previous) => ({ ...previous, chapters: previous.chapters.map((entry) =>
      entry.id === active ? { ...entry, ...data } : entry) }));
    setNotice("");
  }

  function select(id: string) {
    setActive(id);
    setPicking(undefined);
    setShowOutline(false);
  }

  function reorder(id: string, position: number) {
    const chapters = [...document.chapters];
    const from = chapters.findIndex((entry) => entry.id === id);
    if (from < 0 || position === from || position < 0 || position >= chapters.length) return;
    const [moved] = chapters.splice(from, 1);
    chapters.splice(position, 0, moved);
    patch({ chapters });
    setNotice(`${name(moved, from)}已移至第 ${position + 1} 章。`);
  }

  async function persist(andClose = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result: Draft = await api(`${draftsPath}/${saved.id}`, { revision: saved.revision, document });
      setSaved(result);
      setDocument(result.document);
      setLatest(undefined);
      setNotice("草稿已保存。");
      if (andClose) close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "草稿保存失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function checkLatest() {
    try { setLatest(await api(`${draftsPath}/${saved.id}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法读取草稿，请重试"); }
  }

  function endPicker() {
    setPicking(undefined);
    pickerTrigger.current?.focus();
  }

  return <main className="author">
    <header className="author-header">
      <button disabled={busy} onClick={() => dirty ? setLeaving(true) : close()}>返回课程与内容</button>
      <h1 tabIndex={-1} ref={heading}>{document.title || "新建阅读课"}</h1>
      <div className="actions">
        <span role="status">{notice || (dirty ? "有未保存编辑" : `已保存 · 修订 ${saved.revision}`)}</span>
        <button className="primary" disabled={!dirty || busy || Boolean(picking)} onClick={() => void persist()}>保存草稿</button>
      </div>
    </header>
    {leaving && <section className="author-alert" aria-label="处理未保存编辑">
      <p>离开前怎样处理未保存的编辑？</p>
      <div className="actions">
        <button disabled={busy} onClick={() => void persist(true)}>保存后离开</button>
        <button disabled={busy} onClick={close}>舍弃未保存编辑</button>
        <button onClick={() => setLeaving(false)}>继续编辑</button>
      </div>
    </section>}
    {error && <section className="author-alert">
      <p role="alert">{error}</p>
      <button disabled={busy} onClick={() => void checkLatest()}>查看最新修订</button>
      {latest && <div>
        <p>最新修订 {latest.revision} · {latest.document.title || "未命名阅读课"}</p>
        <p>{latest.document.chapters.map((entry, position) => name(entry, position)).join("、")}</p>
        {!latest.publishedId && <button onClick={() => {
          setSaved(latest); setLatest(undefined); setError("");
          setNotice("已保留当前编辑。再点保存可覆盖最新修订。");
        }}>保留我的编辑以重新保存</button>}
      </div>}
    </section>}
    <details className="author-settings" open={!saved.document.title || undefined}>
      <summary>课程设置</summary>
      <fieldset disabled={busy}>
        <label>课程名称<input maxLength={80} value={document.title} onChange={(e) => patch({ title: e.target.value })} /></label>
        <label>课程目标<textarea maxLength={500} rows={2} value={document.objective} onChange={(e) => patch({ objective: e.target.value })} /></label>
        <label>内容来源<input maxLength={300} value={document.source} onChange={(e) => patch({ source: e.target.value })} /></label>
        <label>使用说明<input maxLength={300} value={document.rights} onChange={(e) => patch({ rights: e.target.value })} /></label>
        <label>共享阅读材料（可选）<textarea maxLength={16000} rows={3} value={document.material}
          onChange={(e) => patch({ material: e.target.value })} /></label>
        <label>知识包<select value={document.knowledgePack} onChange={(e) => {
          const pack = packs.find((item) => item.kind === "knowledge" && item.id === e.target.value);
          if (!pack) return;
          if (document.chapters.some((item) => item.knowledgeIds?.length) &&
              !window.confirm("切换知识包会清除各章原有关联。继续切换？")) return;
          setPicking(undefined);
          patch({ knowledgePack: pack.id, knowledgeVersion: pack.version,
            chapters: document.chapters.map((item) => ({ ...item, knowledgeIds: [] })) });
        }}>{packs.filter((entry) => entry.kind === "knowledge").map((entry) =>
          <option key={entry.id} value={entry.id}>{entry.title} · {entry.version}</option>)}</select></label>
      </fieldset>
    </details>
    <button className="author-outline-toggle" onClick={() => setShowOutline(!showOutline)} aria-expanded={showOutline}>章节目录</button>
    <div className="author-body">
      <nav className={"author-outline" + (showOutline ? " open" : "")} aria-label="编课章节">
        <ol onDragOver={(event) => { if (dragging) event.preventDefault(); }}>
          {document.chapters.map((entry, position) => <li key={entry.id}
            data-drop={dropAt === position ? "before" : dropAt === position + 1 && position === document.chapters.length - 1 ? "after" : undefined}
            onDragOver={(event) => {
              if (!dragging) return;
              event.preventDefault();
              const box = event.currentTarget.getBoundingClientRect();
              setDropAt(position + Number(event.clientY >= box.top + box.height / 2));
            }} onDrop={(event) => {
              event.preventDefault();
              if (dragging && dropAt !== undefined) {
                const from = document.chapters.findIndex((item) => item.id === dragging);
                reorder(dragging, dropAt - Number(from < dropAt));
              }
              setDragging(undefined); setDropAt(undefined);
            }}>
            <div className="author-outline-row">
              <span draggable={!busy} className="author-handle" title="拖动排序" aria-hidden="true" onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", entry.id); setDragging(entry.id);
              }} onDragEnd={() => { setDragging(undefined); setDropAt(undefined); }}>⠿</span>
              <button aria-current={active === entry.id ? "step" : undefined} onClick={() => select(entry.id)}>
                <span>{String(position + 1).padStart(2, "0")}　{name(entry, position)}</span>
                {!entry.markdown?.trim() && <small>缺正文</small>}
              </button>
            </div>
            {active === entry.id && <div className="author-move">
              <button disabled={!position || busy} onClick={() => reorder(entry.id, position - 1)}>上移</button>
              <button disabled={position === document.chapters.length - 1 || busy} onClick={() => reorder(entry.id, position + 1)}>下移</button>
            </div>}
          </li>)}</ol>
        <button disabled={busy || document.chapters.length >= 12} onClick={() => {
          const id = "chapter-" + crypto.randomUUID().replaceAll("-", "");
          patch({ chapters: [...document.chapters, { id, title: "", objective: "", markdown: "" }] });
          select(id);
          requestAnimationFrame(() => titleInput.current?.focus());
        }}>添加章节</button>
      </nav>
      <section className="author-chapter" aria-label="编辑本章">
        <h2>第 {index + 1} 章{chapter.title && ` · ${chapter.title}`}</h2>
        <fieldset disabled={busy}>
          <label>章节名称<input ref={titleInput} maxLength={80} value={chapter.title ?? ""} onChange={(e) => edit({ title: e.target.value })} /></label>
          <label>本章目标<textarea rows={2} maxLength={200} value={chapter.objective ?? ""} onChange={(e) => edit({ objective: e.target.value })} /></label>
          <label>本章正文<textarea className="author-material" rows={9} maxLength={16000} value={chapter.markdown ?? ""} onChange={(e) => edit({ markdown: e.target.value })} /></label>
          <section aria-label="本章知识点">
            <p>{(chapter.knowledgeIds ?? []).map((id) => knowledge?.nodes.find((node) => node.id === id)?.title ?? id).join("、") || "尚未关联知识点"}</p>
            <button ref={pickerTrigger} disabled={!knowledge} onClick={() => { setSearch(""); setPicking(chapter.knowledgeIds ?? []); }}>编辑关联</button>
            {knowledgeError && <p role="alert">{knowledgeError} <button onClick={() => setKnowledgeRetry(knowledgeRetry + 1)}>重试读取知识包</button></p>}
          </section>
        </fieldset>
      </section>
      {picking && <aside className="author-picker" aria-label="选择知识点" onKeyDown={(event) => {
        if (event.key === "Escape") endPicker();
      }}>
        <h2>第 {index + 1} 章 · {name(chapter, index)}</h2>
        <label>搜索知识点<input ref={searchInput} type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        <div className="author-picker-list">{knowledge?.nodes.filter((node) =>
          picking.includes(node.id) || node.title.toLowerCase().includes(search.trim().toLowerCase()),
        ).map((node) => <label key={node.id}>
          <input type="checkbox" checked={picking.includes(node.id)} onChange={(e) => setPicking(e.target.checked
            ? [...picking, node.id] : picking.filter((id) => id !== node.id))} />{node.title}
        </label>)}</div>
        <div className="actions">
          <button className="primary" onClick={() => { edit({ knowledgeIds: picking }); endPicker(); }}>应用到本章（{picking.length}）</button>
          <button onClick={endPicker}>取消关联编辑</button>
        </div>
      </aside>}
    </div>
  </main>;
}
