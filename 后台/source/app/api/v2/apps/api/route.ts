import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { callAppApi } from "../../../../lib/app-runtime";
import {
  enforceRateLimit,
  privateRateLimitSubject,
} from "../../../../lib/rate-limit";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "AppAPI 调用失败" },
    { status },
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      appId?: string;
      method?: string;
      args?: Record<string, unknown>;
      conversationId?: string;
    };
    if (!payload.appId || !payload.method) {
      return Response.json(
        { error: "appId 与 method 必填" },
        { status: 400 },
      );
    }
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    await enforceRateLimit({
      subject: await privateRateLimitSubject(user.id),
      route: "app.api",
      max: 120,
      windowMs: 60_000,
    });
    const result = await callAppApi({
      appId: payload.appId,
      method: payload.method,
      args: payload.args,
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      conversationId: payload.conversationId,
    });
    return Response.json(result, { status: result.ok ? 200 : 400 });
  } catch (error) {
    return errorResponse(error);
  }
}
