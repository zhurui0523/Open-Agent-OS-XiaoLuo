import { requireUser } from "../../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../../lib/authorization";
import { runAgent } from "../../../../../lib/agent-runtime";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "Agent 运行失败" },
    { status },
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const payload = (await request.json()) as {
      workspaceId?: string;
      task?: string;
      modelId?: string | null;
      context?: string;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    const result = await runAgent({
      packageId: id,
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      task: payload.task ?? "",
      modelId: payload.modelId,
      context: payload.context,
    });
    return Response.json(result, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
