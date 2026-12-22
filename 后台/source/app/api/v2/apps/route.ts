import { requireUser } from "../../../lib/auth";
import { requireRequestedWorkspace } from "../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../lib/authorization";
import { listApps } from "../../../lib/app-runtime";

function errorResponse(error: unknown, status = 500) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "App Runtime 操作失败" },
    { status },
  );
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view");
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    return Response.json({
      protocol: "agentos.app/v0.1",
      apps: await listApps({
        workspaceId,
        userId: user.id,
        platformRole: user.platformRole,
      }),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
