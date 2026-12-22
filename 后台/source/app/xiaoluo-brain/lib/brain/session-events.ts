/**
 * P0-1 会话事件存储适配层。
 *
 * 事件流的事实源从「每会话一份 JSONL」升级为 MySQL `xiaoluo_v2_session_events`，
 * 同时保留 JSONL 作为本地缓存 / 离线双写与故障回退：
 *  - 写：event-log 追加 JSONL 后调用 mirrorSessionEventsToDb（best-effort，DB 故障不影响本地事件）
 *  - 读：event-log 优先从 DB 投影读取，DB 不可用或无记录时回退 JSONL
 *  - 幂等：同一 (userId, conversationId, seq) 重复写入走 ON DUPLICATE KEY UPDATE
 *
 * 不直接依赖 db/schema.ts（避免把 drizzle 绑进轻量脚本/单测），用参数化 SQL 访问同一张表。
 */
import { createHash } from "node:crypto";
import { mysqlExecute, mysqlRows } from "../../../lib/mysql";

export interface SessionEventData {
  seq: number;
  ts: number;
  type: string;
  payload: Record<string, unknown>;
}

export interface SessionEventRecord extends SessionEventData {
  userId: string;
  conversationId: string;
}

export interface SessionEventSink {
  append(records: SessionEventRecord[]): Promise<void>;
  list(userId: string, conversationId: string, afterSeq?: number): Promise<SessionEventData[]>;
}

export function sessionEventId(userId: string, conversationId: string, seq: number): string {
  return (
    "se_" +
    createHash("sha1")
      .update(userId + "\u0000" + conversationId + "\u0000" + String(seq))
      .digest("hex")
  );
}

/** 内存实现：单测 / 本地无数据库时验证事件投影与重建 */
export class MemorySessionEventSink implements SessionEventSink {
  private readonly rows = new Map<string, SessionEventRecord>();

  private key(userId: string, conversationId: string, seq: number): string {
    return userId + "\u0000" + conversationId + "\u0000" + String(seq);
  }

  async append(records: SessionEventRecord[]): Promise<void> {
    for (const record of records) {
      this.rows.set(this.key(record.userId, record.conversationId, record.seq), JSON.parse(JSON.stringify(record)));
    }
  }

  async list(userId: string, conversationId: string, afterSeq = 0): Promise<SessionEventData[]> {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.userId === userId &&
          row.conversationId === conversationId &&
          row.seq > afterSeq,
      )
      .sort((a, b) => a.seq - b.seq)
      .map((row) => ({ seq: row.seq, ts: row.ts, type: row.type, payload: row.payload }));
  }

  size(): number {
    return this.rows.size;
  }
}

/** MySQL 实现：写 `xiaoluo_v2_session_events`，按 (userId, conversationId, seq) 幂等 */
export class MySqlSessionEventSink implements SessionEventSink {
  async append(records: SessionEventRecord[]): Promise<void> {
    if (!records.length) return;
    // 分批写，避免单条 SQL 占位符超过 MySQL 上限
    for (let offset = 0; offset < records.length; offset += 100) {
      const batch = records.slice(offset, offset + 100);
      const placeholders = batch.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
      const values: unknown[] = [];
      for (const record of batch) {
        values.push(
          sessionEventId(record.userId, record.conversationId, record.seq),
          record.userId,
          record.conversationId,
          record.seq,
          record.type,
          JSON.stringify(record.payload),
          record.ts,
          new Date(record.ts),
        );
      }
      await mysqlExecute(
        `INSERT INTO xiaoluo_v2_session_events
           (id, user_id, conversation_id, seq, type, payload_json, ts_ms, created_at)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
           type = VALUES(type),
           payload_json = VALUES(payload_json),
           ts_ms = VALUES(ts_ms)`,
        values,
      );
    }
  }

  async list(userId: string, conversationId: string, afterSeq = 0): Promise<SessionEventData[]> {
    const out: SessionEventData[] = [];
    let cursor = afterSeq;
    for (;;) {
      const rows = await mysqlRows<
        {
          seq: number;
          tsMs: number | string;
          type: string;
          payloadJson: string;
        } & import("mysql2/promise").RowDataPacket
      >(
        `SELECT seq, ts_ms AS tsMs, type, payload_json AS payloadJson
           FROM xiaoluo_v2_session_events
          WHERE user_id = ? AND conversation_id = ? AND seq > ?
          ORDER BY seq ASC
          LIMIT 500`,
        [userId, conversationId, cursor],
      );
      if (!rows.length) break;
      for (const row of rows) {
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) continue;
        out.push({
          seq: Number(row.seq),
          ts: Number(row.tsMs),
          type: String(row.type),
          payload,
        });
        cursor = Number(row.seq);
      }
      if (rows.length < 500) break;
    }
    return out;
  }
}

type GlobalWithSink = typeof globalThis & {
  __xiaoluoSessionEventSink?: SessionEventSink | null;
};

/** 注册当前进程的存储实现；传 undefined 恢复按环境变量自动选择，传 null 强制关闭（单测用） */
export function setSessionEventSink(sink: SessionEventSink | null | undefined): void {
  (globalThis as GlobalWithSink).__xiaoluoSessionEventSink = sink;
}

export function getSessionEventSink(): SessionEventSink | null {
  const globalState = globalThis as GlobalWithSink;
  if (globalState.__xiaoluoSessionEventSink !== undefined) {
    return globalState.__xiaoluoSessionEventSink;
  }
  if (process.env.XIAOLUO_SESSION_EVENTS_DB === "off") return null;
  if (!process.env.DB_HOST || !process.env.DB_NAME) return null;
  const sink = new MySqlSessionEventSink();
  globalState.__xiaoluoSessionEventSink = sink;
  return sink;
}

/** 事件携带的用户/会话信息（mirror 时可只传事件数组） */
export function toSessionEventRecords(
  userId: string,
  conversationId: string,
  events: SessionEventData[],
): SessionEventRecord[] {
  return events.map((event) => ({
    userId,
    conversationId,
    seq: event.seq,
    ts: event.ts,
    type: event.type,
    payload: event.payload,
  }));
}

let lastWarnAt = 0;
let lastWarnMessage = "";

function warnOnce(message: string): void {
  const now = Date.now();
  if (message === lastWarnMessage && now - lastWarnAt < 60_000) return;
  lastWarnAt = now;
  lastWarnMessage = message;
  console.warn("[session-events] MySQL 镜像失败，继续使用本地 JSONL 事件流：" + message);
}

/** 双写镜像：失败只告警不抛出，保证事件日志写入不被数据库故障阻断 */
export async function mirrorSessionEventsToDb(
  userId: string,
  conversationId: string,
  events: SessionEventData[],
): Promise<boolean> {
  if (!events.length) return true;
  const sink = getSessionEventSink();
  if (!sink) return false;
  try {
    await sink.append(toSessionEventRecords(userId, conversationId, events));
    return true;
  } catch (error) {
    warnOnce(error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** 读投影：DB 不可用 / 表未迁移时返回 null，由调用方回退 JSONL */
export async function readSessionEventsFromDb(
  userId: string,
  conversationId: string,
): Promise<SessionEventData[] | null> {
  const sink = getSessionEventSink();
  if (!sink) return null;
  try {
    return await sink.list(userId, conversationId);
  } catch (error) {
    warnOnce(error instanceof Error ? error.message : String(error));
    return null;
  }
}