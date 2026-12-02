import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import type { GraphMentorContext } from "./Graph";
import type { NodeMentorContext } from "./NodeStudy";
import type { ProjectDigest } from "./ResourceLinks";
import type { components } from "./schema";

const tutorMarkdownElements = [
  "p", "strong", "em", "code", "pre", "ul", "ol", "li", "blockquote", "h3", "h4", "br", "hr",
];

export type TutorReply = components["schemas"]["State"];
export type TutorTurn = {
  runId: string;
  question?: string;
  reply: TutorReply;
};

export interface TutorThreadProps {
  threadKey: string;
  turns: TutorTurn[];
  showingGraph: boolean;
  graphContext?: GraphMentorContext;
  nodeContext?: NodeMentorContext;
  offlineOnly: boolean;
  projectDigest?: ProjectDigest | null;
  courseQuestion?: string;
  chapterObjective?: string;
  busy: boolean;
  canSend: boolean;
  labels: Record<TutorReply["status"], string>;
  failures: Record<string, string>;
  onQuickAsk: (question: string) => void;
  onExplainRelation: (relation: components["schemas"]["RelationRef"]) => void;
  onApprove: (runId: string, callId: string, allow: boolean) => void;
  onProposal: (id: string) => void;
}

function buildQuickPrompts(
  courseQuestion: string | undefined,
  offlineOnly: boolean,
  projectDigest?: ProjectDigest | null,
  nodeContext?: NodeMentorContext,
): string[] {
  const candidates: string[] = [];
  if (projectDigest && projectDigest.files.length > 0) {
    candidates.push(
      "帮我梳理这个项目的核心目录和入口调用链",
      "这个项目最关键的配置或模块边界在哪里？",
    );
  }
  if (nodeContext) {
    candidates.push(
      `用大白话讲清「${nodeContext.title}」解决什么问题`,
      `「${nodeContext.title}」在工程实践里最容易踩哪些坑？`,
    );
  }
  if (courseQuestion?.trim()) candidates.push(courseQuestion.trim());
  if (!nodeContext) {
    candidates.push(
      offlineOnly ? "这一章应该先核对原稿里的哪条关键信息？" : "帮我拆解这一步的检查思路",
      offlineOnly ? "怎么判断我的结论有足够原文依据？" : "我的实现最容易漏掉哪一点？",
    );
  }
  return Array.from(new Set(candidates)).slice(0, 3);
}

