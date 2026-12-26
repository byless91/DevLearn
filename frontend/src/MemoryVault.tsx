import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "./api";
import {
  formatMemoryDate,
  MEMORY_KIND_LABELS,
  MEMORY_SOURCE_LABELS,
  memoryCardActions,
  memoryStatusLabel,
  MemoryCardPopover,
  type MemoryCardDraft,
  type MemoryCardView,
  type MemoryKind,
  type MemoryNodeOption,
  type MemoryStatus,
} from "./MemoryCardPopover";
import type { components } from "./schema";

type MemoryOverviewView = components["schemas"]["MemoryOverviewView"];
type MemoryWikiSummary = components["schemas"]["MemoryWikiSummary"];
type GraphView = components["schemas"]["GraphView"];
type FilterTab = "all" | "active_misconception" | "insight" | "qa" | "preference" | "wiki";

const FILTER_TABS: readonly { id: FilterTab; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "active_misconception", label: "活跃误区" },
  { id: "insight", label: "个人理解" },
  { id: "qa", label: "问答摘记" },
  { id: "preference", label: "学习约束" },
  { id: "wiki", label: "个人 Wiki" },
];

export interface MemoryVaultProps {
  activeZone: string;
  activeZoneTitle: string;
  onOpenNodeNotes: (packId: string, nodeId: string) => void;
}

