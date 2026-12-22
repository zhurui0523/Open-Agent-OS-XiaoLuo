/**
 * Open AI Agent OS P7 TypeScript SDK
 *
 * 目标：第三方不修改 Kernel，只按协议声明组件并通过 SDK 调 API。
 */
export const PROTOCOL_VERSION = "1.0.0";
export const PACKAGE_SCHEMA_VERSION = "2.0";

export type ProtocolSlug =
  | "agent"
  | "app"
  | "skill"
  | "plugin"
  | "tool"
  | "workflow"
  | "event"
  | "permission"
  | "data"
  | "capability";

export type PackageType = "skill" | "agent" | "plugin" | "workflow";

export interface JsonSchema {
  type?: string;
  [key: string]: unknown;
}

export interface CapabilityDefinition {
  id: string;
  title: string;
  description?: string;
  modality?: "text" | "image" | "video" | "audio" | "document";
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
}

export interface BaseDefinition {
  id: string;
  name: string;
  version?: string;
  description?: string;
  access?: "personal" | "workspace" | "marketplace";
  permissions?: string[];
  dependencies?: Array<{ id: string; version: string; optional?: boolean }>;
}

export interface SkillDefinition extends BaseDefinition {
  instructions: string;
  title?: string;
  modality?: CapabilityDefinition["modality"];
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
}

export interface AgentDefinition extends BaseDefinition {
  instructions: string;
  capabilities?: string[];
  modelId?: string;
  memoryScope?: "none" | "project" | "agent";
  maxSteps?: number;
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
}

export interface PluginDefinition extends BaseDefinition {
  nodes: CapabilityDefinition[];
  runtime?:
    | { type: "declarative" }
    | { type: "remote-api"; entry: string }
    | { type: "isolated-worker"; entry: string; language: "node" | "python" | "cli" }
    | { type: "sandbox-ui"; entry: string };
}

export interface AppDefinition extends BaseDefinition {
  app: Record<string, unknown>;
}

export interface WorkflowStep {
  id: string;
  capability: string;
  next?: string | null;
  onError?: "stop" | "retry" | "fallback";
  retry?: number;
  input?: Record<string, unknown>;
}

export interface WorkflowDefinition extends BaseDefinition {
  steps: WorkflowStep[];
  checkpoint?: { enabled: boolean; everyStep?: boolean; store?: "run" | "workspace" };
  gates?: string[];
}

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  execution: {
    mode: "declarative" | "remote";
    handler?: string;
    timeoutMs?: number;
  };
  permissions?: string[];
}

export interface PackageManifest {
  schemaVersion: "2.0";
  protocolVersion: string;
  id: string;
  name: string;
  version: string;
  description?: string;
  type: PackageType;
  access: { scope: "personal" | "workspace" | "marketplace" };
  runtime: {
    type: "declarative" | "sandbox-ui" | "remote-api" | "isolated-worker";
    entry?: string;
    language?: "node" | "python" | "cli";
  };
  agent?: Record<string, unknown>;
  app?: Record<string, unknown>;
  permissions: string[];
  dependencies?: {
    packages?: Array<{ id: string; version: string; optional?: boolean }>;
  };
  contributes: {
    skills?: CapabilityDefinition[];
    agents?: CapabilityDefinition[];
    workflows?: CapabilityDefinition[];
    nodes?: CapabilityDefinition[];
  };
}

export interface ProtocolDefinition {
  slug: ProtocolSlug;
  name: string;
  version: string;
  status: "stable" | "deprecated";
  description: string;
  purpose: string;
  schema: Record<string, unknown>;
  example: Record<string, unknown>;
  compatibility: Record<string, unknown>;
}

