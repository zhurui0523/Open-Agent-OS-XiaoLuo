/**
 * 小逻 v3 —— 会话线程事件流（路线图 P1-3：上下文持久化）
 *
 * 现状是「整份 ChatPersistence JSON 每秒覆盖写」：写到一半崩就剩半份，也没有历史可回放。
 * 这里对齐 Codex rollout 的做法：每会话一条 append-only JSONL，每行
 * `{"seq","ts","type","payload"}`，追加写、逐行可解析，末行损坏只丢一行不丢整份。
 *
 * 分工：
 *  - 事件流 = 事实来源（崩溃恢复、回放、审计）
 *  - 快照   = 读路径加速（存在且合法就直接用）
 *
 * 事件类型：
 *   messages_append   新消息追加（payload.items，按顺序）
 *   messages_replace  历史被压缩/重写（payload.items 为完整新列表，payload.reason）
 *   meta              累计 token、中断标记等可变元数据
 *   ui_replace        UI 消息流整份覆盖（payload.items；首个 UI 事件/列表重排时用）
 *   ui_upsert         UI 消息增量（payload.items 新增或变更，payload.removed 删除的 id）
 *   turn              回合边界（turnId / messageStart / uiStart）
 *   tool              工具生命周期（toolCallId / tool / phase / sideEffect / batchId），用于
 *                     unknown-outcome 恢复：区分未开始与结果未知，不把已开始的副作用盲目重放
 *
 * UI 事件让「刷新后看到的消息流」也能从事件流重建，而不是只能依赖服务端快照或
 * 浏览器 localStorage；快照仍是读路径缓存，事件流是恢复用的完整账本。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { detectCompactionSummary } from "./context-compaction";
import { mirrorSessionEventsToDb, readSessionEventsFromDb } from "./session-events";

export type ThreadEventType =
  | "messages_append"
  | "messages_replace"
  | "meta"
  | "ui_replace"
  | "ui_upsert"
  | "turn"
  | "tool";

export interface ThreadEvent {
  seq: number;
  ts: number;
  type: ThreadEventType;
  payload: Record<string, unknown>;
}

export interface ThreadReadResult {
  events: ThreadEvent[];
  /** 是否发现并跳过损坏行（崩溃中断的痕迹） */
  recovered: boolean;
  skippedLines: number;
}

const THREAD_EVENT_TYPES: readonly ThreadEventType[] = [
  "messages_append",
  "messages_replace",
  "meta",
  "ui_replace",
  "ui_upsert",
  "turn",
  "tool",
];

function isThreadEventType(value: string): value is ThreadEventType {
  return (THREAD_EVENT_TYPES as readonly string[]).includes(value);
}

const ROOT = process.env.XIAOLUO_THREAD_EVENTS_ROOT
  ? path.resolve(process.env.XIAOLUO_THREAD_EVENTS_ROOT)
  : path.join(process.cwd(), ".data", "brain-thread");

/** 线程库（thread-store）要扫同一个目录，这里导出根路径，避免两处路径漂移 */
export const THREAD_EVENTS_ROOT = ROOT;

function safePart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_");
}

export function threadEventPath(userId: string, conversationId: string): string {
  return path.join(ROOT, safePart(userId) + "__" + safePart(conversationId) + ".jsonl");
}

/** 由最后一次读取得到的最大 seq（空文件 = 0），保证追加时序号单调 */
export async function lastThreadSeq(userId: string, conversationId: string): Promise<number> {
  const { events } = await readThreadEvents(userId, conversationId);
  return events.length ? events[events.length - 1].seq : 0;
}

export interface ThreadRepairResult {
  beforeLines: number;
  keptLines: number;
  removedLines: number;
  changed: boolean;
}

/**
 * 事件日志修复：把崩溃留下的损坏行从主文件移除，完整行原样保留并原子重写。
 * 只清理无法解析或结构不合法的行，不改写任何事件内容；损坏行明细由调用方按需归档。
 */
