// 从第三方接口文档（curl / Markdown 参数表）里抽取一份可执行的请求规格，
// 让用户自己粘贴任意厂商文档就能加一条模型连接，不必为每个接口内置适配。
// 规格最终存进 model_connections.ui_schema_json.requestSpec，避免加列迁移。

export interface DocApiParameter {
  key: string;
  title: string;
  type: "string" | "number" | "boolean";
  enum?: string[];
  default?: string;
  description?: string;
}

export interface DocApiSpec {
  version: 1;
  endpoint: string;
  authMode: "bearer" | "x-api-key";
  authHeader?: string;
  promptField: string;
  asset?: { field: string; list: boolean };
  parameters: DocApiParameter[];
  staticFields: Record<string, unknown>;
  poll?: {
    url: string;
    method: "GET" | "POST";
    taskIdField: string;
    statusField?: string;
  };
  notes?: string[];
  sourceTitle?: string;
  importedAt?: string;
}

export interface DocApiParseResult {
  spec: DocApiSpec | null;
  error?: string;
  warnings: string[];
}

const PROMPT_KEYS = [
  "prompt",
  "promptText",
  "prompt_text",
  "text",
  "input",
  "instruction",
  "query",
];

const ASSET_KEYS = [
  "imageUrls",
  "image_urls",
  "images",
  "imageList",
  "image",
  "imageUrl",
  "image_url",
  "referenceImages",
  "reference_images",
  "inputImages",
  "input_images",
  "subjectImages",
  "sourceImage",
  "source_image",
  "initImage",
  "init_image",
  "firstFrame",
  "lastFrame",
  "files",
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stripFences(raw: string) {
  const blocks: string[] = [];
  const fence = /```[a-zA-Z]*\s*\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fence.exec(raw))) blocks.push(match[1]);
  return blocks;
}

function firstUrl(text: string) {
  const match = text.match(/https?:\/\/[^\s'"<>)]+/);
  return match?.[0]?.replace(/[,;]+$/, "");
}

function unquote(value: string) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseCurlBlock(block: string) {
  const urlMatch =
    block.match(/--url\s+['"]?(https?:\/\/[^\s'"]+)/) ??
    block.match(/curl[^\n]*?(https?:\/\/[^\s'"]+)/) ??
    block.match(/['"](https?:\/\/[^'"]+)['"]/);
  const url = urlMatch?.[1];
  const methodMatch = block.match(/-X\s+['"]?([A-Za-z]+)/);
  const method = (methodMatch?.[1] ?? "POST").toUpperCase();
  const headers: Record<string, string> = {};
  const headerRe = /(?:-H|--header)\s+['"]([^'"]+)['"]/g;
  let headerMatch: RegExpExecArray | null;
  while ((headerMatch = headerRe.exec(block))) {
    const [key, ...rest] = headerMatch[1].split(":");
    if (!key || !rest.length) continue;
    headers[key.trim().toLowerCase()] = rest.join(":").trim();
  }
  const dataMatch =
    block.match(/--data-raw\s+'([\s\S]*?)'\s*(?:\n|$)/) ??
    block.match(/--data-raw\s+"([\s\S]*?)"\s*(?:\n|$)/) ??
    block.match(/--data\s+'([\s\S]*?)'\s*(?:\n|$)/) ??
    block.match(/-d\s+'([\s\S]*?)'\s*(?:\n|$)/) ??
    block.match(/-d\s+"([\s\S]*?)"\s*(?:\n|$)/) ??
    block.match(/--json\s+'([\s\S]*?)'\s*(?:\n|$)/);
  return { url, method, headers, data: dataMatch?.[1] };
}

function parseJsonLoose(text: string): Record<string, unknown> | null {
  const candidates = [text, text.replace(/'/g, '"')];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const record = asRecord(parsed);
      if (Object.keys(record).length) return record;
    } catch {
      // 继续尝试下一种写法
    }
  }
  return null;
}

interface TableInfo {
  enumByKey: Record<string, string[]>;
  descByKey: Record<string, string>;
}

function parseParameterTables(raw: string): TableInfo {
  const info: TableInfo = { enumByKey: {}, descByKey: {} };
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line
      .split("|")
      .map((cell) => cell.trim())
      .filter((cell, index, list) => !(index === 0 && !cell) && !(index === list.length - 1 && !cell));
    if (cells.length < 2) continue;
    if (/^:?-{2,}/.test(cells[0]) || /^:?-{2,}/.test(cells[1])) continue;
    const keyMatch = cells[0].match(/`?([A-Za-z_][A-Za-z0-9_]*)`?/);
    if (!keyMatch) continue;
    const key = keyMatch[1];
    if (/^(参数|参数名|字段|field|param|name)$/i.test(key)) continue;
    const head = cells.slice(1);
    // 常见列序：参数 | 类型 | 必填 | 说明；说明取最后一个单元格，避免把类型与必填拼进标题
    const tail = head.length >= 3 ? head[head.length - 1] : head.join(" ");
    if (tail && !info.descByKey[key]) info.descByKey[key] = tail;
    const enumMatch = tail.match(/(?:枚举值|可选值|取值范围|enum)[:：]?\s*[\[（(]?([^\]）)]+)[\]）)]?/i);
    if (enumMatch) {
      const values = enumMatch[1]
        .split(/[,，、/|;；]/)
        .map((value) => unquote(value).trim())
        .filter((value) => value && value.length <= 32);
      if (values.length > 1) info.enumByKey[key] = values;
    }
  }
  return info;
}

function shortTitle(key: string, description?: string) {
  if (!description) return key;
  const cleaned = description
    .split(/<br\s*\/?>|[。；;\n]/)[0]
    .replace(/^(?:String|Int|Integer|Number|Float|Boolean|Object|List|Array)\s*/i, "")
    .replace(/(必填|可选|选填|optional|required)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return key;
  return cleaned.length > 24 ? `${cleaned.slice(0, 24)}…` : cleaned;
}

function primitiveType(value: unknown): DocApiParameter["type"] {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "string";
}

export function guessModelNameFromEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    const segments = url.pathname.split("/").filter(Boolean);
    const model = [...segments]
      .reverse()
      .find((segment) => /-official$|-token$|\d\.\d/.test(segment));
    if (model) return model;
    const last = segments[segments.length - 1];
    if (last && last.length <= 64) return last;
    return url.hostname;
  } catch {
    return "";
  }
}

const HOST_DISPLAY: Record<string, string> = {
  "runninghub.ai": "RunningHub",
  "runninghub.cn": "RunningHub",
  "openai.com": "OpenAI",
  "anthropic.com": "Claude",
  "googleapis.com": "Gemini",
  "volces.com": "火山方舟",
  "aliyuncs.com": "阿里云",
  "siliconflow.cn": "硅基流动",
  "replicate.com": "Replicate",
  "fal.ai": "fal",
};

export function guessConnectionName(endpoint: string, title?: string) {
  try {
    const url = new URL(endpoint);
    const labels = url.hostname.replace(/^www\./, "").split(".");
    const registered = labels.slice(-2).join(".");
    const prettyHost =
      HOST_DISPLAY[registered] ??
      registered.split(".")[0].replace(/^\w/, (char) => char.toUpperCase());
    const model = guessModelNameFromEndpoint(endpoint);
    const heading = title?.replace(/^#+\s*/, "").trim() ?? "";
    if (heading && heading.length <= 20 && !/欢迎|welcome/i.test(heading)) {
      return heading;
    }
    return model ? `${prettyHost} · ${model}` : prettyHost;
  } catch {
    return "自定义接口";
  }
}

export function parseApiDocument(raw: string): DocApiParseResult {
  const warnings: string[] = [];
  const document = raw?.trim() ?? "";
  if (!document) return { spec: null, error: "请先粘贴接口文档内容", warnings };

  const title = document.match(/^\s*#\s*(.+)$/m)?.[1]?.trim();
  const fenced = stripFences(document);
  // 没有 ``` 代码块围栏时（用户直接整段粘贴 curl），把整篇文档当作一个块来解析
  const blocks = fenced.length ? fenced : [document];
  const curlCandidates = blocks
    .filter((block) => /curl/i.test(block))
    .map(parseCurlBlock)
    .filter((item) => item.url);

  if (!curlCandidates.length) {
    return {
      spec: null,
      error:
        "没找到 curl 示例。请在文档里保留一段 curl（含 --request POST、请求地址、--data-raw 请求体），这样我才能知道该发什么字段。",
      warnings,
    };
  }

  const submit =
    curlCandidates.find(
      (item) =>
        item.url &&
        !/\/query(\?|$)/i.test(item.url) &&
        /^(POST|PUT)$/i.test(item.method) &&
        item.data,
    ) ??
    curlCandidates.find((item) => item.url && !/\/query(\?|$)/i.test(item.url)) ??
    curlCandidates[0];

  let endpoint: string;
  try {
    endpoint = new URL(submit.url as string).toString();
  } catch {
    return { spec: null, error: "文档里的请求地址不是合法 URL", warnings };
  }

  const template = submit.data ? parseJsonLoose(submit.data) : null;
  if (!template) {
    return {
      spec: null,
      error:
        "没解析出请求体 JSON。请确认文档 curl 里带 --data-raw '{...}'，并且是标准 JSON。",
      warnings,
    };
  }

  const table = parseParameterTables(document);
  const destructive = ["model", "api_key", "apikey", "access_token", "token"];
  const keys = Object.keys(template);
  const promptField =
    keys.find((key) => PROMPT_KEYS.includes(key)) ??
    keys.find((key) => /prompt|text|input/i.test(key)) ??
    "prompt";
  if (!keys.includes(promptField)) {
    warnings.push(`请求体里没有 ${promptField} 字段，提示词可能发不出去`);
  }

  const assetField = keys.find((key) => ASSET_KEYS.includes(key));
  const assetValue = assetField ? template[assetField] : undefined;

  const parameters: DocApiParameter[] = [];
  const staticFields: Record<string, unknown> = {};
  for (const key of keys) {
    if (key === promptField || key === assetField) continue;
    if (destructive.includes(key.toLowerCase())) continue;
    const value = template[key];
    if (value === null || value === undefined) {
      parameters.push({
        key,
        title: shortTitle(key, table.descByKey[key]),
        type: "string",
        enum: table.enumByKey[key],
        description: table.descByKey[key],
      });
      continue;
    }
    if (typeof value === "object") {
      staticFields[key] = value;
      continue;
    }
    const enums = table.enumByKey[key];
    parameters.push({
      key,
      title: shortTitle(key, table.descByKey[key]),
      type: enums ? "string" : primitiveType(value),
      enum: enums,
      default:
        enums && typeof value === "string" && !enums.includes(value)
          ? enums[0]
          : String(value),
      description: table.descByKey[key],
    });
  }

  const submitHeaders = submit.headers;
  const authHeaderKey = Object.keys(submitHeaders).find((key) =>
    /authorization|api-key|apikey|x-api-key|token/i.test(key),
  );
  const authMode =
    authHeaderKey && /x-api-key|api-key|apikey/i.test(authHeaderKey)
      ? "x-api-key"
      : "bearer";

  const queryCandidate = curlCandidates.find(
    (item) => item.url && /\/query(\?|$)/i.test(item.url),
  );
  let poll: DocApiSpec["poll"];
  if (queryCandidate?.url) {
    const queryUrl = new URL(queryCandidate.url);
    queryUrl.search = "";
    const method = queryCandidate.method === "GET" ? "GET" : "POST";
    const taskIdField = queryCandidate.data
      ? (Object.keys(asRecord(parseJsonLoose(queryCandidate.data) ?? {}))[0] ??
        "taskId")
      : (queryUrl.searchParams.keys().next().value ?? "taskId");
    poll = { url: queryUrl.toString(), method, taskIdField };
  } else if (/taskId|任务 ID/i.test(document)) {
    warnings.push("文档里提到了 taskId，但没找到查询结果的接口地址");
  }

  const spec: DocApiSpec = {
    version: 1,
    endpoint,
    authMode,
    authHeader: authHeaderKey,
    promptField,
    asset: assetField
      ? { field: assetField, list: Array.isArray(assetValue) }
      : undefined,
    parameters,
    staticFields,
    poll,
    sourceTitle: title,
    importedAt: new Date().toISOString(),
  };

  if (!poll) {
    warnings.push("没有识别到结果查询接口，按同步出图处理（提交即返回结果）");
  }

  return { spec, error: undefined, warnings };
}

export function docApiParameterSchema(spec: DocApiSpec) {
  const properties: Record<string, unknown> = {};
  for (const parameter of spec.parameters) {
    properties[parameter.key] = {
      type: "string",
      title: parameter.title,
      ...(parameter.enum ? { enum: parameter.enum } : {}),
      default: parameter.default ?? "",
      ...(parameter.description
        ? { description: parameter.description.slice(0, 200) }
        : {}),
    };
  }
  return { type: "object", properties };
}

function coerce(value: unknown, type: DocApiParameter["type"]) {
  if (type === "number") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  if (type === "boolean") {
    if (typeof value === "boolean") return value;
    const text = String(value).trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(text)) return true;
    if (["false", "0", "no", "off"].includes(text)) return false;
    return value;
  }
  return value;
}

