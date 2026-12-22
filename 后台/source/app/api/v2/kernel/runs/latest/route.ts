import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../../../../../../db";
import { kernelRuns } from "../../../../../../db/schema";
import { requireUser } from "../../../../../lib/auth";
import { requireCanvasAccess } from "../../../../../lib/authorization";
import { readKernelRun } from "../../../../../lib/kernel-worker";

/**
 * 对话器验收可视化：返回当前画布最近一次运行的验收结果与返工记录。
 * 数据全部来自真实落账：run.result_evaluated 事件 + graph.metadata.reworkCount / reworkHistory。
 */
export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const canvasId = new URL(request.url).searchParams.get("canvasId")?.trim();
    if (!canvasId) return Response.json({ error: "canvasId 必填" }, { status: 400 });
    await requireCanvasAccess(user.id, canvasId, "view");
    const db = await getDb();
    const [latest] = await db
      .select({ id: kernelRuns.id })
      .from(kernelRuns)
      .where(and(eq(kernelRuns.canvasId, canvasId), eq(kernelRuns.createdBy, user.id)))
      .orderBy(desc(kernelRuns.createdAt))
      .limit(1);
    if (!latest) return Response.json({ latest: null });
    const detail = await readKernelRun(latest.id, user.id);
    const events = Array.isArray(detail.events) ? detail.events : [];
    let evaluation: Record<string, unknown> | null = null;
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i] as { eventType?: string; payloadJson?: string | null };
      if (event.eventType !== "run.result_evaluated" || !event.payloadJson) continue;
      try {
        const parsed = JSON.parse(event.payloadJson) as Record<string, unknown>;
        if (Array.isArray(parsed.checks) || parsed.score !== undefined) {
          evaluation = parsed;
          break;
        }
      } catch {
        /* 跳过损坏载荷，继续往前找 */
      }
    }
    let reworkCount = 0;
    let reworkHistory: unknown[] = [];
    try {
      const graph = JSON.parse(detail.run.graphJson || "{}") as {
        metadata?: { reworkCount?: unknown; reworkHistory?: unknown };
      };
      if (typeof graph.metadata?.reworkCount === "number") reworkCount = graph.metadata.reworkCount;
      if (Array.isArray(graph.metadata?.reworkHistory)) reworkHistory = graph.metadata.reworkHistory;
    } catch {
      /* 图损坏时仍返回验收结果 */
    }
    return Response.json({
      latest: {
        runId: detail.run.id,
        status: detail.run.status,
        error: detail.run.error ?? null,
        updatedAt: detail.run.updatedAt ?? detail.run.completedAt ?? null,
        evaluation,
        reworkCount,
        reworkHistory,
        tasks: (Array.isArray(detail.tasks) ? detail.tasks : []).map((task) => {
          const item = task as {
            id?: string;
            nodeId?: string;
            status?: string;
            attempt?: number;
            error?: string | null;
          };
          return {
            id: item.id ?? "",
            nodeId: item.nodeId ?? "",
            status: item.status ?? "queued",
            attempt: Number(item.attempt ?? 0),
            error: item.error ?? null,
          };
        }),
      },
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "读取验收结果失败" },
      { status: 500 },
    );
  }
}