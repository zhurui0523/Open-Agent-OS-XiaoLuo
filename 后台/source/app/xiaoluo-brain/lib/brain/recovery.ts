/**
 * 会话损坏修复与幂等恢复（P0-5）。
 *
 * 解决三类问题：
 *  1. 中断回合修复：快照 interrupted=true 但事件流里没有落 meta，GET 重建会丢掉中断标记 → 自动补一条恢复 meta；
 *  2. 重复提交去重：同一 turnId / 幂等键重复 PUT，不再重复写 turn / 恢复事件；
 *  3. 断点投影：给出 completed / interrupted / running 状态与可恢复起点，避免出现永远 running。
 *
 * 纯函数模块，不依赖存储；由 chat 存档路由调用，可独立做回归测试。
 */
import type { ThreadEvent } from "./event-log";
import {
  buildToolRecoveryPlan,
  hasToolRecoveryMeta,
  summarizeToolRecovery,
  toolRecoveryMeta,
  type ToolRecoveryItem,
  type ToolRecoverySummary,
} from "./tool-recovery";

export type RecoveryStatus = "completed" | "interrupted" | "running";

export interface RecoverySnapshot {
  interrupted?: boolean;
  lastTurnId?: number;
  messages?: unknown[];
  uiMessages?: unknown[];
}

export interface RecoveryState {
  status: RecoveryStatus;
  lastTurnId: number;
  interrupted: boolean;
  /** 最近一个回合事件的起点，用于中断后续跑/回滚定位 */
  resumePoint: { messageCount: number; uiCount: number } | null;
  /** 事件流已记录恢复标记的回合 */
  recoveredTurnId: number | null;
  /** P1-1：未收口的工具调用（TOOL_NOT_STARTED / TOOL_OUTCOME_UNKNOWN） */
  pendingTools: ToolRecoveryItem[];
  toolRecovery: ToolRecoverySummary;
}

type Draft = {
  type: "messages_append" | "messages_replace" | "meta" | "ui_replace" | "ui_upsert" | "turn" | "tool";
  payload: Record<string, unknown>;
};

function lastTurnEvent(events: ThreadEvent[]): ThreadEvent | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].type === "turn") return events[i];
  }
  return null;
}

function lastMeta(events: ThreadEvent[]): ThreadEvent | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].type === "meta") return events[i];
  }
  return null;
}

/** 从事件流 + 快照投影恢复状态 */
export function projectRecoveryState(events: ThreadEvent[], snapshot?: RecoverySnapshot | null): RecoveryState {
  let lastTurnId = 0;
  let recoveredTurnId: number | null = null;
  let interrupted = false;
  for (const event of events) {
    if (event.type === "turn") {
      const turnId = Number(event.payload.turnId);
      if (Number.isFinite(turnId) && turnId > lastTurnId) lastTurnId = turnId;
      if (event.payload.recovered === true) recoveredTurnId = lastTurnId;
    }
    if (event.type === "meta") {
      if (typeof event.payload.interrupted === "boolean") interrupted = event.payload.interrupted;
      if (event.payload.recovered === true && typeof event.payload.recoveredTurnId === "number") {
        recoveredTurnId = event.payload.recoveredTurnId;
      }
    }
  }
  if (typeof snapshot?.lastTurnId === "number" && snapshot.lastTurnId > lastTurnId) lastTurnId = snapshot.lastTurnId;
  const snapshotInterrupted = snapshot?.interrupted === true;
  if (snapshotInterrupted) interrupted = true;
  const turnEvent = lastTurnEvent(events);
  const resumePoint =
    turnEvent && typeof turnEvent.payload.messageStart === "number"
      ? {
          messageCount: Number(turnEvent.payload.messageStart) || 0,
          uiCount: typeof turnEvent.payload.uiStart === "number" ? Number(turnEvent.payload.uiStart) : 0,
        }
      : null;
  const lastMessage = Array.isArray(snapshot?.messages) ? snapshot.messages[snapshot.messages.length - 1] : undefined;
  const lastRole =
    lastMessage && typeof lastMessage === "object" ? (lastMessage as { role?: unknown }).role : undefined;
  // 快照中断且最后一条是用户消息 → 视为中断在等模型/执行中；否则视为已完成
  let status: RecoveryStatus;
  if (snapshotInterrupted) {
    status = "interrupted";
  } else if (snapshot?.interrupted === false) {
    status = lastRole === "user" && events.length > 0 ? "running" : "completed";
  } else if (interrupted) {
    status = "interrupted";
  } else if (lastRole === "user" && events.length > 0) {
    status = "running";
  } else {
    status = "completed";
  }
  const pendingTools = buildToolRecoveryPlan(events);
  return {
    status,
    lastTurnId,
    interrupted,
    resumePoint,
    recoveredTurnId,
    pendingTools,
    toolRecovery: summarizeToolRecovery(pendingTools),
  };
}

