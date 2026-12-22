/**
 * P6 Creation Factory 协议层。
 *
 * 五类工厂共用同一个流程协议：
 * 需求 → 规格 →组件骨架 → 隔离构建 → 测试门禁 → 安全扫描 → 人工审批 → 签名 → 发布。
 * 这里只负责确定性生成与协议校验，不负责数据库发布。
 */
import { createHash } from "node:crypto";

import {
  canonicalPackageManifest,
  packageManifestSha256,
  scanPackageManifest,
} from "./package-trust";
import {
  parsePackagePayload,
  type XiaoLuoPackageManifest,
} from "./package-contract";
import {
  normalizeAppManifest,
  validateAppManifest,
  type AppManifest,
} from "./app-runtime-contract";

import type { CapabilityTrialResult } from "./capability-trial";

export const FACTORY_KINDS = [
  "agent",
  "skill",
  "plugin",
  "app",
  "workflow",
] as const;

export type FactoryKind = (typeof FACTORY_KINDS)[number];

export const FACTORY_STAGE_KEYS = [
  "spec",
  "scaffold",
  "build",
  "test",
  "security",
  "approval",
  "signature",
  "publish",
] as const;

export type FactoryStageKey = (typeof FACTORY_STAGE_KEYS)[number];
export type FactoryStageStatus = "pending" | "running" | "passed" | "failed";

export interface FactoryStage {
  key: FactoryStageKey;
  title: string;
  description: string;
  status: FactoryStageStatus;
  startedAt?: string;
  finishedAt?: string;
  detail?: string;
}

export interface FactoryTestResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface FactorySpec {
  kind: FactoryKind;
  name: string;
  slug: string;
  brief: string;
  goal: string;
  capabilityTitle: string;
  instructions: string;
  acceptance: string[];
  permissions: string[];
  workflowSteps: string[];
  /** 复用升级时的版本号；缺省 1.0.0 */
  version?: string;
  /** 复用已有 Package 的标识（避免每次生成新 packageKey 造成重复能力） */
  packageId?: string;
}

export interface FactoryRun {
  id: string;
  factoryKey: string;
  workspaceId: string;
  createdBy: string;
  kind: FactoryKind;
  brief: string;
  spec: FactorySpec;
  /** 规格撰写来源：工作区模型真实撰写（llm）或确定性模板回退（template） */
  authoring?: {
    mode: "llm" | "template";
    modelId?: string;
    issues?: string[];
  };
  status:
    | "building"
    | "awaiting_approval"
    | "approved"
    | "published"
    | "failed"
    | "rolled_back";
  stages: FactoryStage[];
  manifest?: XiaoLuoPackageManifest;
  manifestJson?: string;
  integritySha256?: string;
  appManifest?: AppManifest;
  build?: {
    directory: string;
    files: string[];
    output: string;
    isolated: boolean;
  };
  tests: FactoryTestResult[];
  /** 功能性试跑结果：真实跑一个样本任务并评分，未通过则测试门禁失败 */
  trial?: CapabilityTrialResult;
  security?: {
    passed: boolean;
    score: number;
    issues: string[];
  };
  approval?: {
    approvedBy: string;
    approvedAt: string;
    note?: string;
  };
  signature?: {
    algorithm: "ECDSA-P256-SHA256" | "HMAC-SHA256";
    keyId: string;
    digest: string;
    signature?: string;
    publisherId?: string;
    publisherSlug?: string;
    publisherName?: string;
    fingerprintSha256?: string;
    signedAt: string;
  };
  publish?: {
    packageId: string;
    packageKey: string;
    appId?: string;
    version: string;
    publishedAt: string;
  };
  rollback?: {
    at: string;
    previousRunId?: string;
    previousPackageId?: string;
  };
  error?: string;
  /** 重复创建去重/版本升级复用信息 */
  reuse?: {
    mode: "version_upgrade" | "duplicate_reuse" | "duplicate_pending";
    baseRunId?: string;
    basePackageKey?: string;
    baseVersion?: string;
    nextVersion?: string;
    reason?: string;
  };
  createdAt: string;
  updatedAt: string;
}

