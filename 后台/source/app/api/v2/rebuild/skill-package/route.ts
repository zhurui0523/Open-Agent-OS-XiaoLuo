import type { RowDataPacket } from "mysql2/promise";
import { jsonError, requireUser } from "../../../../lib/auth";
import { requireCanvasAccess } from "../../../../lib/authorization";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { mysqlRows } from "../../../../lib/mysql";
import {
  extractRebuildSkillPackage,
  extractRebuildText,
  isCompleteRebuildSkillPackage,
} from "../../../../lib/rebuild-artifacts";
import { installRebuildSkill } from "../../../../lib/rebuild-skill-package";
import { readCanvasGraph } from "../../../../lib/workspace-store";

interface StageTaskRow extends RowDataPacket {
  output_json: string | null;
  run_id: string;
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json()) as {
      canvasId?: unknown;
      workspaceId?: unknown;
    };
    const canvasId =
      typeof body.canvasId === "string" ? body.canvasId.trim() : "";
    if (!canvasId) {
      return Response.json({ error: "缺少 canvasId" }, { status: 400 });
    }
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      body,
    );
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
    const result = await installRebuildSkill({
      workspaceId,
      userId: user.id,
      canvasId,
      canvasTitle: canvas.title,
      instructions: chosen.skillPackage.skill,
      templateYaml: chosen.skillPackage.canvasTemplate,
    });
    return Response.json(
      {
        ...result,
        packageName: chosen.skillPackage.packageName,
        sourceRunId: chosen.row.run_id,
        files: [
          "SKILL.md",
          chosen.skillPackage.canvasTemplate ? "canvas.template.yaml" : null,
          chosen.skillPackage.resultRouting ? "result-routing.yaml" : null,
        ].filter(Boolean),
      },
      { status: result.alreadyInstalled ? 200 : 201 },
    );
  } catch (error) {
    return jsonError(error, "安装七站 Skill 失败");
  }
}
