/**
 * P0 — 统一能力注册表（Capability Registry v1）
 *
 * 目标：把现有 Package / Skill / Agent / Workflow / Plugin / App Bridge 统一成
 * 同一套 Manifest v0.1 视图。现有 Package Manifest 2.0 继续作为存储格式，
 * 这一层只做归一化、校验和统计，不破坏已有安装/运行链路。
 */

import type {
  packageCapabilities,
  packages,
} from "../../db/schema";
import type {
  AgentRuntimeConfig,
  XiaoLuoPackageManifest,
} from "./package-contract";
import type { AppAdapterSummary } from "./app-bridge";
import {
  appManifestFromPackage,
  validateAppManifest,
} from "./app-runtime-contract";

type PackageRow = typeof packages.$inferSelect;
type CapabilityRow = typeof packageCapabilities.$inferSelect;

export const CAPABILITY_PROTOCOL_VERSION = "agentos.manifest/v0.1";

export type UnifiedCapabilityKind =
  | "agent"
  | "skill"
  | "plugin"
  | "workflow"
  | "app"
  | "tool"
  | "adapter"
  | "model-provider";

export type UnifiedLifecycleState =
  | "registered"
  | "enabled"
  | "disabled"
  | "deprecated"
  | "removed";

export interface UnifiedCapabilityItem {
  id: string;
  key: string;
  title: string;
  description: string;
  contributionType: string;
  modality: string;
  enabled: boolean;
  executionMode: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  uiSchema: Record<string, unknown>;
  modelRequirements: Record<string, unknown>;
}