export async function repairThreadEvents(
  userId: string,
  conversationId: string,
): Promise<ThreadRepairResult> {
  const file = threadEventPath(userId, conversationId);
  const previous = appendChains.get(file) ?? Promise.resolve(0);
  const task = previous.catch(() => 0).then(async () => {
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch {
      return { beforeLines: 0, keptLines: 0, removedLines: 0, changed: false };
    }
    const rawLines = text.split("\n").filter((line) => line.trim());
    const keepLines: string[] = [];
    let removedLines = 0;
    for (const line of rawLines) {
      try {
        const parsed = JSON.parse(line) as ThreadEvent;
        if (
          typeof parsed?.seq === "number" &&
          typeof parsed?.type === "string" &&
          parsed?.payload &&
          typeof parsed.payload === "object"
        ) {
          keepLines.push(line);
          continue;
        }
      } catch {
        // 损坏行：计入移除，不阻止其余事件保留
      }
      removedLines += 1;
    }
    if (removedLines > 0) {
      await fs.mkdir(ROOT, { recursive: true });
      const tmp = file + ".tmp-" + process.pid;
      await fs.writeFile(tmp, keepLines.join("\n") + (keepLines.length ? "\n" : ""), "utf8");
      await fs.rename(tmp, file);
    }
    return {
      beforeLines: rawLines.length,
      keptLines: keepLines.length,
      removedLines,
      changed: removedLines > 0,
    };
  });
  appendChains.set(file, task);
  try {
    return await task;
  } finally {
    if (appendChains.get(file) === task) appendChains.delete(file);
  }
}

/** 同文件追加串行化：并发 PUT 若各自读末尾再追加，会分配出重复 seq，回放顺序就乱了 */
const appendChains = new Map<string, Promise<unknown>>();

export async function appendThreadEvents(
  userId: string,
  conversationId: string,
  drafts: Array<{ type: ThreadEventType; payload: Record<string, unknown> }>,
): Promise<number> {
  if (!drafts.length) return 0;
  const file = threadEventPath(userId, conversationId);
  const previous = appendChains.get(file) ?? Promise.resolve(0);
  const task = previous
    .catch(() => 0)
    .then(() => appendThreadEventsUnlocked(userId, conversationId, drafts));
  appendChains.set(file, task);
  try {
    return await task;
  } finally {
    if (appendChains.get(file) === task) appendChains.delete(file);
  }
}

async function appendThreadEventsUnlocked(
  userId: string,
  conversationId: string,
  drafts: Array<{ type: ThreadEventType; payload: Record<string, unknown> }>,
): Promise<number> {
  const file = threadEventPath(userId, conversationId);
  await fs.mkdir(ROOT, { recursive: true });
  const { events } = await readThreadEventsFromFile(userId, conversationId);
  let seq = events.length ? events[events.length - 1].seq : 0;
  const now = Date.now();
  const appended: ThreadEvent[] = drafts.map((draft, index) => {
    seq += 1;
    return { seq, ts: now + index, type: draft.type, payload: draft.payload };
  });
  const lines = appended.map((event) => JSON.stringify(event));
  // 追加写：并发下可能交错，行序仍 atomic（每行一次 write）
  await fs.appendFile(file, lines.join("\n") + "\n", "utf8");
  // P0-1：JSONL 是本地缓存/回退，MySQL 会话事件表同步镜像（best-effort，失败不影响主流程）
  await mirrorSessionEventsToDb(userId, conversationId, appended);
  return seq;
}

/**
 * 读事件：优先从 MySQL 会话事件表投影读取；无记录或 DB 不可用时回退本地 JSONL。
 * JSONL 逐行解析，坏行（通常是崩溃时写了一半的最后一行）跳过并计数，不抛。
 */
export async function readThreadEvents(
  userId: string,
  conversationId: string,
): Promise<ThreadReadResult> {
  const fromDb = await readSessionEventsFromDb(userId, conversationId);
  if (fromDb && fromDb.length) {
    const events = fromDb.filter(
      (event): event is ThreadEvent => isThreadEventType(event.type),
    );
    if (events.length) {
      return { events, recovered: false, skippedLines: 0 };
    }
  }
  return readThreadEventsFromFile(userId, conversationId);
}

/** 本地 JSONL 事件读取（双写/回退与追加时取 seq 用，不访问数据库） */
export async function readThreadEventsFromFile(
  userId: string,
  conversationId: string,
): Promise<ThreadReadResult> {
  let text: string;
  try {
    text = await fs.readFile(threadEventPath(userId, conversationId), "utf8");
  } catch {
    return { events: [], recovered: false, skippedLines: 0 };
  }
  const events: ThreadEvent[] = [];
  let skippedLines = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as ThreadEvent;
      if (
        typeof parsed?.seq === "number" &&
        typeof parsed?.type === "string" &&
        parsed?.payload &&
        typeof parsed.payload === "object"
      ) {
        events.push(parsed);
        continue;
      }
      skippedLines += 1;
    } catch {
      skippedLines += 1;
    }
  }
  events.sort((a, b) => a.seq - b.seq);
  return { events, recovered: skippedLines > 0, skippedLines };
}