export interface ValidationResponse {
  ok: boolean;
  workspaceId?: string;
  migration: {
    sourceVersion: string;
    protocolVersion: string;
    changed: boolean;
    warnings: string[];
    manifest: PackageManifest | null;
    issues: string[];
  };
  protocol: {
    protocol: { slug: string; name: string; version: string } | null;
    issues: Array<{ path: string; message: string }>;
  } | null;
  security: {
    risk: "low" | "medium" | "high";
    score: number;
    issues: Array<{ code: string; severity: string; message: string }>;
  } | null;
}

export interface MarketplaceListing {
  packageKey: string;
  name: string;
  description: string;
  category: string;
  version: string;
  versions: Array<{ version: string; dependencies: Array<{ id: string; version: string }> }>;
  dependencies: Array<{ id: string; version: string; optional?: boolean }>;
  permissions: string[];
  rating: number;
  reviewCount: number;
  installCount: number;
}

function semver(value: string) {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}

function assertBase(input: BaseDefinition, type: PackageType) {
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+){1,}$/.test(input.id)) {
    throw new Error(`id 必须是稳定命名空间，例如 dev.${type}.example`);
  }
  if (!semver(input.version ?? "1.0.0")) {
    throw new Error("version 必须是 SemVer");
  }
  if (!input.name.trim()) throw new Error("name 不能为空");
}

function baseManifest(
  input: BaseDefinition,
  type: PackageType,
  runtime: PackageManifest["runtime"],
): Omit<PackageManifest, "contributes"> {
  assertBase(input, type);
  return {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    id: input.id,
    name: input.name,
    version: input.version ?? "1.0.0",
    description: input.description ?? "",
    type,
    access: { scope: input.access ?? "marketplace" },
    runtime,
    permissions: input.permissions ?? [],
    ...(input.dependencies?.length
      ? { dependencies: { packages: input.dependencies } }
      : {}),
  };
}

function contribution(
  packageId: string,
  input: CapabilityDefinition,
): CapabilityDefinition {
  return {
    id: input.id || `${packageId}.main`,
    title: input.title,
    description: input.description ?? "",
    modality: input.modality ?? "text",
    inputSchema: input.inputSchema ?? { type: "object" },
    outputSchema: input.outputSchema ?? { type: "object" },
  };
}

export function defineSkill(input: SkillDefinition): PackageManifest {
  const manifest = baseManifest(
    {
      ...input,
      permissions: input.permissions ?? ["models:list", "models:invoke"],
    },
    "skill",
    { type: "declarative" },
  );
  return {
    ...manifest,
    contributes: {
      skills: [
        {
          ...contribution(input.id, {
            id: `${input.id}.main`,
            title: input.title ?? input.name,
            description: input.description,
            modality: input.modality,
            inputSchema: input.inputSchema,
            outputSchema: input.outputSchema,
          }),
          // instructions 放在扩展字段，Package 层透传，Agent Runtime 读取。
          "x-xiaoluo-instructions": input.instructions,
        } as CapabilityDefinition,
      ],
    },
  };
}

export function defineAgent(input: AgentDefinition): PackageManifest {
  const manifest = baseManifest(
    {
      ...input,
      permissions: input.permissions ?? ["models:list", "models:invoke"],
    },
    "agent",
    { type: "declarative" },
  );
  return {
    ...manifest,
    agent: {
      instructions: input.instructions,
      ...(input.modelId ? { modelId: input.modelId } : {}),
      memoryScope: input.memoryScope ?? "project",
      maxSteps: input.maxSteps ?? 8,
      evaluator: { mode: "text", criteria: "按验收条件产出可复核结果" },
    },
    contributes: {
      agents: [
        {
          ...contribution(input.id, {
            id: `${input.id}.main`,
            title: input.name,
            description: input.description,
            modality: "text",
            inputSchema: input.inputSchema,
            outputSchema: input.outputSchema,
          }),
          ...(input.capabilities?.length
            ? { "x-xiaoluo-capabilities": input.capabilities }
            : {}),
        } as CapabilityDefinition,
      ],
    },
  };
}

