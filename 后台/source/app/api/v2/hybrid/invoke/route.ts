import { requireEcosystemActor } from "../../../../lib/ecosystem-auth";
import { invokeHybrid, type HybridMode } from "../../../../lib/hybrid-runtime";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      workspaceId?: string;
      endpointId?: string;
      input?: Record<string, unknown>;
      mode?: HybridMode;
    };
    const actor = await requireEcosystemActor(request, {
      scope: "hybrid:invoke",
      access: "edit",
      workspaceId: body.workspaceId,
    });
    if (!body.endpointId || !body.input) {
      return Response.json(
        { error: "缺少 endpointId 或 input" },
        { status: 400 },
      );
    }
    const result = await invokeHybrid({
      endpointId: body.endpointId,
      payload: body.input,
      mode: body.mode,
    });
    return Response.json({
      workspaceId: actor.workspaceId,
      ...result,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "混合调用失败" },
      { status: 500 },
    );
  }
}
