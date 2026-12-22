import {
  evaluateUpdate,
  fetchUpdateManifest,
  readBuildInfo,
  readUpdateStatus,
  updateFeedConfig,
} from "../../../../../lib/app-update";
import { jsonError, requireUser } from "../../../../../lib/auth";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const current = readBuildInfo();
    const config = updateFeedConfig();
    const canApply = user.platformRole === "system_admin";
    const base = {
      ok: true,
      current,
      configured: Boolean(config.feedUrl),
      canApply,
      signedRequired: Boolean(config.publicKey) || !config.allowUnsigned,
      status: readUpdateStatus(),
    };
    if (!config.feedUrl) {
      return Response.json({
        ...base,
        updateAvailable: false,
        reason: "未配置更新源（UPDATE_FEED_URL）",
      });
    }
    let manifest;
    try {
      manifest = await fetchUpdateManifest(config.feedUrl);
    } catch (error) {
      return Response.json({
        ...base,
        updateAvailable: false,
        reason: error instanceof Error ? error.message : "检查更新失败",
      });
    }
    const decision = evaluateUpdate(manifest, current.version, config);
    return Response.json({
      ...base,
      updateAvailable: decision.updateAvailable,
      reason: decision.reason,
      signed: decision.signed,
      manifest: {
        version: manifest.version,
        notes: manifest.notes ?? "",
        releasedAt: manifest.releasedAt ?? "",
        size: manifest.size,
        migrations: manifest.migrations === true,
      },
    });
  } catch (error) {
    return jsonError(error, "检查更新失败");
  }
}