/**
 * P7 v0 → v1 兼容层。
 *
 * 旧组件（没有 schemaVersion 或 schemaVersion=0.x）不被改写运行态，
 * 只在安装 / 发布 / CLI 测试时转换出一份 schemaVersion=2.0 的兼容 Manifest。
 */
import {
  ManifestValidationError,
  parsePackagePayload,
  type XiaoLuoPackageManifest,
} from "./package-contract";
import { PUBLIC_PROTOCOL_VERSION } from "./protocol-catalog";

export interface MigrationResult {
  sourceVersion: string;
  protocolVersion: string;
  changed: boolean;
  warnings: string[];
  manifest: XiaoLuoPackageManifest | null;
  issues: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160);
}

function modality(value: unknown) {
  return ["text", "image", "video", "audio", "document"].includes(text(value))
    ? text(value)
    : "text";
}

function contribution(
  id: string,
  title: string,
  description: string,
  value: unknown,
) {
  const record = isRecord(value) ? value : {};
  return {
    id,
    title,
    description,
    modality: modality(record.modality),
    inputSchema: isRecord(record.inputSchema)
      ? record.inputSchema
      : { type: "object" },
    outputSchema: isRecord(record.outputSchema)
      ? record.outputSchema
      : { type: "object" },
    ...(isRecord(record.uiSchema) ? { uiSchema: record.uiSchema } : {}),
    ...(record.executionMode === "remote" ? { executionMode: "remote" as const } : {}),
  };
}

/**
 * 把旧版 Manifest 归一化到 Package v2.0。
 * 该函数不写数据库，只做纯转换，可安全用于 CLI、门户沙箱和迁移预检。
 */
