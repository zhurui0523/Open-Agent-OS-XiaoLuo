/**
 * L3 MCP Adapter — 将外部 MCP Server 映射为内部 Capability Package。
 *
 * - 注册：MCP Server 描述符 + tools/list → Package(type=adapter) + packageCapabilities(tool)
 * - 发现：复用统一 Registry，capabilities contributionType=tool
 * - 调用：HTTP JSON-RPC 2.0 tools/call，带超时、响应大小限制和错误归一化
 */

import { and, desc, eq } from "drizzle-orm";

import { getDb } from "../../db";
import {
  packageCapabilities,
  packages,
  packageVersions,
  registryEvents,
} from "../../db/schema";
import {
  parsePackagePayload,
  type XiaoLuoPackageManifest,
} from "./package-contract";
import {
  canonicalPackageManifest,
  packageManifestSha256,
} from "./package-trust";
import { mysqlNow } from "./mysql";
import { packageAvailableToUser } from "./package-availability";
import { canAccessRegistryResource, packageAccessScope } from "./registry-access";

export interface McpToolDescriptor {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export interface McpPromptDescriptor {
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}

export interface McpResourceDescriptor {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpServerDescriptor {
  name: string;
  endpoint: string;
  version?: string;
  description?: string;
  permissions?: string[];
  tools: McpToolDescriptor[];
  resources?: McpResourceDescriptor[];
  prompts?: McpPromptDescriptor[];
}

type PackageRow = typeof packages.$inferSelect;
type CapabilityRow = typeof packageCapabilities.$inferSelect;

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function slug(value: string) {
  return (
    value
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "server"
  );
}

function validToolName(value: string) {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value);
}

function toolCapabilityKey(packageId: string, tool: string) {
  const normalized = tool.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 80);
  return `${packageId}.${normalized}`;
}

function resourceCapabilityKey(packageId: string, name: string) {
  const normalized = name.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 80);
  return `${packageId}.resource.${normalized}`;
}

function promptCapabilityKey(packageId: string, name: string) {
  const normalized = name.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 80);
  return `${packageId}.prompt.${normalized}`;
}

