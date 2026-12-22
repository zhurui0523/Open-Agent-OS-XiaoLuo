import type {
  ModelProtocol,
  MediaPluginType,
  NodePort,
  NodeKind,
  PackageType,
  PluginRuntimeType,
} from "../types";

export const PACKAGE_SCHEMA_VERSION = "2.0";

export type JsonSchema = Record<string, unknown>;

export interface CapabilityContribution {
  id: string;
  title: string;
  description?: string;
  modality: NodeKind;
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
  uiSchema?: JsonSchema;
  ports?: NodePort[];
  executionMode?: "model" | "remote";
  modelRequirements?: {
    required?: boolean;
    protocols?: ModelProtocol[];
    capabilityTags?: string[];
    modelIds?: string[];
  };
}

export interface PanelContribution {
  id: string;
  title: string;
  entry?: string;
}

export interface ModelProviderContribution {
  id: string;
  title: string;
  protocol: ModelProtocol;
  baseUrl?: string;
  modalities?: NodeKind[];
  parameterSchema?: JsonSchema;
  uiSchema?: JsonSchema;
  capabilityTags?: string[];
}

/** Agent Package 的运行时配置。Manifest v0.1 先收敛最小字段，后续按版本扩展。 */
export interface AgentRuntimeConfig {
  instructions?: string;
  modelId?: string;
  skillCapabilityId?: string;
  memoryScope?: "none" | "project" | "agent";
  maxSteps?: number;
  temperature?: number;
  evaluator?: {
    mode?: "text" | "schema";
    criteria?: string;
  };
}

export interface XiaoLuoPackageDependency {
  id: string;
  version: string;
  optional?: boolean;
}

/**
 * P1-9 Skill / Hook 标准化：Manifest 可声明的钩子边界（session/tool/approval 等）。
 * 旧 Manifest 不写 hooks 时默认空数组，行为完全不变；执行仍走现有命令闸门与四档审批。
 */
export type PackageHookEvent =
  | "pre"
  | "post"
  | "session_start"
  | "session_end"
  | "user_prompt_submit"
  | "permission_request"
  | "model_request"
  | "compact"
  | "interrupt"
  | "stop";

export interface XiaoLuoPackageHook {
  /** 事件点（也接受 when 别名由归一化处理，落库统一为 event） */
  event: PackageHookEvent;
  tool?: string;
  match?: string;
  command: string;
  message?: string;
}

const PACKAGE_HOOK_EVENT_ALIASES: Record<string, PackageHookEvent> = {
  pre: "pre",
  pretooluse: "pre",
  pre_tool_use: "pre",
  post: "post",
  posttooluse: "post",
  post_tool_use: "post",
  session_start: "session_start",
  sessionstart: "session_start",
  session_end: "session_end",
  sessionend: "session_end",
  user_prompt_submit: "user_prompt_submit",
  userpromptsubmit: "user_prompt_submit",
  permission_request: "permission_request",
  permissionrequest: "permission_request",
  model_request: "model_request",
  modelrequest: "model_request",
  compact: "compact",
  compaction: "compact",
  auto_compact: "compact",
  interrupt: "interrupt",
  interrupted: "interrupt",
  abort: "interrupt",
  stop: "stop",
  stopped: "stop",
};

function normalizePackageHookEvent(value: unknown): PackageHookEvent | null {
  const key = String(value ?? "").trim().toLowerCase().replace(/-/g, "_");
  return PACKAGE_HOOK_EVENT_ALIASES[key] ?? null;
}

/** 插件源码位置：source.path 是真实源码目录，bundlePath 是 OS 数据根里对它的引用 */
export interface XiaoLuoPackageSource {
  kind: "local-dir" | "archive";
  /** 真实源码绝对路径（local-dir 时必填） */
  path?: string;
  /** 相对 OS 数据根的路径，例如 plugins/<pluginId>/source */
  bundlePath?: string;
  /** 源码归档摘要（archive 时用于校验） */
  sha256?: string;
  updatedAt?: string;
}

