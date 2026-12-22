import { requireEcosystemActor } from "../../../../../lib/ecosystem-auth";
import { syncHybridQueue } from "../../../../../lib/hybrid-runtime";

export async function POST(request: Request) {
  try {
    const actor = await requireEcosystemActor(request, {
      scope: "hybrid:invoke",
      access: "manage",
    });
    return Response.json({
      workspaceId: actor.workspaceId,
      ...(await syncHybridQueue()),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "同步失败" },
      { status: 500 },
    );
  }
}
