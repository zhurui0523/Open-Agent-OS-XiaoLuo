import { installPackage } from "../../packages/route";
import { requireEcosystemActor } from "../../../../lib/ecosystem-auth";
import { migrateLegacyManifest } from "../../../../lib/manifest-migration";
import { packageAccessScope } from "../../../../lib/registry-access";
import { upsertMarketplaceListing } from "../../../../lib/marketplace-ecosystem";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      workspaceId?: string;
      manifest?: unknown;
      signature?: string;
      publisherKeyId?: string;
      changelog?: string;
      tags?: string[];
    };
    const actor = await requireEcosystemActor(request, {
      scope: "component:publish",
      access: "manage",
      workspaceId: body.workspaceId,
    });
    const migration = migrateLegacyManifest(body.manifest ?? body);
    if (!migration.manifest) {
      return Response.json(
        {
          error: "Manifest 无法迁移到兼容版本",
          issues: migration.issues,
          warnings: migration.warnings,
        },
        { status: 400 },
      );
    }
    if (packageAccessScope(migration.manifest) !== "marketplace") {
      return Response.json(
        { error: "发布到 Marketplace 需要 access.scope=marketplace" },
        { status: 400 },
      );
    }

    const installRequest = new Request(request.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceId: actor.workspaceId,
        manifest: migration.manifest,
        ...(body.signature ? { signature: body.signature } : {}),
        ...(body.publisherKeyId ? { publisherKeyId: body.publisherKeyId } : {}),
      }),
    });
    const installResponse = await installPackage(installRequest, {
      authenticatedUser: actor.user,
      authorizedWorkspaceId: actor.workspaceId,
    });
    if (!installResponse.ok) return installResponse;
    const installed = (await installResponse.json()) as {
      action: "installed" | "updated";
      package?: { id?: string; packageKey?: string; version?: string };
    };
    if (!installed.package?.id) {
      return Response.json(
        { error: "安装链路没有返回 Package ID" },
        { status: 500 },
      );
    }
    const listing = await upsertMarketplaceListing({
      manifest: migration.manifest,
      packageId: installed.package.id,
      publisher: {
        id: actor.user.id,
        username: actor.user.username,
        displayName: actor.user.displayName,
      },
      changelog: body.changelog ?? "",
      tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
      signature: body.signature,
      publisherKeyId: body.publisherKeyId,
    });
    return Response.json(
      {
        ok: true,
        action: installed.action,
        package: installed.package,
        listing,
        migration: {
          sourceVersion: migration.sourceVersion,
          changed: migration.changed,
          warnings: migration.warnings,
        },
      },
      { status: installResponse.status },
    );
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "发布失败" },
      { status: 500 },
    );
  }
}
