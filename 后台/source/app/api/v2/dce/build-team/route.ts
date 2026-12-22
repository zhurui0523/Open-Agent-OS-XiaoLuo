import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { buildAgentTeam } from "../../../../lib/dce";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "动态团队组建失败" },
    { status },
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      task?: string;
      maxMembers?: number;
      /** 缺角色时是否现场创建（默认 true）；false 则只复用现成 Agent/Skill */
      createMissing?: boolean;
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
    const result = await buildAgentTeam({
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      task,
      maxMembers: payload.maxMembers,
      createMissing: payload.createMissing,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
