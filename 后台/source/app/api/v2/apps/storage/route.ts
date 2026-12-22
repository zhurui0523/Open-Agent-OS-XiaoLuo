import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { getAppStorage } from "../../../../lib/app-runtime";

function errorResponse(error: unknown, status = 404) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "读取 App 数据失败" },
    { status },
  );
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const appId = url.searchParams.get("appId");
    if (!appId) return Response.json({ error: "appId 必填" }, { status: 400 });
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view");
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    return Response.json(
      await getAppStorage({
        appId,
        workspaceId,
        userId: user.id,
        platformRole: user.platformRole,
      }),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