export async function registerMcpAdapter(input: {
  workspaceId: string;
  userId: string;
  descriptor: McpServerDescriptor;
}) {
  const descriptor = input.descriptor;
  const name = descriptor.name.trim().slice(0, 120);
  if (!name) throw new Error("MCP Server 名称不能为空");
  if (!/^https?:\/\//i.test(descriptor.endpoint.trim())) {
    throw new Error("MCP HTTP endpoint 必须是 http(s) URL");
  }
  const tools = descriptor.tools ?? [];
  const resources = descriptor.resources ?? [];
  const prompts = descriptor.prompts ?? [];
  if (!tools.length && !resources.length && !prompts.length) {
    throw new Error("MCP Server 至少需要声明一个 tool、resource 或 prompt");
  }
  for (const tool of tools) {
    if (!validToolName(tool.name)) {
      throw new Error(`MCP tool 名称不合法：${tool.name}`);
    }
  }
  for (const resource of resources) {
    if (!/^[A-Za-z][A-Za-z0-9+.-]*:\S+/.test(resource.uri)) {
      throw new Error(`MCP resource URI 不合法：${resource.uri}`);
    }
    if (!validToolName(resource.name)) {
      throw new Error(`MCP resource 名称不合法：${resource.name}`);
    }
  }
  for (const prompt of prompts) {
    if (!validToolName(prompt.name)) {
      throw new Error(`MCP prompt 名称不合法：${prompt.name}`);
    }
  }
  const duplicate = tools.find(
    (tool, index) =>
      tools.findIndex((candidate) => candidate.name === tool.name) !== index,
  );
  if (duplicate) throw new Error(`MCP tool 重复：${duplicate.name}`);

  const packageId = `mcp.${slug(name)}`;
  const version = descriptor.version?.trim() || "1.0.0";
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("MCP Server version 必须是 semver");
  }
  const manifest = parsePackagePayload({
    schemaVersion: "2.0",
    id: packageId,
    name,
    version,
    description:
      descriptor.description?.trim() ||
      `MCP Adapter：${descriptor.endpoint}`,
    type: "adapter",
    access: { scope: "workspace" },
    runtime: {
      type: "remote-api",
      entry: descriptor.endpoint.trim(),
      healthPath: "/health",
      invokePath: "/mcp",
    },
    permissions: [
      ...new Set([
        `network:${new URL(descriptor.endpoint.trim()).origin}`,
        ...(descriptor.permissions ?? []),
      ]),
    ],
  });
  const manifestJson = canonicalPackageManifest(manifest);
  const integritySha256 = packageManifestSha256(manifestJson);
  const db = await getDb();
  const now = mysqlNow();

  const [existing] = await db
    .select({ id: packages.id })
    .from(packages)
    .where(eq(packages.id, packageId))
    .limit(1);
  if (existing) throw new Error(`MCP Adapter 已存在：${packageId}`);

  await db.insert(packages).values({
    id: packageId,
    packageKey: packageId,
    workspaceId: input.workspaceId,
    createdBy: input.userId,
    name,
    version,
    description: manifest.description ?? "",
    packageType: "adapter",
    runtimeType: "remote-api",
    runtimeUrl: descriptor.endpoint.trim(),
    manifestJson,
    permissionsJson: JSON.stringify(manifest.permissions ?? []),
    lifecycleState: "active",
    healthStatus: "healthy",
    integritySha256,
    trustState: "reviewed",
    enabled: true,
    installedAt: now,
    updatedAt: now,
  });
  await db.insert(packageCapabilities).values([
    ...tools.map((tool) => ({
      id: crypto.randomUUID(),
      capabilityKey: toolCapabilityKey(packageId, tool.name),
      packageId,
      title: tool.title?.trim() || tool.name,
      description: tool.description ?? "",
      modality: "text",
      contributionType: "tool",
      inputSchemaJson: JSON.stringify(tool.inputSchema ?? {}),
      outputSchemaJson: JSON.stringify(tool.outputSchema ?? {}),
      uiSchemaJson: "{}",
      portsJson: "[]",
      modelRequirementsJson: "{}",
      executionMode: "remote",
      enabled: true,
    })),
    ...resources.map((resource) => ({
      id: crypto.randomUUID(),
      capabilityKey: resourceCapabilityKey(packageId, resource.name),
      packageId,
      title: resource.name,
      description: resource.description ?? "",
      modality: resource.mimeType === "application/json" ? "text" : "text",
      contributionType: "resource",
      inputSchemaJson: JSON.stringify({
        type: "object",
        properties: { uri: { type: "string", const: resource.uri } },
      }),
      outputSchemaJson: "{}",
      uiSchemaJson: JSON.stringify({ uri: resource.uri, mimeType: resource.mimeType ?? "" }),
      portsJson: "[]",
      modelRequirementsJson: "{}",
      executionMode: "remote",
      enabled: true,
    })),
    ...prompts.map((prompt) => ({
      id: crypto.randomUUID(),
      capabilityKey: promptCapabilityKey(packageId, prompt.name),
      packageId,
      title: prompt.name,
      description: prompt.description ?? "",
      modality: "text",
      contributionType: "prompt",
      inputSchemaJson: JSON.stringify({
        type: "object",
        properties: Object.fromEntries(
          (prompt.arguments ?? []).map((argument) => [
            argument.name,
            { type: "string", description: argument.description ?? "" },
          ]),
        ),
      }),
      outputSchemaJson: "{}",
      uiSchemaJson: "{}",
      portsJson: "[]",
      modelRequirementsJson: "{}",
      executionMode: "remote",
      enabled: true,
    })),
  ]);
  await Promise.all([
    db.insert(packageVersions).values({
      id: crypto.randomUUID(),
      packageId,
      version,
      manifestJson,
      permissionsJson: JSON.stringify(manifest.permissions ?? []),
      integritySha256,
      installedBy: input.userId,
      installedAt: now,
    }),
    db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      eventType: "mcp.adapter.registered",
      entityId: packageId,
      detailJson: JSON.stringify({
        endpoint: descriptor.endpoint,
        tools: tools.map((tool) => tool.name),
      }),
    }),
  ]);
  return {
    adapter: {
      packageId,
      name,
      version,
      endpoint: descriptor.endpoint,
      tools: tools.map((tool) => ({
        name: tool.name,
        capabilityKey: toolCapabilityKey(packageId, tool.name),
      })),
      resources: resources.map((resource) => ({
        uri: resource.uri,
        name: resource.name,
        capabilityKey: resourceCapabilityKey(packageId, resource.name),
      })),
      prompts: prompts.map((prompt) => ({
        name: prompt.name,
        capabilityKey: promptCapabilityKey(packageId, prompt.name),
      })),
    },
  };
}

