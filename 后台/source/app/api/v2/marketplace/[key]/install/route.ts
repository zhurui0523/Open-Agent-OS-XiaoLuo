import { requireEcosystemActor } from "../../../../../lib/ecosystem-auth";
import { installMarketplaceComponent } from "../../../../../lib/marketplace-install";

export async function POST(
  request: Request,
  context: { params: Promise<{ key: string }> },
) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      workspaceId?: string;
      version?: string;
    };
    const actor = await requireEcosystemActor(request, {
      scope: "component:install",
      access: "manage",
      workspaceId: body.workspaceId,
    });
    const { key } = await context.params;
    return await installMarketplaceComponent({
      request,
      actor,
      packageKey: decodeURIComponent(key),
      version: body.version,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "安装失败" },
      { status: 500 },
    );
  }
}
