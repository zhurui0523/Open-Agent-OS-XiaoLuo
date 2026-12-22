import {
  PUBLIC_PROTOCOL_VERSION,
  validateProtocolDocument,
} from "../../../../lib/protocol-catalog";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      protocol?: unknown;
      document?: unknown;
    };
    const slug = typeof body.protocol === "string" ? body.protocol : "";
    const result = validateProtocolDocument(slug, body.document);
    return Response.json({
      protocolVersion: PUBLIC_PROTOCOL_VERSION,
      protocol: result.protocol
        ? {
            slug: result.protocol.slug,
            name: result.protocol.name,
            version: result.protocol.version,
          }
        : null,
      valid: result.protocol !== null && result.issues.length === 0,
      issues: result.issues,
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "协议校验失败" },
      { status: 400 },
    );
  }
}
