import { requireUser } from "../../../lib/auth";
import { requireRequestedWorkspace } from "../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../lib/authorization";
import {
  listMcpAdapters,
  registerMcpAdapter,
  type McpServerDescriptor,
} from "../../../lib/mcp-adapter";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "MCP Adapter 操作失败" },
    { status },
  );
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view", {
      workspaceId: url.searchParams.get("workspaceId") ?? "",
    });
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    return Response.json({
      adapters: await listMcpAdapters({
        workspaceId,
        userId: user.id,
        platformRole: user.platformRole,
      }),
    });
  } catch (error) {
    return errorResponse(error, 500);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      descriptor?: McpServerDescriptor;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    if (!payload.descriptor) throw new Error("descriptor 必填");
    const result = await registerMcpAdapter({
      workspaceId,
      userId: user.id,
      descriptor: payload.descriptor,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
