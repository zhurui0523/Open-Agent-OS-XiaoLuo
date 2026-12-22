import { requireEcosystemActor } from "../../../../../lib/ecosystem-auth";
import {
  getMarketplaceListing,
  recordMarketplaceReview,
} from "../../../../../lib/marketplace-ecosystem";

export async function POST(
  request: Request,
  context: { params: Promise<{ key: string }> },
) {
  try {
    const body = (await request.json()) as {
      rating?: number;
      comment?: string;
    };
    const rating = Number(body.rating);
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      return Response.json({ error: "rating 必须为 1–5" }, { status: 400 });
    }
    const actor = await requireEcosystemActor(request, {
      scope: "marketplace:review",
      access: "view",
    });
    const { key } = await context.params;
    const packageKey = decodeURIComponent(key);
    const listing = await recordMarketplaceReview({
      packageKey,
      userId: actor.user.id,
      displayName: actor.user.displayName || actor.user.username,
      rating,
      comment: body.comment ?? "",
    });
    if (!listing) {
      return Response.json({ error: "组件不存在" }, { status: 404 });
    }
    return Response.json({
      listing: await getMarketplaceListing(packageKey),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "评价失败" },
      { status: 500 },
    );
  }
}
