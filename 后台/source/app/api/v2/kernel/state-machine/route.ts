import { requireUser } from "../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { TASK_STATE_TRANSITIONS } from "../../../../lib/task-state-machine";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "view",
    );
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    return Response.json({
      workspaceId,
      states: Object.keys(TASK_STATE_TRANSITIONS),
      transitions: TASK_STATE_TRANSITIONS,
      terminal: ["succeeded", "canceled"],
      policy: "kernel-task-state-machine.v1",
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "状态机读取失败" },
      { status: 500 },
    );
  }
}
