/**
 * POST /api/v2/apps/call
 * 调用已注册软件适配器的结构化工具，不开放任意命令。
 */
import { jsonError, requireUser } from "../../../../lib/auth";
import { callAppAdapterTool } from "../../../../lib/app-bridge";
import { workspaceIdFromRequest } from "../../../../lib/workspace-context";

export async function POST(request: Request) {
  try {
    await requireUser(request);
    const body = (await request.json().catch(() => null)) as
      | {
          adapter?: unknown;
          tool?: unknown;
          args?: unknown;
          conversationId?: unknown;
          sessionId?: unknown;
          workspaceId?: unknown;
        }
      | null;
    const adapter = typeof body?.adapter === "string" ? body.adapter.trim() : "";
    const tool = typeof body?.tool === "string" ? body.tool.trim() : "";
    if (!adapter || !tool) {
      return Response.json({ ok: false, error: "缺少 adapter 或 tool" }, { status: 400 });
    }
    const result = await callAppAdapterTool({
      adapter,
      tool,
      args:
        body?.args && typeof body.args === "object" && !Array.isArray(body.args)
          ? (body.args as Record<string, unknown>)
          : {},
      conversationId:
        typeof body?.conversationId === "string" ? body.conversationId.slice(0, 96) : undefined,
      sessionId: typeof body?.sessionId === "string" ? body.sessionId.slice(0, 96) : undefined,
      workspaceId: workspaceIdFromRequest(request, body ?? undefined) || undefined,
    });
    return Response.json(result);
  } catch (error) {
    return jsonError(error, "调用软件适配器失败");
  }
}
