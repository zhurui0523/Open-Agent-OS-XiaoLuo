import { requireEcosystemActor } from "../../../../../lib/ecosystem-auth";
import { installMarketplaceComponent } from "../../../../../lib/marketplace-install";
import {
  previousMarketplaceVersion,
  recordMarketplaceRollback,
} from "../../../../../lib/marketplace-ecosystem";

export async function POST(
  request: Request,
  context: { params: Promise<{ key: string }> },
) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      workspaceId?: string;
      targetVersion?: string;
    };
    const actor = await requireEcosystemActor(request, {
      scope: "component:install",
      access: "manage",
      workspaceId: body.workspaceId,
    });
    const { key } = await context.params;
    const packageKey = decodeURIComponent(key);
    const target = await previousMarketplaceVersion({
      packageKey,
      workspaceId: actor.workspaceId,
      targetVersion: body.targetVersion,
    });
    const response = await installMarketplaceComponent({
      request,
      actor,
      packageKey,
      version: target.targetVersion,
    });
    if (!response.ok) return response;
    await recordMarketplaceRollback({
      packageKey,
      fromVersion: target.currentVersion,
      toVersion: target.targetVersion,
      actorUserId: actor.user.id,
    });
    const payload = (await response.json()) as Record<string, unknown>;
    return Response.json(
      {
        ...payload,
        rollback: {
          fromVersion: target.currentVersion,
          toVersion: target.targetVersion,
          packageKey,
        },
      },
      { status: response.status },
    );
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "回滚失败" },
      { status: 500 },
    );
  }
}
