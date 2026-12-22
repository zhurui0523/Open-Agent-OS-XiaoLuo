import { jsonError, requireUser } from "../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { isActionableWorkTask, buildWorkGoalContract } from "../../../../lib/work-goal-contract";
import { recordWorkGoalContract } from "../../../../lib/work-goal-contract-store";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json().catch(() => ({}))) as {
      workspaceId?: string;
      text?: string;
    };
    const workspaceId = (body.workspaceId ?? "").trim();
    if (!workspaceId) return Response.json({ error: "workspaceId 必填" }, { status: 400 });
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const text = (body.text ?? "").trim();
    if (!text) return Response.json({ error: "text 必填" }, { status: 400 });
    if (!isActionableWorkTask(text)) {
      return Response.json({ ok: true, recorded: false, contract: null });
    }
    const contract = buildWorkGoalContract(text);
    const id = await recordWorkGoalContract({ workspaceId, userId: user.id, text, contract });
    return Response.json({ ok: true, recorded: !!id, id, contract });
  } catch (error) {
    return jsonError(error, "保存工作任务目标合同失败");
  }
}