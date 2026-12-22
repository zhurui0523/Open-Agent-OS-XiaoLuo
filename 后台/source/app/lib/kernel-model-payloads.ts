/**
 * 模型请求体构造与协议辅助（从 kernel-executors 抽离）。
 * 只包含纯函数：RunningHub / OpenAI / Gemini 请求构造、异步任务描述解析与错误定义。
 */
import type { KernelNodeOutput, KernelUpstreamInput, ModelInputConstraints, NodeKind } from "../types";
import type { modelConnections } from "../../db/schema";
import type { DocApiSpec } from "./doc-api-import";
import type { KernelNodeRequest } from "./kernel-executors";
import { validateExternalEndpoint } from "./model-adapters";
import { modelResponseAssetUrl } from "./model-response";

type ModelRow = typeof modelConnections.$inferSelect;

function inputDocumentText(input: KernelUpstreamInput) {
  if (!input.output || typeof input.output !== "object") return null;
  const output = input.output as Record<string, unknown>;
  return typeof output.documentText === "string" && output.documentText.trim()
    ? output.documentText
    : null;
}

function assertDocumentTextReadable(inputs: KernelUpstreamInput[], formatLabel: string) {
  const unreadable = inputs.find(
    (input) => input.kind === "document" && !inputDocumentText(input),
  );
  if (!unreadable) return;
  throw new ModelExecutionError(
    `${formatLabel} 无法读取文档素材“${unreadable.title ?? unreadable.nodeId}”的文本（支持 txt/md/docx/pptx/xlsx）；请转换格式后重新连接`,
    { status: 400, code: "MODEL_INPUT_FORMAT_UNSUPPORTED" },
  );
}
export interface AsyncJobDescriptor {
  externalJobId: string;
  pollUrl: string;
  cancelUrl?: string;
  providerStatus: string;
  progress: number;
}

export class ModelExecutionError extends Error {
  status: number;
  retryAfterMs: number | null;
  code: string;

  constructor(
    message: string,
    options: { status: number; retryAfterMs?: number | null; code?: string },
  ) {
    super(message);
    this.name = "ModelExecutionError";
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.code = options.code ?? `HTTP_${options.status}`;
  }
}

export function stringField(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    if (typeof record[key] === "string" && record[key]) {
      return String(record[key]);
    }
  }
  return undefined;
}

export function numberField(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = Number(record[key]);
    if (Number.isFinite(value)) return Math.max(0, Math.min(100, value));
  }
  return undefined;
}

export function assertRunningHubBusinessSuccess(payload: unknown) {
  if (!payload || typeof payload !== "object") return;
  const record = payload as Record<string, unknown>;
  const nested =
    record.data && typeof record.data === "object"
      ? (record.data as Record<string, unknown>)
      : record;
  const errorCode = stringField(nested, ["errorCode", "error_code", "code"]);
  const errorMessage = stringField(nested, [
    "errorMessage",
    "error_message",
    "message",
  ]);
  const providerStatus = (
    stringField(nested, ["status", "state"]) ?? ""
  ).toLowerCase();
  const failedStatus = [
    "failed",
    "failure",
    "error",
    "canceled",
    "cancelled",
  ].includes(providerStatus);
  const failedCode = Boolean(errorCode && errorCode !== "0");
  if (!failedStatus && !failedCode) return;
  const credentialRejected = /APIKEY_USER_NOT_FOUND|APIKEY_NOT_FOUND|APIKEY_INVALID|AUTHENTICATION/i.test(
    (errorCode || "") + " " + (errorMessage || ""),
  );
  const failureMessage = credentialRejected
    ? "RunningHub API Key 无效或不存在（" + (errorMessage || errorCode) + "）：请在模型连接中检查密钥是否填写正确，标准模型 API 仅支持企业级-共享 API Key"
    : errorMessage || `RunningHub 任务失败${errorCode ? `（${errorCode}）` : ""}`;
  throw new ModelExecutionError(
    failureMessage,
    {
      status: 502,
      code: errorCode ? `RUNNINGHUB_${errorCode}` : "RUNNINGHUB_TASK_FAILED",
    },
  );
}

