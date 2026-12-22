import { and, eq } from "drizzle-orm";
import { getDb } from "../../../../../../../db";
import { kernelRuns } from "../../../../../../../db/schema";
import { requireUser } from "../../../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../../../lib/authorization";
import {
  TASK_STATE_TRANSITIONS,
  transitionKernelRun,
  type TaskState,
} from "../../../../../../lib/task-state-machine";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser(request);
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as {
      to?: TaskState;
      reason?: string;
    };
    if (!body.to || !(body.to in TASK_STATE_TRANSITIONS)) {
      return Response.json({ error: "to 状态无效" }, { status: 400 });
    }
    const db = await getDb();
    const [run] = await db
      .select({ workspaceId: kernelRuns.workspaceId })
      .from(kernelRuns)
      .where(and(eq(kernelRuns.id, id), eq(kernelRuns.createdBy, user.id)))
      .limit(1);
    if (!run) return Response.json({ error: "Run not found" }, { status: 404 });
    await requireWorkspaceAccess(user.id, run.workspaceId, "edit");
    const result = await transitionKernelRun({
      runId: id,
      to: body.to,
      reason: body.reason?.trim() || "api.transition",
      actor: `user:${user.id}`,
    });
    return Response.json(result);
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "状态迁移失败" },
      { status: 500 },
    );
  }
}
