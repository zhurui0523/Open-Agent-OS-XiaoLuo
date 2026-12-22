import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { listAppEvents } from "../../../../lib/app-runtime";

function errorResponse(error: unknown) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "读取 App 事件失败" },
    { status: 500 },
  );
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view");
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const appId = url.searchParams.get("appId") || undefined;
    const after = Number(url.searchParams.get("after") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    return Response.json({
      events: await listAppEvents({
        workspaceId,
        appId,
        after: Number.isFinite(after) ? after : 0,
        limit: Number.isFinite(limit) ? limit : 50,
      }),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