export interface RebuiltThread {
  messages: unknown[];
  usedTokens: number;
  interrupted: boolean;
  lastCode?: unknown;
  /** 从 UI 事件重建的消息流；uiEventCount 为 0 时调用方应回退快照 */
  uiMessages: unknown[];
  /** 用了多少条 UI 事件（ui_replace + ui_upsert），0 表示这条线程还没记过 UI */
  uiEventCount: number;
  /** 重建用了多少条事件；0 表示没有事件流 */
  eventCount: number;
  /** 最后一个已登记回合号（turn 事件）；0 表示还没有回合边界 */
  lastTurnId: number;
  /** 最后一次压缩发生在第几条事件（没有则 null） */
  lastCompactionAt: number | null;
  /** 压缩历史：每次 messages_replace 的压缩摘要与被替换的旧消息原文（原消息仍可从事件日志回放） */
  compactionHistory: Array<{ seq: number; summary: string; archived: unknown[]; beforeMessages: number; afterMessages: number }>;
}

/** UI 消息的稳定标识（卡片/气泡都有 id；没有 id 的条目只能整份覆盖，不能增量） */
function uiMessageId(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const id = (item as { id?: unknown }).id;
  return typeof id === "string" && id.trim() ? id : null;
}

/** 把 UI 增量事件应用到现有列表：按 id 原位替换，新条目追加，删除按 id 移除 */
function applyUiUpsert(
  current: unknown[],
  items: unknown[],
  removed: string[],
): unknown[] {
  const next = current.slice();
  const index = new Map<string, number>();
  next.forEach((item, i) => {
    const id = uiMessageId(item);
    if (id) index.set(id, i);
  });
  for (const item of items) {
    const id = uiMessageId(item);
    if (!id) {
      next.push(item);
      continue;
    }
    const at = index.get(id);
    if (at === undefined) {
      index.set(id, next.length);
      next.push(item);
    } else {
      next[at] = item;
    }
  }
  if (removed.length) {
    const drop = new Set(removed);
    return next.filter((item) => {
      const id = uiMessageId(item);
      return !id || !drop.has(id);
    });
  }
  return next;
}

/** 从事件重建线程状态：append 累加、replace 覆盖为完整列表、meta 更新可变字段 */
export function rebuildThread(events: ThreadEvent[]): RebuiltThread {
  let messages: unknown[] = [];
  let uiMessages: unknown[] = [];
  let uiEventCount = 0;
  let usedTokens = 0;
  let interrupted = false;
  let lastCode: unknown;
  let lastTurnId = 0;
  let lastCompactionAt: number | null = null;
  const compactionHistory: RebuiltThread["compactionHistory"] = [];
  for (const event of events) {
    if (event.type === "messages_append") {
      const items = event.payload.items;
      if (Array.isArray(items)) messages = messages.concat(items);
      continue;
    }
    if (event.type === "messages_replace") {
      const items = event.payload.items;
      if (Array.isArray(items)) {
        if (event.payload.reason === "compaction" || event.payload.archived !== undefined) {
          const archived = Array.isArray(event.payload.archived) ? event.payload.archived : [];
          const summary =
            typeof event.payload.summary === "string" ? event.payload.summary : detectCompactionSummary(items);
          compactionHistory.push({
            seq: event.seq,
            summary,
            archived,
            beforeMessages: typeof event.payload.beforeMessages === "number" ? event.payload.beforeMessages : archived.length,
            afterMessages: typeof event.payload.afterMessages === "number" ? event.payload.afterMessages : items.length,
          });
        }
        messages = items.slice();
      }
      lastCompactionAt = messages.length;
      continue;
    }
    if (event.type === "meta") {
      if (typeof event.payload.usedTokens === "number") usedTokens = event.payload.usedTokens;
      if (typeof event.payload.interrupted === "boolean") interrupted = event.payload.interrupted;
      if (event.payload.lastCode !== undefined) lastCode = event.payload.lastCode;
      continue;
    }
    if (event.type === "ui_replace") {
      const items = event.payload.items;
      if (Array.isArray(items)) {
        uiMessages = items.slice();
        uiEventCount += 1;
      }
      continue;
    }
    if (event.type === "ui_upsert") {
      const items = Array.isArray(event.payload.items) ? event.payload.items : [];
      const removed = Array.isArray(event.payload.removed)
        ? event.payload.removed.filter((id): id is string => typeof id === "string")
        : [];
      uiMessages = applyUiUpsert(uiMessages, items, removed);
      uiEventCount += 1;
      continue;
    }
    if (event.type === "turn") {
      const turnId = event.payload.turnId;
      if (typeof turnId === "number" && turnId > 0) lastTurnId = Math.max(lastTurnId, turnId);
    }
  }
  return {
    messages,
    usedTokens,
    interrupted,
    lastCode,
    uiMessages,
    uiEventCount,
    eventCount: events.length,
    lastTurnId,
    lastCompactionAt,
    compactionHistory,
  };
}

