import { requireEcosystemActor } from "../../../../lib/ecosystem-auth";
import { hybridSummary, listHybridQueue } from "../../../../lib/hybrid-runtime";

export async function GET(request: Request) {
  try {
    const actor = await requireEcosystemActor(request, {
      scope: "hybrid:invoke",
      access: "manage",
    });
    const status = new URL(request.url).searchParams.get("status") ?? undefined;
    return Response.json({
      workspaceId: actor.workspaceId,
      summary: await hybridSummary(),
      queue: await listHybridQueue(status),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "读取同步队列失败" },
      { status: 500 },
    );
  }
}