export async function listMcpAdapters(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
}) {
  const db = await getDb();
  const rows = await db
    .select()
    .from(packages)
    .where(
      and(
        eq(packages.packageType, "adapter"),
        packageAvailableToUser(input.workspaceId, input.userId),
      ),
    )
    .orderBy(desc(packages.updatedAt));
  const visible = rows.filter((row: PackageRow) => {
    const manifest = parseJson<XiaoLuoPackageManifest | null>(
      row.manifestJson,
      null,
    );
    return canAccessRegistryResource({
      scope: packageAccessScope(manifest),
      createdBy: row.createdBy,
      userId: input.userId,
      platformRole: input.platformRole,
    });
  });
  if (!visible.length) return [];
  const capabilities: CapabilityRow[] = await db
    .select()
    .from(packageCapabilities);
  return visible.map((row: PackageRow) => {
    const manifest = parseJson<XiaoLuoPackageManifest | null>(
      row.manifestJson,
      null,
    );
    const packageCapabilitiesForRow = capabilities.filter(
      (capability) => capability.packageId === row.id && capability.enabled,
    );
    const tools = packageCapabilitiesForRow.filter(
      (capability) => capability.contributionType === "tool",
    );
    const resources = packageCapabilitiesForRow.filter(
      (capability) => capability.contributionType === "resource",
    );
    const prompts = packageCapabilitiesForRow.filter(
      (capability) => capability.contributionType === "prompt",
    );
    return {
      packageId: row.id,
      name: row.name,
      version: row.version,
      endpoint: manifest?.runtime.entry ?? row.runtimeUrl,
      enabled: row.enabled,
      lifecycle: row.lifecycleState,
      health: row.healthStatus,
      tools: tools.map((tool) => ({
        name: tool.capabilityKey.slice(row.id.length + 1),
        capabilityKey: tool.capabilityKey,
        title: tool.title,
        description: tool.description,
        inputSchema: parseJson<Record<string, unknown>>(
          tool.inputSchemaJson,
          {},
        ),
      })),
      resources: resources.map((resource) => ({
        capabilityKey: resource.capabilityKey,
        title: resource.title,
        description: resource.description,
        uri: parseJson<{ uri?: string }>(resource.uiSchemaJson, {}).uri ?? "",
      })),
      prompts: prompts.map((prompt) => ({
        capabilityKey: prompt.capabilityKey,
        title: prompt.title,
        description: prompt.description,
        inputSchema: parseJson<Record<string, unknown>>(
          prompt.inputSchemaJson,
          {},
        ),
      })),
    };
  });
}

