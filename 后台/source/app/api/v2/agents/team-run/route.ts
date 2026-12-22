import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { runAgentTeam } from "../../../../lib/agent-runtime";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "Agent 团队启动失败" },
    { status },
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      agentPackageIds?: string[];
      task?: string;
      context?: string;
      modelId?: string | null;
      mode?: "pipeline" | "parallel";
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    const team = await runAgentTeam({
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      packageIds: payload.agentPackageIds ?? [],
      task: payload.task ?? "",
      context: payload.context,
      modelId: payload.modelId,
      mode: payload.mode,
    });
    return Response.json(team, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