export function asyncDescriptor(
  payload: unknown,
  baseUrl: string,
): AsyncJobDescriptor | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  const nested =
    record.data && typeof record.data === "object"
      ? (record.data as Record<string, unknown>)
      : record;
  const externalJobId = stringField(nested, [
    "job_id",
    "jobId",
    "task_id",
    "taskId",
    "id",
  ]);
  if (!externalJobId) return undefined;
  const providerStatus = (
    stringField(nested, ["status", "state"]) ?? "submitted"
  ).toLowerCase();
  if (["succeeded", "success", "completed", "done"].includes(providerStatus)) {
    return undefined;
  }
  const base = baseUrl.replace(/\/+$/, "");
  const pollUrl =
    stringField(nested, ["poll_url", "pollUrl", "status_url", "statusUrl"]) ??
    `${base}/${encodeURIComponent(externalJobId)}`;
  const cancelUrl =
    stringField(nested, ["cancel_url", "cancelUrl"]) ?? pollUrl;
  validateExternalEndpoint(pollUrl);
  validateExternalEndpoint(cancelUrl);
  return {
    externalJobId,
    pollUrl,
    cancelUrl,
    providerStatus,
    progress: numberField(nested, ["progress", "percent"]) ?? 5,
  };
}

export function isRunningHubVideoProtocol(protocol: ModelRow["protocol"]) {
  return (
    protocol === "runninghub-sparkvideo-mini-multimodal" ||
    protocol === "runninghub-sparkvideo-multimodal" ||
    protocol === "runninghub-minimax-h3" ||
    protocol === "runninghub-seedance" ||
    protocol === "runninghub-muse-video-economy" ||
    protocol === "runninghub-wan-3-prime"
  );
}

export function isRunningHubImageProtocol(protocol: ModelRow["protocol"]) {
  return (
    protocol === "runninghub-rh-image-2" ||
    protocol === "runninghub-nano-banana-2"
  );
}

export function isRunningHubAudioProtocol(protocol: ModelRow["protocol"]) {
  return protocol === "runninghub-suno-v5";
}

export function isRunningHubProtocol(protocol: ModelRow["protocol"]) {
  return (
    isRunningHubVideoProtocol(protocol) ||
    isRunningHubImageProtocol(protocol) ||
    isRunningHubAudioProtocol(protocol)
  );
}

export function runningHubQueryEndpoint(protocol: ModelRow["protocol"]) {
  // muse-video、wan 这类挂在 .ai 域名下的标准模型，查询也要走 .ai
  return isRunningHubImageProtocol(protocol) ||
    isRunningHubAudioProtocol(protocol) ||
    protocol === "runninghub-muse-video-economy" ||
    protocol === "runninghub-wan-3-prime"
    ? "https://www.runninghub.ai/openapi/v2/query"
    : "https://www.runninghub.cn/openapi/v2/query";
}

// RunningHub 的密钥只在 /openapi/v2/ 前缀下参与鉴权，漏掉这段前缀会被网页侧统一回 401，
// 看起来像密钥失效（2026-11-03 RH-banana-2.1 实证：同一把 Key 补齐前缀后立刻 200）。
// 连接地址由用户手填，执行侧统一补齐并折叠重复斜杠。
export function normalizeRunningHubEndpoint(baseUrl: string) {
  const url = new URL(baseUrl);
  if (!url.hostname.toLowerCase().includes("runninghub")) return baseUrl;
  const pathname = url.pathname.replace(/\/{2,}/g, "/");
  url.pathname = pathname.startsWith("/openapi/")
    ? pathname
    : `/openapi/v2/${pathname.replace(/^\/|\/$/g, "")}`;
  return url.toString();
}