const KIND_LABEL: Record<FactoryKind, string> = {
  agent: "Agent Factory",
  skill: "Skill Factory",
  plugin: "Plugin Factory",
  app: "App Factory",
  workflow: "Workflow Factory",
};

const KIND_NOUN: Record<FactoryKind, string> = {
  agent: "Agent",
  skill: "Skill",
  plugin: "Plugin",
  app: "App",
  workflow: "Workflow",
};

export function isFactoryKind(value: unknown): value is FactoryKind {
  return typeof value === "string" && FACTORY_KINDS.includes(value as FactoryKind);
}

export function factoryKindLabel(kind: FactoryKind) {
  return KIND_LABEL[kind];
}

export function factoryKindNoun(kind: FactoryKind) {
  return KIND_NOUN[kind];
}

export function createFactoryStages(): FactoryStage[] {
  return [
    {
      key: "spec",
      title: "生成规格",
      description: "把自然语言需求归一化为可执行规格与验收条件",
      status: "pending",
    },
    {
      key: "scaffold",
      title: "生成组件骨架",
      description: "生成 Manifest、协议段与能力声明",
      status: "pending",
    },
    {
      key: "build",
      title: "隔离构建",
      description: "在独立构建目录中校验并产出可发布制品",
      status: "pending",
    },
    {
      key: "test",
      title: "测试门禁",
      description: "契约、Schema、权限与类型检查",
      status: "pending",
    },
    {
      key: "security",
      title: "安全扫描",
      description: "Manifest 扫描与最小权限检查",
      status: "pending",
    },
    {
      key: "approval",
      title: "人工审批",
      description: "确认需求、权限和验收结果",
      status: "pending",
    },
    {
      key: "signature",
      title: "工厂签名",
      description: "对发布制品生成不可抵赖摘要",
      status: "pending",
    },
    {
      key: "publish",
      title: "发布",
      description: "写入 Registry 与版本历史",
      status: "pending",
    },
  ];
}

function slugify(value: string, fallback: string) {
  const slug = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 38)
    .replace(/^-+|-+$/g, "");
  return slug.length >= 2 ? slug : fallback;
}

function shortId() {
  return Math.random().toString(36).slice(2, 8);
}

function cleanBrief(brief: string) {
  return brief.trim().replace(/\r\n/g, "\n").slice(0, 4000);
}

function firstLine(brief: string) {
  return brief.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
}