export function definePlugin(input: PluginDefinition): PackageManifest {
  const runtime =
    input.runtime ??
    (input.nodes.length
      ? { type: "declarative" as const }
      : { type: "declarative" as const });
  const manifest = baseManifest(input, "plugin", runtime);
  return {
    ...manifest,
    contributes: {
      nodes: input.nodes.map((node) =>
        contribution(input.id, node),
      ),
    },
  };
}

export function defineApp(input: AppDefinition): PackageManifest {
  const manifest = baseManifest(input, "plugin", { type: "declarative" });
  return {
    ...manifest,
    app: input.app,
    contributes: {
      nodes: [
        contribution(input.id, {
          id: `${input.id}.app`,
          title: input.name,
          description: input.description,
          modality: "text",
        }),
      ],
    },
  };
}

export function defineWorkflow(input: WorkflowDefinition): PackageManifest {
  if (input.steps.length < 2) throw new Error("Workflow 至少需要两个步骤");
  const manifest = baseManifest(input, "workflow", { type: "declarative" });
  return {
    ...manifest,
    contributes: {
      workflows: [
        {
          ...contribution(input.id, {
            id: `${input.id}.main`,
            title: input.name,
            description: input.description,
            modality: "text",
          }),
          "x-xiaoluo-workflow": {
            steps: input.steps,
            checkpoint: input.checkpoint ?? {
              enabled: true,
              everyStep: true,
              store: "run",
            },
            gates: input.gates ?? ["all-steps-succeeded"],
          },
        } as CapabilityDefinition,
      ],
    },
  };
}

export function defineTool(input: ToolDefinition): ToolDefinition {
  if (!input.id || !input.name) throw new Error("Tool 需要 id 与 name");
  return {
    ...input,
    permissions: input.permissions ?? [],
  };
}

export interface AgentOSClientOptions {
  baseUrl?: string;
  apiKey?: string;
  workspaceId?: string;
  fetchImpl?: typeof fetch;
}

export class AgentOSError extends Error {
  readonly status: number;
  readonly payload: unknown;
  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.name = "AgentOSError";
    this.status = status;
    this.payload = payload;
  }
}