export function booleanParameter(value: unknown, fallback: boolean) {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

export function stringParameter(value: unknown, fallback: string) {
  return typeof value === "string" && value ? value : fallback;
}

export function stringListParameter(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && Boolean(item))
    : [];
}

type ModelInputAssetReference = {
  kind: "image" | "video" | "audio" | "document";
  url: string;
};

export function modelInputAssetReferences(
  inputs: KernelUpstreamInput[],
): ModelInputAssetReference[] {
  const assetInputs = inputs.filter(
    (input) =>
      input.kind === "image" ||
      input.kind === "video" ||
      input.kind === "audio" ||
      input.kind === "document",
  );
  const references = assetInputs.flatMap((input) => {
    const url = modelResponseAssetUrl(input.output);
    return url && input.kind
      ? [{ kind: input.kind as ModelInputAssetReference["kind"], url }]
      : [];
  });
  if (references.length !== assetInputs.length) {
    throw new ModelExecutionError(
      "部分参考素材尚未生成可用地址，请等待上游素材完成后重试",
      { status: 400, code: "MODEL_INPUT_NOT_READY" },
    );
  }
  return references;
}

export function onlyImageReferences(
  inputs: KernelUpstreamInput[],
  formatLabel: string,
) {
  // 文档素材的文本已由 upstreamText 并入提示词，这里只校验并返回图片等二进制引用
  assertDocumentTextReadable(inputs, formatLabel);
  const references = modelInputAssetReferences(inputs);
  const unsupported = references.find(
    (reference) => reference.kind !== "image" && reference.kind !== "document",
  );
  if (unsupported) {
    throw new ModelExecutionError(
      unsupported.kind === "video"
        ? `${formatLabel} 的协议形状没有视频输入位，不能提交video素材；视频理解请改用 OpenAI Chat 协议连接（把视频上限调到 ≥1 后按 video_url 提交），或 Gemini 协议连接（原生收视频含音轨）`
        : `${formatLabel} 当前只支持图片与文档参考素材，不能提交${unsupported.kind}素材；音频理解请改用 Gemini 协议连接（原生收音频）`,
      { status: 400, code: "MODEL_INPUT_FORMAT_UNSUPPORTED" },
    );
  }
  return references.filter((reference) => reference.kind === "image");
}

// chat/completions 官方协议只有 text/image_url/input_audio/file 位，没有视频位；
// 但中转网关（new-api 系）对声明收视频的模型按惯例转发 video_url 内容 part。
// 是否放行以连接登记的输入素材能力为准：视频上限 ≥1 就送，收不收由上游回答，
// 上游拒绝时把真实理由原样回流，不在本地替模型说「不支持」。
export function openAIChatReferences(
  inputs: KernelUpstreamInput[],
  allowVideo: boolean,
) {
  assertDocumentTextReadable(inputs, "OpenAI Chat");
  const references = modelInputAssetReferences(inputs);
  const unsupported = references.find(
    (reference) =>
      reference.kind === "audio" ||
      (reference.kind === "video" && !allowVideo),
  );
  if (unsupported) {
    throw new ModelExecutionError(
      unsupported.kind === "audio"
        ? "OpenAI Chat 暂不能提交 audio 素材（input_audio 通道未接）；音频理解请改用 Gemini 协议连接（原生收音频）"
        : "OpenAI Chat 不能提交 video 素材：这个连接登记的输入素材能力里视频上限是 0。若中转/模型其实收视频，到 设置 → 模型连接 → 输入素材能力 把视频上限调到 ≥1，将按 video_url 提交（收不收由上游回答）；OpenAI 官方 chat/completions 协议没有视频位，真 GPT 请换 Gemini 协议连接（原生收视频含音轨）",
      { status: 400, code: "MODEL_INPUT_FORMAT_UNSUPPORTED" },
    );
  }
  return references.filter(
    (reference) => reference.kind === "image" || reference.kind === "video",
  );
}

