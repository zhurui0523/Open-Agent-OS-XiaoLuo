import { eq } from "drizzle-orm";
import { getDb } from "../../db";
import { workspaces } from "../../db/schema";
import { mysqlNow } from "./mysql";

/**
 * 小逻官方模型：
 * - 统一挂在保留工作区 OFFICIAL_MODEL_WORKSPACE_ID 下，由系统管理员在「后台管理 → 官方模型」维护；
 * - 所有用户的模型库都会带上这些连接（可见、可调用、可测试），但不能在「已使用」里改 / 删 / 停用；
 * - uiSchema 里带 OFFICIAL_MODEL_UI_KEY = true 作为识别标记，access scope 记为 workspace。
 */
export const OFFICIAL_MODEL_WORKSPACE_ID = "xiaoluo-official-models";
export const OFFICIAL_MODEL_UI_KEY = "x-xiaoluo-official";
export const OFFICIAL_MODEL_WORKSPACE_NAME = "小逻官方模型";

export function isOfficialModelUi(uiSchema: unknown): boolean {
  if (!uiSchema || typeof uiSchema !== "object" || Array.isArray(uiSchema)) {
    return false;
  }
  return (uiSchema as Record<string, unknown>)[OFFICIAL_MODEL_UI_KEY] === true;
}

export function isOfficialModelUiJson(uiSchemaJson: string): boolean {
  try {
    return isOfficialModelUi(JSON.parse(uiSchemaJson));
  } catch {
    return false;
  }
}

export function isOfficialWorkspace(workspaceId: string | null | undefined) {
  return workspaceId === OFFICIAL_MODEL_WORKSPACE_ID;
}

/** 官方模型需要一个真实存在的保留工作区（外键约束），首次写入时自动建好 */
export async function ensureOfficialModelWorkspace(ownerUserId: string) {
  const db = await getDb();
  const [existing] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, OFFICIAL_MODEL_WORKSPACE_ID))
    .limit(1);
  if (existing) return;
  const now = mysqlNow();
  await db.insert(workspaces).values({
    id: OFFICIAL_MODEL_WORKSPACE_ID,
    name: OFFICIAL_MODEL_WORKSPACE_NAME,
    ownerId: ownerUserId,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}