import {
  LEGACY_COMPATIBILITY_POLICY,
  migrateLegacyManifest,
} from "../../../../lib/manifest-migration";
import {
  PROTOCOLS,
  PUBLIC_PROTOCOL_VERSION,
  validateProtocolDocument,
} from "../../../../lib/protocol-catalog";

export async function GET() {
  return Response.json({
    protocolVersion: PUBLIC_PROTOCOL_VERSION,
    policy: LEGACY_COMPATIBILITY_POLICY,
    protocols: PROTOCOLS.map((protocol) => ({
      slug: protocol.slug,
      version: protocol.version,
      status: protocol.status,
      accepts: protocol.compatibility.accepts,
    })),
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      manifest?: unknown;
      protocol?: string;
      document?: unknown;
    };
    const migration = migrateLegacyManifest(body.manifest ?? body);
    const protocol =
      body.protocol && body.document !== undefined
        ? validateProtocolDocument(body.protocol, body.document)
        : null;
    return Response.json({
      protocolVersion: PUBLIC_PROTOCOL_VERSION,
      policy: LEGACY_COMPATIBILITY_POLICY,
      migration,
      protocol,
      ok: migration.manifest !== null && !(protocol?.issues.length ?? 0),
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "迁移失败" },
      { status: 400 },
    );
  }
}