async function mcpCall(
  endpoint: string,
  method: string,
  params: Record<string, unknown>,
) {
  const requestId = `mcp_${crypto.randomUUID()}`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(
      `MCP 调用失败：${error instanceof Error ? error.message : "网络错误"}`,
    );
  }
  const text = (await response.text()).slice(0, 512_000);
  if (!response.ok) {
    throw new Error(`MCP HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
  let payload: {
    result?: unknown;
    error?: { code?: number; message?: string };
  };
  try {
    payload = JSON.parse(text) as typeof payload;
  } catch {
    throw new Error("MCP 返回不是合法 JSON");
  }
  if (payload.error) {
    throw new Error(
      `MCP error ${payload.error.code ?? ""}: ${payload.error.message ?? "unknown"}`,
    );
  }
  return { requestId, result: payload.result ?? null };
}

async function loadAdapter(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  packageId: string;
}) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(packages)
    .where(
      and(
        eq(packages.id, input.packageId),
        eq(packages.packageType, "adapter"),
        packageAvailableToUser(input.workspaceId, input.userId),
      ),
    )
    .limit(1);
  if (!row || !row.enabled) throw new Error("MCP Adapter 不存在或已停用");
  const manifest = parseJson<XiaoLuoPackageManifest | null>(
    row.manifestJson,
    null,
  );
  if (
    !canAccessRegistryResource({
      scope: packageAccessScope(manifest),
      createdBy: row.createdBy,
      userId: input.userId,
      platformRole: input.platformRole,
    })
  ) {
    throw new Error("没有访问该 MCP Adapter 的权限");
  }
  const endpoint = manifest?.runtime.entry ?? row.runtimeUrl;
  if (!endpoint) throw new Error("MCP Adapter 缺少 endpoint");
  return { db, row, endpoint };
}

export async function invokeMcpTool(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  packageId: string;
  tool: string;
  arguments?: Record<string, unknown>;
}) {
  const { db, row, endpoint } = await loadAdapter(input);
  const [capability] = await db
    .select()
    .from(packageCapabilities)
    .where(
      and(
        eq(packageCapabilities.packageId, row.id),
        eq(packageCapabilities.contributionType, "tool"),
        eq(
          packageCapabilities.capabilityKey,
          toolCapabilityKey(row.id, input.tool),
        ),
      ),
    )
    .limit(1);
  if (!capability || !capability.enabled) {
    throw new Error(`MCP tool 不存在或已停用：${input.tool}`);
  }
  const { requestId, result } = await mcpCall(endpoint, "tools/call", {
    name: input.tool,
    arguments: input.arguments ?? {},
  });
  await db.insert(registryEvents).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "mcp.tool.invoked",
    entityId: row.id,
    detailJson: JSON.stringify({
      tool: input.tool,
      requestId,
      capabilityKey: capability.capabilityKey,
    }),
  });
  return {
    packageId: row.id,
    tool: input.tool,
    requestId,
    result,
  };
}

export async function invokeMcpResource(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  packageId: string;
  name: string;
}) {
  const { db, row, endpoint } = await loadAdapter(input);
  const [capability] = await db
    .select()
    .from(packageCapabilities)
    .where(
      and(
        eq(packageCapabilities.packageId, row.id),
        eq(packageCapabilities.contributionType, "resource"),
        eq(
          packageCapabilities.capabilityKey,
          resourceCapabilityKey(row.id, input.name),
        ),
      ),
    )
    .limit(1);
  if (!capability || !capability.enabled) {
    throw new Error(`MCP resource 不存在或已停用：${input.name}`);
  }
  const uri =
    parseJson<{ uri?: string }>(capability.uiSchemaJson, {}).uri ?? "";
  if (!uri) throw new Error("MCP resource 缺少 uri");
  const { requestId, result } = await mcpCall(endpoint, "resources/read", {
    uri,
  });
  await db.insert(registryEvents).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "mcp.resource.read",
    entityId: row.id,
    detailJson: JSON.stringify({
      resource: input.name,
      uri,
      requestId,
      capabilityKey: capability.capabilityKey,
    }),
  });
  return { packageId: row.id, resource: input.name, uri, requestId, result };
}

export async function invokeMcpPrompt(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  packageId: string;
  name: string;
  arguments?: Record<string, unknown>;
}) {
  const { db, row, endpoint } = await loadAdapter(input);
  const [capability] = await db
    .select()
    .from(packageCapabilities)
    .where(
      and(
        eq(packageCapabilities.packageId, row.id),
        eq(packageCapabilities.contributionType, "prompt"),
        eq(
          packageCapabilities.capabilityKey,
          promptCapabilityKey(row.id, input.name),
        ),
      ),
    )
    .limit(1);
  if (!capability || !capability.enabled) {
    throw new Error(`MCP prompt 不存在或已停用：${input.name}`);
  }
  const { requestId, result } = await mcpCall(endpoint, "prompts/get", {
    name: input.name,
    arguments: input.arguments ?? {},
  });
  await db.insert(registryEvents).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "mcp.prompt.get",
    entityId: row.id,
    detailJson: JSON.stringify({
      prompt: input.name,
      requestId,
      capabilityKey: capability.capabilityKey,
    }),
  });
  return { packageId: row.id, prompt: input.name, requestId, result };
}
