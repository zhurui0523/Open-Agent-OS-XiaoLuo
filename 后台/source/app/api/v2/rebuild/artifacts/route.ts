import { jsonError } from "../../../../lib/auth";
import { requireCanvasAccess } from "../../../../lib/authorization";
import { requireWorkspaceContext } from "../../../../lib/cloud-context";
import { materializeRebuildArtifacts } from "../../../../lib/rebuild-artifacts";
import { readCanvasGraph } from "../../../../lib/workspace-store";

export async function POST(request: Request) {
  try {
    const { user, home } = await requireWorkspaceContext(request);
    const body = (await request.json()) as { canvasId?: unknown };
    const canvasId =
      typeof body.canvasId === "string" ? body.canvasId.trim() : "";
    if (!canvasId) {
      return Response.json({ error: "缺少 canvasId" }, { status: 400 });
    }
    await requireCanvasAccess(user.id, canvasId, "edit");
    const canvas = await readCanvasGraph(canvasId);
    if (!canvas) {
      return Response.json({ error: "画布不存在" }, { status: 404 });
    }
    const result = await materializeRebuildArtifacts({
      canvasId,
      graphJson: JSON.stringify({ nodes: canvas.nodes }),
      workspaceId: home.workspaceId,
    });
    if (!result) {
      return Response.json(
        { error: "该画布没有可导出的七站重建产物" },
        { status: 409 },
      );
    }
    return Response.json(result);
  } catch (error) {
    return jsonError(error, "导出七站产物失败");
  }
}