export function TutorThread({
  threadKey,
  turns,
  showingGraph,
  graphContext,
  nodeContext,
  offlineOnly,
  projectDigest,
  courseQuestion,
  busy,
  canSend,
  labels,
  failures,
  onQuickAsk,
  onExplainRelation,
  onApprove,
  onProposal,
}: TutorThreadProps) {
  const [showEarlier, setShowEarlier] = useState(false);
  const logRef = useRef<HTMLElement>(null);
  const latest = turns[turns.length - 1];

  useEffect(() => {
    setShowEarlier(false);
  }, [threadKey]);

  useEffect(() => {
    const el = logRef.current;
    if (!el || turns.length === 0) return;
    el.scrollTop = el.scrollHeight;
  }, [turns.length, latest?.reply.text, latest?.reply.status, latest?.reply.pending]);

  const RECENT_VISIBLE_TURNS = 6;
  const earlierTurns = turns.length > RECENT_VISIBLE_TURNS ? turns.slice(0, -RECENT_VISIBLE_TURNS) : [];
  const recentTurns = turns.length > RECENT_VISIBLE_TURNS ? turns.slice(-RECENT_VISIBLE_TURNS) : turns;
  const quickPrompts = buildQuickPrompts(courseQuestion, offlineOnly, projectDigest, nodeContext);

  function renderTurn(turn: TutorTurn, isLatest: boolean) {
    const visible = turn.reply;
    const relation = visible.context.relation;
    return (
      <div className="tutor-turn" key={turn.runId} data-latest={isLatest || undefined}>
        {turn.question && (
          <div className="tutor-user-bubble">
            <span className="tutor-role">你</span>
            <p>{turn.question}</p>
          </div>
        )}
        <div className="tutor-card">
          <div className="tutor-card-head">
            <span className="tutor-role">导师</span>
            <small className="tutor-status-meta">
              {visible.mode === "real" ? "DoCode" : "模拟"} · {labels[visible.status]}
            </small>
          </div>
          {relation && <h3>{relation.source.title} · {relation.label} → {relation.target.title}</h3>}
          {visible.text && (
            <div className="tutor-response">
              <Markdown skipHtml unwrapDisallowed allowedElements={tutorMarkdownElements}>
                {visible.text}
              </Markdown>
            </div>
          )}
          {visible.execution?.model && <small>本次模型 {visible.execution.model}</small>}
          {visible.execution?.skillVersion && <small>分级提示 Skill {visible.execution.skillVersion}</small>}
          {visible.mode === "real" && (
            <small>
              成本 {visible.metrics.cost ?? "未知"}
              {!visible.metrics.usage && " · 用量未知"}
            </small>
          )}
          {visible.proposal && visible.status === "completed" && (
            <button type="button" onClick={() => onProposal(visible.proposal!)}>查看修改提案</button>
          )}
          {relation && (
            <ul className="graph-sources">
              {relation.citations.map((source) => (
                <li key={source.url}>
                  <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
                  <small>{source.version}</small>
                </li>
              ))}
            </ul>
          )}
          {visible.reason && <p className="tutor-reason">{failures[visible.reason] ?? visible.reason}</p>}
          {visible.tool && (
            <small>
              工具 · {String(visible.tool.name)} ·{" "}
              {visible.tool.stage === "tool_execution_end"
                ? "已结束"
                : visible.status === "failed" || visible.status === "cancelled"
                  ? "已中断"
                  : "执行中"}
            </small>
          )}
          {(visible.metrics.totalMs !== null || visible.metrics.usage) && (
            <details className="run-details">
              <summary>调用详情</summary>
              {visible.metrics.totalMs !== null && (
                <small>
                  总耗时 {visible.metrics.totalMs} ms · 首段 {visible.metrics.firstTokenMs ?? "—"} ms
                </small>
              )}
              {visible.metrics.usage && (
                <small>
                  输入 {visible.metrics.usage.input} · 输出 {visible.metrics.usage.output} tokens
                </small>
              )}
            </details>
          )}
        </div>
        {isLatest && visible.pending && (
          <div className="tutor-approval" role="group" aria-labelledby="tutor-approval-question">
            <p id="tutor-approval-question">允许读取本步练习反馈？</p>
            {[true, false].map((allow) => (
              <button
                key={String(allow)}
                type="button"
                onClick={() => onApprove(visible.runId, visible.pending!, allow)}
              >
                {allow ? "允许一次" : "拒绝"}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="history" ref={logRef} aria-live="polite">
      {turns.length > 0 ? (
        <div className="tutor-thread">
          {earlierTurns.length > 0 && (
            <div className="tutor-earlier">
              <button
                type="button"
                className="tutor-earlier-toggle"
                aria-expanded={showEarlier}
                onClick={() => setShowEarlier(!showEarlier)}
              >
                {showEarlier ? "收起较早对话" : `查看较早的 ${earlierTurns.length} 轮对话`}
              </button>
              {showEarlier && (
                <div className="tutor-earlier-list">
                  {earlierTurns.map((turn) => renderTurn(turn, false))}
                </div>
              )}
            </div>
          )}
          {recentTurns.map((turn, idx) => renderTurn(turn, idx === recentTurns.length - 1))}
        </div>
      ) : showingGraph && graphContext && graphContext.relations.length > 0 ? (
        <section className="tutor-graph-prompts" aria-label="当前节点推荐关系提问">
          <small className="tutor-graph-eyebrow">当前节点 · {graphContext.nodeTypeLabel}</small>
          <h3>{graphContext.nodeTitle}</h3>
          <p className="tutor-graph-hint">点击一条直接关系，由导师结合证据说明方向与依据：</p>
          <div className="tutor-graph-actions">
            {graphContext.relations.map((item) => (
              <button
                key={item.id}
                type="button"
                className="tutor-graph-prompt"
                disabled={busy || !canSend}
                onClick={() => onExplainRelation({
                  id: item.id,
                  graphVersion: item.graphVersion,
                  ...(item.graphId ? { graphId: item.graphId } : {}),
                })}
              >
                向导师询问：{item.sourceTitle} · {item.label} → {item.targetTitle}
              </button>
            ))}
          </div>
        </section>
      ) : !showingGraph && quickPrompts.length > 0 ? (
        <section className="tutor-quick-prompts" aria-label="快捷提问">
          <small className="tutor-graph-eyebrow">快速开始</small>
          <p className="tutor-graph-hint">
            {nodeContext
              ? "围绕当前知识点自由提问，或先点下面任一问题："
              : offlineOnly
                ? "可选中原稿片段后提问，或直接点下面任一问题："
                : "可选中代码后提问，或先从一个问题开始："}
          </p>
          <div className="tutor-graph-actions">
            {quickPrompts.map((item) => (
              <button
                key={item}
                type="button"
                className="tutor-graph-prompt"
                disabled={busy || !canSend}
                onClick={() => onQuickAsk(item)}
              >
                {item}
              </button>
            ))}
          </div>
        </section>
      ) : (
        <p className="tutor-empty">
          {showingGraph
            ? "在图谱详情选择一条关系，向导师询问它的方向和依据。"
            : offlineOnly
              ? "可以选中原稿中的一条记录，向导师核对当前章节。"
              : "选择练习代码，向导师询问当前步骤。"}
        </p>
      )}
    </section>
  );
}

export interface TutorContextBarProps {
  file?: string;
  chapterNumber?: number;
  title?: string;
  selection: string;
  nodeContext?: NodeMentorContext;
  projectDigest?: ProjectDigest | null;
  onClearSelection?: () => void;
}

export function TutorContextBar({
  file,
  chapterNumber,
  title,
  selection,
  nodeContext,
  projectDigest,
  onClearSelection,
}: TutorContextBarProps) {
  const trimmed = selection.trim();
  const lines = trimmed ? selection.split(/\r?\n/).length : 0;
  const chars = trimmed ? [...trimmed].length : 0;
  const stepLabel = chapterNumber !== undefined && chapterNumber >= 0
    ? `第 ${chapterNumber + 1} 章`
    : title ?? "当前步骤";
  const fileLabel = file || "当前文件";

  return (
    <div className="tutor-context-bar" aria-label="当前提问上下文">
      {nodeContext ? (
        <span className="tutor-context-chip">
          知识点 · {nodeContext.title}
        </span>
      ) : trimmed ? (
        <span className="tutor-context-chip is-selection">
          <span>{fileLabel} · 已选 {lines} 行（{chars} 字）</span>
          {onClearSelection && (
            <button
              type="button"
              className="tutor-context-clear"
              aria-label="清除代码选区"
              title="清除代码选区"
              onClick={onClearSelection}
            >
              ×
            </button>
          )}
        </span>
      ) : (
        <span className="tutor-context-chip">
          {fileLabel} · {stepLabel}
        </span>
      )}
      {projectDigest && (
        <span className="tutor-context-chip is-project" title={projectDigest.sourceRef}>
          项目已读 · {projectDigest.files.length} 文件
        </span>
      )}
    </div>
  );
}