export function openAIChatContent(
  prompt: string,
  inputs: KernelUpstreamInput[],
  allowVideo = false,
) {
  const references = openAIChatReferences(inputs, allowVideo);
  if (!references.length) return prompt;
  return [
    { type: "text", text: prompt },
    ...references.map((reference) =>
      reference.kind === "video"
        ? { type: "video_url", video_url: { url: reference.url } }
        : { type: "image_url", image_url: { url: reference.url } },
    ),
  ];
}

export function openAIResponsesInput(prompt: string, inputs: KernelUpstreamInput[]) {
  const references = onlyImageReferences(inputs, "OpenAI Responses");
  if (!references.length) return prompt;
  return [
    {
      role: "user",
      content: [
        { type: "input_text", text: prompt },
        ...references.map((reference) => ({
          type: "input_image",
          image_url: reference.url,
        })),
      ],
    },
  ];
}

const defaultAssetMimeTypes: Record<ModelInputAssetReference["kind"], string> = {
  image: "image/png",
  video: "video/mp4",
  audio: "audio/mpeg",
  document: "application/octet-stream",
};

export function geminiInputParts(prompt: string, inputs: KernelUpstreamInput[]) {
  assertDocumentTextReadable(inputs, "Gemini");
  const references = modelInputAssetReferences(inputs).filter(
    (reference) => reference.kind !== "document",
  );
  return [
    { text: prompt },
    ...references.map((reference) => {
      const inline = reference.url.match(
        /^data:([^;,]+);base64,([a-z0-9+/=]+)$/i,
      );
      return inline
        ? {
            inlineData: {
              mimeType: inline[1],
              data: inline[2],
            },
          }
        : {
            fileData: {
              mimeType: defaultAssetMimeTypes[reference.kind],
              fileUri: reference.url,
            },
          };
    }),
  ];
}

export function runningHubMultimodalReferences(
  inputs: KernelUpstreamInput[],
  modelParameters: Record<string, unknown>,
  constraints: ModelInputConstraints,
) {
  const references = inputs.flatMap((input) => {
    const url = modelResponseAssetUrl(input.output);
    if (!url) return [];
    const output =
      input.output && typeof input.output === "object"
        ? (input.output as Record<string, unknown>)
        : undefined;
    const kind =
      input.kind ??
      (typeof output?.type === "string" ? output.type : undefined);
    return kind === "image" || kind === "video" || kind === "audio"
      ? [{ kind, url }]
      : [];
  });
  const labels = { image: "图片", video: "视频", audio: "音频" } as const;
  const urlsFor = (kind: "image" | "video" | "audio") => {
    const configured = stringListParameter(modelParameters[`${kind}Urls`]);
    const connected = references
      .filter((reference) => reference.kind === kind)
      .map((reference) => reference.url);
    const urls = [...new Set([...configured, ...connected])];
    const limit = constraints.maxByType[kind];
    if (urls.length > limit) {
      throw new ModelExecutionError(
        limit === 0
          ? `当前模型不支持${labels[kind]}参考素材`
          : `${labels[kind]}素材有 ${urls.length} 个，当前模型最多支持 ${limit} 个`,
        { status: 400, code: "MODEL_INPUT_CONSTRAINT" },
      );
    }
    return urls;
  };
  const result = {
    imageUrls: urlsFor("image"),
    videoUrls: urlsFor("video"),
    audioUrls: urlsFor("audio"),
  };
  const total =
    result.imageUrls.length + result.videoUrls.length + result.audioUrls.length;
  if (total > constraints.maxTotal) {
    throw new ModelExecutionError(
      `输入素材共 ${total} 个，当前模型最多支持 ${constraints.maxTotal} 个`,
      { status: 400, code: "MODEL_INPUT_CONSTRAINT" },
    );
  }
  return result;
}

