import { requireEcosystemActor } from "../../../../lib/ecosystem-auth";
import { getMarketplaceListing } from "../../../../lib/marketplace-ecosystem";

export async function GET(
  request: Request,
  context: { params: Promise<{ key: string }> },
) {
  try {
    await requireEcosystemActor(request, {
      scope: "marketplace:read",
      access: "view",
    });
    const { key } = await context.params;
    const listing = await getMarketplaceListing(decodeURIComponent(key));
    if (!listing) {
      return Response.json({ error: "组件不存在" }, { status: 404 });
    }
    return Response.json({ listing });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "读取组件失败" },
      { status: 500 },
    );
  }
}
