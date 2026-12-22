import { requireUser } from "../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import {
  stopSupervisedProcess,
  supervisorSnapshot,
} from "../../../../lib/process-supervisor";
import { recordDomainEvent } from "../../../../lib/domain-events";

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
      supervisor: supervisorSnapshot(workspaceId),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "统一 supervisor 查询失败",
      },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json().catch(() => ({}))) as {
      workspaceId?: string;
      action?: string;
      processId?: string;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "manage",
      body,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "manage");
    if (body.action !== "stop" || !body.processId) {
      return Response.json(
        { error: "只支持 action=stop 且必须提供 processId" },
        { status: 400 },
      );
    }
    const result = await stopSupervisedProcess(body.processId, "kernel.api");
    await recordDomainEvent({
      workspaceId,
      actorUserId: user.id,
      eventType: "kernel.supervisor.process_stopped",
      entityType: "process",
      entityId: body.processId,
      detail: result,
    });
    return Response.json({ ok: true, result });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "统一 supervisor 停止失败",
      },
      { status: 500 },
    );
  }
}
