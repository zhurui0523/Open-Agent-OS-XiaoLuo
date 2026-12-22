import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { generateSkill } from "../../../../lib/dce";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "Skill 生成失败" },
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
      extraInstructions?: string;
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
    const result = await generateSkill({
      workspaceId,
      userId: user.id,
      task,
      name: payload.name ?? "DCE 专业 Skill",
      description: payload.description,
      extraInstructions: payload.extraInstructions,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
