/**
 * P7 生态路由统一身份入口：
 * - 浏览器会话：沿用 requireUser + 工作区授权
 * - 第三方 CLI/SDK：Bearer Developer API Key
 */
import type { AuthUser } from "./auth";
import { requireUser } from "./auth";
import {
  authenticateDeveloperRequest,
  hasDeveloperScope,
  type DeveloperScope,
} from "./developer-auth";
import { requireWorkspaceAccess, type AccessLevel } from "./authorization";
import { requireRequestedWorkspace } from "./workspace-context";

export interface EcosystemActor {
  user: AuthUser;
  workspaceId: string;
  authType: "session" | "api-key";
  keyId?: string;
}

export async function requireEcosystemActor(
  request: Request,
  options: {
    scope: DeveloperScope;
    access: AccessLevel;
    workspaceId?: string;
  },
): Promise<EcosystemActor> {
  const developer = await authenticateDeveloperRequest(request);
  if (developer) {
    if (!hasDeveloperScope(developer, options.scope)) {
      throw new Response(JSON.stringify({ error: "API Key 缺少所需 scope" }), {
        status: 403,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    const workspaceId = options.workspaceId ?? developer.workspaceId;
    if (workspaceId !== developer.workspaceId) {
      throw new Response(
        JSON.stringify({ error: "API Key 不能跨工作区使用" }),
        {
          status: 403,
          headers: { "content-type": "application/json; charset=utf-8" },
        },
      );
    }
    await requireWorkspaceAccess(
      developer.user.id,
      workspaceId,
      options.access,
    );
    return {
      user: developer.user,
      workspaceId,
      authType: "api-key",
      keyId: developer.keyId,
    };
  }

  const user = await requireUser(request);
  const workspaceId = await requireRequestedWorkspace(
    request,
    user.id,
    options.access,
    options.workspaceId ? { workspaceId: options.workspaceId } : undefined,
  );
  return { user, workspaceId, authType: "session" };
}