export class AgentOSClient {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly workspaceId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AgentOSClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "http://127.0.0.1:3000").replace(/\/$/, "");
    this.apiKey = options.apiKey ?? "";
    this.workspaceId = options.workspaceId ?? "";
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("content-type", "application/json");
    if (this.apiKey) headers.set("authorization", `Bearer ${this.apiKey}`);
    const url = new URL(path, `${this.baseUrl}/`);
    if (this.workspaceId && !url.searchParams.has("workspaceId")) {
      url.searchParams.set("workspaceId", this.workspaceId);
    }
    const response = await this.fetchImpl(url, { ...init, headers });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new AgentOSError(
        (payload as { error?: string }).error ?? `HTTP ${response.status}`,
        response.status,
        payload,
      );
    }
    return payload as T;
  }

  getProtocols(): Promise<{ version: string; protocols: ProtocolDefinition[] }> {
    return this.request("/api/v2/protocols");
  }

  validate(manifest: PackageManifest): Promise<ValidationResponse> {
    return this.request("/api/v2/developer/validate", {
      method: "POST",
      body: JSON.stringify({ workspaceId: this.workspaceId, manifest }),
    });
  }

  publish(
    manifest: PackageManifest,
    options: {
      signature?: string;
      publisherKeyId?: string;
      changelog?: string;
      tags?: string[];
    } = {},
  ): Promise<{
    ok: boolean;
    action: string;
    package: { id: string; version: string; packageKey: string };
    listing: MarketplaceListing;
  }> {
    return this.request("/api/v2/developer/publish", {
      method: "POST",
      body: JSON.stringify({
        workspaceId: this.workspaceId,
        manifest,
        ...options,
      }),
    });
  }

  canonicalizeManifest(manifest: PackageManifest): Promise<{
    ok: boolean;
    canonicalManifest: string | null;
    manifestSha256: string | null;
  }> {
    return this.request("/api/v2/developer/validate", {
      method: "POST",
      body: JSON.stringify({ workspaceId: this.workspaceId, manifest }),
    });
  }

  listPublishers(): Promise<{    publishers: Array<{
      id: string;
      slug: string;
      displayName: string;
      status: string;
      website?: string | null;
      createdAt?: string;
    }>;
    keys: Array<{
      id: string;
      publisherId: string;
      algorithm: string;
      fingerprintSha256: string;
      status: string;
    }>;
  }> {
    return this.request("/api/v2/developer/publishers");
  }

  registerPublisher(input: {
    slug: string;
    displayName: string;
    publicKeyPem: string;
    website?: string;
    contactEmail?: string;
  }): Promise<{
    publisher: { id: string; slug: string; displayName: string; status: string };
    key: { id: string; fingerprintSha256: string };
    created: boolean;
  }> {
    return this.request("/api/v2/developer/publishers", {
      method: "POST",
      body: JSON.stringify({
        action: "register",
        workspaceId: this.workspaceId,
        ...input,
      }),
    });
  }

  listMarketplace(query = ""): Promise<{
    items: MarketplaceListing[];
    total: number;
    categories: string[];
  }> {
    return this.request(
      `/api/v2/marketplace${query ? `?query=${encodeURIComponent(query)}` : ""}`,
    );
  }

  install(
    packageKey: string,
    version?: string,
  ): Promise<{ action: string; package: { id: string; version: string } }> {
    return this.request(
      `/api/v2/marketplace/${encodeURIComponent(packageKey)}/install`,
      {
        method: "POST",
        body: JSON.stringify({ workspaceId: this.workspaceId, version }),
      },
    );
  }

  review(
    packageKey: string,
    rating: number,
    comment: string,
  ): Promise<{ listing: MarketplaceListing }> {
    return this.request(
      `/api/v2/marketplace/${encodeURIComponent(packageKey)}/review`,
      {
        method: "POST",
        body: JSON.stringify({ rating, comment }),
      },
    );
  }

  rollback(
    packageKey: string,
    targetVersion?: string,
  ): Promise<{ rollback: { fromVersion: string; toVersion: string } }> {
    return this.request(
      `/api/v2/marketplace/${encodeURIComponent(packageKey)}/rollback`,
      {
        method: "POST",
        body: JSON.stringify({ workspaceId: this.workspaceId, targetVersion }),
      },
    );
  }

  createHybridEndpoint(input: {
    name: string;
    url: string;
    kind?: "agent" | "app" | "tool";
    localFallback?: "echo" | "manifest-validate" | "skill-summary";
    localFirst?: boolean;
    critical?: boolean;
  }): Promise<{ endpoint: { id: string } }> {
    return this.request("/api/v2/hybrid/endpoints", {
      method: "POST",
      body: JSON.stringify({ workspaceId: this.workspaceId, ...input }),
    });
  }

  invokeHybrid(
    endpointId: string,
    input: Record<string, unknown>,
    mode?: "local-first" | "remote-first" | "local-only",
  ): Promise<{
    executedBy: string;
    result: Record<string, unknown> | null;
    queued: { id: string } | null;
  }> {
    return this.request("/api/v2/hybrid/invoke", {
      method: "POST",
      body: JSON.stringify({ workspaceId: this.workspaceId, endpointId, input, mode }),
    });
  }

  migrate(manifest: unknown): Promise<{ migration: ValidationResponse["migration"]; ok: boolean }> {
    return this.request("/api/v2/compat/migrate", {
      method: "POST",
      body: JSON.stringify({ manifest }),
    });
  }
}

// P2-12：App Server 会话客户端（JSON-RPC + SSE）与包市场客户端同包导出
export * from "./agent.js";