export function migrateLegacyManifest(input: unknown): MigrationResult {
  const source = isRecord(input) ? input : {};
  const rawVersion = text(source.schemaVersion, "0.1");
  const warnings: string[] = [];
  const id = slug(text(source.id) || text(source.packageKey) || text(source.name));
  const name = text(source.name) || text(source.title) || id;
  const version = text(source.version) || "1.0.0";
  if (!text(source.id)) warnings.push("缺少 id，已根据 name 生成；发布前请固定 id。");
  if (!text(source.version)) warnings.push("缺少 version，已回退到 1.0.0。");

  const requestedType = text(source.type);
  const legacyType =
    requestedType ||
    (text(source.instructions) || text(source.prompt) ? "skill" : "plugin");
  const type = ["skill", "agent", "plugin", "workflow", "adapter"].includes(
    legacyType,
  )
    ? legacyType
    : "plugin";
  if (!requestedType) warnings.push(`缺少 type，已按内容推断为 ${type}。`);

  const access = isRecord(source.access) ? source.access : {};
  const accessScope = ["personal", "workspace", "marketplace"].includes(
    text(access.scope),
  )
    ? text(access.scope)
    : "personal";

  const runtime = isRecord(source.runtime) ? source.runtime : {};
  const runtimeType = text(runtime.type) || (type === "plugin" ? "declarative" : "declarative");
  const runtimeEntry = text(runtime.entry) || text(source.endpoint);

  const instructions =
    text(source.instructions) ||
    text(source.prompt) ||
    text(source.body) ||
    "";

  const existingContributes = isRecord(source.contributes)
    ? source.contributes
    : {};
  const legacyCapabilities = Array.isArray(source.capabilities)
    ? source.capabilities
    : [];
  const skills = Array.isArray(existingContributes.skills)
    ? [...existingContributes.skills]
    : [];
  const agents = Array.isArray(existingContributes.agents)
    ? [...existingContributes.agents]
    : [];
  const workflows = Array.isArray(existingContributes.workflows)
    ? [...existingContributes.workflows]
    : [];
  const nodes = Array.isArray(existingContributes.nodes)
    ? [...existingContributes.nodes]
    : [];

  legacyCapabilities.forEach((capability, index) => {
    if (!isRecord(capability)) return;
    const item = contribution(
      text(capability.id) || `${id}.capability${index + 1}`,
      text(capability.title) || `${name} ${index + 1}`,
      text(capability.description),
      capability,
    );
    if (type === "agent") agents.push(item);
    else if (type === "workflow") workflows.push(item);
    else if (type === "plugin" || type === "adapter") nodes.push(item);
    else skills.push(item);
  });

  if (type === "skill" && skills.length === 0) {
    skills.push(
      contribution(`${id}.main`, name, text(source.description), {
        modality: source.modality,
        inputSchema: source.inputSchema,
        outputSchema: source.outputSchema,
        uiSchema: source.uiSchema,
      }),
    );
  }
  if (type === "agent" && agents.length === 0) {
    agents.push(
      contribution(`${id}.main`, name, text(source.description), {
        modality: "text",
        inputSchema: source.inputSchema,
        outputSchema: source.outputSchema,
      }),
    );
  }
  if (type === "workflow" && workflows.length === 0) {
    const steps = Array.isArray(source.steps) ? source.steps : [];
    workflows.push({
      ...contribution(`${id}.main`, name, text(source.description), {
        modality: "text",
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
      }),
      ...(steps.length ? { "x-xiaoluo-workflow": { steps } } : {}),
    } as Record<string, unknown>);
  }
  if ((type === "plugin" || type === "adapter") && nodes.length === 0) {
    const tools = Array.isArray(source.tools) ? source.tools : [];
    tools.forEach((tool, index) => {
      if (!isRecord(tool)) return;
      nodes.push(
        contribution(
          text(tool.id) || `${id}.tool${index + 1}`,
          text(tool.title) || text(tool.name) || `Tool ${index + 1}`,
          text(tool.description),
          {
            modality: tool.modality,
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema,
          },
        ),
      );
    });
    if (nodes.length === 0) {
      nodes.push(
        contribution(`${id}.main`, name, text(source.description), {
          modality: "text",
          inputSchema: source.inputSchema,
          outputSchema: source.outputSchema,
        }),
      );
      warnings.push("旧插件没有 nodes/tools，已生成一个声明式占位节点。");
    }
  }

  const app = isRecord(source.app)
    ? { ...source.app }
    : undefined;
  if (app && !app.data) {
    app.data = { namespace: id, isolation: "app" };
    warnings.push("旧 App 缺少 data 命名空间，已补为 Package ID。");
  }
  if (app && !app.api) {
    app.api = {
      summary: {
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        permission: "app:data:read",
      },
      add_item: {
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        permission: "app:data:write",
      },
      list_items: {
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        permission: "app:data:read",
      },
    };
    warnings.push("旧 App 缺少 AppAPI，已补最小 summary/add/list 方法。");
  }

  const agentConfig =
    type === "agent"
      ? {
          ...(isRecord(source.agent) ? source.agent : {}),
          ...(instructions ? { instructions } : {}),
          ...(text(source.model) ? { modelId: text(source.model) } : {}),
          ...(text(source.memoryScope)
            ? { memoryScope: text(source.memoryScope) }
            : {}),
        }
      : undefined;

  const permissions = Array.isArray(source.permissions)
    ? source.permissions.map((item) => text(item)).filter(Boolean)
    : [];
  if (runtimeType === "remote-api" && runtimeEntry) {
    try {
      const origin = new URL(runtimeEntry).origin;
      if (!permissions.includes(`network:${origin}`)) {
        permissions.push(`network:${origin}`);
        warnings.push(`已为 remote-api 补充网络权限 network:${origin}。`);
      }
    } catch {
      warnings.push("runtime.entry 不是合法 URL，迁移后需要修正。");
    }
  }

  const rawDependencies = isRecord(source.dependencies)
    ? source.dependencies
    : {};
  const dependencies = Array.isArray(rawDependencies.packages)
    ? rawDependencies.packages
        .filter(isRecord)
        .map((dependency) => ({
          id: text(dependency.id),
          version: text(dependency.version) || "1.0.0",
          ...(dependency.optional === true ? { optional: true } : {}),
        }))
        .filter((dependency) => dependency.id)
    : [];

  const migrated: Record<string, unknown> = {
    schemaVersion: "2.0",
    id,
    name,
    version,
    description: text(source.description),
    type,
    access: { scope: accessScope },
    runtime: {
      type: runtimeType,
      ...(runtimeEntry ? { entry: runtimeEntry } : {}),
      ...(text(runtime.language) ? { language: text(runtime.language) } : {}),
    },
    permissions: [...new Set(permissions)],
    contributes: {
      skills,
      agents,
      workflows,
      nodes,
      ...(Array.isArray(existingContributes.panels)
        ? { panels: existingContributes.panels }
        : {}),
      ...(Array.isArray(existingContributes.modelProviders)
        ? { modelProviders: existingContributes.modelProviders }
        : {}),
    },
    ...(agentConfig ? { agent: agentConfig } : {}),
    ...(app ? { app } : {}),
    ...(dependencies.length ? { dependencies: { packages: dependencies } } : {}),
  };

  try {
    const manifest = parsePackagePayload({ manifest: migrated });
    return {
      sourceVersion: rawVersion,
      protocolVersion: PUBLIC_PROTOCOL_VERSION,
      changed: rawVersion !== "2.0",
      warnings,
      manifest,
      issues: [],
    };
  } catch (error) {
    return {
      sourceVersion: rawVersion,
      protocolVersion: PUBLIC_PROTOCOL_VERSION,
      changed: rawVersion !== "2.0",
      warnings,
      manifest: null,
      issues:
        error instanceof ManifestValidationError
          ? error.issues
          : [error instanceof Error ? error.message : "迁移失败"],
    };
  }
}

export const LEGACY_COMPATIBILITY_POLICY = {
  status: "deprecated",
  acceptedSourceVersions: ["0.0", "0.1", "0.x", ""],
  newSubmissions: "migrate-required",
  existingInstalls: "continue-running",
  readCompatibleUntil: "2027-01-01",
  rollbackSupported: true,
  notes: [
    "旧 Manifest 不需要改数据库即可继续运行。",
    "新的发布、CLI test 和门户沙箱会先迁移到 Package 2.0。",
    "迁移不会自动修改用户已有 Package 行，只生成安装候选。",
  ],
} as const;
