import { requireEcosystemActor } from "../../../../lib/ecosystem-auth";
import { migrateLegacyManifest } from "../../../../lib/manifest-migration";
import {
  canonicalPackageManifest,
  packageManifestSha256,
  scanPackageManifest,
} from "../../../../lib/package-trust";
import { validateProtocolDocument } from "../../../../lib/protocol-catalog";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      manifest?: unknown;
      protocol?: string;
      document?: unknown;
      workspaceId?: string;
    };
    const actor = await requireEcosystemActor(request, {
      scope: "manifest:validate",
      access: "view",
      workspaceId: body.workspaceId,
    });
    const migration = migrateLegacyManifest(body.manifest ?? body);
    const protocol =
      body.protocol && body.document !== undefined
        ? validateProtocolDocument(body.protocol, body.document)
        : null;
    const security = migration.manifest
      ? scanPackageManifest(migration.manifest)
      : null;
    const canonicalManifest = migration.manifest
      ? canonicalPackageManifest(migration.manifest)
      : null;
    return Response.json({
      workspaceId: actor.workspaceId,
      actor: {
        id: actor.user.id,
        authType: actor.authType,
      },
      ok:
        migration.manifest !== null &&
        !(protocol?.issues.length ?? 0) &&
        (security?.risk !== "high"),
      migration,
      canonicalManifest,
      manifestSha256: canonicalManifest
        ? packageManifestSha256(canonicalManifest)
        : null,
      protocol,
      security,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "校验失败" },
      { status: 500 },
    );
  }
}
