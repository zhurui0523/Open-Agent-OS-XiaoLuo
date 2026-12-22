/**
 * P7 对外开放协议目录。
 *
 * 十类协议共用 `1.0.0` 版本线，内部 Package Manifest 仍使用 schemaVersion 2.0。
 * 对外协议只描述“第三方需要遵守什么”，不替代内部 Package 合同。
 */
import { validateJsonSchema, type SchemaValidationIssue } from "./json-schema";

export const PUBLIC_PROTOCOL_VERSION = "1.0.0";
export const PUBLIC_PROTOCOL_MAJOR = "1";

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

export interface ProtocolDefinition {
  slug: ProtocolSlug;
  name: string;
  version: string;
  status: "stable" | "deprecated";
  description: string;
  purpose: string;
  schema: Record<string, unknown>;
  example: Record<string, unknown>;
  compatibility: {
    accepts: string[];
    internalCarrier: string;
    migration: string;
  };
}

const string = { type: "string", minLength: 1 } as const;
const semver = {
  type: "string",
  pattern: "^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$",
} as const;
const id = {
  type: "string",
  minLength: 3,
  maxLength: 160,
  pattern: "^[a-z0-9]+(?:[._-][a-z0-9]+){1,}$",
} as const;
const schemaObject = { type: "object" } as const;

function object(properties: Record<string, unknown>, required: string[]) {
  return { type: "object", properties, required, additionalProperties: true };
}