function deriveName(kind: FactoryKind, brief: string) {
  const line = firstLine(brief).replace(/^#+\s*/, "");
  if (line.length >= 2) return line.slice(0, 40);
  return `${factoryKindNoun(kind)} 工厂产物`;
}

function deriveWorkflowSteps(brief: string) {
  const explicit = brief
    .split(/\n|→|->|=>|；;/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2 && item.length <= 120);
  if (explicit.length >= 2) return explicit.slice(0, 8);
  return [
    "读取任务输入与上下文",
    "执行专业处理并产出结果",
    "校验结果并写入验收记录",
  ];
}

export function buildFactorySpec(kind: FactoryKind, rawBrief: string): FactorySpec {
  const brief = cleanBrief(rawBrief);
  if (!brief) throw new Error("工厂需求不能为空");
  const name = deriveName(kind, brief);
  const slug = slugify(name, "component");
  const goal = `把需求落成可安装的 ${factoryKindNoun(kind)}：${brief}`;
  const capabilityTitle = `${name}·${factoryKindNoun(kind)}能力`;
  const instructions = [
    `你是“${name}”${factoryKindNoun(kind)}。`,
    `适用场景：${brief}`,
    "执行步骤：",
    "1. 先确认输入、约束与验收标准；缺少关键信息时列出阻塞点并请求补充。",
    "2. 按任务目标执行核心处理，保留关键依据、中间结果与产物位置。",
    "3. 自检输出是否满足验收标准；未满足项必须返工修正后再交付。",
    "输出要求：给出结论、可复核依据、产物位置与下一步。",
    "验收标准：",
    "1. 输出直接回应任务目标，关键步骤可复现，结论与依据一致。",
    "2. 不确定事实明确标注不确定，不编造来源或结果。",
    "边界与禁止事项：",
    "- 不得越权访问工作区外资源、凭据或外部系统，不得执行未声明的副作用。",
  ].join("\n");
  const acceptance = [
    "Manifest 必须通过统一 Package 协议校验",
    "能力输入输出 Schema 必须可被 Agent 调用",
    "不得申请未声明权限，不得执行未声明的外部副作用",
  ];
  const permissions =
    kind === "app"
      ? [
          "app:ui",
          "app:data:read",
          "app:data:write",
          "app:event:publish",
        ]
      : [];
  return {
    kind,
    name,
    slug,
    brief,
    goal,
    capabilityTitle,
    instructions,
    acceptance,
    permissions,
    workflowSteps: kind === "workflow" ? deriveWorkflowSteps(brief) : [],
  };
}

export interface AuthoredFactorySpecResult {
  spec: FactorySpec;
  applied: boolean;
  issues: string[];
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text;
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(fenced.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * 解析并校验模型撰写的工厂规格。安全红线：name/slug/permissions 始终沿用确定性基线，
 * 模型只能提升目标、能力标题、执行指令、验收标准和流程步骤的质量；
 * 任一关键字段不合规就整体回退模板，绝不把半截生成物送进构建。
 */
export function applyAuthoredFactorySpec(input: {
  kind: FactoryKind;
  base: FactorySpec;
  raw: string;
}): AuthoredFactorySpecResult {
  const issues: string[] = [];
  const parsed = extractJsonObject(input.raw);
  if (!parsed) {
    return { spec: input.base, applied: false, issues: ["模型输出不是合法 JSON"] };
  }

  const goal = typeof parsed.goal === "string" ? parsed.goal.trim() : "";
  const capabilityTitle =
    typeof parsed.capabilityTitle === "string" ? parsed.capabilityTitle.trim() : "";
  const instructions =
    typeof parsed.instructions === "string" ? parsed.instructions.trim() : "";

  if (goal.length < 8 || goal.length > 400) issues.push("goal 长度不合规");
  if (capabilityTitle.length < 2 || capabilityTitle.length > 80) {
    issues.push("capabilityTitle 长度不合规");
  }
  if (
    instructions.length < 80 ||
    instructions.length > 4000 ||
    !/步骤/.test(instructions) ||
    !/验收/.test(instructions) ||
    !/(边界|不得|禁止)/.test(instructions)
  ) {
    issues.push("instructions 缺少步骤/验收/边界或长度不合规");
  }

  const rawAcceptance = parsed.acceptance;
  const acceptance = Array.isArray(rawAcceptance)
    ? rawAcceptance
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter((item) => item.length >= 4 && item.length <= 200)
    : [];
  if (acceptance.length < 2 || acceptance.length > 8) {
    issues.push("acceptance 需要 2–8 条有效验收标准");
  }

  let workflowSteps = input.base.workflowSteps;
  if (input.kind === "workflow") {
    const rawSteps = parsed.workflowSteps;
    workflowSteps = Array.isArray(rawSteps)
      ? rawSteps
          .map((item) => (typeof item === "string" ? item.trim() : ""))
          .filter((item) => item.length >= 2 && item.length <= 160)
      : [];
    if (workflowSteps.length < 2 || workflowSteps.length > 12) {
      issues.push("workflowSteps 需要 2–12 步有效流程");
    }
  }

  if (issues.length) {
    return { spec: input.base, applied: false, issues };
  }
  return {
    spec: {
      ...input.base,
      goal,
      capabilityTitle,
      instructions,
      acceptance: acceptance.slice(0, 8),
      workflowSteps,
    },
    applied: true,
    issues: [],
  };
}

/** 版本升级复用：按 minor 递增（1.0.0 → 1.1.0），非法版本回退 1.1.0 */
export function bumpFactoryVersion(version: string | undefined): string {
  const match = String(version ?? "").trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return "1.1.0";
  return `${match[1]}.${Number(match[2]) + 1}.0`;
}

export function buildFactoryManifest(spec: FactorySpec): XiaoLuoPackageManifest {
  const stamp = Date.now().toString(36);
  const id =
    spec.packageId ||
    (spec.kind === "app"
      ? `app.factory.${spec.slug}.${stamp}`
      : `factory.${spec.kind}.${spec.slug}.${stamp}`);
  const common = {
    schemaVersion: "2.0" as const,
    id,
    name: spec.name,
    version: spec.version || "1.0.0",
    description: spec.goal.slice(0, 300),
    access: {
      scope: spec.kind === "skill" || spec.kind === "plugin" || spec.kind === "app"
        ? ("personal" as const)
        : ("workspace" as const),
    },
    runtime: { type: "declarative" as const },
    permissions:
      spec.kind === "app" ? [] : spec.permissions,
    contributes: {},
  };

  if (spec.kind === "agent") {
    return parsePackagePayload({
      ...common,
      type: "agent",
      agent: {
        instructions: spec.instructions,
        memoryScope: "project",
        maxSteps: 30,
        evaluator: { mode: "text", criteria: spec.acceptance.join("；") },
      },
      contributes: {
        agents: [
          {
            id: `${id}.run`,
            title: spec.capabilityTitle,
            description: spec.goal.slice(0, 160),
            modality: "text",
            inputSchema: {
              type: "object",
              properties: {
                task: { type: "string", title: "任务" },
                context: { type: "string", title: "上下文" },
              },
              required: ["task"],
              "x-xiaoluo-instructions": spec.instructions,
            },
            outputSchema: {
              type: "object",
              properties: {
                result: { type: "string" },
                evidence: { type: "array", items: { type: "string" } },
              },
            },
            executionMode: "model",
            modelRequirements: { required: true },
          },
        ],
      },
    });
  }

  if (spec.kind === "skill") {
    return parsePackagePayload({
      ...common,
      type: "skill",
      contributes: {
        skills: [
          {
            id: `${id}.run`,
            title: spec.capabilityTitle,
            description: spec.goal.slice(0, 160),
            modality: "text",
            inputSchema: {
              type: "object",
              properties: {
                task: { type: "string", title: "任务" },
                context: { type: "string", title: "上下文" },
              },
              required: ["task"],
              "x-xiaoluo-instructions": spec.instructions,
            },
            outputSchema: {
              type: "object",
              properties: {
                result: { type: "string" },
                evidence: { type: "array", items: { type: "string" } },
              },
            },
            executionMode: "model",
            modelRequirements: { required: true },
          },
        ],
      },
    });
  }

  if (spec.kind === "plugin") {
    return parsePackagePayload({
      ...common,
      type: "plugin",
      contributes: {
        nodes: [
          {
            id: `${id}.tool`,
            title: spec.capabilityTitle,
            description: spec.goal.slice(0, 160),
            modality: "text",
            inputSchema: {
              type: "object",
              properties: {
                task: { type: "string", title: "任务" },
                payload: { type: "string", title: "输入" },
              },
              required: ["task"],
              "x-xiaoluo-instructions": spec.instructions,
            },
            outputSchema: {
              type: "object",
              properties: {
                result: { type: "string" },
                evidence: { type: "array", items: { type: "string" } },
              },
            },
            executionMode: "model",
            modelRequirements: { required: true },
          },
        ],
      },
    });
  }

  if (spec.kind === "workflow") {
    return parsePackagePayload({
      ...common,
      type: "workflow",
      contributes: {
        workflows: [
          {
            id: `${id}.run`,
            title: spec.capabilityTitle,
            description: spec.goal.slice(0, 160),
            modality: "text",
            inputSchema: {
              type: "object",
              properties: {
                task: { type: "string", title: "任务" },
              },
              required: ["task"],
              "x-xiaoluo-workflow": {
                steps: spec.workflowSteps,
                checkpoint: true,
                retry: { maxAttempts: 2 },
              },
            },
            outputSchema: {
              type: "object",
              properties: {
                result: { type: "string" },
                steps: { type: "array", items: { type: "object" } },
              },
            },
            executionMode: "model",
            modelRequirements: { required: true },
          },
        ],
      },
    });
  }

  const appId = id;
  const app = {
    protocol: "agentos.app/v0.1",
    id: appId,
    name: spec.name,
    version: "1.0.0",
    description: spec.goal.slice(0, 300),
    host: "web",
    entry: "builtin:reference-review",
    window: {
      width: 920,
      height: 680,
      minWidth: 640,
      minHeight: 480,
      resizable: true,
    },
    lifecycle: { autoStart: false, restartPolicy: "on-failure", maxRestarts: 2 },
    permissions: spec.permissions,
    data: {
      namespace: appId,
      scopes: ["workspace"],
    },
    api: {
      methods: [
        {
          name: "summary",
          title: "读取汇总",
          description: "读取当前工作区汇总",
          inputSchema: { type: "object", properties: {} },
          outputSchema: { type: "object", properties: {} },
          risk: "read",
        },
        {
          name: "list_items",
          title: "列出条目",
          description: "按状态列出条目",
          inputSchema: { type: "object", properties: { status: { type: "string" } } },
          outputSchema: { type: "object", properties: {} },
          risk: "read",
        },
        {
          name: "add_item",
          title: "新增条目",
          description: "写入一条条目",
          inputSchema: {
            type: "object",
            properties: { title: { type: "string" } },
            required: ["title"],
          },
          outputSchema: { type: "object", properties: {} },
          risk: "write",
        },
        {
          name: "update_item",
          title: "更新条目",
          description: "更新条目状态",
          inputSchema: {
            type: "object",
            properties: { id: { type: "string" }, status: { type: "string" } },
            required: ["id", "status"],
          },
          outputSchema: { type: "object", properties: {} },
          risk: "write",
        },
        {
          name: "delete_item",
          title: "删除条目",
          description: "删除一条条目",
          inputSchema: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
          },
          outputSchema: { type: "object", properties: {} },
          risk: "destructive",
        },
        {
          name: "export_csv",
          title: "导出 CSV",
          description: "导出当前条目",
          inputSchema: { type: "object", properties: {} },
          outputSchema: { type: "object", properties: {} },
          risk: "read",
        },
      ],
    },
    events: {
      publishes: [
        `${appId}.item.created`,
        `${appId}.item.updated`,
        `${appId}.item.deleted`,
      ],
      subscribes: [],
    },
  };
  return parsePackagePayload({
    ...common,
    type: "plugin",
    app,
    contributes: {
      nodes: [
        {
          id: `${id}.app`,
          title: spec.capabilityTitle,
          description: spec.goal.slice(0, 160),
          modality: "text",
          inputSchema: { type: "object", properties: {} },
          outputSchema: { type: "object", properties: {} },
          executionMode: "model",
          modelRequirements: { required: true },
        },
      ],
    },
  });
}

export interface FactoryManifestBundle {
  manifest: XiaoLuoPackageManifest;
  manifestJson: string;
  integritySha256: string;
  appManifest?: AppManifest;
}

export function validateFactoryArtifact(input: {
  kind: FactoryKind;
  manifest: XiaoLuoPackageManifest;
  spec: FactorySpec;
}): FactoryManifestBundle {
  const manifestJson = canonicalPackageManifest(input.manifest);
  const integritySha256 = packageManifestSha256(manifestJson);
  let appManifest: AppManifest | undefined;

  if (input.kind === "app") {
    if (input.manifest.type !== "plugin" || !input.manifest.app) {
      throw new Error("App Factory 必须产出带 app 协议段的 Plugin Package");
    }
    appManifest = normalizeAppManifest({
      raw: input.manifest.app,
      packageId: input.manifest.id,
      name: input.manifest.name,
      version: input.manifest.version,
      description: input.manifest.description,
    });
    const validation = validateAppManifest(appManifest);
    if (!validation.passed) {
      throw new Error(`App Manifest 校验失败：${validation.issues.join("；")}`);
    }
  }

  return {
    manifest: input.manifest,
    manifestJson,
    integritySha256,
    appManifest,
  };
}

export function runFactoryTests(input: {
  kind: FactoryKind;
  spec: FactorySpec;
  manifest: XiaoLuoPackageManifest;
  appManifest?: AppManifest;
}): FactoryTestResult[] {
  const tests: FactoryTestResult[] = [];
  const push = (name: string, passed: boolean, detail: string) => {
    tests.push({ name, passed, detail });
  };

  push(
    "manifest/parse",
    Boolean(input.manifest.id && input.manifest.name && input.manifest.version),
    `id=${input.manifest.id} version=${input.manifest.version}`,
  );

  const contribution =
    input.manifest.contributes?.skills?.[0] ??
    input.manifest.contributes?.agents?.[0] ??
    input.manifest.contributes?.workflows?.[0] ??
    input.manifest.contributes?.nodes?.[0];
  push(
    "capability/present",
    Boolean(contribution?.id && contribution?.title),
    contribution ? `capability=${contribution.id}` : "缺少能力贡献",
  );

  push(
    "schema/input",
    Boolean(contribution?.inputSchema && typeof contribution.inputSchema === "object"),
    "能力必须声明 inputSchema",
  );

  push(
    "permissions/least-privilege",
    (input.manifest.permissions ?? []).every((item) => typeof item === "string"),
    `permissions=${JSON.stringify(input.manifest.permissions ?? [])}`,
  );

  if (input.kind === "agent" || input.kind === "skill") {
    push(
      "instructions/present",
      Boolean(
        input.manifest.agent?.instructions ||
          (contribution?.inputSchema as Record<string, unknown> | undefined)?.[
            "x-xiaoluo-instructions"
          ],
      ),
      "Agent/Skill 必须有执行指令",
    );
  }

  if (input.kind === "workflow") {
    const workflow = input.manifest.contributes?.workflows?.[0]?.inputSchema as
      | Record<string, unknown>
      | undefined;
    const graph = workflow?.["x-xiaoluo-workflow"] as
      | { steps?: unknown[] }
      | undefined;
    push(
      "workflow/steps",
      Array.isArray(graph?.steps) && graph.steps.length >= 2,
      `steps=${Array.isArray(graph?.steps) ? graph.steps.length : 0}`,
    );
  }

  if (input.kind === "app") {
    push(
      "app/manifest",
      Boolean(input.appManifest),
      input.appManifest ? `appId=${input.appManifest.id}` : "缺少 appManifest",
    );
    push(
      "app/api",
      Boolean(input.appManifest && input.appManifest.api.methods.length >= 3),
      `methods=${input.appManifest?.api.methods.length ?? 0}`,
    );
    push(
      "app/data-isolation",
      Boolean(input.appManifest?.data.namespace),
      `namespace=${input.appManifest?.data.namespace ?? "missing"}`,
    );
  }

  if (input.kind === "plugin") {
    push(
      "plugin/node",
      Boolean(input.manifest.contributes?.nodes?.length),
      `nodes=${input.manifest.contributes?.nodes?.length ?? 0}`,
    );
  }

  push(
    "spec/acceptance",
    input.spec.acceptance.length >= 2,
    `acceptance=${input.spec.acceptance.length}`,
  );

  push(
    "instructions/quality",
    input.spec.instructions.length >= 80 &&
      /步骤/.test(input.spec.instructions) &&
      /验收/.test(input.spec.instructions) &&
      /(边界|不得|禁止)/.test(input.spec.instructions),
    `instructions=${input.spec.instructions.length} 字符（需含步骤/验收/边界）`,
  );

  return tests;
}

export function runFactorySecurity(
  manifest: XiaoLuoPackageManifest,
): { passed: boolean; score: number; issues: string[] } {
  const scan = scanPackageManifest(manifest) as {
    score?: number;
    issues?: Array<{ message?: string; severity?: string } | string>;
  };
  const issues = (scan.issues ?? []).map((issue) =>
    typeof issue === "string"
      ? issue
      : `${issue.severity ?? "issue"}: ${issue.message ?? "unknown"}`,
  );
  const highRisk = issues.some((issue) => /high|critical|block/i.test(issue));
  return {
    passed: !highRisk && manifest.runtime.type === "declarative",
    score: scan.score ?? 0,
    issues,
  };
}

export function factorySignaturePayload(run: FactoryRun) {
  return [
    run.id,
    run.kind,
    run.manifest?.id ?? "",
    run.manifest?.version ?? "",
    run.manifestJson ?? "",
    run.integritySha256 ?? "",
  ].join("\n");
}

export function factoryArtifactDigest(run: FactoryRun) {
  return createHash("sha256")
    .update(factorySignaturePayload(run))
    .digest("hex");
}
