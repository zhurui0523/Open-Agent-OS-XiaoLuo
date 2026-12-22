import type { ModelConnectionDraft, ModelProtocol, NodeKind } from "../types";
import { validateExternalEndpoint } from "./model-adapters";
import { normalizeModelInputConstraints } from "./model-input-constraints";
import {
  MODEL_ACCESS_SCOPE_KEY,
  normalizeRegistryAccessScope,
} from "./registry-access";

const protocols = new Set<ModelProtocol>([
  "openai-compatible",
  "openai-responses",
  "anthropic-compatible",
  "gemini",
  "dall-e-3",
  "runninghub-sparkvideo-mini-multimodal",
  "runninghub-sparkvideo-multimodal",
  "runninghub-minimax-h3",
  "runninghub-seedance",
  "runninghub-muse-video-economy",
  "runninghub-wan-3-prime",
  "runninghub-suno-v5",
  "runninghub-rh-image-2",
  "runninghub-nano-banana-2",
  "ark",
  "async-video",
  "generic-rest",
  "doc-rest",
]);
const modalities = new Set<NodeKind>(["text", "image", "video", "audio"]);

function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.trunc(parsed)));
}

/** 模型连接草稿校验（自定义连接与官方模型共用） */
export function validateModelDraft(value: unknown): ModelConnectionDraft {
  if (!value || typeof value !== "object") throw new Error("连接配置必须是对象");
  const draft = value as Partial<ModelConnectionDraft>;
  const name = draft.name?.trim() ?? "";
  const baseUrl = draft.baseUrl?.trim() ?? "";
  const modelName = draft.modelName?.trim() ?? "";
  if (!name || !baseUrl || !modelName) throw new Error("名称、端点和模型 ID 必填");
  if (!draft.protocol || !protocols.has(draft.protocol)) {
    throw new Error("不支持的模型协议");
  }
  const selected = Array.isArray(draft.modalities)
    ? draft.modalities.filter((item): item is NodeKind => modalities.has(item))
    : [];
  if (!selected.length) throw new Error("至少选择一种模态");
  validateExternalEndpoint(baseUrl);
  const credentialRef = draft.credentialRef?.trim();
  if (credentialRef && !/^[A-Z][A-Z0-9_]{2,63}$/.test(credentialRef)) {
    throw new Error("凭据引用必须是大写环境变量名，例如 OPENAI_API_KEY");
  }
  const parameterSchema =
    draft.parameterSchema &&
    typeof draft.parameterSchema === "object" &&
    !Array.isArray(draft.parameterSchema)
      ? draft.parameterSchema
      : {};
  const uiSchema =
    draft.uiSchema &&
    typeof draft.uiSchema === "object" &&
    !Array.isArray(draft.uiSchema)
      ? draft.uiSchema
      : {};
  const accessScope =
    normalizeRegistryAccessScope(draft.accessScope) === "workspace"
      ? "workspace"
      : "personal";
  const capabilityTags = Array.isArray(draft.capabilityTags)
    ? [
        ...new Set(
          draft.capabilityTags
            .map((item) => String(item).trim().toLowerCase())
            .filter(Boolean),
        ),
      ].slice(0, 32)
    : [];
  return {
    name,
    protocol: draft.protocol,
    baseUrl,
    modelName,
    modalities: [...new Set(selected)],
    priority: boundedInteger(draft.priority, 100, 1, 1000),
    fallbackModelId: draft.fallbackModelId?.trim() || null,
    maxConcurrency: boundedInteger(draft.maxConcurrency, 2, 1, 20),
    retryLimit: boundedInteger(draft.retryLimit, 3, 1, 5),
    circuitFailureThreshold: boundedInteger(
      draft.circuitFailureThreshold,
      5,
      2,
      20,
    ),
    circuitCooldownSeconds: boundedInteger(
      draft.circuitCooldownSeconds,
      60,
      10,
      600,
    ),
    parameterSchema,
    uiSchema: {
      ...uiSchema,
      [MODEL_ACCESS_SCOPE_KEY]: accessScope,
    },
    inputConstraints: normalizeModelInputConstraints(
      draft.inputConstraints,
      selected[0],
      draft.protocol,
    ),
    capabilityTags,
    accessScope,
    ...(credentialRef ? { credentialRef } : {}),
  };
}