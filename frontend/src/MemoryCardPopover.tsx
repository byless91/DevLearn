import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, errorMessage } from "./api";
import type { components } from "./schema";

export type MemoryCardView = components["schemas"]["MemoryCardView"];
export type MemoryKind = MemoryCardView["kind"];
export type MemoryStatus = MemoryCardView["status"];
export type MemorySource = MemoryCardView["source"];
export type KnowledgeHit = components["schemas"]["KnowledgeHit"];

export interface MemoryNodeOption {
  packId: string;
  nodeId: string;
  title: string;
}

export interface MemoryCardDraft {
  mode: "create" | "edit";
  cardId?: string;
  title: string;
  content: string;
  kind: MemoryKind;
  status?: MemoryStatus;
  source?: MemorySource;
  packId?: string | null;
  nodeId?: string | null;
  nodeTitle?: string | null;
  courseId?: string | null;
  stepId?: string | null;
}

export const MEMORY_KIND_ORDER: readonly MemoryKind[] = [
  "misconception",
  "insight",
  "qa",
  "preference",
];

export const MEMORY_KIND_LABELS: Record<MemoryKind, string> = {
  misconception: "误区纠偏",
  insight: "个人理解",
  qa: "问答摘记",
  preference: "学习约束",
};

export function memoryStatusLabel(kind: MemoryKind, status: MemoryStatus): string {
  if (kind === "misconception") {
    return status === "active" ? "待纠偏" : status === "resolved" ? "已掌握" : "已归档";
  }
  if (kind === "preference") {
    return status === "active" ? "生效中" : "已停用";
  }
  return status === "active" ? "生效中" : status === "resolved" ? "已掌握" : "已归档";
}

export interface MemoryCardActionSpec {
  primary?: { label: string; nextStatus: MemoryStatus };
  archive?: { label: string; nextStatus: MemoryStatus };
}

export function memoryCardActions(kind: MemoryKind, status: MemoryStatus): MemoryCardActionSpec {
  if (kind === "misconception") {
    return {
      primary: status === "archived"
        ? undefined
        : status === "resolved"
          ? { label: "重新激活", nextStatus: "active" }
          : { label: "标为已掌握", nextStatus: "resolved" },
      archive: {
        label: status === "archived" ? "恢复" : "归档",
        nextStatus: status === "archived" ? "active" : "archived",
      },
    };
  }
  if (kind === "preference") {
    return {
      primary: status === "active"
        ? { label: "停用", nextStatus: "archived" }
        : { label: "启用", nextStatus: "active" },
    };
  }
  return {
    primary: status === "resolved" ? { label: "重新激活", nextStatus: "active" } : undefined,
    archive: {
      label: status === "archived" ? "恢复" : "归档",
      nextStatus: status === "archived" ? "active" : "archived",
    },
  };
}

function statusOptionsForKind(kind: MemoryKind, current: MemoryStatus): { value: MemoryStatus; label: string }[] {
  if (kind === "preference") {
    return [
      { value: "active", label: "生效中（全局参与导师检索）" },
      { value: "archived", label: "已停用（暂不参与检索）" },
    ];
  }
  if (kind === "misconception") {
    return [
      { value: "active", label: "待纠偏（参与导师检索）" },
      { value: "resolved", label: "已掌握（仅保留复盘，不再主动注入）" },
      { value: "archived", label: "已归档（暂不参与检索）" },
    ];
  }
  return [
    { value: "active", label: "生效中（参与导师检索）" },
    ...(current === "resolved" ? [{ value: "resolved" as const, label: "已掌握（历史状态）" }] : []),
    { value: "archived", label: "已归档（暂不参与检索）" },
  ];
}

export const MEMORY_SOURCE_LABELS: Record<MemorySource, string> = {
  manual: "手动记录",
  self_test_review: "自测点评",
  tutor_selection: "划词摘记",
  tutor_reply: "导师回复",
  compaction: "工作记忆卡",
};

const MAX_TITLE_CHARS = 120;
const MAX_CONTENT_CHARS = 1000;

export function formatMemoryDate(iso?: string | null): string {
  if (!iso) return "";
  return iso.slice(0, 16).replace("T", " ");
}

export interface MemoryCardPopoverProps {
  draft: MemoryCardDraft | null;
  nodeOptions?: MemoryNodeOption[];
  fixedNode?: boolean;
  onSaved: (card: MemoryCardView) => void;
  onClose: () => void;
}