export function runningHubMinimaxH3Body(
  node: KernelNodeRequest,
  inputs: KernelUpstreamInput[],
  modelParameters: Record<string, unknown>,
  prompt: string,
  constraints: ModelInputConstraints,
) {
  if (node.kind !== "video") {
    throw new Error("RunningHub MiniMax-H3 仅支持视频节点");
  }

  const references = runningHubMultimodalReferences(
    inputs,
    modelParameters,
    constraints,
  );

  return {
    prompt,
    ...references,
    resolution: "2K",
    duration: stringParameter(modelParameters.duration, "5"),
    ratio: stringParameter(modelParameters.ratio, "adaptive"),
  };
}

export function runningHubSparkVideoMultimodalBody(
  node: KernelNodeRequest,
  inputs: KernelUpstreamInput[],
  modelParameters: Record<string, unknown>,
  prompt: string,
  constraints: ModelInputConstraints,
) {
  if (node.kind !== "video") {
    throw new Error("RunningHub SparkVideo 多模态接口仅支持视频节点");
  }
  const conversionSlot = stringParameter(
    modelParameters.conversionSlots,
    "all",
  );
  return {
    prompt,
    resolution: stringParameter(modelParameters.resolution, "720p"),
    duration: stringParameter(modelParameters.duration, "5"),
    ...runningHubMultimodalReferences(inputs, modelParameters, constraints),
    generateAudio: booleanParameter(modelParameters.generateAudio, true),
    ratio: stringParameter(modelParameters.ratio, "adaptive"),
    realPersonMode: booleanParameter(modelParameters.realPersonMode, true),
    conversionSlots: [conversionSlot],
    returnLastFrame: booleanParameter(modelParameters.returnLastFrame, false),
    seed:
      typeof modelParameters.seed === "number" &&
      Number.isInteger(modelParameters.seed)
        ? modelParameters.seed
        : -1,
  };
}

export function runningHubSeedanceBody(
  node: KernelNodeRequest,
  inputs: KernelUpstreamInput[],
  modelParameters: Record<string, unknown>,
  prompt: string,
  constraints: ModelInputConstraints,
) {
  if (node.kind !== "video") {
    throw new Error("RunningHub Seedance 仅支持视频节点");
  }
  const conversionSlot = stringParameter(
    modelParameters.conversionSlots,
    "all",
  );
  return {
    prompt,
    resolution: stringParameter(modelParameters.resolution, "720p"),
    duration: stringParameter(modelParameters.duration, "5"),
    ...runningHubMultimodalReferences(inputs, modelParameters, constraints),
    generateAudio: booleanParameter(modelParameters.generateAudio, true),
    ratio: stringParameter(modelParameters.ratio, "adaptive"),
    bitrateMode: stringParameter(modelParameters.bitrateMode, "standard"),
    realPersonMode: booleanParameter(modelParameters.realPersonMode, true),
    conversionSlots: [conversionSlot],
    returnLastFrame: booleanParameter(modelParameters.returnLastFrame, false),
    seed:
      typeof modelParameters.seed === "number" &&
      Number.isInteger(modelParameters.seed)
        ? modelParameters.seed
        : -1,
  };
}

export function runningHubMuseVideoEconomyBody(
  node: KernelNodeRequest,
  inputs: KernelUpstreamInput[],
  modelParameters: Record<string, unknown>,
  prompt: string,
  constraints: ModelInputConstraints,
) {
  if (node.kind !== "video") {
    throw new Error("RunningHub Meta Muse Video 经济版仅支持视频节点");
  }
  const { imageUrls } = runningHubMultimodalReferences(
    inputs,
    modelParameters,
    constraints,
  );
  return {
    prompt,
    // 不传参考图即文生视频
    ...(imageUrls.length ? { imageUrls } : {}),
    aspectRatio: stringParameter(modelParameters.aspectRatio, "16:9"),
    duration: stringParameter(modelParameters.duration, "10"),
    resolution: stringParameter(modelParameters.resolution, "720p"),
    nsfwCheck: booleanParameter(modelParameters.nsfwCheck, true),
  };
}

