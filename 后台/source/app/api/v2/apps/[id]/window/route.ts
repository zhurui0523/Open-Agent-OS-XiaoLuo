import { requireUser } from "../../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../../lib/authorization";
import { getAppWindow, updateAppWindow } from "../../../../../lib/app-runtime";
import { enforceRateLimit, privateRateLimitSubject } from "../../../../../lib/rate-limit";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "App 窗口操作失败" },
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
      await getAppWindow({
        appId: id,
        workspaceId,
        userId: user.id,
        platformRole: user.platformRole,
      }),
    );
  } catch (error) {
    return errorResponse(error, 404);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      patch?: Record<string, unknown>;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "view",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    await enforceRateLimit({
      subject: await privateRateLimitSubject(user.id),
      route: "app.window",
      max: 120,
      windowMs: 60_000,
    });
    const patch = payload.patch ?? {};
    return Response.json(
      await updateAppWindow({
        appId: id,
        workspaceId,
        userId: user.id,
        platformRole: user.platformRole,
        patch: {
          open: typeof patch.open === "boolean" ? patch.open : undefined,
          minimized:
            typeof patch.minimized === "boolean" ? patch.minimized : undefined,
          maximized:
            typeof patch.maximized === "boolean" ? patch.maximized : undefined,
          x: typeof patch.x === "number" ? patch.x : undefined,
          y: typeof patch.y === "number" ? patch.y : undefined,
          width: typeof patch.width === "number" ? patch.width : undefined,
          height: typeof patch.height === "number" ? patch.height : undefined,
          zIndex: typeof patch.zIndex === "number" ? patch.zIndex : undefined,
        },
      }),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
