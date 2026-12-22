import { protocolCatalog } from "../../../lib/protocol-catalog";

export async function GET() {
  return Response.json(protocolCatalog(), {
    headers: {
      "cache-control": "public, max-age=300",
    },
  });
}
