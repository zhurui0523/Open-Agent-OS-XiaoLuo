import { requireEcosystemActor } from "../../../lib/ecosystem-auth";
import {
  listMarketplaceListings,
  marketplaceAnalytics,
} from "../../../lib/marketplace-ecosystem";

export async function GET(request: Request) {
  try {
    const actor = await requireEcosystemActor(request, {
      scope: "marketplace:read",
      access: "view",
    });
    const url = new URL(request.url);
    const data = await listMarketplaceListings({
      query: url.searchParams.get("query") ?? "",
      category: url.searchParams.get("category") ?? "",
      limit: Number(url.searchParams.get("limit") ?? 50),
    });
    return Response.json({
      workspaceId: actor.workspaceId,
      ...data,
      analytics: await marketplaceAnalytics(),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "读取 Marketplace 失败" },
      { status: 500 },
    );
  }
}
