import { installPackage } from "../api/v2/packages/route";
import type { EcosystemActor } from "./ecosystem-auth";
import {
  checkMarketplaceDependencies,
  marketplaceManifestForVersion,
  recordMarketplaceInstall,
} from "./marketplace-ecosystem";

/**
 * 用 Marketplace 的版本历史安装组件，复用既有 installPackage 链路。
 */
export async function installMarketplaceComponent(input: {
  request: Request;
  actor: EcosystemActor;
  packageKey: string;
  version?: string;
}) {
  const dependencyCheck = await checkMarketplaceDependencies({
    packageKey: input.packageKey,
    version: input.version ?? "",
    workspaceId: input.actor.workspaceId,
  });
  if (!dependencyCheck.ok) {
    return Response.json(
      {
        error: "缺少依赖组件",
        missing: dependencyCheck.missing,
        packageKey: input.packageKey,
      },
      { status: 409 },
    );
  }
  const selected = await marketplaceManifestForVersion({
    packageKey: input.packageKey,
    version: input.version ?? dependencyCheck.selectedVersion,
  });
  const installRequest = new Request(input.request.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: input.request.headers.get("cookie") ?? "",
    },
    body: JSON.stringify({
      workspaceId: input.actor.workspaceId,
      manifest: selected.manifest,
      signature: selected.signature ?? undefined,
    }),
  });
  const response = await installPackage(installRequest, {
    authenticatedUser: input.actor.user,
    authorizedWorkspaceId: input.actor.workspaceId,
  });
  if (!response.ok) return response;
  const payload = (await response.json()) as {
    action?: string;
    package?: { id?: string; version?: string };
  };
  await recordMarketplaceInstall({
    packageKey: input.packageKey,
    workspaceId: input.actor.workspaceId,
    userId: input.actor.user.id,
    version: payload.package?.version ?? selected.version,
  });
  return Response.json(
    {
      ...payload,
      marketplace: {
        packageKey: input.packageKey,
        version: payload.package?.version ?? selected.version,
        action: payload.action ?? "installed",
      },
    },
    { status: response.status },
  );
}
