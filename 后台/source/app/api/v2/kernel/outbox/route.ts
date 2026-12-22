import { requireUser } from "../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import {
  drainOutbox,
  ensureOutboxConsumer,
  outboxSnapshot,
} from "../../../../lib/outbox-consumer";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "view",
    );
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    ensureOutboxConsumer();
    return Response.json({ workspaceId, outbox: await outboxSnapshot() });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "outbox 查询失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json().catch(() => ({}))) as {
      workspaceId?: string;
      limit?: number;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "manage",
      body,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "manage");
    const limit = Number.isFinite(body.limit) ? Number(body.limit) : 50;
    const result = await drainOutbox(Math.max(1, Math.min(limit, 200)));
    return Response.json({ ok: true, result, outbox: await outboxSnapshot() });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "outbox 投递失败" },
      { status: 500 },
    );
  }
}
