import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../../../../../../db";
import { intentConversations, intentPlans } from "../../../../../../db/schema";
import { requireUser, jsonError } from "../../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../../lib/authorization";
import { summarizeGoalContractPlans } from "../../../../../lib/goal-contract-stats";
import { listWorkGoalContracts } from "../../../../../lib/work-goal-contract-store";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const workspaceId = (url.searchParams.get("workspaceId") ?? "").trim();
    if (!workspaceId) return Response.json({ error: "workspaceId 必填" }, { status: 400 });
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const db = await getDb();
    const rows = await db
      .select({
        id: intentPlans.id,
        goal: intentPlans.goal,
        status: intentPlans.status,
        planJson: intentPlans.planJson,
        createdAt: intentPlans.createdAt,
      })
      .from(intentPlans)
      .innerJoin(intentConversations, eq(intentConversations.id, intentPlans.conversationId))
      .where(
        and(
          eq(intentConversations.workspaceId, workspaceId),
          eq(intentConversations.createdBy, user.id),
        ),
      )
      .orderBy(desc(intentPlans.createdAt))
      .limit(80);
    const workRows = await listWorkGoalContracts(workspaceId, user.id, 12);
    return Response.json({ stats: summarizeGoalContractPlans(rows, workRows) });
  } catch (error) {
    return jsonError(error, "读取目标合同统计失败");
  }
}