export interface XiaoLuoPackageManifest {
  schemaVersion: "2.0";
  id: string;
  name: string;
  version: string;
  description?: string;
  type: PackageType;
  protocolVersion?: string;
  assetTypes?: MediaPluginType[];
  access?: {
    scope: "personal" | "workspace" | "marketplace";
  };
  dependencies?: {
    packages?: XiaoLuoPackageDependency[];
    capabilities?: string[];
  };
  /**
   * 插件源码位置（可调试）。
   * kind=local-dir 表示源码在本机某个目录；bundlePath 是 OS 数据根里的那份副本/链接。
   * 只有插件会带这个字段，技能与纯声明式包不需要。
   */
  source?: XiaoLuoPackageSource;
  runtime: {
    type: PluginRuntimeType;
    entry?: string;
    language?: "node" | "python" | "cli";
    healthPath?: string;
    invokePath?: string;
  };
  agent?: AgentRuntimeConfig;
  /**
   * P5 App Runtime 协议段。
   * 具体结构由 app-runtime-contract 归一化与校验，Package 层只负责透传。
   */
  app?: Record<string, unknown>;
  permissions?: string[];
  /** P1-9：Skill / Hook 标准化声明；缺省视为无 hooks，兼容旧 Manifest */
  hooks?: XiaoLuoPackageHook[];
  contributes?: {
    skills?: CapabilityContribution[];
    agents?: CapabilityContribution[];
    workflows?: CapabilityContribution[];
    nodes?: CapabilityContribution[];
    panels?: PanelContribution[];
    modelProviders?: ModelProviderContribution[];
  };
}

export class ManifestValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(issues.join("；"));
    this.name = "ManifestValidationError";
    this.issues = issues;
  }
}

const packageIdPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+){1,}$/;
const contributionIdPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/;
const semverPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const allowedModalities = new Set([
  "text",
  "image",
  "video",
  "audio",
  "document",
]);
const allowedAssetTypes = new Set<MediaPluginType>([
  "image",
  "video",
  "audio",
]);
const allowedProtocols = new Set([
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
]);
const allowedPortTypes = new Set([
  "text",
  "image",
  "video",
  "audio",
  "document",
  "json",
  "asset",
  "asset_list",
  "collection",
]);
const exactPermissions = new Set([
  "assets:read",
  "assets:write",
  "canvas:read",
  "canvas:write",
  "tasks:read",
  "tasks:write",
  "models:list",
  "models:invoke",
  "worker:node",
  "worker:python",
  "worker:cli",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function validRemoteUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    return (
      (process.env.NODE_ENV !== "production" ||
        process.env.ALLOW_INSECURE_LOCAL_REMOTE_API === "true") &&
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

function validInternalSandboxEntry(value: string) {
  const prefix = "/api/v2/packages/runtime/static/";
  if (!value.startsWith(prefix) || value.length > 1600) return false;
  if (value.includes("\\") || value.includes("\0") || /[?#]/.test(value)) {
    return false;
  }
  return !value
    .slice(prefix.length)
    .split("/")
    .some((segment) => segment === "." || segment === "..");
}

function validPackageEntry(value: string) {
  return (
    value.length > 0 &&
    value.length <= 240 &&
    !value.startsWith("/") &&
    !value.startsWith("\\") &&
    !value.includes("..") &&
    !value.includes(":") &&
    /^[A-Za-z0-9_./-]+$/.test(value)
  );
}

function validateContribution(
  value: unknown,
  path: string,
  issues: string[],
): value is CapabilityContribution {
  if (!isRecord(value)) {
    issues.push(`${path} 必须是对象`);
    return false;
  }
  const id = safeString(value.id);
  const title = safeString(value.title);
  if (!contributionIdPattern.test(id)) issues.push(`${path}.id 格式无效`);
  if (!title) issues.push(`${path}.title 不能为空`);
  if (!allowedModalities.has(safeString(value.modality))) {
    issues.push(
      `${path}.modality 只支持 text、image、video、audio 或 document`,
    );
  }
  for (const key of ["inputSchema", "outputSchema", "uiSchema"]) {
    if (value[key] !== undefined && !isRecord(value[key])) {
      issues.push(`${path}.${key} 必须是 JSON 对象`);
    }
  }
  if (
    value.executionMode !== undefined &&
    !["model", "remote"].includes(safeString(value.executionMode))
  ) {
    issues.push(`${path}.executionMode 只支持 model 或 remote`);
  }
  if (value.ports !== undefined) {
    if (!Array.isArray(value.ports) || value.ports.length > 24) {
      issues.push(`${path}.ports 必须是最多 24 项的数组`);
    } else {
      const portIds = new Set<string>();
      const directions = new Set<string>();
      value.ports.forEach((port, index) => {
        const portPath = `${path}.ports[${index}]`;
        if (!isRecord(port)) {
          issues.push(`${portPath} 必须是对象`);
          return;
        }
        const portId = safeString(port.id);
        if (!/^[a-z][a-z0-9._-]{0,63}$/i.test(portId)) {
          issues.push(`${portPath}.id 格式无效`);
        } else if (portIds.has(portId)) {
          issues.push(`${portPath}.id 不能重复`);
        }
        portIds.add(portId);
        if (!safeString(port.label)) issues.push(`${portPath}.label 不能为空`);
        if (!["input", "output"].includes(safeString(port.direction))) {
          issues.push(`${portPath}.direction 只支持 input 或 output`);
        } else {
          directions.add(safeString(port.direction));
        }
        if (
          !Array.isArray(port.dataTypes) ||
          !port.dataTypes.length ||
          port.dataTypes.some((item) => !allowedPortTypes.has(safeString(item)))
        ) {
          issues.push(`${portPath}.dataTypes 包含不支持的数据类型`);
        }
        if (
          port.cardinality !== undefined &&
          !["one", "many"].includes(safeString(port.cardinality))
        ) {
          issues.push(`${portPath}.cardinality 只支持 one 或 many`);
        }
        if (
          port.maxConnections !== undefined &&
          (!Number.isInteger(port.maxConnections) ||
            Number(port.maxConnections) < 1 ||
            Number(port.maxConnections) > 10_000)
        ) {
          issues.push(`${portPath}.maxConnections 必须是 1-10000 的整数`);
        }
      });
      if (value.ports.length && !directions.has("input")) {
        issues.push(`${path}.ports 至少需要一个输入端口`);
      }
      if (value.ports.length && !directions.has("output")) {
        issues.push(`${path}.ports 至少需要一个输出端口`);
      }
    }
  }
  if (value.modelRequirements !== undefined) {
    if (!isRecord(value.modelRequirements)) {
      issues.push(`${path}.modelRequirements 必须是对象`);
    } else {
      const requirements = value.modelRequirements;
      if (
        requirements.protocols !== undefined &&
        (!Array.isArray(requirements.protocols) ||
          requirements.protocols.some(
            (item) => !allowedProtocols.has(safeString(item)),
          ))
      ) {
        issues.push(`${path}.modelRequirements.protocols 包含不支持的协议`);
      }
      for (const key of ["capabilityTags", "modelIds"]) {
        if (
          requirements[key] !== undefined &&
          (!Array.isArray(requirements[key]) ||
            requirements[key].some((item) => !safeString(item)))
        ) {
          issues.push(`${path}.modelRequirements.${key} 必须是字符串数组`);
        }
      }
    }
  }
  return true;
}

export function parsePackagePayload(payload: unknown): XiaoLuoPackageManifest {
  const maybeEnvelope = isRecord(payload) && isRecord(payload.manifest)
    ? payload.manifest
    : payload;
  if (!isRecord(maybeEnvelope)) {
    throw new ManifestValidationError(["Package 必须是 JSON 对象"]);
  }

  const issues: string[] = [];
  const schemaVersion = safeString(maybeEnvelope.schemaVersion);
  const id = safeString(maybeEnvelope.id).toLowerCase();
  const name = safeString(maybeEnvelope.name);
  const version = safeString(maybeEnvelope.version);
  const type = safeString(maybeEnvelope.type) as PackageType;
  const rawAssetTypes = maybeEnvelope.assetTypes;
  const assetTypes = Array.isArray(rawAssetTypes)
    ? rawAssetTypes.map(safeString).filter(Boolean)
    : [];
  const access = isRecord(maybeEnvelope.access) ? maybeEnvelope.access : {};
  const accessScope = safeString(access.scope) || "personal";
  const runtime = isRecord(maybeEnvelope.runtime) ? maybeEnvelope.runtime : {};
  const runtimeType = safeString(runtime.type) as PluginRuntimeType;
  const runtimeEntry = safeString(runtime.entry);
  const runtimeLanguage = safeString(runtime.language) as
    | "node"
    | "python"
    | "cli";
  // 源码位置：只做字段收敛，不做路径校验（本机绝对路径，仅用于展示与打开目录）
  const sourceRaw = isRecord(maybeEnvelope.source) ? maybeEnvelope.source : {};
  const sourceKind = safeString(sourceRaw.kind);
  const sourcePath = safeString(sourceRaw.path).slice(0, 512);
  const sourceBundlePath = safeString(sourceRaw.bundlePath).slice(0, 512);
  const sourceSha = safeString(sourceRaw.sha256).slice(0, 128);
  const packageSource: XiaoLuoPackageSource | undefined =
    sourceKind === "local-dir" && sourcePath
      ? {
          kind: "local-dir",
          path: sourcePath,
          ...(sourceBundlePath ? { bundlePath: sourceBundlePath } : {}),
          ...(safeString(sourceRaw.updatedAt)
            ? { updatedAt: safeString(sourceRaw.updatedAt) }
            : {}),
        }
      : sourceKind === "archive" && sourceSha
        ? {
            kind: "archive",
            sha256: sourceSha,
            ...(sourceBundlePath ? { bundlePath: sourceBundlePath } : {}),
            ...(safeString(sourceRaw.updatedAt)
              ? { updatedAt: safeString(sourceRaw.updatedAt) }
              : {}),
          }
        : undefined;
  const agentConfigRaw = isRecord(maybeEnvelope.agent)
    ? maybeEnvelope.agent
    : null;
  const appConfigRaw = isRecord(maybeEnvelope.app) ? maybeEnvelope.app : null;
  const agentConfig: AgentRuntimeConfig | undefined = agentConfigRaw
    ? {
        ...(safeString(agentConfigRaw.instructions)
          ? { instructions: safeString(agentConfigRaw.instructions) }
          : {}),
        ...(safeString(agentConfigRaw.modelId)
          ? { modelId: safeString(agentConfigRaw.modelId) }
          : {}),
        ...(safeString(agentConfigRaw.skillCapabilityId)
          ? { skillCapabilityId: safeString(agentConfigRaw.skillCapabilityId) }
          : {}),
        ...(["none", "project", "agent"].includes(
          safeString(agentConfigRaw.memoryScope),
        )
          ? {
              memoryScope: safeString(agentConfigRaw.memoryScope) as
                | "none"
                | "project"
                | "agent",
            }
          : {}),
        ...(Number.isFinite(Number(agentConfigRaw.maxSteps))
          ? { maxSteps: Math.min(100, Math.max(1, Number(agentConfigRaw.maxSteps))) }
          : {}),
        ...(Number.isFinite(Number(agentConfigRaw.temperature))
          ? {
              temperature: Math.min(
                2,
                Math.max(0, Number(agentConfigRaw.temperature)),
              ),
            }
          : {}),
        ...(isRecord(agentConfigRaw.evaluator)
          ? {
              evaluator: {
                ...(["text", "schema"].includes(
                  safeString(agentConfigRaw.evaluator.mode),
                )
                  ? {
                      mode: safeString(agentConfigRaw.evaluator.mode) as
                        | "text"
                        | "schema",
                    }
                  : {}),
                ...(safeString(agentConfigRaw.evaluator.criteria)
                  ? {
                      criteria: safeString(agentConfigRaw.evaluator.criteria),
                    }
                  : {}),
              },
            }
          : {}),
      }
    : undefined;
  const contributes = isRecord(maybeEnvelope.contributes)
    ? maybeEnvelope.contributes
    : {};

  if (schemaVersion !== PACKAGE_SCHEMA_VERSION) {
    issues.push(`schemaVersion 必须是 ${PACKAGE_SCHEMA_VERSION}`);
  }
  if (!packageIdPattern.test(id)) issues.push("id 必须是稳定的反向域名或命名空间标识");
  if (!name) issues.push("name 不能为空");
  if (!semverPattern.test(version)) issues.push("version 必须使用 SemVer，例如 1.0.0");
  if (
    !["skill", "agent", "workflow", "plugin", "model-provider", "adapter"].includes(
      type,
    )
  ) {
    issues.push(
      "type 只支持 skill、agent、workflow、plugin、model-provider 或 adapter",
    );
  }
  if (rawAssetTypes !== undefined && !Array.isArray(rawAssetTypes)) {
    issues.push("assetTypes 必须是数组");
  }
  if (assetTypes.some((item) => !allowedAssetTypes.has(item as MediaPluginType))) {
    issues.push("assetTypes 只支持 image、video 或 audio");
  }
  if (type !== "plugin" && assetTypes.length > 0) {
    issues.push("assetTypes 仅适用于 plugin Package");
  }
  if (!["personal", "workspace", "marketplace"].includes(accessScope)) {
    issues.push("access.scope 只支持 personal、workspace 或 marketplace");
  }
  if (agentConfig && type !== "agent") {
    issues.push("agent 运行时配置仅适用于 Agent Package");
  }
  if (appConfigRaw && type !== "plugin") {
    issues.push("app 运行时配置目前仅适用于 App/Plugin Package");
  }
  if (
    ![
      "declarative",
      "sandbox-ui",
      "remote-api",
      "isolated-worker",
    ].includes(runtimeType)
  ) {
    issues.push(
      "runtime.type 只支持 declarative、sandbox-ui、remote-api 或 isolated-worker",
    );
  }
  if (
    ["skill", "agent", "workflow"].includes(type) &&
    runtimeType !== "declarative"
  ) {
    issues.push(
      "Skill、Agent 与 Workflow Package 默认无代码执行权，runtime.type 必须是 declarative",
    );
  }
  if (
    runtimeType === "sandbox-ui" &&
    !validRemoteUrl(runtimeEntry) &&
    !validInternalSandboxEntry(runtimeEntry)
  ) {
    issues.push(
      "沙盒 UI 必须提供 HTTPS 地址或系统内部静态 runtime.entry",
    );
  }
  if (runtimeType === "remote-api" && !validRemoteUrl(runtimeEntry)) {
    issues.push("远程 API 必须提供安全的 HTTPS runtime.entry");
  }
  if (runtimeType === "isolated-worker") {
    if (!["plugin", "adapter"].includes(type)) {
      issues.push("isolated-worker 仅允许 plugin 或 adapter Package 使用");
    }
    if (!["node", "python", "cli"].includes(runtimeLanguage)) {
      issues.push("isolated-worker 必须声明 runtime.language");
    }
    if (!validPackageEntry(runtimeEntry)) {
      issues.push("isolated-worker runtime.entry 必须是安全的包内相对路径");
    }
  }

  const permissions = Array.isArray(maybeEnvelope.permissions)
    ? maybeEnvelope.permissions.map(safeString).filter(Boolean)
    : [];
  permissions.forEach((permission) => {
    if (
      !exactPermissions.has(permission) &&
      !(permission.startsWith("network:https://") &&
        validRemoteUrl(permission.slice(8))) &&
      !(permission.startsWith("network:http://") &&
        validRemoteUrl(permission.slice(8)))
    ) {
      issues.push(`不支持的权限：${permission}`);
    }
  });

  // P1-9：hooks 声明校验（最多 20 条；事件必须命中已知边界；命令必填且只走既有审批闸门）
  const manifestHooks: XiaoLuoPackageHook[] = [];
  if (maybeEnvelope.hooks !== undefined) {
    if (!Array.isArray(maybeEnvelope.hooks)) {
      issues.push("hooks 必须是数组");
    } else {
      if (maybeEnvelope.hooks.length > 20) issues.push("hooks 最多声明 20 条");
      maybeEnvelope.hooks.slice(0, 20).forEach((rawHook, index) => {
        if (!isRecord(rawHook)) {
          issues.push(`hooks[${index}] 必须是对象`);
          return;
        }
        const event = normalizePackageHookEvent(rawHook.event ?? rawHook.when);
        if (!event) {
          issues.push(`hooks[${index}].event 不是受支持的事件点`);
          return;
        }
        const command = safeString(rawHook.command).slice(0, 500);
        if (!command) {
          issues.push(`hooks[${index}].command 不能为空`);
          return;
        }
        const tool = safeString(rawHook.tool).slice(0, 80) || undefined;
        const match = safeString(rawHook.match).slice(0, 200) || undefined;
        const message = safeString(rawHook.message).slice(0, 300) || undefined;
        manifestHooks.push({
          event,
          command,
          ...(tool ? { tool } : {}),
          ...(match ? { match } : {}),
          ...(message ? { message } : {}),
        });
      });
    }
  }

  const dependenciesRaw = isRecord(maybeEnvelope.dependencies)
    ? maybeEnvelope.dependencies
    : {};
  const packageDependencies = Array.isArray(dependenciesRaw.packages)
    ? dependenciesRaw.packages.map((dependency, index) => {
        if (!isRecord(dependency)) {
          issues.push(`dependencies.packages[${index}] 必须是对象`);
          return null;
        }
        const dependencyId = safeString(dependency.id);
        const dependencyVersion = safeString(dependency.version);
        if (!packageIdPattern.test(dependencyId)) {
          issues.push(`dependencies.packages[${index}].id 格式无效`);
        }
        if (dependencyId === id) {
          issues.push(`dependencies.packages[${index}] 不能依赖自身`);
        }
        if (!semverPattern.test(dependencyVersion)) {
          issues.push(
            `dependencies.packages[${index}].version 必须是 SemVer`,
          );
        }
        return {
          id: dependencyId,
          version: dependencyVersion,
          ...(dependency.optional === true ? { optional: true } : {}),
        };
      })
    : [];
  const validDependencies = packageDependencies.filter(
    (dependency): dependency is XiaoLuoPackageDependency => Boolean(dependency),
  );
  const capabilityDependencies = Array.isArray(dependenciesRaw.capabilities)
    ? dependenciesRaw.capabilities.map(safeString).filter(Boolean)
    : [];
  if (runtimeType === "remote-api") {
    const origin =
      runtimeEntry && validRemoteUrl(runtimeEntry)
        ? new URL(runtimeEntry).origin
        : "";
    if (origin && !permissions.includes(`network:${origin}`)) {
      issues.push(`远程 API 必须声明精确网络权限 network:${origin}`);
    }
  }
  if (
    runtimeType === "isolated-worker" &&
    runtimeLanguage &&
    !permissions.includes(`worker:${runtimeLanguage}`)
  ) {
    issues.push(
      `isolated-worker 必须声明执行权限 worker:${runtimeLanguage}`,
    );
  }

  const skills = Array.isArray(contributes.skills) ? contributes.skills : [];
  const agents = Array.isArray(contributes.agents) ? contributes.agents : [];
  const workflows = Array.isArray(contributes.workflows)
    ? contributes.workflows
    : [];
  const nodes = Array.isArray(contributes.nodes) ? contributes.nodes : [];
  skills.forEach((item, index) =>
    validateContribution(item, `contributes.skills[${index}]`, issues),
  );
  nodes.forEach((item, index) =>
    validateContribution(item, `contributes.nodes[${index}]`, issues),
  );
  agents.forEach((item, index) =>
    validateContribution(item, `contributes.agents[${index}]`, issues),
  );
  workflows.forEach((item, index) =>
    validateContribution(item, `contributes.workflows[${index}]`, issues),
  );
  [...skills, ...agents, ...workflows, ...nodes].forEach((item) => {
    if (isRecord(item) && !safeString(item.id).startsWith(`${id}.`)) {
      issues.push(`贡献项 ${safeString(item.id)} 必须使用 Package ID 作为命名空间`);
    }
  });
  if (type === "skill" && skills.length === 0) {
    issues.push("Skill Package 至少需要声明一个 contributes.skills 项");
  }
  if (type === "agent" && agents.length === 0) {
    issues.push("Agent Package 至少需要声明一个 contributes.agents 项");
  }
  if (type === "workflow" && workflows.length === 0) {
    issues.push("Workflow Package 至少需要声明一个 contributes.workflows 项");
  }

  const panels = Array.isArray(contributes.panels) ? contributes.panels : [];
  panels.forEach((item, index) => {
    if (!isRecord(item) || !safeString(item.id) || !safeString(item.title)) {
      issues.push(`contributes.panels[${index}] 缺少 id 或 title`);
    } else if (!safeString(item.id).startsWith(`${id}.`)) {
      issues.push(`面板 ${safeString(item.id)} 必须使用 Package ID 作为命名空间`);
    }
    // 面板 entry 会被拼进结果面板 iframe 的 src，必须是插件静态目录内的 html 文件。
    if (item.entry !== undefined) {
      if (!safeString(item.entry).startsWith("/")) {
        issues.push(`面板 ${safeString(item.id)} 的 entry 必须以 / 开头`);
      } else if (
        safeString(item.entry).includes("..") ||
        safeString(item.entry).includes("\\") ||
        safeString(item.entry).includes("://") ||
        !/\.html?(?=$|[?#])/i.test(safeString(item.entry))
      ) {
        issues.push(`面板 ${safeString(item.id)} 的 entry 只能指向插件内的 html 页面`);
      }
    }
  });
  if (runtimeType === "sandbox-ui" && panels.length === 0) {
    issues.push("sandbox-ui 插件至少需要声明一个 contributes.panels 项");
  }

  const providers = Array.isArray(contributes.modelProviders)
    ? contributes.modelProviders
    : [];
  providers.forEach((item, index) => {
    if (
      !isRecord(item) ||
      !safeString(item.id) ||
      !safeString(item.title) ||
      !allowedProtocols.has(safeString(item.protocol))
    ) {
      issues.push(`contributes.modelProviders[${index}] 定义无效`);
    } else if (!safeString(item.id).startsWith(`${id}.`)) {
      issues.push(`模型 Provider ${safeString(item.id)} 必须使用 Package ID 作为命名空间`);
    }
  });

  if (runtimeType !== "remote-api") {
    (
      [
        ["skills", skills],
        ["agents", agents],
        ["workflows", workflows],
        ["nodes", nodes],
      ] as const
    ).forEach(([group, items]) => {
      items.forEach((item, index) => {
        if (isRecord(item) && safeString(item.executionMode) === "remote") {
          issues.push(
            `contributes.${group}[${index}].executionMode=remote 仅适用于 remote-api Runtime`,
          );
        }
      });
    });
  }

  providers.forEach((item, index) => {
    if (!isRecord(item)) return;
    if (
      item.baseUrl !== undefined &&
      safeString(item.baseUrl) &&
      !validRemoteUrl(safeString(item.baseUrl))
    ) {
      issues.push(
        `contributes.modelProviders[${index}].baseUrl 必须是安全 HTTPS 地址`,
      );
    }
    if (
      item.modalities !== undefined &&
      (!Array.isArray(item.modalities) ||
        item.modalities.some(
          (modality) => !allowedModalities.has(safeString(modality)),
        ))
    ) {
      issues.push(
        `contributes.modelProviders[${index}].modalities 包含不支持的模态`,
      );
    }
    for (const key of ["parameterSchema", "uiSchema"]) {
      if (item[key] !== undefined && !isRecord(item[key])) {
        issues.push(
          `contributes.modelProviders[${index}].${key} 必须是 JSON 对象`,
        );
      }
    }
    if (
      item.capabilityTags !== undefined &&
      (!Array.isArray(item.capabilityTags) ||
        item.capabilityTags.some((tag) => !safeString(tag)))
    ) {
      issues.push(
        `contributes.modelProviders[${index}].capabilityTags 必须是字符串数组`,
      );
    }
  });

  if (issues.length) throw new ManifestValidationError(issues);

  return {
    schemaVersion: "2.0",
    id,
    name,
    version,
    description: safeString(maybeEnvelope.description),
    type,
    protocolVersion: safeString(maybeEnvelope.protocolVersion) || "1.0.0",
    ...(type === "plugin"
      ? {
          assetTypes: [
            ...new Set(assetTypes as MediaPluginType[]),
          ],
        }
      : {}),
    access: {
      scope: accessScope as "personal" | "workspace" | "marketplace",
    },
    ...(packageSource ? { source: packageSource } : {}),
    runtime: {
      type: runtimeType,
      ...(runtimeEntry ? { entry: runtimeEntry } : {}),
      ...(runtimeLanguage ? { language: runtimeLanguage } : {}),
      ...(safeString(runtime.healthPath)
        ? { healthPath: safeString(runtime.healthPath) }
        : {}),
      ...(safeString(runtime.invokePath)
        ? { invokePath: safeString(runtime.invokePath) }
        : {}),
    },
    ...(agentConfig ? { agent: agentConfig } : {}),
    ...(appConfigRaw ? { app: appConfigRaw } : {}),
    permissions: [...new Set(permissions)],
    ...(manifestHooks.length ? { hooks: manifestHooks } : {}),
    ...(validDependencies.length || capabilityDependencies.length
      ? {
          dependencies: {
            ...(validDependencies.length
              ? { packages: validDependencies }
              : {}),
            ...(capabilityDependencies.length
              ? { capabilities: capabilityDependencies }
              : {}),
          },
        }
      : {}),
    contributes: {
      skills: skills as CapabilityContribution[],
      agents: agents as CapabilityContribution[],
      workflows: workflows as CapabilityContribution[],
      nodes: nodes as CapabilityContribution[],
      panels: panels as PanelContribution[],
      modelProviders: providers as ModelProviderContribution[],
    },
  };
}

export function packageContributionCount(manifest: XiaoLuoPackageManifest) {
  const contributes = manifest.contributes ?? {};
  return (
    (contributes.skills?.length ?? 0) +
    (contributes.agents?.length ?? 0) +
    (contributes.workflows?.length ?? 0) +
    (contributes.nodes?.length ?? 0) +
    (contributes.panels?.length ?? 0) +
    (contributes.modelProviders?.length ?? 0)
  );
}