export interface UnifiedCapabilityManifest {
  protocol: typeof CAPABILITY_PROTOCOL_VERSION;
  kind: UnifiedCapabilityKind;
  id: string;
  packageId: string | null;
  packageKey: string | null;
  name: string;
  version: string;
  description: string;
  lifecycle: UnifiedLifecycleState;
  enabled: boolean;
  health: string;
  trust: string;
  accessScope: "personal" | "workspace" | "marketplace";
  permissions: string[];
  runtime: {
    type: string;
    entry?: string;
    language?: string;
    healthPath?: string;
    invokePath?: string;
  };
  capabilities: UnifiedCapabilityItem[];
  agent?: AgentRuntimeConfig;
  source: "package" | "app-adapter";
  metadata?: Record<string, unknown>;
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function kindForPackage(packageType: string): UnifiedCapabilityKind {
  switch (packageType) {
    case "agent":
      return "agent";
    case "skill":
      return "skill";
    case "plugin":
      return "plugin";
    case "workflow":
      return "workflow";
    case "adapter":
      return "adapter";
    case "model-provider":
      return "model-provider";
    default:
      return "plugin";
  }
}

function lifecycleForPackage(row: PackageRow): UnifiedLifecycleState {
  if (row.lifecycleState === "uninstalled" || row.lifecycleState === "removed") {
    return "removed";
  }
  if (row.lifecycleState === "deprecated") return "deprecated";
  if (row.enabled && row.lifecycleState === "active") return "enabled";
  if (!row.enabled && row.lifecycleState === "active") return "disabled";
  return "registered";
}

function normalizeCapability(
  row: CapabilityRow,
  packageEnabled: boolean,
): UnifiedCapabilityItem {
  return {
    id: row.id,
    key: row.capabilityKey,
    title: row.title,
    description: row.description,
    contributionType: row.contributionType,
    modality: row.modality,
    enabled: row.enabled && packageEnabled,
    executionMode: row.executionMode,
    inputSchema: parseJson<Record<string, unknown>>(row.inputSchemaJson, {}),
    outputSchema: parseJson<Record<string, unknown>>(row.outputSchemaJson, {}),
    uiSchema: parseJson<Record<string, unknown>>(row.uiSchemaJson, {}),
    modelRequirements: parseJson<Record<string, unknown>>(
      row.modelRequirementsJson,
      {},
    ),
  };
}

export function unifiedManifestFromPackage(
  row: PackageRow,
  capabilities: CapabilityRow[],
): UnifiedCapabilityManifest {
  const manifest = parseJson<XiaoLuoPackageManifest | null>(
    row.manifestJson,
    null,
  );
  let app = null as ReturnType<typeof appManifestFromPackage>;
  if (manifest?.app) {
    try {
      const candidate = appManifestFromPackage(manifest);
      if (candidate && validateAppManifest(candidate).passed) app = candidate;
    } catch {
      // 坏 App Manifest 仍以普通 Package 呈现，不阻断 Registry
    }
  }
  const appCapabilities: UnifiedCapabilityItem[] = app
    ? app.api.methods.map((method) => ({
        id: `${app!.id}.${method.name}`,
        key: `${app!.id}.${method.name}`,
        title: method.title,
        description: method.description,
        contributionType: "tool",
        modality: "text",
        enabled: row.enabled,
        executionMode: "remote",
        inputSchema: method.inputSchema,
        outputSchema: method.outputSchema,
        uiSchema: {},
        modelRequirements: {},
      }))
    : [];
  const accessScope =
    manifest?.access?.scope === "workspace" ||
    manifest?.access?.scope === "marketplace"
      ? manifest.access.scope
      : "personal";
  return {
    protocol: CAPABILITY_PROTOCOL_VERSION,
    kind: app ? "app" : kindForPackage(row.packageType),
    id: manifest?.id ?? row.packageKey,
    packageId: row.id,
    packageKey: row.packageKey,
    name: row.name,
    version: row.version,
    description: row.description,
    lifecycle: lifecycleForPackage(row),
    enabled: row.enabled,
    health: row.healthStatus,
    trust: row.trustState,
    accessScope,
    permissions: parseJson<string[]>(row.permissionsJson, []),
    runtime: {
      type: row.runtimeType,
      ...(app?.entry || manifest?.runtime?.entry
        ? { entry: app?.entry ?? manifest?.runtime.entry }
        : {}),
      ...(manifest?.runtime?.language
        ? { language: manifest.runtime.language }
        : {}),
      ...(manifest?.runtime?.healthPath
        ? { healthPath: manifest.runtime.healthPath }
        : {}),
      ...(manifest?.runtime?.invokePath
        ? { invokePath: manifest.runtime.invokePath }
        : {}),
    },
    capabilities: [
      ...capabilities.map((capability) =>
        normalizeCapability(capability, row.enabled),
      ),
      ...appCapabilities.filter(
        (candidate) =>
          !capabilities.some(
            (capability) => capability.capabilityKey === candidate.key,
          ),
      ),
    ],
    ...(manifest?.agent ? { agent: manifest.agent } : {}),
    source: "package",
    metadata: {
      runtimeUrl: row.runtimeUrl,
      integritySha256: row.integritySha256,
      installedAt: row.installedAt,
      updatedAt: row.updatedAt,
      ...(app
        ? {
            app: {
              protocol: app.protocol,
              window: app.window,
              data: app.data,
              api: app.api,
              events: app.events,
            },
          }
        : {}),
    },
  };
}

export function unifiedManifestFromAdapter(
  adapter: AppAdapterSummary,
): UnifiedCapabilityManifest {
  return {
    protocol: CAPABILITY_PROTOCOL_VERSION,
    kind: "app",
    id: `app-adapter.${adapter.id}`,
    packageId: null,
    packageKey: null,
    name: adapter.name,
    version: adapter.version ?? "0.1.0",
    description: adapter.description ?? "",
    lifecycle: adapter.status === "available" ? "enabled" : "registered",
    enabled: adapter.status === "available",
    health: adapter.status,
    trust: "local-adapter",
    accessScope: "workspace",
    permissions: [],
    runtime: {
      type: adapter.runtime,
      entry: adapter.entry,
      ...(adapter.commandCandidates?.length
        ? { language: "cli" }
        : { language: "python" }),
    },
    capabilities: adapter.tools.map((tool) => ({
      id: `${adapter.id}.${tool.name}`,
      key: `${adapter.id}.${tool.name}`,
      title: tool.name,
      description: tool.description,
      contributionType: "tool",
      modality: "text",
      enabled: adapter.status === "available",
      executionMode: "remote",
      inputSchema: tool.inputSchema,
      outputSchema: {},
      uiSchema: {},
      modelRequirements: {},
    })),
    source: "app-adapter",
    metadata: {
      command: adapter.command,
      unavailableReason: adapter.unavailableReason,
      toolCount: adapter.toolCount,
    },
  };
}

export interface ManifestValidationIssue {
  path: string;
  message: string;
}

export function validateUnifiedManifest(
  manifest: UnifiedCapabilityManifest,
): ManifestValidationIssue[] {
  const issues: ManifestValidationIssue[] = [];
  if (manifest.protocol !== CAPABILITY_PROTOCOL_VERSION) {
    issues.push({
      path: "protocol",
      message: `必须是 ${CAPABILITY_PROTOCOL_VERSION}`,
    });
  }
  if (!manifest.id.trim()) issues.push({ path: "id", message: "不能为空" });
  if (!manifest.name.trim()) {
    issues.push({ path: "name", message: "不能为空" });
  }
  if (!/^\d+\.\d+\.\d+/.test(manifest.version)) {
    issues.push({ path: "version", message: "必须使用 SemVer" });
  }
  if (!manifest.capabilities.length) {
    issues.push({ path: "capabilities", message: "至少需要一个能力项" });
  }
  const keys = new Set<string>();
  manifest.capabilities.forEach((capability, index) => {
    if (!capability.key.trim()) {
      issues.push({
        path: `capabilities[${index}].key`,
        message: "不能为空",
      });
    }
    if (keys.has(capability.key)) {
      issues.push({
        path: `capabilities[${index}].key`,
        message: "能力键重复",
      });
    }
    keys.add(capability.key);
    if (!capability.title.trim()) {
      issues.push({
        path: `capabilities[${index}].title`,
        message: "不能为空",
      });
    }
    if (
      !capability.key.startsWith(`${manifest.id}.`) &&
      !capability.key.startsWith(`${manifest.id}:`)
    ) {
      issues.push({
        path: `capabilities[${index}].key`,
        message: `必须使用 Manifest ID 作为命名空间：${manifest.id}.`,
      });
    }
  });
  return issues;
}

export interface RegistryStats {
  total: number;
  byKind: Record<UnifiedCapabilityKind, number>;
  byLifecycle: Record<UnifiedLifecycleState, number>;
  capabilities: number;
  blocked: number;
}

export function registryStats(
  manifests: UnifiedCapabilityManifest[],
): RegistryStats {
  const byKind: Record<UnifiedCapabilityKind, number> = {
    agent: 0,
    skill: 0,
    plugin: 0,
    workflow: 0,
    app: 0,
    tool: 0,
    adapter: 0,
    "model-provider": 0,
  };
  const byLifecycle: Record<UnifiedLifecycleState, number> = {
    registered: 0,
    enabled: 0,
    disabled: 0,
    deprecated: 0,
    removed: 0,
  };
  let capabilities = 0;
  let blocked = 0;
  for (const manifest of manifests) {
    byKind[manifest.kind] += 1;
    byLifecycle[manifest.lifecycle] += 1;
    capabilities += manifest.capabilities.length;
    if (
      manifest.health === "unavailable" ||
      manifest.health === "failed" ||
      manifest.health === "build_required"
    ) {
      blocked += 1;
    }
  }
  return {
    total: manifests.length,
    byKind,
    byLifecycle,
    capabilities,
    blocked,
  };
}
