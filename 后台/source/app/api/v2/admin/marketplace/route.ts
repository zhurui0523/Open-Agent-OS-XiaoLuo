import type { RowDataPacket } from "mysql2/promise";
import { eq } from "drizzle-orm";
import { getDb } from "../../../../../db";
import { packages } from "../../../../../db/schema";
import { jsonError, requireSystemAdmin } from "../../../../lib/auth";
import { assertPlatformAction } from "../../../../lib/access-policy";
import { mysqlNow, mysqlRows } from "../../../../lib/mysql";
import { packageAccessScope } from "../../../../lib/registry-access";
import {
  listAdminSkillMarket,
  publishAdminSkillMarket,
  unpublishAdminSkillMarket,
} from "../../../../lib/skill-market";

interface AdminPackageRow extends RowDataPacket {
  id: string;
  packageKey: string;
  name: string;
  version: string;
  description: string;
  packageType: "skill" | "plugin";
  enabled: number;
  lifecycleState: string;
  trustState: string;
  manifestJson: string;
  createdBy: string;
  username: string;
  displayName: string;
  platformRole: string;
  updatedAt: string;
}

function parseManifest(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  try {
    const admin = await requireSystemAdmin(request);
    assertPlatformAction(admin, "marketplace.curate");
    const [rows, skillListings] = await Promise.all([
      mysqlRows<AdminPackageRow>(
        `SELECT
           p.id,
           p.package_key AS packageKey,
           p.name,
           p.version,
           p.description,
           p.package_type AS packageType,
           p.enabled,
           p.lifecycle_state AS lifecycleState,
           p.trust_state AS trustState,
           p.manifest_json AS manifestJson,
           p.created_by AS createdBy,
           u.username,
           u.display_name AS displayName,
           u.platform_role AS platformRole,
           p.updated_at AS updatedAt
         FROM xiaoluo_v2_packages p
         INNER JOIN xiaoluo_v2_users u ON u.id = p.created_by
         WHERE p.package_type IN ('skill', 'plugin')
           AND p.lifecycle_state <> 'uninstalled'
         ORDER BY p.updated_at DESC
         LIMIT 300`,
      ),
      listAdminSkillMarket().catch(() => []),
    ]);
    const publishedPackages = rows
      .map((row) => {
        const manifest = parseManifest(row.manifestJson);
        const accessScope = manifest ? packageAccessScope(manifest) : "personal";
        const published =
          accessScope === "marketplace" &&
          Boolean(row.enabled) &&
          row.lifecycleState === "active" &&
          ["trusted", "reviewed"].includes(row.trustState);
        return {
          id: row.id,
          packageKey: row.packageKey,
          name: row.name,
          version: row.version,
          description: row.description,
          packageType: row.packageType,
          accessScope,
          enabled: Boolean(row.enabled),
          lifecycleState: row.lifecycleState,
          trustState: row.trustState,
          published,
          publisher: {
            id: row.createdBy,
            username: row.username,
            displayName: row.displayName,
            platformRole: row.platformRole,
          },
          updatedAt: row.updatedAt,
        };
      })
      .filter((item) => item.published || item.publisher.platformRole === "system_admin");
    return Response.json({
      packages: publishedPackages,
      skillMarket: skillListings,
    });
  } catch (error) {
    return jsonError(error, "读取商城管理数据失败");
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireSystemAdmin(request);
    assertPlatformAction(admin, "marketplace.curate");
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "";

    if (action === "package.publish" || action === "package.unpublish") {
      const packageId = typeof body.packageId === "string" ? body.packageId.trim() : "";
      if (!packageId) {
        return Response.json({ error: "packageId 必填" }, { status: 400 });
      }
      const db = await getDb();
      const [target] = await db
        .select()
        .from(packages)
        .where(eq(packages.id, packageId))
        .limit(1);
      if (!target) {
        return Response.json({ error: "目标包不存在" }, { status: 404 });
      }
      if (target.packageType !== "skill" && target.packageType !== "plugin") {
        return Response.json({ error: "仅支持 Skill / 插件上架" }, { status: 400 });
      }
      let manifest: Record<string, unknown>;
      try {
        const parsed = JSON.parse(target.manifestJson) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("manifest 无效");
        }
        manifest = parsed as Record<string, unknown>;
      } catch {
        return Response.json({ error: "目标包 Manifest 无法解析" }, { status: 400 });
      }
      const currentAccess =
        manifest.access && typeof manifest.access === "object" && !Array.isArray(manifest.access)
          ? (manifest.access as Record<string, unknown>)
          : {};
      const nextScope = action === "package.publish" ? "marketplace" : "personal";
      const nextManifest = {
        ...manifest,
        access: { ...currentAccess, scope: nextScope },
      };
      const now = mysqlNow();
      await db
        .update(packages)
        .set({
          manifestJson: JSON.stringify(nextManifest),
          ...(action === "package.publish"
            ? {
                enabled: true,
                lifecycleState: "active",
                trustState: target.trustState === "trusted" ? "trusted" : "reviewed",
              }
            : {}),
          updatedAt: now,
        })
        .where(eq(packages.id, packageId));
      return Response.json({
        ok: true,
        packageId,
        packageType: target.packageType,
        published: action === "package.publish",
      });
    }

    if (action === "skill.publish") {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const description =
        typeof body.description === "string" ? body.description.trim() : "";
      const content = typeof body.body === "string" ? body.body : "";
      const modality = typeof body.modality === "string" ? body.modality : "text";
      if (!name || !content.trim()) {
        return Response.json({ error: "技能名称与正文必填" }, { status: 400 });
      }
      const result = await publishAdminSkillMarket({
        adminId: admin.id,
        adminName: admin.displayName || admin.username || "系统管理员",
        name,
        description,
        body: content,
        modality,
      });
      return Response.json({ ok: true, ...result, published: true });
    }

    if (action === "skill.unpublish") {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const publisherId =
        typeof body.publisherId === "string" && body.publisherId.trim()
          ? body.publisherId.trim()
          : admin.id;
      if (!name) {
        return Response.json({ error: "技能名称必填" }, { status: 400 });
      }
      const result = await unpublishAdminSkillMarket(publisherId, name);
      return Response.json({ ok: true, name, ...result, published: false });
    }

    return Response.json({ error: "不支持的商城管理操作" }, { status: 400 });
  } catch (error) {
    return jsonError(error, "商城管理操作失败");
  }
}