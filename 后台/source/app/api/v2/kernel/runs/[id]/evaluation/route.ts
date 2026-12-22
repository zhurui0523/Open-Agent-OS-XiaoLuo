import { and, eq } from "drizzle-orm";
import { getDb } from "../../../../../../../db";
import { kernelRuns } from "../../../../../../../db/schema";
import { requireUser } from "../../../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../../../lib/authorization";
import { evaluateKernelRun } from "../../../../../../lib/result-evaluator";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser(request);
    const { id } = await context.params;
    const db = await getDb();
    const [run] = await db
      .select({ workspaceId: kernelRuns.workspaceId })
      .from(kernelRuns)
      .where(and(eq(kernelRuns.id, id), eq(kernelRuns.createdBy, user.id)))
      .limit(1);
    if (!run) {
      return Response.json({ error: "Run not found" }, { status: 404 });
    }
    await requireWorkspaceAccess(user.id, run.workspaceId, "view");
    const evaluation = await evaluateKernelRun(id);
    return Response.json({ evaluation });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "结果评估失败",
      },
      { status: 500 },
    );
  }
}