function MemoryNodeBindingField({
  isPref, fixedNode, draft, options, boundKey, resolvedNodeId, saving, onChangeBoundKey,
}: {
  isPref: boolean;
  fixedNode?: boolean;
  draft: MemoryCardDraft;
  options: MemoryNodeOption[];
  boundKey: string;
  resolvedNodeId: string | null;
  saving: boolean;
  onChangeBoundKey: (next: string) => void;
}) {
  if (isPref) {
    return (
      <p className="mem-form-hint">
        学习约束全局生效，无需绑定知识点；防泄题与安全边界优先级高于个人约束。
      </p>
    );
  }
  if (fixedNode && draft.packId && draft.nodeId) {
    return (
      <div className="mem-bound-readonly">
        <span>关联知识点</span>
        <strong>{draft.nodeTitle || draft.nodeId}</strong>
      </div>
    );
  }
  if (options.length > 0) {
    return (
      <label className="mem-field">
        <span>关联知识点（可选）</span>
        <select aria-label="关联知识点" disabled={saving} value={boundKey}
          onChange={(event) => onChangeBoundKey(event.target.value)}>
          <option value="">不绑定特定知识点（全局可检索）</option>
          {options.map((opt) => (
            <option key={`${opt.packId}::${opt.nodeId}`} value={`${opt.packId}::${opt.nodeId}`}>
              {opt.title}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (!boundKey) return null;
  return (
    <div className="mem-bound-readonly">
      <span>关联知识点</span>
      <strong>{draft.nodeTitle || resolvedNodeId}</strong>
      <button type="button" className="mem-link-btn" disabled={saving} onClick={() => onChangeBoundKey("")}>
        解除关联
      </button>
    </div>
  );
}

async function persistMemoryCard(
  draft: MemoryCardDraft,
  fields: {
    kind: MemoryKind; status: MemoryStatus; title: string; content: string;
    packId: string | null; nodeId: string | null;
  },
): Promise<MemoryCardView> {
  const isPref = fields.kind === "preference";
  if (draft.mode === "edit" && draft.cardId) {
    const body: components["schemas"]["MemoryCardUpdate"] = {
      kind: fields.kind, status: fields.status, title: fields.title, content: fields.content,
      packId: fields.packId, nodeId: fields.nodeId,
    };
    return api(`/memory/cards/${encodeURIComponent(draft.cardId)}`, body, "PUT");
  }
  const body: components["schemas"]["MemoryCardCreate"] = {
    kind: fields.kind, status: fields.status, source: draft.source ?? "manual",
    title: fields.title, content: fields.content, packId: fields.packId, nodeId: fields.nodeId,
    courseId: isPref ? null : (draft.courseId ?? null),
    stepId: isPref ? null : (draft.stepId ?? null),
  };
  return api("/memory/cards", body, "POST");
}

function MemoryCardForm({
  draft,
  nodeOptions,
  fixedNode,
  onSaved,
  onClose,
}: {
  draft: MemoryCardDraft;
  nodeOptions?: MemoryNodeOption[];
  fixedNode?: boolean;
  onSaved: (card: MemoryCardView) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<MemoryKind>(draft.kind);
  const [status, setStatus] = useState<MemoryStatus>(draft.status ?? "active");
  const [title, setTitle] = useState(draft.title.slice(0, MAX_TITLE_CHARS));
  const [content, setContent] = useState(draft.content.slice(0, MAX_CONTENT_CHARS));
  const [boundKey, setBoundKey] = useState(() =>
    draft.kind === "preference" || !draft.packId || !draft.nodeId
      ? ""
      : `${draft.packId}::${draft.nodeId}`,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    requestAnimationFrame(() => titleInputRef.current?.focus());
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [saving, onClose]);

  const isPref = kind === "preference";
  const options = nodeOptions ?? [];
  const selectedOption = options.find((item) => `${item.packId}::${item.nodeId}` === boundKey);
  const resolvedPackId = isPref
    ? null
    : selectedOption?.packId ?? (boundKey ? boundKey.split("::")[0] : null);
  const resolvedNodeId = isPref
    ? null
    : selectedOption?.nodeId ?? (boundKey ? boundKey.split("::")[1] : null);

  function chooseKind(next: MemoryKind) {
    setKind(next);
    setError("");
    if (next === "preference") {
      setBoundKey("");
      if (status === "resolved") setStatus("archived");
    } else if (!boundKey && draft.packId && draft.nodeId) {
      setBoundKey(`${draft.packId}::${draft.nodeId}`);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const cleanTitle = title.trim();
    const cleanContent = content.trim();
    if (!cleanTitle) {
      setError("请填写卡片标题。");
      return;
    }
    if (!cleanContent) {
      setError("请填写卡片正文。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const saved = await persistMemoryCard(draft, {
        kind, status, title: cleanTitle, content: cleanContent,
        packId: resolvedPackId, nodeId: resolvedNodeId,
      });
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause, "保存记忆卡片失败，请重试。"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="app-dialog-backdrop mem-dialog-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div
        className="app-dialog mem-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={draft.mode === "edit" ? "编辑记忆卡片" : "保存为记忆卡片"}
      >
        <header className="app-dialog-header">
          <h2>{draft.mode === "edit" ? "编辑记忆卡片" : "保存为记忆卡片"}</h2>
          <button type="button" disabled={saving} onClick={onClose}>关闭</button>
        </header>
        <form className="mem-dialog-form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="mem-kind-row" role="group" aria-label="记忆卡片类型">
            {MEMORY_KIND_ORDER.map((item) => (
              <button
                key={item}
                type="button"
                className="mem-kind-pill"
                data-kind={item}
                aria-pressed={kind === item}
                disabled={saving}
                onClick={() => chooseKind(item)}
              >
                {MEMORY_KIND_LABELS[item]}
              </button>
            ))}
          </div>

          <MemoryNodeBindingField
            isPref={isPref}
            fixedNode={fixedNode}
            draft={draft}
            options={options}
            boundKey={boundKey}
            resolvedNodeId={resolvedNodeId}
            saving={saving}
            onChangeBoundKey={setBoundKey}
          />

          <label className="mem-field">
            <span className="mem-field-head">
              <span>标题</span>
              <small className="mem-counter">{title.length} / {MAX_TITLE_CHARS}</small>
            </span>
            <input
              ref={titleInputRef}
              type="text"
              required
              maxLength={MAX_TITLE_CHARS}
              disabled={saving}
              placeholder="用一句话概括误区、核心直觉或学习约定"
              value={title}
              onChange={(event) => { setTitle(event.target.value); setError(""); }}
            />
          </label>

          <label className="mem-field">
            <span className="mem-field-head">
              <span>内容</span>
              <small className="mem-counter">{content.length} / {MAX_CONTENT_CHARS}</small>
            </span>
            <textarea
              rows={5}
              required
              maxLength={MAX_CONTENT_CHARS}
              disabled={saving}
              placeholder="记录具体错因、判断条件或复盘要点（仅存本机，不随专区包导出）"
              value={content}
              onChange={(event) => { setContent(event.target.value); setError(""); }}
            />
          </label>

          {draft.mode === "edit" && (
            <label className="mem-field">
              <span>状态</span>
              <select
                aria-label="卡片状态"
                disabled={saving}
                value={kind === "preference" && status === "resolved" ? "archived" : status}
                onChange={(event) => setStatus(event.target.value as MemoryStatus)}
              >
                {statusOptionsForKind(kind, status).map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>
          )}

          {error && <p className="mem-error" role="alert">{error}</p>}

          <div className="actions mem-dialog-actions">
            <button type="button" disabled={saving} onClick={onClose}>取消</button>
            <button type="submit" className="primary" disabled={saving}>
              {saving ? "保存中…" : draft.mode === "edit" ? "保存修改" : "保存卡片"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function MemoryCardPopover({ draft, nodeOptions, fixedNode, onSaved, onClose }: MemoryCardPopoverProps) {
  if (!draft) return null;
  const formKey = `${draft.mode}:${draft.cardId ?? "new"}:${draft.kind}:${draft.packId ?? ""}:${draft.nodeId ?? ""}:${draft.title.slice(0, 24)}`;
  return (
    <MemoryCardForm
      key={formKey}
      draft={draft}
      nodeOptions={nodeOptions}
      fixedNode={fixedNode}
      onSaved={onSaved}
      onClose={onClose}
    />
  );
}
