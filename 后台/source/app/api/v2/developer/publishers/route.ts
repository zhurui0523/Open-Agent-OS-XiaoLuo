import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../../../../../db";
import {
  publisherKeys,
  trustedPublishers,
} from "../../../../../db/schema";
import { requireEcosystemActor } from "../../../../lib/ecosystem-auth";
import { publisherKeyFingerprint } from "../../../../lib/package-trust";
import { mysqlNow } from "../../../../lib/mysql";

const publisherSlugPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/;

export async function GET(request: Request) {
  try {
    const actor = await requireEcosystemActor(request, {
      scope: "component:publish",
      access: "manage",
      workspaceId: new URL(request.url).searchParams.get("workspaceId") ?? undefined,
    });
    const db = await getDb();
    const publishers = await db
      .select()
      .from(trustedPublishers)
      .where(eq(trustedPublishers.createdBy, actor.user.id))
      .orderBy(desc(trustedPublishers.createdAt));
    const keys = await db
      .select({
        id: publisherKeys.id,
        publisherId: publisherKeys.publisherId,
        algorithm: publisherKeys.algorithm,
        fingerprintSha256: publisherKeys.fingerprintSha256,
        status: publisherKeys.status,
        expiresAt: publisherKeys.expiresAt,
        createdAt: publisherKeys.createdAt,
      })
      .from(publisherKeys)
      .orderBy(desc(publisherKeys.createdAt));
    return Response.json({
      publishers,
      keys: keys.filter((key) =>
        publishers.some((publisher) => publisher.id === key.publisherId),
      ),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "读取发布者失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const actor = await requireEcosystemActor(request, {
      scope: "component:publish",
      access: "manage",
      workspaceId: typeof body.workspaceId === "string" ? body.workspaceId : undefined,
    });
    const action = typeof body.action === "string" ? body.action : "";
    const db = await getDb();
    const now = mysqlNow();

    if (action === "register") {
      const slug =
        typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
      const displayName =
        typeof body.displayName === "string" ? body.displayName.trim() : "";
      const publicKeyPem =
        typeof body.publicKeyPem === "string" ? body.publicKeyPem.trim() : "";
      if (!publisherSlugPattern.test(slug) || !displayName) {
        return Response.json(
          { error: "发布者 slug 或显示名称无效" },
          { status: 400 },
        );
      }
      if (!publicKeyPem) {
        return Response.json({ error: "公钥必填" }, { status: 400 });
      }
      let fingerprintSha256 = "";
      try {
        fingerprintSha256 = publisherKeyFingerprint(publicKeyPem);
      } catch {
        return Response.json(
          { error: "公钥必须是有效的 ECDSA P-256 SPKI PEM" },
          { status: 400 },
        );
      }
      const [existing] = await db
        .select()
        .from(trustedPublishers)
        .where(eq(trustedPublishers.slug, slug))
        .limit(1);
      if (existing && existing.createdBy !== actor.user.id) {
        return Response.json({ error: "发布者 slug 已被占用" }, { status: 409 });
      }
      const publisherId = existing?.id ?? `publisher_${crypto.randomUUID()}`;
      if (!existing) {
        await db.insert(trustedPublishers).values({
          id: publisherId,
          slug,
          displayName,
          website:
            typeof body.website === "string" && body.website.trim()
              ? body.website.trim()
              : null,
          contactEmail:
            typeof body.contactEmail === "string" && body.contactEmail.trim()
              ? body.contactEmail.trim().toLowerCase()
              : actor.user.email,
          status: "pending",
          createdBy: actor.user.id,
          createdAt: now,
          updatedAt: now,
        });
      }
      const [existingKey] = await db
        .select()
        .from(publisherKeys)
        .where(
          and(
            eq(publisherKeys.publisherId, publisherId),
            eq(publisherKeys.fingerprintSha256, fingerprintSha256),
          ),
        )
        .limit(1);
      if (existingKey) {
        return Response.json({
          publisher: {
            id: publisherId,
            slug,
            displayName: existing?.displayName ?? displayName,
            status: existing?.status ?? "pending",
          },
          key: { id: existingKey.id, fingerprintSha256 },
          created: false,
        });
      }
      const keyId = `publisher_key_${crypto.randomUUID()}`;
      await db.insert(publisherKeys).values({
        id: keyId,
        publisherId,
        publicKeyPem,
        fingerprintSha256,
        status: "active",
        createdAt: now,
      });
      return Response.json(
        {
          publisher: {
            id: publisherId,
            slug,
            displayName: existing?.displayName ?? displayName,
            status: existing?.status ?? "pending",
          },
          key: { id: keyId, fingerprintSha256 },
          created: !existing,
        },
        { status: 201 },
      );
    }

    return Response.json({ error: "不支持的发布者操作" }, { status: 400 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "发布者操作失败" },
      { status: 500 },
    );
  }
}
