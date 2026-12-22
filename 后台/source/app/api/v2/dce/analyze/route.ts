import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import {
  analyzeCapabilityGap,
  loadCapabilityManifests,
} from "../../../../lib/dce";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "DCE 分析失败" },
    { status },
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      task?: string;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "view",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const task = payload.task?.trim() ?? "";
    if (!task) return errorResponse(new Error("task 必填"), 400);
    const manifests = await loadCapabilityManifests({
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
    });
    return Response.json({
      analysis: analyzeCapabilityGap(task, manifests),
      registry: {
        total: manifests.length,
        kinds: manifests.reduce<Record<string, number>>((acc, manifest) => {
          acc[manifest.kind] = (acc[manifest.kind] ?? 0) + 1;
          return acc;
        }, {}),
      },
    });
  } catch (error) {
    return errorResponse(error, 500);
  }
}