/**
 * 由前后两份快照算出应追加的事件：
 *  - 消息只追加 → messages_append（含新增部分）
 *  - 消息变短/前段被改写（压缩）→ messages_replace（整份覆盖）
 *  - UI 消息流首次记录 → ui_replace（整份播种）
 *  - UI 消息流有增改 → ui_upsert（只记变化的那几条；列表变短/无 id 时退回整份）
 *  - token/中断标记变化 → meta
 */
export function diffSnapshotEvents(
  previous:
    | { messages?: unknown[]; usedTokens?: number; interrupted?: boolean; uiMessages?: unknown[] }
    | null,
  next: {
    messages?: unknown[];
    usedTokens?: number;
    interrupted?: boolean;
    uiMessages?: unknown[];
  },
  options?: { uiTimeline?: boolean },
): Array<{ type: ThreadEventType; payload: Record<string, unknown> }> {
  const prevMessages = Array.isArray(previous?.messages) ? previous.messages : [];
  const nextMessages = Array.isArray(next.messages) ? next.messages : [];
  const drafts: Array<{ type: ThreadEventType; payload: Record<string, unknown> }> = [];

  const isPureAppend =
    nextMessages.length >= prevMessages.length &&
    prevMessages.every((item, index) => JSON.stringify(item) === JSON.stringify(nextMessages[index]));

  if (nextMessages.length > prevMessages.length && isPureAppend) {
    drafts.push({ type: "messages_append", payload: { items: nextMessages.slice(prevMessages.length) } });
  } else if (nextMessages.length !== prevMessages.length || !isPureAppend) {
    if (nextMessages.length > 0 || prevMessages.length > 0) {
      const isCompaction = prevMessages.length > nextMessages.length;
      drafts.push({
        type: "messages_replace",
        payload: {
          items: nextMessages,
          reason: isCompaction ? "compaction" : "rewrite",
          // P1-7：压缩必须可回放——把被替换的旧消息原文与摘要一起写进事件，不直接丢弃
          ...(isCompaction
            ? {
                archived: prevMessages,
                summary: detectCompactionSummary(nextMessages),
                beforeMessages: prevMessages.length,
                afterMessages: nextMessages.length,
              }
            : {}),
        },
      });
    }
  }

  const prevUi = Array.isArray(previous?.uiMessages) ? previous.uiMessages : [];
  const nextUi = Array.isArray(next.uiMessages) ? next.uiMessages : [];
  if (JSON.stringify(prevUi) !== JSON.stringify(nextUi)) {
    const ids = nextUi.map(uiMessageId);
    const canIncrement =
      options?.uiTimeline === true &&
      nextUi.length >= prevUi.length &&
      ids.every((id) => typeof id === "string") &&
      prevUi.every((item) => typeof uiMessageId(item) === "string");
    if (canIncrement) {
      const prevById = new Map<string, string>();
      for (const item of prevUi) prevById.set(uiMessageId(item) as string, JSON.stringify(item));
      const nextIds = new Set(ids as string[]);
      const upserts = nextUi.filter((item) => {
        const id = uiMessageId(item) as string;
        const before = prevById.get(id);
        return before === undefined || before !== JSON.stringify(item);
      });
      const removed = [...prevById.keys()].filter((id) => !nextIds.has(id));
      if (upserts.length || removed.length) {
        drafts.push({
          type: "ui_upsert",
          payload: { items: upserts, ...(removed.length ? { removed } : {}) },
        });
      }
    } else if (nextUi.length) {
      drafts.push({ type: "ui_replace", payload: { items: nextUi } });
    }
  }

  const meta: Record<string, unknown> = {};
  if (typeof next.usedTokens === "number" && next.usedTokens !== previous?.usedTokens) {
    meta.usedTokens = next.usedTokens;
  }
  if (typeof next.interrupted === "boolean" && next.interrupted !== previous?.interrupted) {
    meta.interrupted = next.interrupted;
  }
  if (Object.keys(meta).length) drafts.push({ type: "meta", payload: meta });
  return drafts;
}
