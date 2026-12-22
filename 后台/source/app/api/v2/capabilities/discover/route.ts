import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { CAPABILITY_PROTOCOL_VERSION } from "../../../../lib/capability-registry";
import { discoverWorkspaceCapabilities } from "../../../../lib/capability-discovery-server";

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "能力发现失败" },
    { status },
  );
}

function parseDiscoveryInput(payload: {
  query?: unknown;
  q?: unknown;
  kinds?: unknown;
  kind?: unknown;
  includeDisabled?: unknown;
  limit?: unknown;
  minScore?: unknown;
  probeRuntime?: unknown;
}) {
  const query = typeof payload.query === "string" ? payload.query : typeof payload.q === "string" ? payload.q : "";
  const rawKinds = Array.isArray(payload.kinds)
    ? payload.kinds
    : typeof payload.kinds === "string"
      ? payload.kinds.split(",")
      : typeof payload.kind === "string"
        ? payload.kind.split(",")
        : [];
  return {
    query,
    kinds: rawKinds.map((k) => String(k).trim()).filter(Boolean),
    includeDisabled: payload.includeDisabled === true || payload.includeDisabled === "1" || payload.includeDisabled === "true",
    limit: Number(payload.limit) || 8,
    minScore: Number(payload.minScore) || undefined,
    probeRuntime: payload.probeRuntime === true || payload.probeRuntime === "1" || payload.probeRuntime === "true",
  };
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view", payload);
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const input = parseDiscoveryInput(payload);
    const result = await discoverWorkspaceCapabilities({
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      ...input,
    });
    return Response.json({
      protocolVersion: CAPABILITY_PROTOCOL_VERSION,
      workspaceId,
      ...result,
    });
  } catch (error) {
    return errorResponse(error, 500);
  }
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view");
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const url = new URL(request.url);
    const input = parseDiscoveryInput({
      q: url.searchParams.get("q") ?? url.searchParams.get("query") ?? "",
      kind: url.searchParams.get("kind") ?? url.searchParams.get("kinds") ?? "",
      includeDisabled: url.searchParams.get("includeDisabled") ?? "",
      limit: url.searchParams.get("limit") ?? undefined,
      minScore: url.searchParams.get("minScore") ?? undefined,
      probeRuntime: url.searchParams.get("probe") ?? url.searchParams.get("probeRuntime") ?? "",
    });
    if (!input.kinds.length) delete (input as { kinds?: string[] }).kinds;
    const result = await discoverWorkspaceCapabilities({
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      ...input,
    });
    return Response.json({
      protocolVersion: CAPABILITY_PROTOCOL_VERSION,
      workspaceId,
      ...result,
    });
  } catch (error) {
    return errorResponse(error, 500);
  }
}