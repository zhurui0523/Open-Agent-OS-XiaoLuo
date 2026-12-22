/**
 * Open AI Agent OS P7 TypeScript SDK
 *
 * 目标：第三方不修改 Kernel，只按协议声明组件并通过 SDK 调 API。
 */
export declare const PROTOCOL_VERSION = "1.0.0";
export declare const PACKAGE_SCHEMA_VERSION = "2.0";
export type ProtocolSlug = "agent" | "app" | "skill" | "plugin" | "tool" | "workflow" | "event" | "permission" | "data" | "capability";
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
    dependencies?: Array<{
        id: string;
        version: string;
        optional?: boolean;
    }>;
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
    runtime?: {
        type: "declarative";
    } | {
        type: "remote-api";
        entry: string;
    } | {
        type: "isolated-worker";
        entry: string;
        language: "node" | "python" | "cli";
    } | {
        type: "sandbox-ui";
        entry: string;
    };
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
    checkpoint?: {
        enabled: boolean;
        everyStep?: boolean;
        store?: "run" | "workspace";
    };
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
    access: {
        scope: "personal" | "workspace" | "marketplace";
    };
    runtime: {
        type: "declarative" | "sandbox-ui" | "remote-api" | "isolated-worker";
        entry?: string;
        language?: "node" | "python" | "cli";
    };
    agent?: Record<string, unknown>;
    app?: Record<string, unknown>;
    permissions: string[];
    dependencies?: {
        packages?: Array<{
            id: string;
            version: string;
            optional?: boolean;
        }>;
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
        protocol: {
            slug: string;
            name: string;
            version: string;
        } | null;
        issues: Array<{
            path: string;
            message: string;
        }>;
    } | null;
    security: {
        risk: "low" | "medium" | "high";
        score: number;
        issues: Array<{
            code: string;
            severity: string;
            message: string;
        }>;
    } | null;
}
export interface MarketplaceListing {
    packageKey: string;
    name: string;
    description: string;
    category: string;
    version: string;
    versions: Array<{
        version: string;
        dependencies: Array<{
            id: string;
            version: string;
        }>;
    }>;
    dependencies: Array<{
        id: string;
        version: string;
        optional?: boolean;
    }>;
    permissions: string[];
    rating: number;
    reviewCount: number;
    installCount: number;
}
export declare function defineSkill(input: SkillDefinition): PackageManifest;
export declare function defineAgent(input: AgentDefinition): PackageManifest;
export declare function definePlugin(input: PluginDefinition): PackageManifest;
export declare function defineApp(input: AppDefinition): PackageManifest;
export declare function defineWorkflow(input: WorkflowDefinition): PackageManifest;
export declare function defineTool(input: ToolDefinition): ToolDefinition;
export interface AgentOSClientOptions {
    baseUrl?: string;
    apiKey?: string;
    workspaceId?: string;
    fetchImpl?: typeof fetch;
}
export declare class AgentOSError extends Error {
    readonly status: number;
    readonly payload: unknown;
    constructor(message: string, status: number, payload: unknown);
}
export declare class AgentOSClient {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly workspaceId: string;
    private readonly fetchImpl;
    constructor(options?: AgentOSClientOptions);
    private request;
    getProtocols(): Promise<{
        version: string;
        protocols: ProtocolDefinition[];
    }>;
    validate(manifest: PackageManifest): Promise<ValidationResponse>;
    publish(manifest: PackageManifest, options?: {
        signature?: string;
        publisherKeyId?: string;
        changelog?: string;
        tags?: string[];
    }): Promise<{
        ok: boolean;
        action: string;
        package: {
            id: string;
            version: string;
            packageKey: string;
        };
        listing: MarketplaceListing;
    }>;
    canonicalizeManifest(manifest: PackageManifest): Promise<{
        ok: boolean;
        canonicalManifest: string | null;
        manifestSha256: string | null;
    }>;
    listPublishers(): Promise<{
        publishers: Array<{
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
    }>;
    registerPublisher(input: {
        slug: string;
        displayName: string;
        publicKeyPem: string;
        website?: string;
        contactEmail?: string;
    }): Promise<{
        publisher: {
            id: string;
            slug: string;
            displayName: string;
            status: string;
        };
        key: {
            id: string;
            fingerprintSha256: string;
        };
        created: boolean;
    }>;
    listMarketplace(query?: string): Promise<{
        items: MarketplaceListing[];
        total: number;
        categories: string[];
    }>;
    install(packageKey: string, version?: string): Promise<{
        action: string;
        package: {
            id: string;
            version: string;
        };
    }>;
    review(packageKey: string, rating: number, comment: string): Promise<{
        listing: MarketplaceListing;
    }>;
    rollback(packageKey: string, targetVersion?: string): Promise<{
        rollback: {
            fromVersion: string;
            toVersion: string;
        };
    }>;
    createHybridEndpoint(input: {
        name: string;
        url: string;
        kind?: "agent" | "app" | "tool";
        localFallback?: "echo" | "manifest-validate" | "skill-summary";
        localFirst?: boolean;
        critical?: boolean;
    }): Promise<{
        endpoint: {
            id: string;
        };
    }>;
    invokeHybrid(endpointId: string, input: Record<string, unknown>, mode?: "local-first" | "remote-first" | "local-only"): Promise<{
        executedBy: string;
        result: Record<string, unknown> | null;
        queued: {
            id: string;
        } | null;
    }>;
    migrate(manifest: unknown): Promise<{
        migration: ValidationResponse["migration"];
        ok: boolean;
    }>;
}
export * from "./agent.js";