export const PROTOCOLS: ProtocolDefinition[] = [
  {
    slug: "agent",
    name: "Agent Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义专业智能体的职责、执行指令、能力绑定与验收方式。",
    purpose: "第三方 Agent 不改 Kernel，只要按本协议声明即可进入 Agent Runtime。",
    schema: object(
      {
        id,
        name: string,
        version: semver,
        instructions: { type: "string", minLength: 8 },
        model: { type: "string" },
        memoryScope: { enum: ["none", "project", "agent"] },
        maxSteps: { type: "integer", minimum: 1, maximum: 64 },
        capabilities: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: { key: string, required: { type: "boolean" } },
            required: ["key"],
          },
        },
        evaluator: {
          type: "object",
          properties: {
            mode: { enum: ["text", "schema"] },
            criteria: { type: "string" },
          },
          required: ["mode"],
        },
        inputSchema: schemaObject,
        outputSchema: schemaObject,
      },
      ["id", "name", "version", "instructions", "capabilities", "inputSchema", "outputSchema"],
    ),
    example: {
      id: "dev.agent.code-reviewer",
      name: "代码评审 Agent",
      version: "1.0.0",
      instructions: "逐条检查变更，输出阻塞项、建议项和验收结论。",
      memoryScope: "project",
      maxSteps: 8,
      capabilities: [{ key: "dev.skill.diff-review", required: true }],
      inputSchema: { type: "object", properties: { diff: { type: "string" } }, required: ["diff"] },
      outputSchema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "package type=agent + manifest.agent",
      migration: "v0 的 role/instructions 字段映射到 agent.instructions 与 contributes.agents。",
    },
  },
  {
    slug: "app",
    name: "App Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义可安装应用的 UI、数据命名空间、AppAPI 与生命周期。",
    purpose: "让 App 独立运行，也能被 Agent 通过统一 AppAPI 调用。",
    schema: object(
      {
        id,
        name: string,
        version: semver,
        entry: string,
        permissions: {
          type: "array",
          items: {
            enum: ["app:ui", "app:data:read", "app:data:write", "app:event:publish"],
          },
        },
        api: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: {
              inputSchema: schemaObject,
              outputSchema: schemaObject,
              permission: string,
            },
            required: ["inputSchema", "outputSchema"],
          },
        },
        data: {
          type: "object",
          properties: {
            namespace: id,
            isolation: { enum: ["app", "workspace", "user"] },
          },
          required: ["namespace", "isolation"],
        },
        events: { type: "array", items: { type: "string" } },
      },
      ["id", "name", "version", "entry", "api", "data"],
    ),
    example: {
      id: "dev.app.review-board",
      name: "审阅看板",
      version: "1.0.0",
      entry: "app://review-board",
      permissions: ["app:ui", "app:data:read", "app:data:write", "app:event:publish"],
      api: {
        summary: { inputSchema: { type: "object" }, outputSchema: { type: "object" }, permission: "app:data:read" },
      },
      data: { namespace: "dev.app.review-board", isolation: "app" },
      events: ["app.item.created"],
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "package type=plugin + manifest.app（agentos.app/v0.1）",
      migration: "v0 app 段自动补 data.namespace、isolation 与 api 权限声明。",
    },
  },
  {
    slug: "skill",
    name: "Skill Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义一个可复用专业方法：输入、输出、执行规则与验收。",
    purpose: "Skill 是模型可调用的最小专业能力单元，默认无代码执行权。",
    schema: object(
      {
        id,
        name: string,
        title: string,
        version: semver,
        description: string,
        instructions: { type: "string", minLength: 8 },
        modality: { enum: ["text", "image", "video", "audio", "document"] },
        inputSchema: schemaObject,
        outputSchema: schemaObject,
        acceptance: { type: "array", minItems: 1, items: { type: "string" } },
        modelRequirements: {
          type: "object",
          properties: {
            required: { type: "boolean" },
            protocols: { type: "array", items: { type: "string" } },
            capabilityTags: { type: "array", items: { type: "string" } },
          },
        },
      },
      ["id", "name", "version", "instructions", "modality", "inputSchema", "outputSchema"],
    ),
    example: {
      id: "dev.skill.diff-review",
      name: "Diff 评审",
      version: "1.0.0",
      description: "按阻塞项、建议项和结论输出评审结果。",
      instructions: "先找会导致错误或数据损坏的阻塞项，再给可执行建议，最后输出结论。",
      modality: "text",
      inputSchema: { type: "object", properties: { diff: { type: "string" } }, required: ["diff"] },
      outputSchema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
      acceptance: ["必须标出阻塞项", "必须给出结论"],
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "package type=skill + contributes.skills",
      migration: "v0 Skill 的 prompt/body 映射到 instructions，缺省 modality=text。",
    },
  },
  {
    slug: "plugin",
    name: "Plugin Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义外部系统接入：Tool 节点、运行时和最小权限。",
    purpose: "插件通过声明式 Tool 或隔离运行时接入，不直接获得 Kernel 权限。",
    schema: object(
      {
        id,
        name: string,
        version: semver,
        runtime: {
          type: "object",
          properties: {
            type: { enum: ["declarative", "sandbox-ui", "remote-api", "isolated-worker"] },
            entry: { type: "string" },
            language: { enum: ["node", "python", "cli"] },
          },
          required: ["type"],
        },
        nodes: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: { id: id, title: string, inputSchema: schemaObject, outputSchema: schemaObject },
            required: ["id", "title", "inputSchema", "outputSchema"],
          },
        },
        permissions: { type: "array", items: { type: "string" } },
      },
      ["id", "name", "version", "runtime", "nodes", "permissions"],
    ),
    example: {
      id: "dev.plugin.http-fetch",
      name: "HTTP 拉取",
      version: "1.0.0",
      runtime: { type: "remote-api", entry: "https://api.example.com/agentos" },
      nodes: [
        {
          id: "dev.plugin.http-fetch.get",
          title: "GET",
          inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
          outputSchema: { type: "object", properties: { body: { type: "string" } } },
        },
      ],
      permissions: ["network:https://api.example.com"],
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "package type=plugin + contributes.nodes",
      migration: "v0 endpoint 映射到 runtime.entry；网络权限自动补 network:<origin>。",
    },
  },
  {
    slug: "tool",
    name: "Tool Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义 Agent 可调用的单一工具：输入输出、执行方式与权限。",
    purpose: "Tool 是 Plugin 暴露给模型的最小调用面，必须可校验、可审计。",
    schema: object(
      {
        id,
        name: string,
        description: string,
        inputSchema: schemaObject,
        outputSchema: schemaObject,
        execution: {
          type: "object",
          properties: {
            mode: { enum: ["declarative", "remote"] },
            handler: { type: "string" },
            timeoutMs: { type: "integer", minimum: 100, maximum: 120000 },
          },
          required: ["mode"],
        },
        permissions: { type: "array", items: { type: "string" } },
      },
      ["id", "name", "description", "inputSchema", "outputSchema", "execution", "permissions"],
    ),
    example: {
      id: "dev.plugin.http-fetch.get",
      name: "GET",
      description: "发起只读 HTTP GET。",
      inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
      outputSchema: { type: "object", properties: { body: { type: "string" } } },
      execution: { mode: "remote", handler: "https://api.example.com/agentos/get", timeoutMs: 10000 },
      permissions: ["network:https://api.example.com"],
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "contributes.nodes[*] + 节点参数",
      migration: "v0 tool 的 schema 字段映射到 inputSchema/outputSchema。",
    },
  },
  {
    slug: "workflow",
    name: "Workflow Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义步骤、条件、重试、检查点和门禁。",
    purpose: "让 Workflow 可恢复、可审计、可回滚，而不是一段不可见脚本。",
    schema: object(
      {
        id,
        name: string,
        version: semver,
        steps: {
          type: "array",
          minItems: 2,
          items: {
            type: "object",
            properties: {
              id: id,
              capability: string,
              input: { type: "object" },
              next: { type: "string" },
              onError: { enum: ["stop", "retry", "fallback"] },
              retry: { type: "integer", minimum: 0, maximum: 5 },
            },
            required: ["id", "capability"],
          },
        },
        checkpoint: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            everyStep: { type: "boolean" },
            store: { enum: ["run", "workspace"] },
          },
          required: ["enabled"],
        },
        gates: { type: "array", items: { type: "string" } },
      },
      ["id", "name", "version", "steps", "checkpoint"],
    ),
    example: {
      id: "dev.workflow.review",
      name: "评审工作流",
      version: "1.0.0",
      steps: [
        { id: "dev.workflow.review.parse", capability: "dev.skill.diff-review", onError: "stop" },
        { id: "dev.workflow.review.report", capability: "dev.skill.diff-review", next: null },
      ],
      checkpoint: { enabled: true, everyStep: true, store: "run" },
      gates: ["all-steps-succeeded"],
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "package type=workflow + contributes.workflows",
      migration: "v0 graph 的 nodes/edges 映射到 steps/next；无 checkpoint 时默认 run 级检查点。",
    },
  },
  {
    slug: "event",
    name: "Event Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义跨 Agent、App、Workflow 的事件信封与因果链。",
    purpose: "事件必须可追溯、可重放，不能夹带密钥或私有资产地址。",
    schema: object(
      {
        id: id,
        type: { type: "string", pattern: "^[a-z][a-z0-9_.-]+$" },
        source: id,
        subject: id,
        time: { type: "string", format: "date-time" },
        data: { type: "object" },
        causationId: { type: "string" },
        correlationId: { type: "string" },
      },
      ["id", "type", "source", "subject", "time", "data"],
    ),
    example: {
      id: "evt_01",
      type: "workflow.step.completed",
      source: "dev.workflow.review",
      subject: "run_01",
      time: "2026-11-19T08:00:00.000Z",
      data: { step: "parse", status: "passed" },
      correlationId: "run_01",
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "domain events / outbox / registry events",
      migration: "v0 event.type 保持不变，补 id/time/correlationId。",
    },
  },
  {
    slug: "permission",
    name: "Permission Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义最小权限声明、授权范围与过期时间。",
    purpose: "第三方组件只能申请枚举内权限，运行时按工作区和用户再次校验。",
    schema: object(
      {
        name: string,
        scope: { enum: ["user", "workspace", "app", "run"] },
        reason: string,
        resource: { type: "string" },
        expiresAt: { type: "string", format: "date-time" },
      },
      ["name", "scope", "reason"],
    ),
    example: {
      name: "models:invoke",
      scope: "workspace",
      reason: "评审 Skill 需要调用已配置模型。",
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "manifest.permissions + authorization.ts",
      migration: "v0 权限字符串映射到 name，scope 默认 workspace。",
    },
  },
  {
    slug: "data",
    name: "Data Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义 App/Agent 数据命名空间、记录版本与隔离边界。",
    purpose: "第三方数据必须按命名空间隔离，禁止跨 App 直读。",
    schema: object(
      {
        namespace: id,
        collection: id,
        record: { type: "object" },
        version: { type: "integer", minimum: 1 },
        isolation: { enum: ["app", "workspace", "user"] },
        createdAt: { type: "string", format: "date-time" },
        updatedAt: { type: "string", format: "date-time" },
      },
      ["namespace", "collection", "record", "version", "isolation"],
    ),
    example: {
      namespace: "dev.app.review-board",
      collection: "items",
      record: { id: "item_01", title: "示例" },
      version: 1,
      isolation: "app",
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "App Runtime 数据命名空间 / workspace 存储",
      migration: "v0 无 namespace 时使用 Package ID 补全。",
    },
  },
  {
    slug: "capability",
    name: "Capability Protocol",
    version: PUBLIC_PROTOCOL_VERSION,
    status: "stable",
    description: "定义统一能力条目：能力键、模态、Schema、来源包和启用状态。",
    purpose: "Agent、Skill、Plugin、App、Workflow 最终都以 Capability 被调度。",
    schema: object(
      {
        key: id,
        title: string,
        modality: { enum: ["text", "image", "video", "audio", "document"] },
        packageKey: id,
        packageVersion: semver,
        inputSchema: schemaObject,
        outputSchema: schemaObject,
        enabled: { type: "boolean" },
      },
      ["key", "title", "modality", "packageKey", "packageVersion", "inputSchema", "outputSchema", "enabled"],
    ),
    example: {
      key: "dev.skill.diff-review",
      title: "Diff 评审",
      modality: "text",
      packageKey: "dev.skill",
      packageVersion: "1.0.0",
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
      enabled: true,
    },
    compatibility: {
      accepts: ["0.x"],
      internalCarrier: "Unified Manifest / Registry",
      migration: "v0 capability 的 id/type 映射到 key/modality。",
    },
  },
];

export function protocolCatalog() {
  return {
    version: PUBLIC_PROTOCOL_VERSION,
    major: PUBLIC_PROTOCOL_MAJOR,
    count: PROTOCOLS.length,
    protocols: PROTOCOLS,
    generatedAt: new Date().toISOString(),
  };
}

export function protocolBySlug(slug: string) {
  return PROTOCOLS.find((protocol) => protocol.slug === slug) ?? null;
}

export function validateProtocolDocument(
  slug: string,
  document: unknown,
): { protocol: ProtocolDefinition | null; issues: SchemaValidationIssue[] } {
  const protocol = protocolBySlug(slug);
  if (!protocol) {
    return {
      protocol: null,
      issues: [{ path: "$", message: `未知协议：${slug}` }],
    };
  }
  return {
    protocol,
    issues: validateJsonSchema(protocol.schema, document),
  };
}
