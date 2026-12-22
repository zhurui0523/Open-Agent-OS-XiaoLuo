/**
 * Open AI Agent OS P7 TypeScript SDK
 *
 * 目标：第三方不修改 Kernel，只按协议声明组件并通过 SDK 调 API。
 */
export const PROTOCOL_VERSION = "1.0.0";
export const PACKAGE_SCHEMA_VERSION = "2.0";
function semver(value) {
    return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}
function assertBase(input, type) {
    if (!/^[a-z0-9]+(?:[._-][a-z0-9]+){1,}$/.test(input.id)) {
        throw new Error(`id 必须是稳定命名空间，例如 dev.${type}.example`);
    }
    if (!semver(input.version ?? "1.0.0")) {
        throw new Error("version 必须是 SemVer");
    }
    if (!input.name.trim())
        throw new Error("name 不能为空");
}
function baseManifest(input, type, runtime) {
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
function contribution(packageId, input) {
    return {
        id: input.id || `${packageId}.main`,
        title: input.title,
        description: input.description ?? "",
        modality: input.modality ?? "text",
        inputSchema: input.inputSchema ?? { type: "object" },
        outputSchema: input.outputSchema ?? { type: "object" },
    };
}
export function defineSkill(input) {
    const manifest = baseManifest({
        ...input,
        permissions: input.permissions ?? ["models:list", "models:invoke"],
    }, "skill", { type: "declarative" });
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
                },
            ],
        },
    };
}
export function defineAgent(input) {
    const manifest = baseManifest({
        ...input,
        permissions: input.permissions ?? ["models:list", "models:invoke"],
    }, "agent", { type: "declarative" });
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
                },
            ],
        },
    };
}
export function definePlugin(input) {
    const runtime = input.runtime ??
        (input.nodes.length
            ? { type: "declarative" }
            : { type: "declarative" });
    const manifest = baseManifest(input, "plugin", runtime);
    return {
        ...manifest,
        contributes: {
            nodes: input.nodes.map((node) => contribution(input.id, node)),
        },
    };
}
export function defineApp(input) {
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
export function defineWorkflow(input) {
    if (input.steps.length < 2)
        throw new Error("Workflow 至少需要两个步骤");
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
                },
            ],
        },
    };
}
export function defineTool(input) {
    if (!input.id || !input.name)
        throw new Error("Tool 需要 id 与 name");
    return {
        ...input,
        permissions: input.permissions ?? [],
    };
}
export class AgentOSError extends Error {
    status;
    payload;
    constructor(message, status, payload) {
        super(message);
        this.name = "AgentOSError";
        this.status = status;
        this.payload = payload;
    }
}
export class AgentOSClient {
    baseUrl;
    apiKey;
    workspaceId;
    fetchImpl;
    constructor(options = {}) {
        this.baseUrl = (options.baseUrl ?? "http://127.0.0.1:3000").replace(/\/$/, "");
        this.apiKey = options.apiKey ?? "";
        this.workspaceId = options.workspaceId ?? "";
        this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    }
    async request(path, init = {}) {
        const headers = new Headers(init.headers);
        headers.set("content-type", "application/json");
        if (this.apiKey)
            headers.set("authorization", `Bearer ${this.apiKey}`);
        const url = new URL(path, `${this.baseUrl}/`);
        if (this.workspaceId && !url.searchParams.has("workspaceId")) {
            url.searchParams.set("workspaceId", this.workspaceId);
        }
        const response = await this.fetchImpl(url, { ...init, headers });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new AgentOSError(payload.error ?? `HTTP ${response.status}`, response.status, payload);
        }
        return payload;
    }
    getProtocols() {
        return this.request("/api/v2/protocols");
    }
    validate(manifest) {
        return this.request("/api/v2/developer/validate", {
            method: "POST",
            body: JSON.stringify({ workspaceId: this.workspaceId, manifest }),
        });
    }
    publish(manifest, options = {}) {
        return this.request("/api/v2/developer/publish", {
            method: "POST",
            body: JSON.stringify({
                workspaceId: this.workspaceId,
                manifest,
                ...options,
            }),
        });
    }
    canonicalizeManifest(manifest) {
        return this.request("/api/v2/developer/validate", {
            method: "POST",
            body: JSON.stringify({ workspaceId: this.workspaceId, manifest }),
        });
    }
    listPublishers() {
        return this.request("/api/v2/developer/publishers");
    }
    registerPublisher(input) {
        return this.request("/api/v2/developer/publishers", {
            method: "POST",
            body: JSON.stringify({
                action: "register",
                workspaceId: this.workspaceId,
                ...input,
            }),
        });
    }
    listMarketplace(query = "") {
        return this.request(`/api/v2/marketplace${query ? `?query=${encodeURIComponent(query)}` : ""}`);
    }
    install(packageKey, version) {
        return this.request(`/api/v2/marketplace/${encodeURIComponent(packageKey)}/install`, {
            method: "POST",
            body: JSON.stringify({ workspaceId: this.workspaceId, version }),
        });
    }
    review(packageKey, rating, comment) {
        return this.request(`/api/v2/marketplace/${encodeURIComponent(packageKey)}/review`, {
            method: "POST",
            body: JSON.stringify({ rating, comment }),
        });
    }
    rollback(packageKey, targetVersion) {
        return this.request(`/api/v2/marketplace/${encodeURIComponent(packageKey)}/rollback`, {
            method: "POST",
            body: JSON.stringify({ workspaceId: this.workspaceId, targetVersion }),
        });
    }
    createHybridEndpoint(input) {
        return this.request("/api/v2/hybrid/endpoints", {
            method: "POST",
            body: JSON.stringify({ workspaceId: this.workspaceId, ...input }),
        });
    }
    invokeHybrid(endpointId, input, mode) {
        return this.request("/api/v2/hybrid/invoke", {
            method: "POST",
            body: JSON.stringify({ workspaceId: this.workspaceId, endpointId, input, mode }),
        });
    }
    migrate(manifest) {
        return this.request("/api/v2/compat/migrate", {
            method: "POST",
            body: JSON.stringify({ manifest }),
        });
    }
}
// P2-12：App Server 会话客户端（JSON-RPC + SSE）与包市场客户端同包导出
export * from "./agent.js";
