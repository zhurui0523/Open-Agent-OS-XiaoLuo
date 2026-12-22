import { requireUser } from "../../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../../lib/authorization";
import {
  approveFactoryRun,
  getFactoryRun,
  publishFactoryRun,
  rerunFactoryPipeline,
  rollbackFactoryRun,
} from "../../../../../lib/factory";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "Factory 操作失败" },
    { status },
  );
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser(request);
    const { id } = await context.params;
    const url = new URL(request.url);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "edit", {
      workspaceId: url.searchParams.get("workspaceId") ?? "",
    });
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    const run = await getFactoryRun(workspaceId, id);
    if (!run) return Response.json({ error: "Factory 运行不存在" }, { status: 404 });
    return Response.json({ run });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser(request);
    const { id } = await context.params;
    const payload = (await request.json()) as {
      workspaceId?: string;
      action?: "rerun" | "approve" | "publish" | "rollback";
      note?: string;
    };
    const workspaceId = await requireRequestedWorkspace(request, user.id, "edit", payload);
    const action = payload.action;
    if (!action || !["rerun", "approve", "publish", "rollback"].includes(action)) {
      return Response.json({ error: "action 只支持 rerun/approve/publish/rollback" }, { status: 400 });
    }
    const level = action === "rerun" ? "edit" : "manage";
    await requireWorkspaceAccess(user.id, workspaceId, level);

    let run;
    if (action === "rerun") {
      run = await rerunFactoryPipeline(workspaceId, id);
    } else if (action === "approve") {
      run = await approveFactoryRun({
        workspaceId,
        runId: id,
        userId: user.id,
        note: payload.note,
      });
    } else if (action === "publish") {
      run = await publishFactoryRun({
        workspaceId,
        runId: id,
        userId: user.id,
        platformRole: user.platformRole,
      });
    } else {
      run = await rollbackFactoryRun({
        workspaceId,
        runId: id,
        userId: user.id,
        platformRole: user.platformRole,
      });
    }
    return Response.json({ run });
  } catch (error) {
    return errorResponse(error);
  }
}
