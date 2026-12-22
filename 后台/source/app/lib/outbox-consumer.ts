import fs from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { deliverOutboxBatch } from "./domain-events";
import { mysqlExecute, mysqlRows } from "./mysql";
import {
  listDomainEventSubscriptions,
  publishDomainEvent,
  subscribeDomainEvent,
  type DomainEventEnvelope,
} from "./event-bus";

interface ConsumerGlobal {
  timer?: NodeJS.Timeout;
  running?: boolean;
  cycles?: number;
  delivered?: number;
  lastRunAt?: string | null;
  lastError?: string | null;
  subscriberRegistered?: boolean;
}

const consumerGlobal = globalThis as typeof globalThis & {
  __xiaoluoOutboxConsumer?: ConsumerGlobal;
};

function state() {
  consumerGlobal.__xiaoluoOutboxConsumer ??= {
    timer: undefined,
    running: false,
    cycles: 0,
    delivered: 0,
    lastRunAt: null,
    lastError: null,
  };
  return consumerGlobal.__xiaoluoOutboxConsumer;
}

function intervalMs() {
  const value = Number(process.env.OUTBOX_CONSUMER_INTERVAL_MS ?? 5_000);
  return Number.isFinite(value) ? Math.max(1_000, value) : 5_000;
}

function deliveryLogPath() {
  return path.join(
    process.cwd(),
    ".data",
    "outbox",
    "consumer-deliveries.jsonl",
  );
}

async function appendDeliveryLog(entry: Record<string, unknown>) {
  const target = deliveryLogPath();
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.appendFile(target, `${JSON.stringify(entry)}\n`, "utf8");
}

async function persistDomainEvent(event: DomainEventEnvelope) {
  await appendDeliveryLog({
    outboxId: event.id,
    eventType: event.type,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    workspaceId: event.workspaceId ?? null,
    deliveredAt: new Date().toISOString(),
  });
}

function ensureDefaultSubscribers() {
  const current = state();
  if (current.subscriberRegistered) return;
  subscribeDomainEvent("*", persistDomainEvent);
  current.subscriberRegistered = true;
}

async function deliverOne(event: {
  id: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: unknown;
}) {
  const payload =
    event.payload && typeof event.payload === "object"
      ? (event.payload as Record<string, unknown>)
      : {};
  const envelope: DomainEventEnvelope = {
    id: event.id,
    type: event.type,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    payload: event.payload,
    workspaceId:
      typeof payload.workspaceId === "string" ? payload.workspaceId : null,
  };
  await publishDomainEvent(envelope);
}

async function recoverStaleClaims() {
  const result = await mysqlExecute(
    `UPDATE xiaoluo_v2_outbox_events
     SET status = 'failed',
         available_at = CURRENT_TIMESTAMP(3),
         last_error = COALESCE(last_error, 'consumer stale claim recovered')
     WHERE status = 'processing'
       AND claimed_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 2 MINUTE)`,
  );
  return Number(result.affectedRows ?? 0);
}

export async function drainOutbox(limit = 50) {
  ensureDefaultSubscribers();
  const current = state();
  if (current.running) {
    return { skipped: true, processed: 0 };
  }
  current.running = true;
  try {
    const recovered = await recoverStaleClaims();
    const processed = await deliverOutboxBatch(deliverOne, limit);
    current.cycles = (current.cycles ?? 0) + 1;
    current.delivered = (current.delivered ?? 0) + processed;
    current.lastRunAt = new Date().toISOString();
    current.lastError = null;
    return { skipped: false, processed, recovered };
  } catch (error) {
    current.lastRunAt = new Date().toISOString();
    current.lastError =
      error instanceof Error ? error.message.slice(0, 2_000) : "unknown";
    throw error;
  } finally {
    current.running = false;
  }
}

export function ensureOutboxConsumer() {
  const current = state();
  if (current.timer) return current;
  current.timer = setInterval(() => {
    void drainOutbox().catch(() => {
      // 错误已写入 consumer state，由下一次周期继续重试。
    });
  }, intervalMs());
  current.timer.unref?.();
  void drainOutbox().catch(() => undefined);
  return current;
}

export function stopOutboxConsumer() {
  const current = state();
  if (current.timer) clearInterval(current.timer);
  current.timer = undefined;
}

interface StatusRow extends RowDataPacket {
  status: string;
  count: number;
  oldest: string | null;
}

export async function outboxSnapshot() {
  const current = state();
  const rows = await mysqlRows<StatusRow>(
    `SELECT status, COUNT(*) AS count, MIN(created_at) AS oldest
     FROM xiaoluo_v2_outbox_events
     GROUP BY status`,
  );
  const counts: Record<string, number> = {};
  const oldest: Record<string, string | null> = {};
  for (const row of rows) {
    counts[row.status] = Number(row.count);
    oldest[row.status] = row.oldest;
  }
  return {
    counts,
    backlog: (counts.pending ?? 0) + (counts.failed ?? 0),
    processing: counts.processing ?? 0,
    published: counts.published ?? 0,
    oldestPendingAt: oldest.pending ?? null,
    consumer: {
      intervalMs: intervalMs(),
      cycles: current.cycles ?? 0,
      delivered: current.delivered ?? 0,
      running: Boolean(current.running),
      lastRunAt: current.lastRunAt ?? null,
      lastError: current.lastError ?? null,
      deliveryLog: deliveryLogPath(),
      subscriptions: listDomainEventSubscriptions(),
    },
  };
}