export function docApiRequestBody(
  spec: DocApiSpec,
  prompt: string,
  assets: string[],
  parameters: Record<string, unknown>,
) {
  const body: Record<string, unknown> = { ...spec.staticFields };
  body[spec.promptField] = prompt;
  for (const parameter of spec.parameters) {
    const raw = parameters[parameter.key];
    const fallback = parameter.default;
    const value = raw === undefined || raw === "" ? fallback : raw;
    if (value === undefined || value === null || value === "") continue;
    body[parameter.key] = coerce(value, parameter.type);
  }
  if (spec.asset && assets.length) {
    body[spec.asset.field] = spec.asset.list ? assets : assets[0];
  }
  return body;
}

export function docApiSpecFromUiSchema(uiSchema: unknown): DocApiSpec | null {
  let source = uiSchema;
  if (typeof source === "string") {
    try {
      source = JSON.parse(source);
    } catch {
      return null;
    }
  }
  const record = asRecord(source);
  const raw = asRecord(record.requestSpec);
  if (!raw || raw.version !== 1) return null;
  const endpoint = typeof raw.endpoint === "string" ? raw.endpoint : "";
  const promptField =
    typeof raw.promptField === "string" && raw.promptField
      ? raw.promptField
      : "prompt";
  if (!endpoint) return null;
  return {
    version: 1,
    endpoint,
    authMode: raw.authMode === "x-api-key" ? "x-api-key" : "bearer",
    authHeader: typeof raw.authHeader === "string" ? raw.authHeader : undefined,
    promptField,
    asset: asRecord(raw.asset).field
      ? {
          field: String(asRecord(raw.asset).field),
          list: asRecord(raw.asset).list === true,
        }
      : undefined,
    parameters: Array.isArray(raw.parameters)
      ? (raw.parameters as DocApiParameter[]).filter(
          (item) => item && typeof item.key === "string",
        )
      : [],
    staticFields: asRecord(raw.staticFields),
    poll: asRecord(raw.poll).url
      ? {
          url: String(asRecord(raw.poll).url),
          method: asRecord(raw.poll).method === "GET" ? "GET" : "POST",
          taskIdField:
            typeof asRecord(raw.poll).taskIdField === "string"
              ? String(asRecord(raw.poll).taskIdField)
              : "taskId",
          ...(typeof asRecord(raw.poll).statusField === "string"
            ? { statusField: String(asRecord(raw.poll).statusField) }
            : {}),
        }
      : undefined,
    sourceTitle:
      typeof raw.sourceTitle === "string" ? raw.sourceTitle : undefined,
    importedAt: typeof raw.importedAt === "string" ? raw.importedAt : undefined,
  };
}
