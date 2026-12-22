import { requireUser } from "../../../lib/auth";
import { requireRequestedWorkspace } from "../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../lib/authorization";
import {
  createFactoryRun,
  FACTORY_PIPELINE,
  factoryCounts,
  factoryRunListItem,
  listFactoryRuns,
} from "../../../lib/factory";
import { FACTORY_KINDS } from "../../../lib/factory-contract";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "Factory 操作失败" },
    { status },
  );
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const requested = url.searchParams.get("workspaceId") ?? "";
    const workspaceId = await requireRequestedWorkspace(request, user.id, "edit", {
      workspaceId: requested,
    });
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    const runs = await listFactoryRuns(workspaceId);
    return Response.json({
      workspaceId,
      pipeline: FACTORY_PIPELINE,
      kinds: FACTORY_KINDS,
      counts: factoryCounts(runs),
      runs: runs.map(factoryRunListItem),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      kind?: string;
      brief?: string;
    };
    const workspaceId = await requireRequestedWorkspace(request, user.id, "edit", payload);
    await requireWorkspaceAccess(user.id, workspaceId, "edit");
    const run = await createFactoryRun({
      workspaceId,
      userId: user.id,
      kind: payload.kind,
      brief: payload.brief,
    });
    return Response.json({ run, counts: factoryCounts(await listFactoryRuns(workspaceId)) }, {
      status: run.status === "failed" ? 422 : 201,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
