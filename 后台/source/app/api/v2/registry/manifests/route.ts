import { and, desc, eq, ne } from "drizzle-orm";
import { getDb } from "../../../../../db";
import {
  packageCapabilities,
  packages,
} from "../../../../../db/schema";
import { requireUser } from "../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import {
  CAPABILITY_PROTOCOL_VERSION,
  registryStats,
  unifiedManifestFromAdapter,
  unifiedManifestFromPackage,
  validateUnifiedManifest,
} from "../../../../lib/capability-registry";
import { packageAvailableToUser } from "../../../../lib/package-availability";
import {
  canAccessRegistryResource,
  packageAccessScope,
} from "../../../../lib/registry-access";
import { listAppAdapters } from "../../../../lib/app-bridge";
import type { XiaoLuoPackageManifest } from "../../../../lib/package-contract";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "view",
    );
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const db = await getDb();
    const [packageRows, capabilityRows] = await Promise.all([
      db
        .select()
        .from(packages)
        .where(
          and(
            packageAvailableToUser(workspaceId, user.id),
            ne(packages.lifecycleState, "uninstalled"),
          ),
        )
        .orderBy(desc(packages.updatedAt)),
      db.select().from(packageCapabilities),
    ]);
    const visiblePackages = packageRows.filter((row) => {
      let manifest: XiaoLuoPackageManifest | null = null;
      try {
        manifest = JSON.parse(row.manifestJson) as XiaoLuoPackageManifest;
      } catch {
        return false;
      }
      return canAccessRegistryResource({
        scope: packageAccessScope(manifest),
        createdBy: row.createdBy,
        userId: user.id,
        platformRole: user.platformRole,
      });
    });
    const visibleIds = new Set(visiblePackages.map((row) => row.id));
    const capabilitiesByPackage = new Map<
      string,
      typeof packageCapabilities.$inferSelect[]
    >();
    for (const capability of capabilityRows) {
      if (!visibleIds.has(capability.packageId)) continue;
      const list = capabilitiesByPackage.get(capability.packageId) ?? [];
      list.push(capability);
      capabilitiesByPackage.set(capability.packageId, list);
    }
    const packageManifests = visiblePackages.map((row) =>
      unifiedManifestFromPackage(
        row,
        capabilitiesByPackage.get(row.id) ?? [],
      ),
    );
    const adapters = await listAppAdapters();
    const adapterManifests = adapters.map(unifiedManifestFromAdapter);
    const manifests = [...packageManifests, ...adapterManifests];
    const validation = manifests
      .map((manifest) => ({
        id: manifest.id,
        kind: manifest.kind,
        issues: validateUnifiedManifest(manifest),
      }))
      .filter((item) => item.issues.length);
    return Response.json({
      protocolVersion: CAPABILITY_PROTOCOL_VERSION,
      workspaceId,
      manifests,
      stats: registryStats(manifests),
      validation,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Capability Registry 读取失败",
      },
      { status: 500 },
    );
  }
}
