/**
 * 回合回滚（8.3）：把对话退回到某一轮提问之前。
 *
 * 不删历史：事件流是审计账本，回滚只追加一条 messages_replace + ui_replace，
 * 重建时以后者为准。回合边界由 PUT 写入的 `turn` 事件提供（turnId / messageStart / uiStart）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { jsonError, requireUser } from "../../../../../lib/auth";
import { enforceRateLimit } from "../../../../../lib/rate-limit";
import {
  appendThreadEvents,
  readThreadEvents,
} from "../../../../../xiaoluo-brain/lib/brain/event-log";
import { planTurnRevert } from "../../../../../xiaoluo-brain/lib/brain/turn-revert";

const DATA_DIR = path.join(process.cwd(), ".data", "brain-chat");

function snapshotPath(user: { id: string }, conversationId: string) {
  const safe = encodeURIComponent(conversationId).replace(/[^A-Za-z0-9._-]/g, "_");
  const owner = user.id.replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(DATA_DIR, owner + "__" + safe + ".json");
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  try {
    const user = await requireUser(request);
    const { conversationId } = await params;
    if (!conversationId.trim()) {
      return Response.json({ error: "conversationId 必填" }, { status: 400 });
    }
    await enforceRateLimit({ subject: user.id, route: "brain:chat-revert", max: 30, windowMs: 60_000 });

    let body: { toTurnId?: unknown };
    try {
      body = (await request.json()) as { toTurnId?: unknown };
    } catch {
      return Response.json({ error: "请求必须是合法 JSON" }, { status: 400 });
    }
    const toTurnId = Number(body.toTurnId);
    if (!Number.isInteger(toTurnId) || toTurnId < 1) {
      return Response.json({ error: "toTurnId 必须是正整数" }, { status: 400 });
    }

    const { events } = await readThreadEvents(user.id, conversationId);
    const plan = planTurnRevert(events, toTurnId);
    if (!plan.ok) {
      return Response.json({ error: plan.error }, { status: 409 });
    }
    const { messages, uiMessages } = plan;

    await appendThreadEvents(user.id, conversationId, [
      { type: "messages_replace", payload: { items: messages, reason: "revert", revertedToTurn: plan.toTurnId } },
      { type: "ui_replace", payload: { items: uiMessages, revertedToTurn: plan.toTurnId } },
      { type: "meta", payload: { revertedToTurn: plan.toTurnId } },
    ]);

    // 快照同步截断：下一次 PUT 用它的 messages 长度算新回合的 messageStart，
    // 不截就会把已回滚的消息重新算进边界里。
    const file = snapshotPath(user, conversationId);
    let snapshot: Record<string, unknown> = {};
    try {
      snapshot = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    } catch {
      snapshot = {};
    }
    const nextSnapshot = {
      ...snapshot,
      version: 1,
      conversationId,
      messages,
      usedTokens: plan.usedTokens,
      interrupted: false,
      lastTurnId: plan.lastTurnId,
      uiMessages: undefined,
      savedAt: Date.now(),
    };
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(file, JSON.stringify(nextSnapshot), "utf8");

    return Response.json({
      ok: true,
      conversationId,
      revertedToTurn: plan.toTurnId,
      lastTurnId: plan.lastTurnId,
      messages,
      uiMessages,
      usedTokens: plan.usedTokens,
      snapshot: nextSnapshot,
    });
  } catch (error) {
    return jsonError(error, "回合回滚失败");
  }
}

