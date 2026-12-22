/**
 * 回合回滚的纯计划函数（8.3）：只读事件流，算出“回滚到第 N 轮之前”该保留什么。
 * 不碰磁盘、不碰 HTTP：路由与测试共用同一份判定。
 */
import { rebuildThread, type ThreadEvent } from "./event-log";

export type TurnRevertPlan =
  | {
      ok: true;
      /** 保留的内核消息 */
      messages: unknown[];
      /** 保留的 UI 消息（按 turnId 过滤，不依赖数组下标） */
      uiMessages: unknown[];
      usedTokens: number;
      /** 回滚后最后一个回合号（= toTurnId - 1） */
      lastTurnId: number;
      /** 被回滚掉的第一个回合 */
      toTurnId: number;
    }
  | { ok: false; error: string };

export function planTurnRevert(events: ThreadEvent[], toTurnId: number): TurnRevertPlan {
  if (!Number.isInteger(toTurnId) || toTurnId < 1) {
    return { ok: false, error: "toTurnId 必须是正整数" };
  }
  const rebuilt = rebuildThread(events);
  if (!events.length) {
    return { ok: false, error: "这条对话还没有回合记录" };
  }
  if (toTurnId > rebuilt.lastTurnId) {
    if (rebuilt.lastTurnId === 0) {
      return { ok: false, error: "旧线程没有回合边界，无法回滚；先在这条对话里发一条新消息完成迁移" };
    }
    return { ok: false, error: `对话只到第 ${rebuilt.lastTurnId} 轮，不能回滚到第 ${toTurnId} 轮` };
  }
  const boundary = events.find((event) => event.type === "turn" && event.payload.turnId === toTurnId);
  if (!boundary) {
    return { ok: false, error: "旧线程没有回合边界，无法回滚；先在这条对话里发一条新消息完成迁移" };
  }
  // 压缩会重排消息下标，回合边界里的 messageStart 不再可信：不猜，直接拒绝
  const compactedAfter = events.some(
    (event) => event.type === "messages_replace" && event.seq > boundary.seq,
  );
  if (compactedAfter) {
    return { ok: false, error: "这段历史已压缩，回合边界已失效，无法精确回滚" };
  }
  const messageStart = Number(boundary.payload.messageStart);
  if (!Number.isInteger(messageStart) || messageStart < 0) {
    return { ok: false, error: "回合边界损坏（messageStart 非法）" };
  }
  const messages = rebuilt.messages.slice(0, Math.min(messageStart, rebuilt.messages.length));
  const uiMessages = rebuilt.uiMessages.filter((item) => {
    if (!item || typeof item !== "object") return true;
    const turnId = (item as { turnId?: unknown }).turnId;
    return typeof turnId !== "number" || turnId < toTurnId;
  });
  return {
    ok: true,
    messages,
    uiMessages,
    usedTokens: rebuilt.usedTokens,
    lastTurnId: toTurnId - 1,
    toTurnId,
  };
}
