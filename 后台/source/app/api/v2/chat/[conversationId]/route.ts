/**
 * Xiaoluo brain chat persistence (roadmap item 7): ChatStore over HTTP.
 * Contract with xiaoluo-brain/lib/brain/api.ts (HttpChatStore):
 *   GET /api/v2/chat/{conversationId}  -> ChatPersistence JSON, 404 = no snapshot
 *   PUT /api/v2/chat/{conversationId}  <- ChatPersistence JSON
 * 存储分两层（P1-3）：
 *   - 快照 JSON：读路径加速，整份覆盖写；
 *   - 事件流 JSONL：append-only 事实来源，快照缺失/半份时从这里重建线程。
 */

import fs from "node:fs/promises";
import path from "node:path";
import { jsonError, requireUser } from "../../../../lib/auth";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import {
  appendThreadEvents,
  diffSnapshotEvents,
  readThreadEvents,
  rebuildThread,
} from "../../../../xiaoluo-brain/lib/brain/event-log";
import { recordThreadSnapshot } from "../../../../lib/brain-state-store";
import {
  buildRecoveryDrafts,
  dedupeThreadDrafts,
  hasIdempotencyKey,
  projectRecoveryState,
} from "../../../../xiaoluo-brain/lib/brain/recovery";

const DATA_DIR = path.join(process.cwd(), ".data", "brain-chat");
const MAX_BODY_BYTES = 512 * 1024;

function snapshotPath(user: { id: string }, conversationId: string) {
  const safe = encodeURIComponent(conversationId).replace(/[^A-Za-z0-9._-]/g, "_");
  const owner = user.id.replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(DATA_DIR, owner + "__" + safe + ".json");
}

