import { requireUser } from "../../../lib/auth";
import { requireRequestedWorkspace } from "../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../lib/authorization";
import { createAgent, listAgents } from "../../../lib/agent-runtime";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "Agent 操作失败" },
    { status },
  );
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "view",
    );
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    return Response.json({
      agents: await listAgents({
        workspaceId,
        userId: user.id,
        platformRole: user.platformRole,
      }),
    });
  } catch (error) {
    return errorResponse(error, 500);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      name?: string;
      description?: string;
      instructions?: string;
      modelId?: string | null;
      skillCapabilityId?: string | null;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    const agent = await createAgent({
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      name: payload.name ?? "",
      description: payload.description,
      instructions: payload.instructions ?? "",
      modelId: payload.modelId,
      skillCapabilityId: payload.skillCapabilityId,
    });
    return Response.json({ agent }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
