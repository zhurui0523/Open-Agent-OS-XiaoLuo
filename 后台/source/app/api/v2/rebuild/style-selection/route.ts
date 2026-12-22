import type { RowDataPacket } from "mysql2/promise";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { jsonError, requireUser } from "../../../../lib/auth";
import { requireCanvasAccess } from "../../../../lib/authorization";
import { mysqlExecute, mysqlRows } from "../../../../lib/mysql";
import { readCanvasGraph, replaceCanvasGraph } from "../../../../lib/workspace-store";
import { rebuildArtifactRoot } from "../../../../lib/rebuild-artifacts";
import {
  extractRebuildStyleOptions,
  withRebuildStyleSelection,
  type RebuildStyleChoice,
} from "../../../../lib/rebuild-style-selection";

interface Stage3Row extends RowDataPacket {
  id: string;
  output_json: string | null;
}

type StyleChoice = RebuildStyleChoice;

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

async function latestStage3(canvasId: string) {
  const rows = await mysqlRows<Stage3Row>(
    `SELECT t.id, t.output_json
       FROM xiaoluo_v2_kernel_tasks t
       JOIN xiaoluo_v2_kernel_runs r ON r.id = t.run_id
      WHERE r.canvas_id = ? AND t.node_id LIKE 'planned_rebuild_03%'
        AND t.status = 'succeeded'
      ORDER BY t.completed_at DESC
      LIMIT 1`,
    [canvasId],
  );
  return rows[0] ?? null;
}

async function readSelection(canvasId: string) {
  const canvas = await readCanvasGraph(canvasId);
  const stage3Node = canvas?.nodes.find((node) => node.id.includes("rebuild_03"));
  const numeric = stage3Node?.parameters?.styleChoice;
  const custom = stage3Node?.parameters?.styleCustom;
  const choice =
    numeric === "1" || numeric === "2" || numeric === "3"
      ? (numeric as StyleChoice)
      : null;
  return {
    choice,
    custom: typeof custom === "string" ? custom : "",
    selectedAt:
      typeof stage3Node?.parameters?.styleSelectedAt === "string"
        ? stage3Node.parameters.styleSelectedAt
        : "",
  };
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const canvasId = new URL(request.url).searchParams.get("canvasId")?.trim() ?? "";
    if (!canvasId) {
      return Response.json({ error: "缺少 canvasId" }, { status: 400 });
    }
    await requireCanvasAccess(user.id, canvasId, "view");
    const row = await latestStage3(canvasId);
    if (!row) {
      return Response.json({ error: "还没有第③站风格产物" }, { status: 404 });
    }
    const output = parseOutput(row.output_json);
    const text = typeof output?.text === "string" ? output.text : "";
    const options = extractRebuildStyleOptions(text).filter((option) =>
      option.body.trim(),
    );
    if (!options.length) {
      return Response.json(
        { error: "第③站还没有三套文字风格产物" },
        { status: 404 },
      );
    }
    const selection = await readSelection(canvasId);
    return Response.json({ canvasId, options, selection });
  } catch (error) {
    return jsonError(error, "读取第③站风格选择失败");
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json()) as {
      canvasId?: unknown;
      choice?: unknown;
      custom?: unknown;
    };
    const canvasId =
      typeof body.canvasId === "string" ? body.canvasId.trim() : "";
    const choice =
      body.choice === "1" || body.choice === "2" || body.choice === "3"
        ? (body.choice as StyleChoice)
        : null;
    const custom = typeof body.custom === "string" ? body.custom.trim().slice(0, 1200) : "";
    if (!canvasId) return Response.json({ error: "缺少 canvasId" }, { status: 400 });
    if (!choice) return Response.json({ error: "choice 只能是 1/2/3" }, { status: 400 });
    if (choice === "3" && custom.length < 4) {
      return Response.json({ error: "选择 3 时必须补充自定义风格描述" }, { status: 400 });
    }
    await requireCanvasAccess(user.id, canvasId, "edit");
    const row = await latestStage3(canvasId);
    if (!row) return Response.json({ error: "还没有第③站风格产物" }, { status: 404 });
    const output = parseOutput(row.output_json) ?? {};
    const text = typeof output.text === "string" ? output.text : "";
    const options = extractRebuildStyleOptions(text);
    const nextText = withRebuildStyleSelection(text, choice, custom);
    const nextOutput = {
      ...output,
      text: nextText,
      data: {
        ...((output.data as Record<string, unknown> | undefined) ?? {}),
        styleSelection: { choice, custom, at: new Date().toISOString() },
      },
    };
    await mysqlExecute(
      "UPDATE xiaoluo_v2_kernel_tasks SET output_json = ? WHERE id = ?",
      [JSON.stringify(nextOutput), row.id],
    );

    const canvas = await readCanvasGraph(canvasId);
    if (canvas) {
      const nextNodes = canvas.nodes.map((node) =>
        node.id.includes("rebuild_03")
          ? {
              ...node,
              parameters: {
                ...(node.parameters ?? {}),
                styleChoice: choice,
                styleCustom: custom,
                styleSelectedAt: new Date().toISOString(),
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
      join(dir, "03-风格选择.json"),
      `${JSON.stringify(
        {
          canvasId,
          choice,
          custom: choice === "3" ? custom : "",
          options,
          selectedAt: new Date().toISOString(),
          note: "重跑第④站后按本选择生成规格与后续代码",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    return Response.json({
      canvasId,
      choice,
      custom: choice === "3" ? custom : "",
      options,
      selectedAt: new Date().toISOString(),
    });
  } catch (error) {
    return jsonError(error, "保存第③站风格选择失败");
  }
}
