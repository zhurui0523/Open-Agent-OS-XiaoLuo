import type { RowDataPacket } from "mysql2/promise";
import { jsonError, requireUser } from "../../../../lib/auth";
import { requireCanvasAccess } from "../../../../lib/authorization";
import { mysqlRows } from "../../../../lib/mysql";
import {
  extractRebuildSkillPackage,
  extractRebuildText,
  isCompleteRebuildSkillPackage,
} from "../../../../lib/rebuild-artifacts";
import { createCanvasFromRebuildTemplate } from "../../../../lib/rebuild-canvas-template";
import {
  ensureRebuildStepCapabilities,
  rebuildSkillPackageId,
} from "../../../../lib/rebuild-skill-package";
import { readCanvasGraph } from "../../../../lib/workspace-store";

interface StageTaskRow extends RowDataPacket {
  output_json: string | null;
  run_id: string;
}

interface CapabilityRow extends RowDataPacket {
  id: string;
}

interface ModelRow extends RowDataPacket {
  id: string;
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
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
    const rows = await mysqlRows<StageTaskRow>(
      `SELECT t.output_json, t.run_id
         FROM xiaoluo_v2_kernel_tasks t
         JOIN xiaoluo_v2_kernel_runs r ON r.id = t.run_id
        WHERE r.canvas_id = ? AND t.node_id LIKE 'planned_rebuild_07%'
          AND t.status = 'succeeded'
        ORDER BY t.completed_at DESC`,
      [canvasId],
    );
    let chosen: { row: StageTaskRow; skillPackage: ReturnType<typeof extractRebuildSkillPackage> } | null = null;
    for (const row of rows) {
      const skillPackage = extractRebuildSkillPackage(
        extractRebuildText(row.output_json),
      );
      if (isCompleteRebuildSkillPackage(skillPackage)) {
        chosen = { row, skillPackage };
        break;
      }
    }
    if (!chosen) {
      return Response.json(
        { error: "该画布还没有完整的第⑦站 Skill 包产物" },
        { status: 409 },
      );
    }
    const capabilityKey = `${rebuildSkillPackageId(canvasId)}.run`;
    const capabilityRows = await mysqlRows<CapabilityRow>(
      `SELECT id FROM xiaoluo_v2_package_capabilities
        WHERE capability_key = ? AND enabled = 1
        LIMIT 1`,
      [capabilityKey],
    );
    const skillCapabilityId = capabilityRows[0]?.id ?? "";
    const modelRows = await mysqlRows<ModelRow>(
      `SELECT id FROM xiaoluo_v2_model_connections
        WHERE enabled = 1 AND state = 'healthy'
          AND protocol IN ('openai-compatible', 'anthropic-compatible', 'gemini')
        ORDER BY priority ASC, created_at DESC
        LIMIT 1`,
    );
    const defaultModelId = modelRows[0]?.id ?? "";
    const stepCapabilityIds = skillCapabilityId
      ? await ensureRebuildStepCapabilities({
          packageId: rebuildSkillPackageId(canvasId),
          packageName: chosen.skillPackage.packageName,
          templateYaml: chosen.skillPackage.canvasTemplate,
        })
      : {};
    const result = await createCanvasFromRebuildTemplate({
      userId: user.id,
      projectId: canvas.projectId,
      title: `${canvas.title} · Skill 适配模板`,
      yaml: chosen.skillPackage.canvasTemplate,
      skillCapabilityId,
      stepCapabilityIds,
      defaultModelId,
      resultRoutingYaml: chosen.skillPackage.resultRouting,
    });
    return Response.json(
      {
        ...result,
        sourceCanvasId: canvasId,
        sourceRunId: chosen.row.run_id,
        templateId: chosen.skillPackage.packageName,
        skillCapabilityId: skillCapabilityId || null,
        stepCapabilities: Object.keys(stepCapabilityIds).length,
      },
      { status: 201 },
    );
  } catch (error) {
    return jsonError(error, "导入第⑦站画布模板失败");
  }
}
