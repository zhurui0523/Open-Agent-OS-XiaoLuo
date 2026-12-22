import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { invokeMcpPrompt } from "../../../../lib/mcp-adapter";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "MCP Prompt 读取失败" },
    { status },
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      packageId?: string;
      name?: string;
      arguments?: Record<string, unknown>;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    if (!payload.packageId || !payload.name) {
      throw new Error("packageId 与 name 必填");
    }
    return Response.json(
      await invokeMcpPrompt({
        workspaceId,
        userId: user.id,
        platformRole: user.platformRole,
        packageId: payload.packageId,
        name: payload.name,
        arguments: payload.arguments,
      }),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