/** 生成中断恢复所需补写的 meta 事件（幂等：同一回合只补一次） */
export function buildRecoveryDrafts(
  events: ThreadEvent[],
  snapshot?: RecoverySnapshot | null,
  options: { now?: number } = {},
): Draft[] {
  const now = options.now ?? Date.now();
  const drafts: Draft[] = [];
  const state = projectRecoveryState(events, snapshot);
  if (snapshot?.interrupted) {
    const alreadyRecovered = state.recoveredTurnId !== null && state.recoveredTurnId === state.lastTurnId;
    const latest = lastMeta(events);
    const latestMatches =
      latest &&
      latest.payload.recovered === true &&
      latest.payload.recoveredTurnId === state.lastTurnId &&
      latest.payload.interrupted === true;
    if (!alreadyRecovered && !latestMatches) {
      drafts.push({
        type: "meta",
        payload: {
          interrupted: true,
          recovered: true,
          recoveredTurnId: state.lastTurnId,
          recoveredAt: now,
          recoveryReason: "interrupted_turn",
        },
      });
    }
  }
  // P1-1：工具级恢复摘要。同一批未解决 toolCallId 只补记一次，已解决后出现新欠账才会再写。
  const toolDraft = toolRecoveryMeta(state.pendingTools, now);
  if (toolDraft) {
    const key = typeof toolDraft.payload.toolRecoveryKey === "string" ? toolDraft.payload.toolRecoveryKey : "";
    if (key && !hasToolRecoveryMeta(events, key)) drafts.push(toolDraft);
  }
  return drafts;
}

/** 幂等键是否已写入事件流（meta / turn payload 均可） */
export function hasIdempotencyKey(events: ThreadEvent[], key: string): boolean {
  const target = key.trim();
  if (!target) return false;
  return events.some(
    (event) =>
      (event.type === "meta" || event.type === "turn") &&
      typeof event.payload.idempotencyKey === "string" &&
      event.payload.idempotencyKey === target,
  );
}

/** 过滤重复草稿：重复 turnId / 重复恢复 meta 不重复写 */
export function dedupeThreadDrafts(events: ThreadEvent[], drafts: Draft[]): Draft[] {
  const seenTurnIds = new Set<number>();
  const seenRecoveredTurnIds = new Set<unknown>();
  for (const event of events) {
    if (event.type === "turn" && typeof event.payload.turnId === "number") seenTurnIds.add(event.payload.turnId);
    if (event.type === "meta" && event.payload.recovered === true) {
      seenRecoveredTurnIds.add(event.payload.recoveredTurnId);
    }
  }
  const out: Draft[] = [];
  for (const draft of drafts) {
    if (draft.type === "turn") {
      const turnId = draft.payload.turnId;
      if (typeof turnId === "number") {
        if (seenTurnIds.has(turnId)) continue;
        seenTurnIds.add(turnId);
      }
    }
    if (draft.type === "meta" && draft.payload.recovered === true) {
      const turnId = draft.payload.recoveredTurnId;
      if (seenRecoveredTurnIds.has(turnId)) continue;
      seenRecoveredTurnIds.add(turnId);
    }
    out.push(draft);
  }
  return out;
}