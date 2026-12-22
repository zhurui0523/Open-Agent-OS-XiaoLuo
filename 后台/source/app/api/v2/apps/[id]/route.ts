import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { getApp } from "../../../../lib/app-runtime";

function errorResponse(error: unknown, status = 404) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "App 不存在或不可用" },
    { status },
  );
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view");
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    return Response.json(
      await getApp({
        appId: id,
        workspaceId,
        userId: user.id,
        platformRole: user.platformRole,
      }),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