// Wan 3.0 Prime 参考生视频：参考素材三类都能收（图≤10、视频≤5、音频≤5），
// 字段名沿用文档自己的写法（aspectRatio / audio / promptExtend），画质是大写枚举
export function runningHubWan3PrimeBody(
  node: KernelNodeRequest,
  inputs: KernelUpstreamInput[],
  modelParameters: Record<string, unknown>,
  prompt: string,
  constraints: ModelInputConstraints,
) {
  if (node.kind !== "video") {
    throw new Error("RunningHub Wan 3.0 Prime 仅支持视频节点");
  }
  const seed = modelParameters.seed;
  return {
    prompt,
    ...runningHubMultimodalReferences(inputs, modelParameters, constraints),
    resolution: stringParameter(modelParameters.resolution, "1080P"),
    aspectRatio: stringParameter(modelParameters.aspectRatio, "adaptive"),
    duration: stringParameter(modelParameters.duration, "auto"),
    audio: booleanParameter(modelParameters.audio, true),
    promptExtend: booleanParameter(modelParameters.promptExtend, true),
    watermark: booleanParameter(modelParameters.watermark, false),
    // 文档只接受 0～2147483647，没有“随机”哨兵值，没填就干脆不传
    ...(typeof seed === "number" &&
    Number.isInteger(seed) &&
    seed >= 0 &&
    seed <= 2_147_483_647
      ? { seed }
      : {}),
  };
}

export function runningHubSunoBody(
  node: KernelNodeRequest,
  modelParameters: Record<string, unknown>,
  prompt: string,
) {
  if (node.kind !== "audio") {
    throw new Error("RunningHub Suno 仅支持音频节点");
  }
  if (!prompt.trim()) {
    throw new ModelExecutionError(
      "Suno 需要歌词作为提示词，请先在节点中输入完整歌词",
      { status: 400, code: "MODEL_INPUT_MISSING" },
    );
  }
  const tags = stringParameter(modelParameters.tags, "").trim();
  if (!tags) {
    throw new ModelExecutionError(
      "Suno 需要在模型参数中填写风格标签（tags），例如：流行,民谣,女声",
      { status: 400, code: "MODEL_INPUT_MISSING" },
    );
  }
  return {
    title: stringParameter(
      modelParameters.title,
      stringParameter(node.title, "未命名歌曲"),
    ).slice(0, 80),
    prompt: prompt.slice(0, 5000),
    tags: tags.slice(0, 1000),
  };
}

export function runningHubVideoBody(
  node: KernelNodeRequest,
  inputs: KernelUpstreamInput[],
  modelParameters: Record<string, unknown>,
  prompt: string,
) {
  if (node.kind !== "video") {
    throw new Error("RunningHub SparkVideo 仅支持视频节点");
  }
  const inputAssetUrls = inputs
    .map((input) => modelResponseAssetUrl(input.output))
    .filter((value): value is string => Boolean(value));
  const firstFrameUrl =
    (typeof modelParameters.firstFrameUrl === "string" &&
      modelParameters.firstFrameUrl) ||
    inputAssetUrls[0];
  if (!firstFrameUrl) {
    throw new Error("SparkVideo 需要连接一张图片作为首帧素材");
  }
  const lastFrameUrl =
    (typeof modelParameters.lastFrameUrl === "string" &&
      modelParameters.lastFrameUrl) ||
    inputAssetUrls[1];
  const conversionSlot = stringParameter(
    modelParameters.conversionSlots,
    "all",
  );
  return {
    prompt,
    resolution: stringParameter(modelParameters.resolution, "720p"),
    duration: stringParameter(modelParameters.duration, "5"),
    firstFrameUrl,
    ...(lastFrameUrl ? { lastFrameUrl } : {}),
    generateAudio: booleanParameter(modelParameters.generateAudio, true),
    ratio: stringParameter(modelParameters.ratio, "adaptive"),
    realPersonMode: booleanParameter(modelParameters.realPersonMode, true),
    conversionSlots: [conversionSlot],
    returnLastFrame: booleanParameter(modelParameters.returnLastFrame, false),
    seed:
      typeof modelParameters.seed === "number" &&
      Number.isInteger(modelParameters.seed)
        ? modelParameters.seed
        : -1,
  };
}

