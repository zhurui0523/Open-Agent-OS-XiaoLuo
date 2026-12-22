/**
 * 愿望经验沉淀（最小版）：
 * - 规划成功 / 验收通过 / 返工与失败都会写入经验表；
 * - 下次规划同类愿望时按关键词重合度取 top-k 注入提示词，只作参考。
 * 表在首次使用时自动创建；任何异常都不影响主流程。
 */

import { mysqlExecute, mysqlNow, mysqlRows } from "./mysql";

export interface WishExperience {
  id: string;
  workspaceId: string;
  kind: string;
  intent: string;
  summary: string;
  payload: Record<string, unknown>;
  score: number;
  createdAt: string;
}

export interface RecordWishExperienceInput {
  workspaceId: string;
  kind: "plan" | "success" | "failure" | "rework";
  intent: string;
  summary: string;
  payload?: Record<string, unknown>;
  score?: number;
}

let ensured: Promise<void> | null = null;

export function ensureWishExperienceTable(): Promise<void> {
  if (!ensured) {
    ensured = mysqlExecute(`
      CREATE TABLE IF NOT EXISTS xiaoluo_v2_wish_experiences (
        id varchar(120) NOT NULL PRIMARY KEY,
        workspace_id varchar(36) NOT NULL,
        kind varchar(40) NOT NULL,
        intent_text text NOT NULL,
        summary text NOT NULL,
        payload_json longtext NOT NULL,
        score int NOT NULL DEFAULT 1,
        created_at datetime(3) NOT NULL,
        KEY wish_exp_workspace_idx (workspace_id, created_at)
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

/** 轻量分词：英文/数字按词，中文按二元组（足够做同类愿望匹配） */
export function tokenizeIntent(text: string): string[] {
  const tokens = new Set<string>();
  const segments = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const segment of segments) {
    if (/^[a-z0-9]+$/.test(segment)) {
      if (segment.length >= 2) tokens.add(segment);
      continue;
    }
    const chars = [...segment];
    if (chars.length <= 2) {
      tokens.add(segment);
      continue;
    }
    for (let index = 0; index < chars.length - 1; index += 1) {
      tokens.add(`${chars[index]}${chars[index + 1]}`);
    }
  }
  return [...tokens];
}

export function overlapScore(queryTokens: string[], candidateText: string): number {
  if (!queryTokens.length) return 0;
  const candidate = new Set(tokenizeIntent(candidateText));
  let score = 0;
  for (const token of queryTokens) {
    if (candidate.has(token)) score += 1;
  }
  return score;
}

export async function recordWishExperience(
  input: RecordWishExperienceInput,
): Promise<boolean> {
  try {
    await ensureWishExperienceTable();
    const intentText = input.intent.slice(0, 2000);
    const summary = input.summary.slice(0, 2000);
    // 去重：同一工作区 7 天内相同 kind + 愿望 + 摘要不再重复写
    const existing = await mysqlRows<
      { id: string } & import("mysql2/promise").RowDataPacket
    >(
      `SELECT id FROM xiaoluo_v2_wish_experiences
        WHERE workspace_id = ? AND kind = ? AND intent_text = ? AND summary = ?
          AND created_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY)
        LIMIT 1`,
      [input.workspaceId, input.kind, intentText, summary],
    );
    if (existing.length) return false;
    await mysqlExecute(
      `INSERT INTO xiaoluo_v2_wish_experiences
        (id, workspace_id, kind, intent_text, summary, payload_json, score, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `wish_exp_${crypto.randomUUID()}`,
        input.workspaceId,
        input.kind,
        intentText,
        summary,
        JSON.stringify(input.payload ?? {}).slice(0, 20000),
        input.score ?? 1,
        mysqlNow(),
      ],
    );
    // 过期清理：90 天前且同一工作区最多保留最近 200 条
    await mysqlExecute(
      `DELETE FROM xiaoluo_v2_wish_experiences
        WHERE workspace_id = ? AND created_at < DATE_SUB(NOW(3), INTERVAL 90 DAY)`,
      [input.workspaceId],
    ).catch(() => undefined);
    await mysqlExecute(
      `DELETE FROM xiaoluo_v2_wish_experiences
        WHERE workspace_id = ?
          AND id NOT IN (
            SELECT id FROM (
              SELECT id FROM xiaoluo_v2_wish_experiences
               WHERE workspace_id = ?
               ORDER BY created_at DESC
               LIMIT 200
            ) AS keep_rows
          )`,
      [input.workspaceId, input.workspaceId],
    ).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

export async function findRelevantWishExperiences(
  workspaceId: string,
  query: string,
  limit = 4,
): Promise<WishExperience[]> {
  try {
    await ensureWishExperienceTable();
    const rows = await mysqlRows<
      {
        id: string;
        workspace_id: string;
        kind: string;
        intent_text: string;
        summary: string;
        payload_json: string;
        score: number;
        created_at: Date | string;
      } & import("mysql2/promise").RowDataPacket
    >(
      `SELECT id, workspace_id, kind, intent_text, summary, payload_json, score, created_at
         FROM xiaoluo_v2_wish_experiences
        WHERE workspace_id = ?
        ORDER BY created_at DESC
        LIMIT 300`,
      [workspaceId],
    );
    const queryTokens = tokenizeIntent(query);
    if (!queryTokens.length || !rows.length) return [];
    const scored = rows
      .map((row) => {
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        } catch {
          payload = {};
        }
        const tags = Array.isArray(payload.tags) ? payload.tags.join(" ") : "";
        const score =
          overlapScore(queryTokens, row.intent_text) * 2 +
          overlapScore(queryTokens, `${row.summary} ${tags}`);
        return {
          row,
          payload,
          score,
        };
      })
      .filter((item) => item.score >= 2)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return String(b.row.created_at).localeCompare(String(a.row.created_at));
      })
      .slice(0, Math.max(1, limit))
      .map(({ row, payload }) => ({
        id: row.id,
        workspaceId: row.workspace_id,
        kind: row.kind,
        intent: row.intent_text,
        summary: row.summary,
        payload,
        score: Number(row.score ?? 0),
        createdAt: String(row.created_at),
      }));
    return scored;
  } catch {
    return [];
  }
}

export function formatExperiencesForPrompt(items: WishExperience[]): string {
  if (!items.length) return "";
  const lines = items.map((item, index) => {
    const label =
      item.kind === "failure" || item.kind === "rework" ? "踩坑" : "可参考做法";
    return `${index + 1}. [${label}] ${item.summary.slice(0, 320)}`;
  });
  return [
    "历史经验（同一工作区里同类愿望之前的做法与踩坑，仅供参考：适用的沿用，不适用的忽略）：",
    ...lines,
  ].join("\n");
}