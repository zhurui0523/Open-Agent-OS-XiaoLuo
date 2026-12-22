import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { setAgentEnabled } from "../../../../lib/agent-runtime";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "Agent 操作失败" },
    { status },
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const payload = (await request.json()) as {
      workspaceId?: string;
      action?: "start" | "stop";
      enabled?: boolean;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    const enabled =
      typeof payload.enabled === "boolean"
        ? payload.enabled
        : payload.action === "start"
          ? true
          : payload.action === "stop"
            ? false
            : null;
    if (enabled === null) {
      return errorResponse(new Error("action 只支持 start 或 stop"), 400);
    }
    const agent = await setAgentEnabled({
      packageId: id,
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      enabled,
    });
    return Response.json({ agent });
  } catch (error) {
    return errorResponse(error);
  }
}
