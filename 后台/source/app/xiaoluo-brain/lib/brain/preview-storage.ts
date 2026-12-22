/**
 * 预览沙箱存储桥（父页面侧）：
 * - 沙箱 iframe（allow-scripts，无同源）里 localStorage 被禁，页面通过 postMessage 把写操作回传；
 * - 父页面按「任务 + 入口文件」scope 把快照落在主应用 localStorage；
 * - 重新运行/刷新时把快照作为种子注入 srcDoc，页面首个脚本执行前就能同步读到旧数据。
 *
 * 安全边界：只接收来自对应 iframe contentWindow 的消息（调用方校验 event.source），
 * 只接受固定 type/scope 与字符串键值，只写父页面 localStorage，不 eval、不放宽 sandbox。
 */

export const PREVIEW_STORAGE_MESSAGE = "xiaoluo-preview-storage";
const PREVIEW_STORAGE_PREFIX = "xiaoluo.preview.storage.v1:";
const MAX_STORAGE_BYTES = 256 * 1024;
const MAX_STORED_SCOPES = 20;
const MAX_KEY_LENGTH = 512;
const MAX_VALUE_LENGTH = 64 * 1024;

interface StoredPreviewStorage {
  v: 1;
  updatedAt: number;
  data: Record<string, string>;
}

function storageKey(scope: string): string {
  return PREVIEW_STORAGE_PREFIX + scope;
}

function getLocalStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 读一个 scope 的持久化快照（不存在/损坏都返回空对象，不影响页面启动） */
export function readPreviewStorage(scope: string): Record<string, string> {
  const trimmed = String(scope ?? "").trim();
  if (!trimmed) return {};
  const ls = getLocalStorage();
  if (!ls) return {};
  try {
    const raw = ls.getItem(storageKey(trimmed));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<StoredPreviewStorage> | null;
    const data = parsed?.data;
    if (!data || typeof data !== "object") return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === "string") out[String(key)] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** 清掉超过数量上限的旧 scope，避免预览数据在主应用 localStorage 里无限堆积 */
function prunePreviewStorage(keepScope: string): void {
  const ls = getLocalStorage();
  if (!ls) return;
  const entries: Array<{ key: string; updatedAt: number }> = [];
  try {
    for (let i = 0; i < ls.length; i += 1) {
      const key = ls.key(i);
      if (!key || !key.startsWith(PREVIEW_STORAGE_PREFIX)) continue;
      let updatedAt = 0;
      try {
        const parsed = JSON.parse(ls.getItem(key) ?? "") as Partial<StoredPreviewStorage> | null;
        updatedAt = typeof parsed?.updatedAt === "number" ? parsed.updatedAt : 0;
      } catch {
        updatedAt = 0;
      }
      entries.push({ key, updatedAt });
    }
    entries.sort((a, b) => b.updatedAt - a.updatedAt);
    for (const stale of entries.slice(MAX_STORED_SCOPES)) {
      if (stale.key === storageKey(keepScope)) continue;
      ls.removeItem(stale.key);
    }
  } catch {
    // 清理失败不影响主流程
  }
}

function writePreviewStorage(scope: string, data: Record<string, string>): boolean {
  const trimmed = String(scope ?? "").trim();
  if (!trimmed) return false;
  const ls = getLocalStorage();
  if (!ls) return false;
  const payload: StoredPreviewStorage = { v: 1, updatedAt: Date.now(), data };
  let serialized = "";
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return false;
  }
  if (serialized.length > MAX_STORAGE_BYTES) return false;
  try {
    ls.setItem(storageKey(trimmed), serialized);
    prunePreviewStorage(trimmed);
    return true;
  } catch {
    return false;
  }
}

/**
 * 应用来自沙箱 iframe 的存储消息：
 * 返回 true 表示已识别并处理；调用方必须先确认 event.source === iframe.contentWindow。
 */
export function applyPreviewStorageMessage(scope: string, raw: unknown): boolean {
  const trimmed = String(scope ?? "").trim();
  if (!trimmed || !raw || typeof raw !== "object") return false;
  const msg = raw as {
    type?: unknown;
    scope?: unknown;
    op?: unknown;
    key?: unknown;
    value?: unknown;
  };
  if (msg.type !== PREVIEW_STORAGE_MESSAGE || msg.scope !== trimmed) return false;
  const op = typeof msg.op === "string" ? msg.op : "";
  const data = readPreviewStorage(trimmed);
  if (op === "clear") {
    return writePreviewStorage(trimmed, {});
  }
  if (op === "set") {
    if (typeof msg.key !== "string" || !msg.key || msg.key.length > MAX_KEY_LENGTH) return false;
    if (typeof msg.value !== "string" || msg.value.length > MAX_VALUE_LENGTH) return false;
    data[msg.key] = msg.value;
    return writePreviewStorage(trimmed, data);
  }
  if (op === "remove") {
    const key = typeof msg.key === "string" ? msg.key.slice(0, MAX_KEY_LENGTH) : "";
    if (!key || !(key in data)) return false;
    delete data[key];
    return writePreviewStorage(trimmed, data);
  }
  return false;
}