function MemoryCardItem({
  card,
  busyId,
  confirmDeleteId,
  onSetStatus,
  onEdit,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
  onOpenNodeNotes,
}: {
  card: MemoryCardView;
  busyId: string | null;
  confirmDeleteId: string | null;
  onSetStatus: (card: MemoryCardView, nextStatus: MemoryStatus) => void;
  onEdit: (card: MemoryCardView) => void;
  onRequestDelete: (id: string) => void;
  onConfirmDelete: (id: string) => void;
  onCancelDelete: () => void;
  onOpenNodeNotes: (packId: string, nodeId: string) => void;
}) {
  const busy = busyId === card.id;
  const confirming = confirmDeleteId === card.id;
  const actions = memoryCardActions(card.kind, card.status);
  return (
    <article className="mem-card" data-kind={card.kind} data-status={card.status}>
      <div className="mem-card-top">
        <div className="mem-card-badges">
          <span className="mem-badge" data-kind={card.kind}>{MEMORY_KIND_LABELS[card.kind]}</span>
          <span className="mem-status-badge" data-status={card.status}>{memoryStatusLabel(card.kind, card.status)}</span>
        </div>
        <small className="mem-card-meta">
          {MEMORY_SOURCE_LABELS[card.source]} · {formatMemoryDate(card.updatedAt)}
        </small>
      </div>
      <h3 className="mem-card-title">{card.title}</h3>
      <p className="mem-card-body">{card.content}</p>
      <div className="mem-card-foot">
        <div className="mem-card-links">
          {card.packId && card.nodeId ? (
            <button
              type="button"
              className="mem-node-chip"
              title="打开该知识点的「我的笔记」"
              onClick={() => onOpenNodeNotes(card.packId!, card.nodeId!)}
            >
              {card.packTitle ? `${card.packTitle} · ` : ""}{card.nodeTitle || card.nodeId}
            </button>
          ) : (
            <span className="mem-global-tag">
              {card.kind === "preference" ? "全局约束" : "通用卡片"}
            </span>
          )}
        </div>
        <div className="mem-card-actions" role="group" aria-label={`操作卡片：${card.title}`}>
          {actions.primary && (
            <button type="button" className="mem-btn-sm" disabled={busy} onClick={() => onSetStatus(card, actions.primary!.nextStatus)}>
              {actions.primary.label}
            </button>
          )}
          <button type="button" className="mem-btn-sm" disabled={busy} onClick={() => onEdit(card)}>编辑</button>
          {actions.archive && (
            <button type="button" className="mem-btn-sm" disabled={busy} onClick={() => onSetStatus(card, actions.archive!.nextStatus)}>
              {actions.archive.label}
            </button>
          )}
          {confirming ? (
            <>
              <button type="button" className="mem-btn-sm is-danger" disabled={busy} onClick={() => onConfirmDelete(card.id)}>
                确认删除
              </button>
              <button type="button" className="mem-btn-sm" disabled={busy} onClick={onCancelDelete}>取消</button>
            </>
          ) : (
            <button type="button" className="mem-btn-sm is-danger-ghost" disabled={busy} onClick={() => onRequestDelete(card.id)}>
              删除
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

function MemoryWikiSection({
  wikis,
  onOpenNodeNotes,
}: {
  wikis: MemoryWikiSummary[];
  onOpenNodeNotes: (packId: string, nodeId: string) => void;
}) {
  if (wikis.length === 0) return null;
  return (
    <section className="mem-wiki-section" aria-label="个人 Wiki">
      <div className="mem-section-head">
        <h2>个人 Wiki</h2>
        <small>{wikis.length} 个知识点已记录个人笔记</small>
      </div>
      <div className="mem-wiki-grid">
        {wikis.map((wiki) => (
          <button
            key={`${wiki.packId}:${wiki.nodeId}`}
            type="button"
            className="mem-wiki-card"
            onClick={() => onOpenNodeNotes(wiki.packId, wiki.nodeId)}
          >
            <div className="mem-wiki-top">
              <strong>{wiki.nodeTitle}</strong>
              <small>{wiki.packTitle}</small>
            </div>
            <p className="mem-wiki-excerpt">{wiki.excerpt || "点击查看或整理个人 Wiki"}</p>
            <div className="mem-wiki-foot">
              <span className="mem-wiki-stat">关联卡片 {wiki.cardCount}</span>
              {wiki.activeMisconceptionCount > 0 && (
                <span className="mem-wiki-stat is-warn">待纠偏误区 {wiki.activeMisconceptionCount}</span>
              )}
              {wiki.legacy && (
                <span className="mem-wiki-legacy">历史合并笔记 · 打开保存或 AI 整理后生效检索</span>
              )}
              <small className="mem-wiki-date">{formatMemoryDate(wiki.updatedAt)}</small>
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}

function MemoryVaultToolbar({
  query, onQueryChange, effectiveGlobal, activeZoneTitle, onScopeZone, onScopeAll,
  filterTab, onSelectTab, counts, showCards, statusFilter, onStatusChange,
}: {
  query: string;
  onQueryChange: (next: string) => void;
  effectiveGlobal: boolean;
  activeZoneTitle: string;
  onScopeZone: () => void;
  onScopeAll: () => void;
  filterTab: FilterTab;
  onSelectTab: (next: FilterTab) => void;
  counts?: MemoryOverviewView["counts"];
  showCards: boolean;
  statusFilter: "" | MemoryStatus;
  onStatusChange: (next: "" | MemoryStatus) => void;
}) {
  return (
    <div className="mem-toolbar">
      <div className="mem-toolbar-row">
        <div className="mem-search-box">
          <input type="search" className="mem-search-input" aria-label="搜索记忆卡片与个人 Wiki"
            placeholder="搜索误区、关键词或个人笔记（支持中英文）…" value={query}
            onChange={(event) => onQueryChange(event.target.value)} />
          {query && (
            <button type="button" className="mem-search-clear" aria-label="清空搜索" onClick={() => onQueryChange("")}>×</button>
          )}
        </div>
        <div className="mem-scope-switch" role="group" aria-label="知识库范围">
          <button type="button" aria-pressed={!effectiveGlobal} onClick={onScopeZone}>
            当前专区 · {activeZoneTitle}
          </button>
          <button type="button" aria-pressed={effectiveGlobal} onClick={onScopeAll}>全部专区</button>
        </div>
      </div>
      <div className="mem-toolbar-row mem-filter-row">
        <div className="mem-filter-pills" role="group" aria-label="按类型筛选">
          {FILTER_TABS.map((tab) => (
            <button key={tab.id} type="button" className="mem-filter-pill" aria-pressed={filterTab === tab.id}
              onClick={() => onSelectTab(tab.id)}>
              {tab.label}
              {counts && tab.id === "all" && <span className="mem-pill-count">{counts.total}</span>}
              {counts && tab.id === "wiki" && <span className="mem-pill-count">{counts.wikiCount}</span>}
            </button>
          ))}
        </div>
        {showCards && filterTab !== "active_misconception" && (
          <select className="mem-status-select" aria-label="按状态筛选" value={statusFilter}
            onChange={(event) => onStatusChange(event.target.value as "" | MemoryStatus)}>
            <option value="">全部状态</option>
            <option value="active">生效中</option>
            {filterTab !== "preference" && <option value="resolved">已掌握</option>}
            <option value="archived">{filterTab === "preference" ? "已停用" : "已归档"}</option>
          </select>
        )}
      </div>
    </div>
  );
}

function MemoryEmptyState({
  debouncedQuery, onReset, onCreatePreference,
}: {
  debouncedQuery: string;
  onReset: () => void;
  onCreatePreference: () => void;
}) {
  return (
    <div className="mem-empty">
      <h3>{debouncedQuery ? "没有匹配的记忆卡片或个人 Wiki" : "还没有沉淀记忆卡片"}</h3>
      <p>
        {debouncedQuery
          ? "可以换个关键词，或切换到「全部专区」与「全部状态」再搜一次。"
          : "在学习过程中把易错点与核心直觉沉淀下来，后续跨章节提问时导师会自动衔接你的历史经验。"}
      </p>
      {!debouncedQuery && (
        <ul className="mem-empty-steps">
          <li>自测点评后，点击回复下方「存为误区卡片」记住高频错因。</li>
          <li>划选导师关键解释点击「存为记忆卡片」，或整理节点「个人 Wiki」。</li>
          <li>记录一条「学习约束」（如偏好对照案例），跨课程全局生效。</li>
        </ul>
      )}
      <div className="mem-empty-actions">
        {debouncedQuery ? (
          <button type="button" onClick={onReset}>重置筛选</button>
        ) : (
          <button type="button" className="primary" onClick={onCreatePreference}>新建学习约束卡</button>
        )}
      </div>
    </div>
  );
}

export function MemoryVault({ activeZone, activeZoneTitle, onOpenNodeNotes }: MemoryVaultProps) {
  const [scope, setScope] = useState<"zone" | "all">("zone");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [filterTab, setFilterTab] = useState<FilterTab>("all");
  const [statusFilter, setStatusFilter] = useState<"" | MemoryStatus>("");
  const [overview, setOverview] = useState<MemoryOverviewView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [draft, setDraft] = useState<MemoryCardDraft | null>(null);
  const [zoneNodes, setZoneNodes] = useState<MemoryNodeOption[]>([]);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 160);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let active = true;
    void api(`/knowledge/graph?pack=${encodeURIComponent(activeZone)}`)
      .then((g: GraphView) => {
        if (!active) return;
        setZoneNodes(g.nodes.map((node) => ({ packId: g.packId, nodeId: node.id, title: node.title })));
      })
      .catch(() => {
        if (active) setZoneNodes([]);
      });
    return () => { active = false; };
  }, [activeZone]);

  const effectiveGlobal = scope === "all" || filterTab === "preference";
  const effectiveKind: MemoryKind | undefined =
    filterTab === "active_misconception" ? "misconception"
      : filterTab === "insight" || filterTab === "qa" || filterTab === "preference" ? filterTab
        : undefined;
  const effectiveStatus: MemoryStatus | undefined =
    filterTab === "active_misconception" ? "active" : (statusFilter || undefined);

  const loadOverview = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    if (!effectiveGlobal && activeZone) params.set("packId", activeZone);
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (effectiveKind) params.set("kind", effectiveKind);
    if (effectiveStatus) params.set("status", effectiveStatus);
    const qs = params.toString();
    try {
      const data: MemoryOverviewView = await api(`/memory/overview${qs ? `?${qs}` : ""}`);
      if (loadSeqRef.current === seq) setOverview(data);
    } catch (cause) {
      if (loadSeqRef.current === seq) setError(errorMessage(cause, "读取我的知识库失败，请重试。"));
    } finally {
      if (loadSeqRef.current === seq) setLoading(false);
    }
  }, [activeZone, debouncedQuery, effectiveGlobal, effectiveKind, effectiveStatus]);

  useEffect(() => { void loadOverview(); }, [loadOverview]);

  async function patchCardStatus(card: MemoryCardView, nextStatus: MemoryStatus) {
    setBusyId(card.id);
    setActionError("");
    try {
      await api(`/memory/cards/${encodeURIComponent(card.id)}`, { status: nextStatus }, "PUT");
      await loadOverview();
    } catch (cause) {
      setActionError(errorMessage(cause, "更新卡片状态失败，请重试。"));
    } finally {
      setBusyId(null);
    }
  }

  async function deleteCard(id: string) {
    setBusyId(id);
    setActionError("");
    try {
      await api(`/memory/cards/${encodeURIComponent(id)}`, {}, "DELETE");
      setConfirmDeleteId(null);
      await loadOverview();
    } catch (cause) {
      setActionError(errorMessage(cause, "删除记忆卡片失败，请重试。"));
    } finally {
      setBusyId(null);
    }
  }

  const cards = overview?.cards ?? [];
  const wikis = overview?.wikis ?? [];
  const counts = overview?.counts;
  const showCards = filterTab !== "wiki";
  const showWikis = filterTab === "all" || filterTab === "wiki";
  const isEmpty = !loading && !error && (!showCards || cards.length === 0) && (!showWikis || wikis.length === 0);

  return (
    <section className="mem-vault" aria-label="我的知识库">
      <header className="mem-vault-head">
        <div>
          <h1>我的知识库</h1>
          <p className="mem-vault-sub">
            记忆卡片与个人 Wiki 仅保存在本机学习库，导出专区包时自动排除；提问时按需结合生效中的记忆。
          </p>
        </div>
        <button
          type="button"
          className="primary mem-create-btn"
          onClick={() => setDraft({ mode: "create", kind: "insight", title: "", content: "", source: "manual" })}
        >
          + 新建记忆卡片
        </button>
      </header>

      <MemoryVaultToolbar
        query={query}
        onQueryChange={setQuery}
        effectiveGlobal={effectiveGlobal}
        activeZoneTitle={activeZoneTitle}
        onScopeZone={() => { setScope("zone"); if (filterTab === "preference") setFilterTab("all"); }}
        onScopeAll={() => setScope("all")}
        filterTab={filterTab}
        onSelectTab={(tab) => {
          setFilterTab(tab);
          if (tab === "active_misconception" || (tab === "preference" && statusFilter === "resolved")) setStatusFilter("");
        }}
        counts={counts}
        showCards={showCards}
        statusFilter={statusFilter}
        onStatusChange={setStatusFilter}
      />

      {actionError && <p className="mem-error" role="alert">{actionError}</p>}
      {error && (
        <div className="mem-error-box" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => void loadOverview()}>重新加载</button>
        </div>
      )}
      {loading && !overview && <p className="mem-loading" role="status">正在加载我的知识库…</p>}

      {showCards && cards.length > 0 && (
        <section className="mem-cards-section" aria-label="记忆卡片">
          <div className="mem-section-head">
            <h2>记忆卡片</h2>
            <small>共 {cards.length} 条{effectiveGlobal && scope === "zone" ? "（学习约束全局生效）" : ""}</small>
          </div>
          <div className="mem-card-grid">
            {cards.map((card) => (
              <MemoryCardItem
                key={card.id}
                card={card}
                busyId={busyId}
                confirmDeleteId={confirmDeleteId}
                onSetStatus={(c, next) => void patchCardStatus(c, next)}
                onEdit={(c) => setDraft({
                  mode: "edit", cardId: c.id, title: c.title, content: c.content, kind: c.kind, status: c.status,
                  source: c.source, packId: c.packId, nodeId: c.nodeId, nodeTitle: c.nodeTitle,
                })}
                onRequestDelete={setConfirmDeleteId}
                onConfirmDelete={(id) => void deleteCard(id)}
                onCancelDelete={() => setConfirmDeleteId(null)}
                onOpenNodeNotes={onOpenNodeNotes}
              />
            ))}
          </div>
        </section>
      )}

      {showWikis && <MemoryWikiSection wikis={wikis} onOpenNodeNotes={onOpenNodeNotes} />}

      {isEmpty && (
        <MemoryEmptyState
          debouncedQuery={debouncedQuery}
          onReset={() => { setQuery(""); setScope("all"); setFilterTab("all"); setStatusFilter(""); }}
          onCreatePreference={() => setDraft({ mode: "create", kind: "preference", title: "", content: "", source: "manual" })}
        />
      )}

      <MemoryCardPopover
        draft={draft}
        nodeOptions={zoneNodes}
        onSaved={(saved) => {
          setDraft(null);
          if (!saved.packId && scope === "zone" && filterTab !== "preference") {
            setScope("all");
          } else {
            void loadOverview();
          }
        }}
        onClose={() => setDraft(null)}
      />
    </section>
  );
}
