import { requireUser } from "../../../../lib/auth";
import {
  requireWorkspaceAccess,
  type AuthorizationContext,
} from "../../../../lib/authorization";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { routeAgent, type RoutingPreference, type RoutingRisk } from "../../../../lib/agent-router";
import { recordDomainEvent } from "../../../../lib/domain-events";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json().catch(() => ({}))) as {
      workspaceId?: string;
      intent?: string;
      requiredCapabilities?: string[];
      requiredModalities?: string[];
      risk?: RoutingRisk;
      preference?: RoutingPreference;
      excludeAgentIds?: string[];
      requireSignal?: boolean;
      minScore?: number;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "edit",
      body,
    );
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const context: AuthorizationContext = {
      platformRole: user.platformRole,
      ip,
    };
    await requireWorkspaceAccess(user.id, workspaceId, "edit", context);
    if (!body.intent?.trim()) {
      return Response.json({ error: "缺少 intent" }, { status: 400 });
    }
    const decision = await routeAgent({
      workspaceId,
      userId: user.id,
      platformRole: user.platformRole,
      intent: body.intent,
      requiredCapabilities: body.requiredCapabilities,
      requiredModalities: body.requiredModalities,
      risk: body.risk,
      preference: body.preference,
      excludeAgentIds: body.excludeAgentIds,
      requireSignal: body.requireSignal,
      minScore: body.minScore,
    });
    await recordDomainEvent({
      workspaceId,
      actorUserId: user.id,
      eventType: "agent.router.decided",
      entityType: "agent",
      entityId: decision.selected?.packageId ?? "fallback.builtin",
      detail: {
        policy: decision.policy,
        selected: decision.selected,
        fallback: decision.fallback,
        candidates: decision.candidates.length,
        rejected: decision.rejected.length,
      },
    });
    return Response.json({ decision });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "Agent Router 失败" },
      { status: 500 },
    );
  }
}
