import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { installAppPackage } from "../../../../lib/app-runtime";
import {
  enforceRateLimit,
  privateRateLimitSubject,
} from "../../../../lib/rate-limit";

function errorResponse(error: unknown) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "App 安装失败" },
    { status: 400 },
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      manifest?: unknown;
      package?: unknown;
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
      route: "app.install",
      max: 20,
      windowMs: 60_000,
    });
    const packagePayload = payload.manifest ?? payload.package;
    if (!packagePayload) {
      return Response.json({ error: "manifest 必填" }, { status: 400 });
    }
    return Response.json(
      {
        app: await installAppPackage({
          workspaceId,
          userId: user.id,
          platformRole: user.platformRole,
          payload: packagePayload,
        }),
      },
      { status: 201 },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
