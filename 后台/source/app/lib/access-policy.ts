/**
 * 平台级统一权限判定入口。
 * 角色判断不再散落在各路由里：所有平台动作先映射为 Action，再统一判定与抛出 403。
 * 工作区级权限（owner/admin/editor/viewer + ABAC）仍由 authorization.ts 负责。
 */

export type PlatformRole = "system_admin" | "user";

export interface PlatformActor {
  id: string;
  platformRole: PlatformRole;
}

export type PlatformAction =
  | "system.admin"
  | "marketplace.curate"
  | "marketplace.viewUnlisted";

const PLATFORM_ACTION_RULES: Record<PlatformAction, (actor: PlatformActor) => boolean> = {
  "system.admin": (actor) => actor.platformRole === "system_admin",
  "marketplace.curate": (actor) => actor.platformRole === "system_admin",
  "marketplace.viewUnlisted": (actor) => actor.platformRole === "system_admin",
};

const ACTION_DENIED_MESSAGE: Record<PlatformAction, string> = {
  "system.admin": "仅系统管理员可以执行此操作",
  "marketplace.curate": "仅系统管理员可以管理商城内容",
  "marketplace.viewUnlisted": "仅系统管理员可以查看未上架内容",
};

export function canPerformPlatformAction(
  actor: PlatformActor | null | undefined,
  action: PlatformAction,
): boolean {
  if (!actor) return false;
  const rule = PLATFORM_ACTION_RULES[action];
  return rule ? rule(actor) : false;
}

export function platformPolicyDenied(action: PlatformAction): Response {
  return new Response(
    JSON.stringify({ error: ACTION_DENIED_MESSAGE[action] ?? "没有权限执行此操作" }),
    {
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8" },
    },
  );
}

export function assertPlatformAction(actor: PlatformActor, action: PlatformAction): void {
  if (!canPerformPlatformAction(actor, action)) {
    throw platformPolicyDenied(action);
  }
}

/** 商城条目可见性：普通用户只见管理员上架内容，管理员可见全部用于下架管理 */
export function canSeeMarketplaceListing(
  actor: PlatformActor,
  publisherRole: PlatformRole | string,
): boolean {
  if (canPerformPlatformAction(actor, "marketplace.viewUnlisted")) return true;
  return publisherRole === "system_admin";
}