// RunningHub 标准图片接口（rhart-image-g-2.x / sunburst 系列）没有 aspectRatio、resolution
// 这两个字段，只认 size="宽x高"。比例字段传上去会被上游静默忽略，于是不管选什么都按
// auto 出 1:1（2026-12-06 用户实测：16:9 / 3:4 全部出方图）。
// 文档硬约束：宽高都是 16 的倍数，单边 ≤ 3840，总像素 655360～8294400，宽高比 1:3～3:1。
const RUNNINGHUB_IMAGE_LONG_SIDE: Record<string, number> = {
  "1k": 1280,
  "2k": 2048,
  "4k": 3840,
};

export function runningHubImageSize(
  aspectRatio: string,
  resolution: string,
): string {
  const parsed = /^\s*(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)\s*$/.exec(
    aspectRatio ?? "",
  );
  const rawRatio =
    parsed && Number(parsed[1]) > 0 && Number(parsed[2]) > 0
      ? Number(parsed[1]) / Number(parsed[2])
      : 1;
  const ratio = Math.min(Math.max(rawRatio, 1 / 3), 3);
  const longSide =
    RUNNINGHUB_IMAGE_LONG_SIDE[String(resolution ?? "").trim().toLowerCase()] ??
    2048;
  const snap = (value: number) => Math.max(16, Math.round(value / 16) * 16);
  let width = ratio >= 1 ? longSide : snap(longSide * ratio);
  let height = ratio >= 1 ? snap(longSide / ratio) : longSide;
  // 以“长边 × 画质”为基准，再按文档的像素预算收进合法区间
  for (let round = 0; round < 4; round += 1) {
    const area = width * height;
    if (area > 8_294_400) {
      const scale = Math.sqrt(8_294_400 / area);
      width = Math.floor((width * scale) / 16) * 16;
      height = Math.floor((height * scale) / 16) * 16;
      continue;
    }
    if (area < 655_360) {
      const scale = Math.sqrt(655_360 / area);
      width = Math.ceil((width * scale) / 16) * 16;
      height = Math.ceil((height * scale) / 16) * 16;
      continue;
    }
    break;
  }
  width = Math.min(Math.max(width, 16), 3840);
  height = Math.min(Math.max(height, 16), 3840);
  // 对齐到 16 的倍数会带来几百像素误差，最后逐档微调回像素区间
  for (let guard = 0; guard < 64 && width * height > 8_294_400; guard += 1) {
    if (width >= height) width -= 16;
    else height -= 16;
  }
  for (let guard = 0; guard < 64 && width * height < 655_360; guard += 1) {
    if (width <= height) width += 16;
    else height += 16;
  }
  return `${Math.min(width, 3840)}x${Math.min(height, 3840)}`;
}

export function runningHubImageEditBody(
  label: string,
  node: KernelNodeRequest,
  inputs: KernelUpstreamInput[],
  modelParameters: Record<string, unknown>,
  prompt: string,
  includeQuality: boolean,
  requireReferenceImages: boolean,
  pixelSize = false,
) {
  if (node.kind !== "image") {
    throw new Error(`${label} 仅支持图片节点`);
  }
  const references = onlyImageReferences(inputs, label);
  if (requireReferenceImages && !references.length) {
    throw new Error(`${label} 需要至少连接一张参考图片（支持 1-10 张）`);
  }
  if (!prompt.trim()) {
    throw new Error(`${label} 需要填写提示词（prompt）`);
  }
  const aspectRatio = stringParameter(modelParameters.aspectRatio, "16:9");
  const resolution = stringParameter(modelParameters.resolution, "2k");
  return {
    prompt,
    // 无参考图时不携带 imageUrls，由调用方切换到文生图端点
    ...(references.length
      ? { imageUrls: references.slice(0, 10).map((reference) => reference.url) }
      : {}),
    aspectRatio,
    resolution,
    // 新端点（2.6 / 2.5 sunburst）靠 size 生效；老端点照旧读 aspectRatio，多带一个 size 不影响
    ...(pixelSize ? { size: runningHubImageSize(aspectRatio, resolution) } : {}),
    ...(includeQuality
      ? { quality: stringParameter(modelParameters.quality, "medium") }
      : {}),
  };
}

