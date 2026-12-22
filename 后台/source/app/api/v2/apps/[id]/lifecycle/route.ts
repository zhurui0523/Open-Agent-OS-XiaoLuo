import { requireUser } from "../../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../../lib/authorization";
import {
  installApp,
  recoverApp,
  restartApp,
  rollbackApp,
  startApp,
  stopApp,
  updateApp,
  getApp,
} from "../../../../../lib/app-runtime";
import { enforceRateLimit, privateRateLimitSubject } from "../../../../../lib/rate-limit";

type Action =
  | "install"
  | "start"
  | "stop"
  | "restart"
  | "update"
  | "rollback"
  | "recover";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "App 生命周期操作失败" },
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
    return errorResponse(error, 404);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      action?: Action;
      targetVersion?: string;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    await enforceRateLimit({
      subject: await privateRateLimitSubject(user.id),
      route: "app.lifecycle",
      max: 60,
      windowMs: 60_000,
    });
    const action = payload.action;
    const input = {
      appId: id,
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
    };
    switch (action) {
      case "install":
        return Response.json({ app: await installApp(input) });
      case "start":
        return Response.json({ app: await startApp(input) });
      case "stop":
        return Response.json({ app: await stopApp(input) });
      case "restart":
        return Response.json({ app: await restartApp(input) });
      case "update":
        return Response.json({
          app: await updateApp({ ...input, targetVersion: payload.targetVersion }),
        });
      case "rollback":
        return Response.json({ app: await rollbackApp(input) });
      case "recover":
        return Response.json({ app: await recoverApp(input) });
      default:
        return Response.json(
          { error: "action 必须是 install/start/stop/restart/update/rollback/recover" },
          { status: 400 },
        );
    }
  } catch (error) {
    return errorResponse(error);
  }
}

