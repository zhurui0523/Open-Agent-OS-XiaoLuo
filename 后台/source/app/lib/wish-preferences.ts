/**
 * 用户长期偏好记忆（愿望理解用）：
 * - 只记录用户明确要求“以后/每次/默认/记住/我喜欢/禁用词”等可跨任务复用的偏好；
 * - 按工作区 + 用户隔离，自动建表，任何异常不影响主流程；
 * - 规划前召回相关偏好注入提示词，并在计划里标注“继承自历史偏好”。
 */
import { mysqlExecute, mysqlNow, mysqlRows } from "./mysql";
import { overlapScore, tokenizeIntent } from "./wish-experience";

export interface WishPreference {
  id: string;
  workspaceId: string;
  userId: string;
  key: string;
  label: string;
  value: string;
  confidence: number;
  updatedAt: string;
  /** 实时派生（不入库）：跨会话时间衰减后的权重与新鲜度 */
  freshness?: PreferenceFreshness;
}

export interface PreferenceFreshness {
  ageDays: number;
  /** 0–1：30 天半衰期，最低保留 0.35，避免旧偏好完全消失 */
  weight: number;
  stale: boolean;
}

/** 类别冲突优先级：安全/禁用词最高，其次品牌、平台、画幅、时长，风格语气最低 */
const PREFERENCE_PRIORITY: Record<string, number> = {
  forbidden: 100,
  brand: 90,
  platform: 80,
  format: 75,
  duration: 70,
  audience: 60,
  color: 50,
  style: 40,
  tone: 30,
};

export const PREFERENCE_HALF_LIFE_DAYS = 30;
export const PREFERENCE_STALE_DAYS = 90;

export function preferencePriority(key: string): number {
  return PREFERENCE_PRIORITY[key] ?? 35;
}

/** 跨会话偏好新鲜度：按距上次确认的天数做指数衰减，超过 90 天标记为需确认 */
export function preferenceFreshness(
  item: Pick<WishPreference, "updatedAt">,
  nowMs: number = Date.now(),
): PreferenceFreshness {
  const parsed = Date.parse(String(item.updatedAt ?? '').replace(' ', 'T'));
  const ageDays = Number.isFinite(parsed)
    ? Math.max(0, Math.floor((nowMs - parsed) / 86_400_000))
    : 0;
  const raw = Math.pow(0.5, ageDays / PREFERENCE_HALF_LIFE_DAYS);
  const weight = Math.max(0.35, Math.round(raw * 100) / 100);
  return { ageDays, weight, stale: ageDays >= PREFERENCE_STALE_DAYS };
}

const EXPLICIT_OVERRIDE_PATTERNS: Record<string, RegExp> = {
  format: /(16[:：]9|9[:：]16|1[:：]1|横版|竖版|方形|画幅)/,
  duration: /(\d+\s*(?:秒|分钟|分)|时长)/,
  platform: /(Windows|macOS|Linux|Web|浏览器|桌面端|移动端|小程序|跨平台)/i,
  audience: /(面向|受众|针对)[^，。；;\n]{1,24}/,
};

function canonicalPreferenceValue(key: string, value: string): string {
  const text = value.trim().toLowerCase();
  if (key === 'format') {
    if (/竖|9[:：]16/.test(text)) return '竖版';
    if (/横|16[:：]9/.test(text)) return '横版';
    if (/1[:：]1|方形/.test(text)) return '方形';
  }
  if (key === 'duration') {
    const minute = text.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分)/);
    if (minute) return String(Math.round(Number(minute[1]) * 60)) + 's';
    const second = text.match(/(\d+(?:\.\d+)?)\s*秒/);
    if (second) return String(Math.round(Number(second[1]))) + 's';
  }
  return text.replace(/\s+/g, '');
}

/**
 * 本次明确要求与历史偏好冲突裁决：
 * 用户本轮亲口说出的画幅/时长/平台/受众覆盖历史偏好，被覆盖项返回在 overridden 里供 UI/日志解释。
 */
export function resolvePreferenceConflicts(
  items: WishPreference[],
  currentText: string | undefined,
): { active: WishPreference[]; overridden: Array<{ preference: WishPreference; currentValue: string }> } {
  const text = String(currentText ?? '').trim();
  if (!text) return { active: items, overridden: [] };
  const active: WishPreference[] = [];
  const overridden: Array<{ preference: WishPreference; currentValue: string }> = [];
  for (const item of items) {
    const pattern = EXPLICIT_OVERRIDE_PATTERNS[item.key];
    if (!pattern) {
      active.push(item);
      continue;
    }
    const match = text.match(pattern);
    if (!match) {
      active.push(item);
      continue;
    }
    const currentValue = match[0].trim();
    const same = canonicalPreferenceValue(item.key, item.value).includes(canonicalPreferenceValue(item.key, currentValue))
      || canonicalPreferenceValue(item.key, currentValue).includes(canonicalPreferenceValue(item.key, item.value));
    if (same) {
      active.push(item);
    } else {
      overridden.push({ preference: item, currentValue });
    }
  }
  return { active, overridden };
}

