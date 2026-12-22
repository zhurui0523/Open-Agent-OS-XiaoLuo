/**
 * P7 云 / 混合运行最小闭环。
 *
 * 远程端点只通过显式 HTTPS 地址调用；local-first 时先执行本地确定性能力，
 * 远程失败进入队列，恢复后再同步。这样断网时关键任务不会卡在远程请求上。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { migrateLegacyManifest } from "./manifest-migration";

const ECOSYSTEM_ROOT = path.resolve(process.cwd(), ".data", "ecosystem");
const HYBRID_FILE = path.join(ECOSYSTEM_ROOT, "hybrid.json");

export type LocalFallback = "echo" | "manifest-validate" | "skill-summary";
export type HybridMode = "local-first" | "remote-first" | "local-only";

export interface HybridEndpointRecord {
  id: string;
  name: string;
  kind: "agent" | "app" | "tool";
  url: string;
  localFallback: LocalFallback;
  localFirst: boolean;
  critical: boolean;
  timeoutMs: number;
  status: "unknown" | "healthy" | "offline";
  createdAt: string;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface HybridQueueItem {
  id: string;
  endpointId: string;
  endpointUrl: string;
  input: Record<string, unknown>;
  attempts: number;
  createdAt: string;
  lastAttemptAt: string | null;
  lastError: string | null;
  status: "pending" | "failed" | "synced";
}

interface HybridStore {
  version: 1;
  endpoints: HybridEndpointRecord[];
  queue: HybridQueueItem[];
}

let writeChain: Promise<unknown> = Promise.resolve();

async function readStore(): Promise<HybridStore> {
  try {
    const raw = await fs.readFile(HYBRID_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<HybridStore>;
    return {
      version: 1,
      endpoints: Array.isArray(parsed.endpoints)
        ? (parsed.endpoints as HybridEndpointRecord[])
        : [],
      queue: Array.isArray(parsed.queue)
        ? (parsed.queue as HybridQueueItem[])
        : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, endpoints: [], queue: [] };
    }
    throw error;
  }
}

async function mutateStore<T>(
  mutator: (store: HybridStore) => T | Promise<T>,
): Promise<T> {
  const run = writeChain.then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    await fs.mkdir(ECOSYSTEM_ROOT, { recursive: true });
    const temp = `${HYBRID_FILE}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(store, null, 2), "utf8");
    await fs.rename(temp, HYBRID_FILE);
    return result;
  });
  writeChain = run.catch(() => undefined);
  return run;
}

function safeUrl(value: string) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) &&
      (url.protocol === "https:" ||
        ["localhost", "127.0.0.1"].includes(url.hostname));
  } catch {
    return false;
  }
}

export async function listHybridEndpoints() {
  return (await readStore()).endpoints;
}

export async function upsertHybridEndpoint(input: {
  id?: string;
  name?: string;
  kind?: HybridEndpointRecord["kind"];
  url: string;
  localFallback?: LocalFallback;
  localFirst?: boolean;
  critical?: boolean;
  timeoutMs?: number;
}) {
  if (!safeUrl(input.url)) {
    throw new Error("端点必须是 HTTPS，或本机 localhost 调试地址");
  }
  const fallback = ["echo", "manifest-validate", "skill-summary"].includes(
    input.localFallback ?? "",
  )
    ? (input.localFallback as LocalFallback)
    : "echo";
  return mutateStore((store) => {
    const existing = input.id
      ? store.endpoints.find((item) => item.id === input.id)
      : undefined;
    if (existing) {
      existing.name = input.name?.trim() || existing.name;
      existing.kind = input.kind ?? existing.kind;
      existing.url = input.url;
      existing.localFallback = fallback;
      existing.localFirst = input.localFirst ?? existing.localFirst;
      existing.critical = input.critical ?? existing.critical;
      existing.timeoutMs = Math.max(
        500,
        Math.min(60000, Number(input.timeoutMs ?? existing.timeoutMs)),
      );
      return existing;
    }
    const record: HybridEndpointRecord = {
      id: `hybrid_${randomUUID()}`,
      name: input.name?.trim() || "远程能力端点",
      kind: input.kind ?? "tool",
      url: input.url,
      localFallback: fallback,
      localFirst: input.localFirst ?? true,
      critical: input.critical ?? false,
      timeoutMs: Math.max(500, Math.min(60000, Number(input.timeoutMs ?? 8000))),
      status: "unknown",
      createdAt: new Date().toISOString(),
      lastCheckedAt: null,
      lastError: null,
    };
    store.endpoints.push(record);
    return record;
  });
}

export async function deleteHybridEndpoint(id: string) {
  return mutateStore((store) => {
    const endpoint = store.endpoints.find((item) => item.id === id);
    if (!endpoint) return null;
    store.endpoints = store.endpoints.filter((item) => item.id !== id);
    return endpoint;
  });
}

async function localExecute(
  fallback: LocalFallback,
  input: Record<string, unknown>,
) {
  if (fallback === "manifest-validate") {
    const migration = migrateLegacyManifest(input.manifest ?? input);
    return {
      ok: migration.manifest !== null,
      sourceVersion: migration.sourceVersion,
      changed: migration.changed,
      warnings: migration.warnings,
      issues: migration.issues,
    };
  }
  if (fallback === "skill-summary") {
    const text = String(input.text ?? input.input ?? "").trim();
    return {
      summary: text.slice(0, 160) || "没有可总结文本",
      length: text.length,
      mode: "deterministic-local-summary",
    };
  }
  return {
    echo: input,
    mode: "deterministic-local-echo",
  };
}

async function callRemote(
  endpoint: HybridEndpointRecord,
  input: Record<string, unknown>,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), endpoint.timeoutMs);
  try {
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        protocolVersion: "1.0.0",
        endpointId: endpoint.id,
        input,
        sentAt: new Date().toISOString(),
      }),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`远程返回 HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    return JSON.parse(text) as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

async function markEndpoint(
  endpointId: string,
  status: HybridEndpointRecord["status"],
  error: string | null,
) {
  return mutateStore((store) => {
    const endpoint = store.endpoints.find((item) => item.id === endpointId);
    if (!endpoint) return null;
    endpoint.status = status;
    endpoint.lastCheckedAt = new Date().toISOString();
    endpoint.lastError = error;
    return endpoint;
  });
}

async function enqueue(input: {
  endpoint: HybridEndpointRecord;
  payload: Record<string, unknown>;
  error: string;
}) {
  return mutateStore((store) => {
    const item: HybridQueueItem = {
      id: `hybridq_${randomUUID()}`,
      endpointId: input.endpoint.id,
      endpointUrl: input.endpoint.url,
      input: input.payload,
      attempts: 1,
      createdAt: new Date().toISOString(),
      lastAttemptAt: new Date().toISOString(),
      lastError: input.error,
      status: "pending",
    };
    store.queue.unshift(item);
    store.queue = store.queue.slice(0, 500);
    return item;
  });
}

export async function invokeHybrid(input: {
  endpointId: string;
  payload: Record<string, unknown>;
  mode?: HybridMode;
}) {
  const store = await readStore();
  const endpoint = store.endpoints.find(
    (item) => item.id === input.endpointId,
  );
  if (!endpoint) throw new Error("混合端点不存在");
  const mode =
    input.mode ??
    (endpoint.localFirst ? "local-first" : "remote-first");

  if (mode === "local-only") {
    const result = await localExecute(endpoint.localFallback, input.payload);
    return {
      executedBy: "local",
      mode,
      endpoint,
      result,
      queued: null,
      remoteError: null,
    };
  }

  if (mode === "local-first") {
    const result = await localExecute(endpoint.localFallback, input.payload);
    let remoteError: string | null = null;
    try {
      const remote = await callRemote(endpoint, input.payload);
      await markEndpoint(endpoint.id, "healthy", null);
      return {
        executedBy: "local+remote",
        mode,
        endpoint,
        result,
        remote,
        queued: null,
        remoteError: null,
      };
    } catch (error) {
      remoteError = error instanceof Error ? error.message : "远程失败";
      await markEndpoint(endpoint.id, "offline", remoteError);
      const queued = await enqueue({
        endpoint,
        payload: input.payload,
        error: remoteError,
      });
      return {
        executedBy: "local",
        mode,
        endpoint,
        result,
        remote: null,
        queued,
        remoteError,
      };
    }
  }

  try {
    const remote = await callRemote(endpoint, input.payload);
    await markEndpoint(endpoint.id, "healthy", null);
    return {
      executedBy: "remote",
      mode,
      endpoint,
      result: null,
      remote,
      queued: null,
      remoteError: null,
    };
  } catch (error) {
    const remoteError = error instanceof Error ? error.message : "远程失败";
    await markEndpoint(endpoint.id, "offline", remoteError);
    const result = await localExecute(endpoint.localFallback, input.payload);
    const queued = await enqueue({
      endpoint,
      payload: input.payload,
      error: remoteError,
    });
    return {
      executedBy: "local",
      mode,
      endpoint,
      result,
      remote: null,
      queued,
      remoteError,
    };
  }
}

export async function listHybridQueue(status?: string) {
  const queue = (await readStore()).queue;
  return status ? queue.filter((item) => item.status === status) : queue;
}

export async function syncHybridQueue() {
  const store = await readStore();
  const pending = store.queue.filter((item) => item.status === "pending");
  const results: Array<{
    id: string;
    ok: boolean;
    error?: string;
  }> = [];
  for (const item of pending.slice(0, 50)) {
    const endpoint = store.endpoints.find(
      (entry) => entry.id === item.endpointId,
    );
    try {
      if (!endpoint) throw new Error("端点已删除");
      await callRemote(endpoint, item.input);
      results.push({ id: item.id, ok: true });
    } catch (error) {
      results.push({
        id: item.id,
        ok: false,
        error: error instanceof Error ? error.message : "同步失败",
      });
    }
  }
  await mutateStore((next) => {
    for (const result of results) {
      const item = next.queue.find((entry) => entry.id === result.id);
      if (!item) continue;
      item.attempts += 1;
      item.lastAttemptAt = new Date().toISOString();
      if (result.ok) {
        item.status = "synced";
        item.lastError = null;
      } else {
        item.status = "pending";
        item.lastError = result.error ?? "同步失败";
      }
    }
  });
  return {
    attempted: results.length,
    synced: results.filter((item) => item.ok).length,
    pending: results.filter((item) => !item.ok).length,
    results,
  };
}

export async function hybridSummary() {
  const store = await readStore();
  return {
    endpoints: store.endpoints.length,
    healthy: store.endpoints.filter((item) => item.status === "healthy")
      .length,
    offline: store.endpoints.filter((item) => item.status === "offline")
      .length,
    queue: store.queue.filter((item) => item.status === "pending").length,
    criticalEndpoints: store.endpoints.filter((item) => item.critical).length,
  };
}

export function hybridFilePath() {
  return HYBRID_FILE;
}
