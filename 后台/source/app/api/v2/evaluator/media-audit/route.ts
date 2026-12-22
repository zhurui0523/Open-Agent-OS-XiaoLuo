import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { auditWorkspaceMediaVisuals } from "../../../../lib/media-quality-audit-server";
import { formatMediaVisualAuditSummary } from "../../../../lib/media-quality-audit";
import { collectMediaFactsFromOutputs, type MediaFact } from "../../../../lib/wish-checks";

function errorResponse(error: unknown, status = 500) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "媒体视觉抽检失败" },
    { status },
  );
}

function numberOrUndefined(value: unknown) {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseMediaFacts(payload: Record<string, unknown>): MediaFact[] {
  if (Array.isArray(payload.media)) {
    return payload.media.slice(0, 40).flatMap((item): MediaFact[] => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      const url = typeof record.url === "string" ? record.url.trim() : "";
      if (!url) return [];
      const kindRaw = typeof record.kind === "string" ? record.kind.toLowerCase() : "";
      const kind: MediaFact["kind"] =
        kindRaw === "image" || kindRaw === "video" || kindRaw === "audio"
          ? kindRaw
          : "unknown";
      return [
        {
          kind,
          url,
          ...(numberOrUndefined(record.width)
            ? { width: numberOrUndefined(record.width) }
            : {}),
          ...(numberOrUndefined(record.height)
            ? { height: numberOrUndefined(record.height) }
            : {}),
          ...(numberOrUndefined(record.duration)
            ? { duration: numberOrUndefined(record.duration) }
            : {}),
        },
      ];
    });
  }
  if (Array.isArray(payload.outputs)) {
    const outputs = payload.outputs
      .filter((item): item is string => typeof item === "string")
      .slice(0, 20);
    return collectMediaFactsFromOutputs(outputs);
  }
  return [];
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view", payload);
    await requireWorkspaceAccess(user.id, workspaceId, "view");

    const media = parseMediaFacts(payload);
    if (!media.length) {
      return Response.json(
        { error: "请提供 media（含 url 的媒体列表）或 outputs（工具输出 JSON 列表）" },
        { status: 400 },
      );
    }
    const criteria = Array.isArray(payload.criteria)
      ? payload.criteria
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 12)
      : typeof payload.criteria === "string" && payload.criteria.trim()
        ? [payload.criteria.trim()]
        : [];
    const goal = typeof payload.goal === "string" ? payload.goal.trim().slice(0, 600) : "";
    const limit = numberOrUndefined(payload.limit);
    const result = await auditWorkspaceMediaVisuals({
      workspaceId,
      media,
      criteria,
      goal,
      ...(limit ? { limit } : {}),
    });
    return Response.json({
      workspaceId,
      result,
      summary: formatMediaVisualAuditSummary(result),
    });
  } catch (error) {
    return errorResponse(error);
  }
}