// 只有 RunningHub 标准图片接口（sunburst / rhart-image-g-2.6）用 size 定比例；
// 更早的 /flare 图生图端点仍读 aspectRatio，别给它塞新字段
export function runningHubUsesPixelSize(model: ModelRow, endpoint: string) {
  return (
    /sunburst/i.test(endpoint) ||
    /rhart-image-g-2\.\d/i.test(endpoint) ||
    /rhart-image-g-2\.\d/i.test(model.modelName ?? "")
  );
}

// 无参考图时，由图生图连接地址推导文生图端点。
// 两族写法实测不同：banana 用 /image-to-image ↔ /text-to-image，
// g-2.5 用 /flare/edit ↔ /sunburst/text-to-image（后者漏掉时会报 imageUrls 必填，2026-11-03）
export function runningHubTextToImageEndpoint(imageToImageEndpoint: string) {
  return imageToImageEndpoint
    .replace(/\/image-to-image\/?$/, "/text-to-image")
    .replace(/\/flare\/edit\/?$/, "/sunburst/text-to-image")
    .replace("rhart-image-g-2-official", "rhart-image-g-2");
}

export function runningHubAsyncDescriptor(
  payload: unknown,
  queryEndpoint: string,
): AsyncJobDescriptor | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  const nested =
    record.data && typeof record.data === "object"
      ? (record.data as Record<string, unknown>)
      : record;
  const externalJobId = stringField(nested, ["taskId", "task_id"]);
  if (!externalJobId) return undefined;
  const providerStatus = (
    stringField(nested, ["status", "state"]) ?? "running"
  ).toLowerCase();
  if (["succeeded", "success", "completed", "done"].includes(providerStatus)) {
    return undefined;
  }
  const pollUrl = `${queryEndpoint}?taskId=${encodeURIComponent(externalJobId)}`;
  validateExternalEndpoint(pollUrl);
  return {
    externalJobId,
    pollUrl,
    providerStatus,
    progress: numberField(nested, ["progress", "percent"]) ?? 5,
  };
}

// 文档导入的连接：任务号字段名和查询地址都来自文档，不能假设叫 taskId 或走 /query
export function docApiAsyncDescriptor(
  spec: DocApiSpec,
  payload: unknown,
): AsyncJobDescriptor | undefined {
  if (!spec.poll || !payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  const nested =
    record.data && typeof record.data === "object"
      ? (record.data as Record<string, unknown>)
      : record;
  const externalJobId =
    stringField(nested, [spec.poll.taskIdField, "taskId", "task_id", "id"]) ??
    numberField(nested, [spec.poll.taskIdField]);
  if (externalJobId === undefined) return undefined;
  const providerStatus = (
    stringField(nested, [spec.poll.statusField ?? "status", "status", "state"]) ??
    "running"
  ).toLowerCase();
  if (["succeeded", "success", "completed", "done"].includes(providerStatus)) {
    return undefined;
  }
  const pollUrl = `${spec.poll.url}?taskId=${encodeURIComponent(String(externalJobId))}`;
  validateExternalEndpoint(pollUrl);
  return {
    externalJobId: String(externalJobId),
    pollUrl,
    providerStatus,
    progress: numberField(nested, ["progress", "percent"]) ?? 5,
  };
}

