import { requireUser } from "../../../lib/auth";
import { requireRequestedWorkspace } from "../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../lib/authorization";
import { callAppAdapterTool } from "../../../lib/app-bridge";
import { enforceRateLimit, privateRateLimitSubject } from "../../../lib/rate-limit";

const SESSION_PREFIX = "cadstudio";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "CADStudio 操作失败" },
    { status },
  );
}

function positiveNumber(value: unknown, label: string, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) {
    throw new Error(`${label} 必须是 0-${max} 之间的数字`);
  }
  return parsed;
}

async function runCad(
  action: string,
  payload: Record<string, unknown>,
  workspaceId: string,
) {
  const sessionId = `${SESSION_PREFIX}-${workspaceId}`;
  if (action === "status" || action === "refresh") {
    const status = await callAppAdapterTool({
      adapter: "freecad",
      tool: "status",
      args: {},
      workspaceId,
      sessionId,
    });
    if (!status.ok) throw new Error(status.error || "FreeCAD 不可用");
    const objects = await callAppAdapterTool({
      adapter: "freecad",
      tool: "list_objects",
      args: {},
      workspaceId,
      sessionId,
    });
    return {
      ok: true,
      status: status.result,
      objects: objects.ok ? objects.result : "",
      artifacts: objects.artifacts,
      durationMs: status.durationMs + objects.durationMs,
    };
  }
  if (action === "create_box") {
    const name =
      typeof payload.name === "string" && payload.name.trim()
        ? payload.name.trim().slice(0, 40)
        : "Box";
    const result = await callAppAdapterTool({
      adapter: "freecad",
      tool: "create_box",
      args: {
        name,
        length: positiveNumber(payload.length, "长度", 10_000),
        width: positiveNumber(payload.width, "宽度", 10_000),
        height: positiveNumber(payload.height, "高度", 10_000),
      },
      workspaceId,
      sessionId,
    });
    if (!result.ok) throw new Error(result.error || "创建失败");
    return {
      ok: true,
      result: result.result,
      artifacts: result.artifacts,
      durationMs: result.durationMs,
    };
  }
  if (action === "export_model") {
    const format =
      payload.format === "step" || payload.format === "obj" ? payload.format : "stl";
    const result = await callAppAdapterTool({
      adapter: "freecad",
      tool: "export_model",
      args: { format },
      workspaceId,
      sessionId,
    });
    if (!result.ok) throw new Error(result.error || "导出失败");
    const file = result.artifacts[0];
    return {
      ok: true,
      result: result.result,
      artifacts: result.artifacts,
      downloadUrl: file
        ? `/api/v2/cad-studio/file?workspaceId=${encodeURIComponent(workspaceId)}&name=${encodeURIComponent(file.name)}`
        : undefined,
      durationMs: result.durationMs,
    };
  }
  throw new Error("未知 CADStudio 操作：" + action);
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view");
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    return Response.json(await runCad("status", {}, workspaceId));
  } catch (error) {
    return errorResponse(error, 404);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      workspaceId?: string;
      action?: string;
      name?: string;
      length?: number;
      width?: number;
      height?: number;
      format?: string;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "view",
      payload,
    );
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    await enforceRateLimit({
      subject: await privateRateLimitSubject(user.id),
      route: "cad-studio",
      max: 30,
      windowMs: 60_000,
    });
    return Response.json(
      await runCad(String(payload.action ?? ""), payload, workspaceId),
    );
  } catch (error) {
    return errorResponse(error);
  }
}

