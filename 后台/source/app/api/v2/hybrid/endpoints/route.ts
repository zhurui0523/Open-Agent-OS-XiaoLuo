import { requireEcosystemActor } from "../../../../lib/ecosystem-auth";
import {
  deleteHybridEndpoint,
  listHybridEndpoints,
  upsertHybridEndpoint,
} from "../../../../lib/hybrid-runtime";

export async function GET(request: Request) {
  try {
    const actor = await requireEcosystemActor(request, {
      scope: "hybrid:invoke",
      access: "manage",
    });
    return Response.json({
      workspaceId: actor.workspaceId,
      endpoints: await listHybridEndpoints(),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "读取端点失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      workspaceId?: string;
      id?: string;
      name?: string;
      kind?: "agent" | "app" | "tool";
      url?: string;
      localFallback?: "echo" | "manifest-validate" | "skill-summary";
      localFirst?: boolean;
      critical?: boolean;
      timeoutMs?: number;
    };
    const actor = await requireEcosystemActor(request, {
      scope: "hybrid:invoke",
      access: "manage",
      workspaceId: body.workspaceId,
    });
    if (!body.url) {
      return Response.json({ error: "缺少 url" }, { status: 400 });
    }
    const endpoint = await upsertHybridEndpoint({
      id: body.id,
      name: body.name,
      kind: body.kind,
      url: body.url,
      localFallback: body.localFallback,
      localFirst: body.localFirst,
      critical: body.critical,
      timeoutMs: body.timeoutMs,
    });
    return Response.json({ workspaceId: actor.workspaceId, endpoint }, { status: 201 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "写入端点失败" },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const actor = await requireEcosystemActor(request, {
      scope: "hybrid:invoke",
      access: "manage",
    });
    const id = new URL(request.url).searchParams.get("id") ?? "";
    if (!id) return Response.json({ error: "缺少 id" }, { status: 400 });
    const endpoint = await deleteHybridEndpoint(id);
    if (!endpoint) {
      return Response.json({ error: "端点不存在" }, { status: 404 });
    }
    return Response.json({ workspaceId: actor.workspaceId, endpoint });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "删除端点失败" },
      { status: 500 },
    );
  }
}
