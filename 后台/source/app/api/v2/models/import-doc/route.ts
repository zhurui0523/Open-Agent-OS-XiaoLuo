import { requireUser } from "../../../../lib/auth";
import {
  docApiParameterSchema,
  guessConnectionName,
  guessModelNameFromEndpoint,
  parseApiDocument,
} from "../../../../lib/doc-api-import";

// 用户粘贴第三方接口文档 → 解析成连接规格（不落库，前端确认后再走 POST /api/v2/models）
export async function POST(request: Request) {
  try {
    await requireUser(request);
    const payload = (await request.json()) as {
      document?: string;
      documentText?: string;
    };
    const document = String(payload.document ?? payload.documentText ?? "");
    const parsed = parseApiDocument(document);
    if (!parsed.spec) {
      return Response.json(
        { error: parsed.error ?? "没能从文档里解析出接口信息" },
        { status: 400 },
      );
    }
    const spec = parsed.spec;
    return Response.json({
      spec,
      endpoint: spec.endpoint,
      modelName: guessModelNameFromEndpoint(spec.endpoint),
      name: guessConnectionName(spec.endpoint, spec.sourceTitle),
      parameterSchema: docApiParameterSchema(spec),
      parameters: spec.parameters,
      poll: spec.poll ?? null,
      warnings: parsed.warnings,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "解析接口文档失败" },
      { status: 400 },
    );
  }
}