export interface PreferenceCandidate {
  key: string;
  label: string;
  value: string;
}

const PREFERENCE_LABEL: Record<string, string> = {
  format: "画幅",
  duration: "时长",
  tone: "语气",
  style: "风格",
  color: "颜色",
  forbidden: "禁用词",
  brand: "品牌",
  audience: "受众",
  platform: "平台",
};

const PERSIST_MARKER =
  /(以后|每次|默认|一直|始终|记住|我(?:喜欢|习惯|偏好)|禁用词|不要再|不再用|永远)/;

const CATEGORY_RULES: Array<{
  key: string;
  pattern: RegExp;
}> = [
  {
    key: "forbidden",
    pattern:
      /(?:禁用词|不要用|别用|避免使用|禁止使用|不要出现|不能出现)[：:，,\s]*([^，。；;\n]{1,40})/,
  },
  {
    key: "style",
    pattern: /(?:风格|调性|审美)[^，。；;\n]{0,8}?(?:是|要|偏|用|为|[：:])?\s*([^，。；;\n]{1,40})/,
  },
  {
    key: "tone",
    pattern: /(?:语气|口吻)[^，。；;\n]{0,8}?(?:是|要|偏|用|为|[：:])?\s*([^，。；;\n]{1,40})/,
  },
  {
    key: "color",
    pattern: /(?:主色|色调|颜色|配色)[^，。；;\n]{0,8}?(?:是|要|偏|用|为|[：:])?\s*([^，。；;\n]{1,40})/,
  },
  {
    key: "format",
    pattern: /(竖版|横版|16[:：]9|9[:：]16|1[:：]1|方形)/,
  },
  {
    key: "duration",
    pattern: /(\d+\s*(?:秒|分钟|分))/,
  },
  {
    key: "platform",
    pattern: /(Windows|macOS|Linux|Web|浏览器|桌面端|移动端|小程序|跨平台)/i,
  },
  {
    key: "brand",
    pattern: /(?:品牌(?:名|色)?|logo)[^，。；;\n]{0,8}?(?:是|用|为|[：:])?\s*([^，。；;\n]{1,40})/i,
  },
];

/** 从用户原话中抽取长期偏好候选（纯函数，无副作用） */
export function extractPreferenceCandidates(text: string): PreferenceCandidate[] {
  const raw = text.trim();
  if (!raw || !PERSIST_MARKER.test(raw)) return [];
  const clauses = raw.split(/[。；;\n]/).map((item) => item.trim()).filter(Boolean);
  const byKey = new Map<string, PreferenceCandidate>();
  for (const clause of clauses) {
    if (!clause) continue;
    if (!PERSIST_MARKER.test(clause) && !/禁用词|不要用|避免使用|禁止使用/.test(clause)) {
      continue;
    }
    let added = 0;
    for (const rule of CATEGORY_RULES) {
      if (added >= 3) break;
      const match = clause.match(rule.pattern);
      if (!match) continue;
      const captured = (match[1] ?? match[0] ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
      if (!captured) continue;
      const label = PREFERENCE_LABEL[rule.key] ?? rule.key;
      byKey.set(rule.key, {
        key: rule.key,
        label,
        value: captured,
      });
      added += 1;
    }
  }
  return [...byKey.values()];
}

let ensured: Promise<void> | null = null;

export function ensureWishPreferenceTable(): Promise<void> {
  if (!ensured) {
    ensured = mysqlExecute(`
      CREATE TABLE IF NOT EXISTS xiaoluo_v2_wish_preferences (
        id varchar(120) NOT NULL PRIMARY KEY,
        workspace_id varchar(36) NOT NULL,
        user_id varchar(36) NOT NULL,
        pref_key varchar(40) NOT NULL,
        label varchar(40) NOT NULL,
        value_text varchar(300) NOT NULL,
        confidence decimal(4,2) NOT NULL DEFAULT 0.90,
        created_at datetime(3) NOT NULL,
        updated_at datetime(3) NOT NULL,
        UNIQUE KEY wish_pref_owner_key (workspace_id, user_id, pref_key),
        KEY wish_pref_owner_idx (workspace_id, user_id, updated_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `)
      .then(() => undefined)
      .catch((error) => {
        ensured = null;
        throw error;
      });
  }
  return ensured;
}

/** 记录用户明确表达的长期偏好；同类别新值覆盖旧值 */
export async function recordWishPreferencesFromText(input: {
  workspaceId: string;
  userId: string;
  text: string;
  confidence?: number;
}): Promise<PreferenceCandidate[]> {
  try {
    const candidates = extractPreferenceCandidates(input.text);
    if (!candidates.length) return [];
    await ensureWishPreferenceTable();
    const now = mysqlNow();
    for (const candidate of candidates) {
      await mysqlExecute(
        `INSERT INTO xiaoluo_v2_wish_preferences
          (id, workspace_id, user_id, pref_key, label, value_text, confidence, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           label = VALUES(label),
           value_text = VALUES(value_text),
           confidence = VALUES(confidence),
           updated_at = VALUES(updated_at)`,
        [
          `wish_pref_${crypto.randomUUID()}`,
          input.workspaceId,
          input.userId,
          candidate.key,
          candidate.label,
          candidate.value.slice(0, 300),
          Math.max(0.5, Math.min(1, input.confidence ?? 0.9)),
          now,
          now,
        ],
      );
    }
    return candidates;
  } catch {
    return [];
  }
}

export async function listWishPreferences(
  workspaceId: string,
  userId: string,
): Promise<WishPreference[]> {
  try {
    await ensureWishPreferenceTable();
    const rows = await mysqlRows<
      {
        id: string;
        workspace_id: string;
        user_id: string;
        pref_key: string;
        label: string;
        value_text: string;
        confidence: string | number;
        updated_at: Date | string;
      } & import("mysql2/promise").RowDataPacket
    >(
      `SELECT id, workspace_id, user_id, pref_key, label, value_text, confidence, updated_at
         FROM xiaoluo_v2_wish_preferences
        WHERE workspace_id = ? AND user_id = ?
        ORDER BY updated_at DESC
        LIMIT 40`,
      [workspaceId, userId],
    );
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      userId: row.user_id,
      key: row.pref_key,
      label: row.label,
      value: row.value_text,
      confidence: Number(row.confidence ?? 0.9),
      updatedAt: String(row.updated_at),
    }));
  } catch {
    return [];
  }
}

