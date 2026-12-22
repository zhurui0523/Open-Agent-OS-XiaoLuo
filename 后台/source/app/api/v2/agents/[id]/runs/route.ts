import { requireUser } from "../../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../../lib/authorization";
import { listAgentRuns } from "../../../../../lib/agent-runtime";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "查询 Agent 运行失败" },
    { status },
  );
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser(request);
    const { id } = await context.params;
    const url = new URL(request.url);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view", {
      workspaceId: url.searchParams.get("workspaceId") ?? "",
    });
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const runs = await listAgentRuns({
      workspaceId,
      userId: user.id,
      agentPackageId: id,
      limit: Number.parseInt(url.searchParams.get("limit") ?? "30", 10),
    });
    return Response.json({ runs });
  } catch (error) {
    return errorResponse(error, 500);
  }
}
