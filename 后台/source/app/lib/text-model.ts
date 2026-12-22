import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../../db";
import { modelConnections } from "../../db/schema";

/**
 * 纯文本对话类协议：只有这些协议 + modalities 含 text 的连接才能被
 * 愿望规划 / 团队设计 / 验收等“系统内置文本调用”选中。
 * 之前直接按 updatedAt 取第一条 healthy 连接，工作区里最新的往往是图片/视频模型，
 * 调用必然失败并静默回退到规则兜底。
 */
const TEXT_PROTOCOLS = new Set([
  "openai-compatible",
  "anthropic-compatible",
  "openai-responses",
  "gemini",
  "generic-rest",
]);

function parseModalities(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function isTextModelConnection(row: {
  protocol?: string | null;
  modalitiesJson?: unknown;
}) {
  if (!row.protocol || !TEXT_PROTOCOLS.has(row.protocol)) return false;
  const modalities = parseModalities(row.modalitiesJson);
  return modalities.length === 0 || modalities.includes("text");
}

/** 取工作区里最近更新的可用文本模型；没有则返回 null（由调用方走兜底） */
export async function pickWorkspaceTextModel(workspaceId: string) {
  const db = await getDb();
  const rows = await db
    .select()
    .from(modelConnections)
    .where(
      and(
        eq(modelConnections.workspaceId, workspaceId),
        eq(modelConnections.enabled, true),
        eq(modelConnections.state, "healthy"),
      ),
    )
    .orderBy(desc(modelConnections.updatedAt));
  return rows.find((row) => isTextModelConnection(row)) ?? null;
}