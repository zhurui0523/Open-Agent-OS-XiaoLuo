import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { generateAgent } from "../../../../lib/dce";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "Agent 生成失败" },
    { status },
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      task?: string;
      name?: string;
      description?: string;
      modelId?: string | null;
      lifecycle?: "ephemeral" | "project";
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    const task = payload.task?.trim() ?? "";
    if (!task) return errorResponse(new Error("task 必填"), 400);
    const result = await generateAgent({
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      task,
      name: payload.name ?? "DCE 专业 Agent",
      description: payload.description,
      modelId: payload.modelId,
      lifecycle: payload.lifecycle,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