async function readSnapshot(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return null;
  }
}
export async function GET(
  request: Request,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  try {
    const user = await requireUser(request);
    const { conversationId } = await params;
    if (!conversationId.trim()) {
      return Response.json({ error: "conversationId 必填" }, { status: 400 });
    }
    await enforceRateLimit({ subject: user.id, route: "brain:chat-store", max: 240, windowMs: 60_000 });
    const primaryFile = snapshotPath(user, conversationId);
    let text = await readSnapshot(primaryFile);
    // 一次性迁移：早期页签把同一工作任务写成 canvasId 的旧线程，现在统一按 taskId。
    // 只读当前用户自己的文件；快照里 conversationId 改成新 id，旧线程从此不再分叉。
    const adoptFrom = new URL(request.url).searchParams.get("adoptFrom")?.trim();
    if (
      !text &&
      adoptFrom &&
      adoptFrom !== conversationId &&
      adoptFrom.length <= 200
    ) {
      const legacyText = await readSnapshot(snapshotPath(user, adoptFrom));
      if (legacyText) {
        try {
          const legacy = JSON.parse(legacyText) as Record<string, unknown>;
          legacy.conversationId = conversationId;
          text = JSON.stringify(legacy);
          await fs.mkdir(DATA_DIR, { recursive: true });
          await fs.writeFile(primaryFile, text, "utf8");
        } catch {
          text = null;
        }
      }
    }
    // 事件流是消息与 UI 的唯一事实源；快照只补 Agent 侧状态（goal / 断点账 / pendingAsk）。
    // 以前「快照合法就直接返回」会让快照与事件流各说一套，崩在两次写之间还会返回旧消息。
    let snapshot: Record<string, unknown> | null = null;
    if (text) {
      try {
        snapshot = JSON.parse(text) as Record<string, unknown>;
      } catch {
        snapshot = null; // 半份快照：只当没有，不交给前端
      }
    }
    const { events, recovered } = await readThreadEvents(user.id, conversationId);
    if (events.length) {
      const rebuilt = rebuildThread(events);
      const body: Record<string, unknown> = {
        ...(snapshot ?? {}),
        version: 1,
        conversationId,
        messages: rebuilt.messages,
        usedTokens: rebuilt.usedTokens,
        interrupted: rebuilt.interrupted,
        rebuiltFromEvents: true,
        recovered,
        recovery: projectRecoveryState(events, snapshot as { interrupted?: boolean; lastTurnId?: number; messages?: unknown[] } | null),
        revertReady: events.some((event) => event.type === "turn"),
      };
      // 只有事件流真的记过 UI 才用它覆盖快照；旧线程还没播种时保留快照里的消息流，
      // 等下一次 PUT 自动补一条 ui_replace 完成迁移。
      if (rebuilt.uiEventCount > 0) {
        body.uiMessages = rebuilt.uiMessages;
        body.uiFromEvents = true;
      } else {
        body.uiFromEvents = false;
      }
      if (rebuilt.lastCode !== undefined) body.lastCode = rebuilt.lastCode;
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    }
    if (snapshot) {
      return new Response(JSON.stringify(snapshot), { headers: { "content-type": "application/json" } });
    }
    return Response.json({ error: "无存档" }, { status: 404 });
  } catch (error) {
    return jsonError(error, "读取小逻对话存档失败");
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  try {
    const user = await requireUser(request);
    const { conversationId } = await params;
    if (!conversationId.trim()) {
      return Response.json({ error: "conversationId 必填" }, { status: 400 });
    }
    await enforceRateLimit({ subject: user.id, route: "brain:chat-store", max: 240, windowMs: 60_000 });
    const text = await request.text();
    if (!text || text.length > MAX_BODY_BYTES) {
      return Response.json({ error: "存档为空或超过大小上限" }, { status: 413 });
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return Response.json({ error: "存档必须是合法 JSON" }, { status: 400 });
    }
    const file = snapshotPath(user, conversationId);
    await fs.mkdir(DATA_DIR, { recursive: true });
    // 先追加事件再写快照：真崩在中间时事件流是完整的，读路径能重建；反过来会丢尾部
    const previousText = await readSnapshot(file);
    let previous: Record<string, unknown> | null = null;
    if (previousText) {
      try {
        previous = JSON.parse(previousText) as Record<string, unknown>;
      } catch {
        previous = null;
      }
    }
    // 事件流里已有 UI 事件才能做增量；旧线程第一次落 UI 时先整份播种
    const existing = await readThreadEvents(user.id, conversationId);
    const idempotencyKey =
      request.headers.get("x-idempotency-key")?.trim() ||
      (typeof parsed.clientTurnId === "string" ? parsed.clientTurnId.trim() : "");
    // 重复提交去重：同一幂等键已落事件流就直接返回成功，不再重复追加
    if (idempotencyKey && hasIdempotencyKey(existing.events, idempotencyKey)) {
      return Response.json({ ok: true, events: 0, deduplicated: true });
    }
    const rebuiltExisting = existing.events.length ? rebuildThread(existing.events) : null;
    // 快照丢失/半份时用事件流重建上一版，避免把整份历史再追加一遍
    const basePrevious =
      previous ??
      (rebuiltExisting
        ? {
            messages: rebuiltExisting.messages,
            usedTokens: rebuiltExisting.usedTokens,
            interrupted: rebuiltExisting.interrupted,
            lastTurnId: rebuiltExisting.lastTurnId,
          }
        : null);
    const uiTimeline = existing.events.some(
      (event) => event.type === "ui_replace" || event.type === "ui_upsert",
    );
    // 上一版 UI 以上一次事件投影为准：快照在本轮之后只留内核镜像，不再自带 uiMessages
    const previousForDiff = {
      ...(basePrevious ?? {}),
      ...(uiTimeline && rebuiltExisting ? { uiMessages: rebuiltExisting.uiMessages } : {}),
    } as {
      messages?: unknown[];
      usedTokens?: number;
      interrupted?: boolean;
      uiMessages?: unknown[];
      lastTurnId?: number;
    };
    const prevTurnId =
      typeof basePrevious?.lastTurnId === "number"
        ? basePrevious.lastTurnId
        : typeof rebuiltExisting?.lastTurnId === "number"
          ? rebuiltExisting.lastTurnId
          : 0;
    const nextTurnId = typeof parsed.lastTurnId === "number" ? parsed.lastTurnId : 0;
    const turnDrafts: Array<{ type: "turn"; payload: Record<string, unknown> }> = [];
    if (nextTurnId > prevTurnId) {
      const prevMessages = Array.isArray(previousForDiff.messages) ? previousForDiff.messages.length : 0;
      const prevUi = Array.isArray(previousForDiff.uiMessages) ? previousForDiff.uiMessages.length : 0;
      turnDrafts.push({
        type: "turn",
        payload: { turnId: nextTurnId, messageStart: prevMessages, uiStart: prevUi },
      });
    }
    const recoveryDrafts = buildRecoveryDrafts(
      existing.events,
      parsed as { interrupted?: boolean; lastTurnId?: number; messages?: unknown[] },
    );
    const mergedDrafts = dedupeThreadDrafts(existing.events, [
      ...turnDrafts,
      ...recoveryDrafts,
      ...diffSnapshotEvents(
        previousForDiff as
          | { messages?: unknown[]; usedTokens?: number; interrupted?: boolean; uiMessages?: unknown[] }
          | null,
        parsed as {
          messages?: unknown[];
          usedTokens?: number;
          interrupted?: boolean;
          uiMessages?: unknown[];
        },
        { uiTimeline },
      ),
    ] as Array<{ type: "messages_append" | "messages_replace" | "meta" | "ui_replace" | "ui_upsert" | "turn" | "tool"; payload: Record<string, unknown> }>);
    const drafts = [...mergedDrafts];
    if (idempotencyKey && drafts.length) {
      drafts.push({
        type: "meta",
        payload: {
          idempotencyKey,
          ...(nextTurnId > 0 ? { lastTurnId: nextTurnId } : {}),
        },
      });
    }
    if (drafts.length) await appendThreadEvents(user.id, conversationId, drafts);
    // 一旦 UI 进了事件流，快照就只写内核镜像（消息、token、断点账），不再复制一份消息流。
    // 旧线程首次保存时还会带着上一份 uiMessages 播种，随后同样收敛到只留内核。
    const snapshotText =
      uiTimeline || drafts.some((draft) => draft.type === "ui_replace" || draft.type === "ui_upsert")
        ? JSON.stringify({ ...parsed, uiMessages: undefined })
        : text;
    await fs.writeFile(file, snapshotText, "utf8");
    // 派生状态记账（P1-3）：事件流是事实来源，这里补可查询的消息数/token/工具账本；
    // 记账失败不能影响存档成功——存档才是用户的资产
    let state: { backend: string; toolCalls: number } | null = null;
    try {
      state = await recordThreadSnapshot({
        conversationId,
        userId: user.id,
        messages: (parsed.messages ?? []) as Array<{ role?: string; toolName?: string; content?: string; toolCalls?: Array<{ name?: string }> }>,
        usedTokens: typeof parsed.usedTokens === "number" ? parsed.usedTokens : 0,
        interrupted: parsed.interrupted === true,
      });
    } catch {
      state = null;
    }
    return Response.json({ ok: true, events: drafts.length, state });
  } catch (error) {
    return jsonError(error, "保存小逻对话存档失败");
  }
}