export async function deleteWishPreference(
  workspaceId: string,
  userId: string,
  id: string,
): Promise<boolean> {
  try {
    await ensureWishPreferenceTable();
    await mysqlExecute(
      `DELETE FROM xiaoluo_v2_wish_preferences
        WHERE workspace_id = ? AND user_id = ? AND id = ?`,
      [workspaceId, userId, id],
    );
    return true;
  } catch {
    return false;
  }
}

/** 规划前按当前愿望召回相关长期偏好（通用偏好类别保底注入） */
export async function findRelevantWishPreferences(input: {
  workspaceId: string;
  userId: string;
  query: string;
  limit?: number;
  /** 测试注入当前时刻，默认 Date.now() */
  nowMs?: number;
}): Promise<WishPreference[]> {
  if (!input.userId) return [];
  const all = await listWishPreferences(input.workspaceId, input.userId);
  if (!all.length) return [];
  const queryTokens = tokenizeIntent(input.query);
  const universalKeys = new Set([
    "tone",
    "style",
    "forbidden",
    "color",
    "format",
    "brand",
  ]);
  const nowMs = input.nowMs ?? Date.now();
  const scored = all
    .map((item) => {
      const freshness = preferenceFreshness(item, nowMs);
      const enriched: WishPreference = { ...item, freshness };
      const overlap = overlapScore(queryTokens, `${item.label} ${item.key} ${item.value}`);
      // 跨会话衰减：旧偏好权重下降；冲突优先级高（禁用词/品牌/平台）的类别获得更高先验
      const priorityBoost = preferencePriority(item.key) / 100;
      const score =
        (overlap * 2 + (universalKeys.has(item.key) ? 1 : 0) + item.confidence) *
          freshness.weight +
        priorityBoost;
      return { item: enriched, score };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const priority = preferencePriority(b.item.key) - preferencePriority(a.item.key);
      if (priority !== 0) return priority;
      return b.item.updatedAt.localeCompare(a.item.updatedAt);
    })
    .slice(0, Math.max(1, input.limit ?? 6));
  return scored.map((entry) => entry.item);
}

export function formatPreferencesForPrompt(items: WishPreference[], currentText?: string): string {
  if (!items.length) return "";
  const { active, overridden } = resolvePreferenceConflicts(items, currentText);
  const lines: string[] = [];
  if (active.length) {
    lines.push(
      "用户长期偏好（用户之前明确要求记住的；除非本次用户明确否定，否则默认继承；与本次明确要求冲突时以本次为准，并在 assumptions 里说明）：",
    );
    for (const item of active) {
      const fresh = item.freshness ?? preferenceFreshness(item);
      const level = preferencePriority(item.key) >= 70 ? "高优先级" : preferencePriority(item.key) >= 50 ? "中优先级" : "参考";
      const age = fresh.stale
        ? `（${fresh.ageDays} 天未更新，已衰减，使用前请确认仍适用）`
        : fresh.ageDays >= 14
          ? `（${fresh.ageDays} 天前更新，权重 ${fresh.weight}）`
          : "";
      lines.push(`- ${item.label}：${item.value}｜${level}${age}`);
    }
  }
  if (overridden.length) {
    lines.push(
      `本次明确要求已覆盖历史偏好：${overridden
        .map((entry) => `${entry.preference.label}（历史「${entry.preference.value}」→ 本次「${entry.currentValue}」）`)
        .join("；")}。以本次为准，不再继承被覆盖项。`,
    );
  }
  return lines.join("\n");
}