import type { RowDataPacket } from "mysql2/promise";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { jsonError, requireUser } from "../../../../lib/auth";
import { requireCanvasAccess } from "../../../../lib/authorization";
import { mysqlExecute, mysqlRows } from "../../../../lib/mysql";
import { readCanvasGraph, replaceCanvasGraph } from "../../../../lib/workspace-store";
import { rebuildArtifactRoot } from "../../../../lib/rebuild-artifacts";
import {
  missingRebuildSpecSections,
  withRebuildSpecConfirmation,
} from "../../../../lib/rebuild-style-selection";

interface Stage4Row extends RowDataPacket {
  id: string;
  output_json: string | null;
}

function parseOutput(value: string | null | undefined): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function latestStage4(canvasId: string) {
  const rows = await mysqlRows<Stage4Row>(
    `SELECT t.id, t.output_json
       FROM xiaoluo_v2_kernel_tasks t
       JOIN xiaoluo_v2_kernel_runs r ON r.id = t.run_id
      WHERE r.canvas_id = ? AND t.node_id LIKE 'planned_rebuild_04%'
        AND t.status = 'succeeded'
      ORDER BY t.completed_at DESC
      LIMIT 1`,
    [canvasId],
  );
  return rows[0] ?? null;
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const canvasId = new URL(request.url).searchParams.get("canvasId")?.trim() ?? "";
    if (!canvasId) return Response.json({ error: "缺少 canvasId" }, { status: 400 });
    await requireCanvasAccess(user.id, canvasId, "view");
    const row = await latestStage4(canvasId);
    if (!row) {
      return Response.json({ error: "还没有第④站规格产物" }, { status: 404 });
    }
    const output = parseOutput(row.output_json);
    const text = typeof output?.text === "string" ? output.text : "";
    const data = (output?.data as Record<string, unknown> | undefined) ?? {};
    const confirmation = (data.specConfirmation as Record<string, unknown> | undefined) ?? {};
    const canvas = await readCanvasGraph(canvasId);
    const node = canvas?.nodes.find((item) => item.id.includes("rebuild_04"));
    const paramDecision = node?.parameters?.specDecision;
    return Response.json({
      canvasId,
      confirmedAt:
        typeof confirmation.at === "string"
          ? confirmation.at
          : typeof node?.parameters?.specConfirmedAt === "string"
            ? node.parameters.specConfirmedAt
            : "",
      decision:
        confirmation.decision === "confirm" || paramDecision === "confirm"
          ? "confirm"
          : confirmation.decision === "reject" || paramDecision === "reject"
            ? "reject"
            : null,
      note:
        typeof confirmation.note === "string"
          ? confirmation.note
          : typeof node?.parameters?.specConfirmNote === "string"
            ? node.parameters.specConfirmNote
            : "",
      hasSections: {
        style: text.includes("## 风格选择"),
        cases: text.includes("## 行为用例"),
        adapter: text.includes("## 宿主适配契约"),
        baseline: text.includes("## 截图基线"),
      },
    });
  } catch (error) {
    return jsonError(error, "读取第④站确认状态失败");
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json()) as {
      canvasId?: unknown;
      decision?: unknown;
      note?: unknown;
    };
    const canvasId =
      typeof body.canvasId === "string" ? body.canvasId.trim() : "";
    const decision =
      body.decision === "confirm" || body.decision === "reject"
        ? body.decision
        : null;
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 800) : "";
    if (!canvasId) return Response.json({ error: "缺少 canvasId" }, { status: 400 });
    if (!decision) {
      return Response.json({ error: "decision 只能是 confirm/reject" }, { status: 400 });
    }
    if (decision === "reject" && note.length < 4) {
      return Response.json({ error: "退回修改时必须写清原因" }, { status: 400 });
    }
    await requireCanvasAccess(user.id, canvasId, "edit");
    const row = await latestStage4(canvasId);
    if (!row) return Response.json({ error: "还没有第④站规格产物" }, { status: 404 });
    const output = parseOutput(row.output_json) ?? {};
    const text = typeof output.text === "string" ? output.text : "";
    if (decision === "confirm") {
      const missing = missingRebuildSpecSections(text);
      if (missing.length > 0) {
        return Response.json(
          {
            error: `第④站规格缺少章节：${missing.join("、")}，先重跑第④站再确认`,
          },
          { status: 400 },
        );
      }
    }
    const nextText = withRebuildSpecConfirmation(text, decision, note);
    const nextOutput = {
      ...output,
      text: nextText,
      data: {
        ...((output.data as Record<string, unknown> | undefined) ?? {}),
        specConfirmation: {
          decision,
          note,
          at: new Date().toISOString(),
        },
      },
    };
    await mysqlExecute(
      "UPDATE xiaoluo_v2_kernel_tasks SET output_json = ? WHERE id = ?",
      [JSON.stringify(nextOutput), row.id],
    );

    const canvas = await readCanvasGraph(canvasId);
    if (canvas) {
      const nextNodes = canvas.nodes.map((node) =>
        node.id.includes("rebuild_04")
          ? {
              ...node,
              parameters: {
                ...(node.parameters ?? {}),
                specDecision: decision,
                specConfirmNote: note,
                specConfirmedAt: new Date().toISOString(),
              },
            }
          : node,
      );
      await replaceCanvasGraph({
        canvasId,
        revision: canvas.revision,
        arrangeMode: canvas.arrangeMode,
        viewport: canvas.viewport,
        groups: canvas.groups,
        nodes: nextNodes,
        edges: canvas.edges,
      });
    }

    const dir = join(rebuildArtifactRoot(), canvasId);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "04-规格确认.json"),
      `${JSON.stringify(
        {
          canvasId,
          decision,
          note,
          at: new Date().toISOString(),
          noteText:
            decision === "confirm"
              ? "确认后允许第⑤站开始重开发"
              : "退回修改：第④站规格需要调整后重新确认",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    return Response.json({
      canvasId,
      decision,
      note,
      at: new Date().toISOString(),
    });
  } catch (error) {
    return jsonError(error, "保存第④站确认失败");
  }
}
