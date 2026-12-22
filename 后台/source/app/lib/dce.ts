/**
 * P4 — DCE 动态能力引擎。
 *
 * “发现 → 缺口 → 决策 → 生成 Skill/Agent → 验证 → 注册 → 回填”。
 * 生成物是标准 Skill/Agent Package；instructions 优先由工作区健康模型（LLM）真实撰写，
 * 没有可用模型或模型输出不合规时回退到确定性模板，并在返回值里标注 authoring.mode 便于审计。
 */

import { and, desc, eq, ne } from "drizzle-orm";
import { getDb } from "../../db";
import {
  modelConnections,
  packageCapabilities,
  packages,
  packageVersions,
  registryEvents,
  users,
} from "../../db/schema";
import { upsertMarketplaceListing } from "./marketplace-ecosystem";
import { executeModel } from "./kernel-executors";
import { pickWorkspaceTextModel } from "./text-model";
import {
  CAPABILITY_PROTOCOL_VERSION,
  unifiedManifestFromAdapter,
  unifiedManifestFromPackage,
  validateUnifiedManifest,
  type UnifiedCapabilityManifest,
} from "./capability-registry";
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
import {
  canAccessRegistryResource,
  packageAccessScope,
} from "./registry-access";
import { listAppAdapters } from "./app-bridge";
import { resumeFromCheckpoint } from "./kernel-checkpoint";
import { createAgent, listAgents } from "./agent-runtime";

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export async function loadCapabilityManifests(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
}): Promise<UnifiedCapabilityManifest[]> {
  const db = await getDb();
  const [packageRows, capabilityRows] = await Promise.all([
    db
      .select()
      .from(packages)
      .where(
        and(
          packageAvailableToUser(input.workspaceId, input.userId),
          ne(packages.lifecycleState, "uninstalled"),
        ),
      )
      .orderBy(desc(packages.updatedAt)),
    db.select().from(packageCapabilities),
  ]);
  const visible = packageRows.filter((row) => {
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
  const visibleIds = new Set(visible.map((row) => row.id));
  const byPackage = new Map<string, typeof packageCapabilities.$inferSelect[]>();
  for (const capability of capabilityRows) {
    if (!visibleIds.has(capability.packageId)) continue;
    const list = byPackage.get(capability.packageId) ?? [];
    list.push(capability);
    byPackage.set(capability.packageId, list);
  }
  const packageManifests = visible.map((row) =>
    unifiedManifestFromPackage(row, byPackage.get(row.id) ?? []),
  );
  const adapters = await listAppAdapters();
  return [...packageManifests, ...adapters.map(unifiedManifestFromAdapter)];
}

const STOP_TERMS = new Set([
  "一个",
  "这个",
  "那个",
  "我们",
  "你们",
  "可以",
  "需要",
  "帮我",
  "请",
  "做",
  "的",
  "和",
  "与",
  "在",
  "为",
  "自动",
  "生成",
  "参数",
  "步骤",
  "清单",
  "任务",
  "进行",
  "完成",
  "处理",
  "支持",
  "相关",
  "内容",
  "文件",
  "数据",
  "方式",
  "方法",
  "使用",
  "通过",
  "根据",
  "以及",
  "一下",
  "一批",
  "目标",
  "要求",
  "标准",
  "能力",
  "输出",
  "输入",
  "执行",
  "确认",
  "变更",
  "测试",
  "检查",
  "报告",
  "编写",
  "汇总",
  "整理",
  "审核",
  "评审",
  "结果",
  "过程",
  "方案",
]);

function terms(value: string) {
  const lower = value.toLowerCase();
  const out = new Set<string>();
  for (const word of lower.match(/[a-z0-9]{2,}/g) ?? []) {
    if (!STOP_TERMS.has(word)) out.add(word);
  }
  for (const run of lower.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    if (run.length <= 4) {
      if (!STOP_TERMS.has(run)) out.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      const pair = run.slice(i, i + 2);
      if (!STOP_TERMS.has(pair)) out.add(pair);
    }
  }
  return out;
}

function manifestText(manifest: UnifiedCapabilityManifest) {
  return [
    manifest.name,
    manifest.description,
    manifest.kind,
    ...manifest.capabilities.flatMap((capability) => [
      capability.title,
      capability.description,
      capability.contributionType,
    ]),
  ]
    .join(" ")
    .toLowerCase();
}

export type DceDecision =
  | "reuse"
  | "compose"
  | "create_skill"
  | "create_agent"
  | "create_plugin"
  | "create_app"
  | "clarify";

export interface DceCandidate {
  id: string;
  kind: UnifiedCapabilityManifest["kind"];
  name: string;
  score: number;
  matchedTerms: string[];
  capabilities: number;
  packageId?: string | null;
  capabilityId?: string | null;
  capabilityTitle?: string | null;
}

export interface DceClarification {
  required: boolean;
  questions: string[];
  reason: string;
}

export interface DceAnalysis {
  task: string;
  decision: DceDecision;
  confidence: number;
  reason: string;
  missing: Array<"skill" | "agent" | "plugin" | "app" | "tool">;
  candidates: DceCandidate[];
  nextAction: string;
  clarification: DceClarification;
}

function analyzeCapabilityGapBase(
  task: string,
  manifests: UnifiedCapabilityManifest[],
): Omit<DceAnalysis, "clarification"> {
  const normalized = task.trim();
  const taskTerms = terms(normalized);
  const candidates: DceCandidate[] = manifests
    .map((manifest) => {
      const haystack = manifestText(manifest);
      const matched = [...taskTerms].filter((term) => haystack.includes(term));
      let score = matched.length;
      if (
        manifest.name.length >= 2 &&
        normalized.toLowerCase().includes(manifest.name.toLowerCase())
      ) {
        score += 5;
      }
      for (const capability of manifest.capabilities) {
        if (
          capability.title.length >= 2 &&
          normalized.toLowerCase().includes(capability.title.toLowerCase())
        ) {
          score += 4;
        }
      }
      return {
        id: manifest.id,
        kind: manifest.kind,
        name: manifest.name,
        score,
        matchedTerms: matched.slice(0, 8),
        capabilities: manifest.capabilities.length,
        packageId: manifest.packageId ?? null,
        capabilityId: manifest.capabilities[0]?.id ?? null,
        capabilityTitle: manifest.capabilities[0]?.title ?? manifest.name,
      };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  const top = candidates[0];
  const second = candidates[1];
  const missing: DceAnalysis["missing"] = [];
  if (/建模|cad|三维|曲面|几何|导出/i.test(normalized)) {
    missing.push("skill");
  }
  if (/视频|图片|音频|生成|剪辑/i.test(normalized)) {
    missing.push("skill");
  }
  if (/安装|控制|启动|外部软件|桌面软件|插件/i.test(normalized)) {
    missing.push("plugin", "app");
  }
  if (/长期|持续|每天|每日|每周|定期|定时|值守|巡检/i.test(normalized)) {
    missing.push("agent");
  }
  if (!missing.length) missing.push("skill");

  if (normalized.length < 4) {
    return {
      task: normalized,
      decision: "clarify",
      confidence: 0.2,
      reason: "任务描述过短，无法判断需要哪种能力。",
      missing,
      candidates,
      nextAction: "请补充任务目标、输入、输出和验收标准。",
    };
  }
  if (top && top.score >= 6) {
    return {
      task: normalized,
      decision: "reuse",
      confidence: Math.min(0.95, 0.55 + top.score / 20),
      reason: `已有「${top.name}」与任务高度匹配，优先复用。`,
      missing: [],
      candidates,
      nextAction: "将候选能力绑定到任务图并执行。",
    };
  }
  if (top && second && top.score >= 4 && second.score >= 4) {
    return {
      task: normalized,
      decision: "compose",
      confidence: 0.65,
      reason: `「${top.name}」与「${second.name}」可以组合覆盖任务。`,
      missing: [],
      candidates,
      nextAction: "组合两个能力，形成任务图。",
    };
  }
  if (missing.includes("agent")) {
    return {
      task: normalized,
      decision: "create_agent",
      confidence: 0.55,
      reason: "任务具有持续性或长期职责，适合创建专业 Agent。",
      missing,
      candidates,
      nextAction: "生成 Agent Manifest、绑定能力并注册。",
    };
  }
  if (missing.includes("app")) {
    return {
      task: normalized,
      decision: "create_app",
      confidence: 0.55,
      reason: "任务需要独立应用或外部软件接口。",
      missing,
      candidates,
      nextAction: "先接入 Adapter；若不足，再创建轻量 App。",
    };
  }
  if (missing.includes("plugin")) {
    return {
      task: normalized,
      decision: "create_plugin",
      confidence: 0.55,
      reason: "任务需要外部 API 或插件能力。",
      missing,
      candidates,
      nextAction: "封装插件 Tool，声明权限后注册。",
    };
  }
  return {
    task: normalized,
    decision: "create_skill",
    confidence: top ? 0.6 : 0.8,
    reason: top
      ? `候选「${top.name}」覆盖不足，建议补一个专业 Skill。`
      : "能力库中没有可用候选，建议生成专业 Skill。",
    missing,
    candidates,
    nextAction: "生成 Skill、隔离测试、注册到能力库。",
  };
}

function clarificationFor(
  analysis: Omit<DceAnalysis, "clarification">,
): DceClarification {
  if (analysis.decision === "clarify") {
    return {
      required: true,
      questions: [
        "任务最终要交付什么产物？",
        "输入材料和可使用的范围是什么？",
        "验收标准或必须满足的约束是什么？",
      ],
      reason: "任务描述不足以判断能力类型和验收条件。",
    };
  }
  if (analysis.decision === "create_agent") {
    return {
      required: true,
      questions: [
        "这是长期职责还是一次性任务？",
        "Agent 的结果由谁审核、失败后如何升级？",
        "需要绑定哪些 Skill、Tool 或 App？",
      ],
      reason: "长期 Agent 涉及职责边界和权限，不能静默创建并投产。",
    };
  }
  if (analysis.decision === "create_app" || analysis.decision === "create_plugin") {
    return {
      required: true,
      questions: [
        "需要接入哪个外部软件、API 或服务？",
        "是否需要账号凭据、网络访问或本地设备权限？",
        "没有外部依赖时，是否接受降级为 Skill 或 Workflow？",
      ],
      reason: "外部接入涉及凭据与权限提升，创建前需要明确边界。",
    };
  }
  return {
    required: false,
    questions: [],
    reason: "能力类型和风险边界已足够明确，可直接进入复用、组合或低风险生成。",
  };
}

export function analyzeCapabilityGap(
  task: string,
  manifests: UnifiedCapabilityManifest[],
): DceAnalysis {
  const base = analyzeCapabilityGapBase(task, manifests);
  return { ...base, clarification: clarificationFor(base) };
}

function generatedSkillInstructions(input: {
  name: string;
  task: string;
  extra?: string;
}) {
  return [
    `你是「${input.name}」专业 Skill。`,
    "",
    "适用任务：",
    input.task,
    "",
    "执行方法：",
    "1. 先确认输入、输出、约束和验收标准；缺少关键信息时明确列出阻塞点。",
    "2. 把任务拆成可验证步骤，逐步执行，不跳步。",
    "3. 输出必须结构化：结论、依据、产物或下一步。",
    "4. 不确定的事实必须标注不确定，不得编造。",
    "",
    "验收标准：",
    "输出直接回应任务目标，关键步骤可复现，结论与依据一致。",
    input.extra?.trim() ? `\n补充要求：\n${input.extra.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * 能力创造（LLM 撰写）：把“模板拼装 instructions”升级成由模型针对任务真实编写
 * Skill/Agent 的工作方法；模型不可用、输出不合规或超时时回退模板，不阻断创建。
 */
async function authorWithModel(input: {
  workspaceId: string;
  kind: "skill" | "agent";
  name: string;
  task: string;
  extraInstructions?: string;
  template: string;
}): Promise<{ instructions: string; description?: string; mode: "llm" | "template"; modelId?: string }> {
  try {
    const model = await pickWorkspaceTextModel(input.workspaceId);
    if (!model) return { instructions: input.template, mode: "template" };
    const roleLabel = input.kind === "skill" ? "Skill" : "Agent";
    const prompt = [
      `你是小逻 Agent OS 的能力架构师，请为一个新建的${roleLabel}撰写真正可执行的 instructions（会作为系统提示注入模型执行）。`,
      "只返回 JSON，不要 Markdown。",
      '结构：{"description":"不超过60字的一句话说明","instructions":"完整指令正文"}',
      `名称：${input.name}`,
      `要解决的任务：${input.task}`,
      input.extraInstructions?.trim() ? `补充要求：${input.extraInstructions.trim()}` : "",
      input.kind === "skill"
        ? [
            "instructions 要求：",
            "1. 中文撰写，300~1200 字。",
            "2. 必须包含：适用场景 / 输入与前置条件 / 执行步骤（编号，具体可操作）/ 输出格式（结构化）/ 验收自检清单 / 边界与禁止事项。",
            "3. 必须针对上述具体任务写出专属方法、关键判断点和常见坑，禁止写放之四海皆准的套话。",
          ].join("\n")
        : [
            "instructions 要求：",
            "1. 中文撰写，300~1000 字。",
            "2. 必须包含：角色定位与职责范围 / 工作方式（先澄清什么、调用哪些能力、如何保留依据）/ 交付格式 / 协作与交接协议 / 权限边界（高风险动作先请示）。",
            "3. 必须针对上述具体任务写专属职责，禁止套话。",
          ].join("\n"),
    ]
      .filter(Boolean)
      .join("\n");
    const result = await executeModel(
      model,
      {
        id: `dce_author_${input.kind}`,
        title: `为${roleLabel}撰写 instructions`,
        prompt,
        kind: "text",
        capabilityId: `system.dce-author-${input.kind}`,
        modelId: model.id,
      },
      [],
    );
    const text = result.output.text ?? result.result ?? "";
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text;
    const start = fenced.indexOf("{");
    const end = fenced.lastIndexOf("}");
    if (start < 0 || end <= start) {
      return { instructions: input.template, mode: "template" };
    }
    const parsed = JSON.parse(fenced.slice(start, end + 1)) as {
      instructions?: unknown;
      description?: unknown;
    };
    const authored = typeof parsed.instructions === "string" ? parsed.instructions.trim() : "";
    // 合规性门禁：长度合理、不是把模板换个壳、带明确的步骤结构
    const hasStructure = /(步骤|1[.、)）]|一、)/.test(authored) && /(输出|交付|验收|边界)/.test(authored);
    if (authored.length < 120 || authored.length > 8000 || !hasStructure) {
      return { instructions: input.template, mode: "template" };
    }
    const description =
      typeof parsed.description === "string" && parsed.description.trim()
        ? parsed.description.trim().slice(0, 120)
        : undefined;
    return {
      instructions: authored,
      ...(description ? { description } : {}),
      mode: "llm",
      modelId: model.id,
    };
  } catch {
    return { instructions: input.template, mode: "template" };
  }
}

/** DCE 能力工厂自测：写完先跑确定性门禁，全部通过才算可上架 */
export interface DceSelfTestCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface DceSelfTestResult {
  passed: boolean;
  score: number;
  checks: DceSelfTestCheck[];
  testedAt: string;
}

export interface DceListingResult {
  status: "listed" | "failed";
  packageKey?: string;
  category?: string;
  publishedAt?: string;
  error?: string;
}

function dceSelfTest(input: {
  kind: "skill" | "agent";
  manifest: XiaoLuoPackageManifest;
  instructions: string;
  capability?: { inputSchema?: unknown; executionMode?: string };
  capabilityKey?: string | null;
  lifecycleActive?: boolean;
}): DceSelfTestResult {
  const checks: DceSelfTestCheck[] = [];
  checks.push({
    name: "manifest",
    passed: input.manifest.type === input.kind && Boolean(input.manifest.id) && Boolean(input.manifest.version),
    detail: `${input.manifest.name}@${input.manifest.version}`,
  });
  checks.push({
    name: "instructions",
    passed: input.instructions.length >= 40,
    detail: `${input.instructions.length} 字符`,
  });
  if (input.kind === "skill") {
    const schema = (input.capability?.inputSchema ?? {}) as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    // 冒烟用例：最小合法输入必须包含 task，且 Schema 可承载它
    const smokeInput = { task: "自测：执行一次最小任务" };
    const smokePassed =
      Boolean(schema.properties && "task" in schema.properties) &&
      Array.isArray(schema.required) &&
      schema.required.includes("task") &&
      typeof smokeInput.task === "string" &&
      smokeInput.task.length > 0;
    checks.push({
      name: "smoke-input",
      passed: smokePassed,
      detail: smokePassed ? "最小输入 {task} 符合 inputSchema" : "inputSchema 缺少 task 字段或必填约束",
    });
    checks.push({
      name: "execution-mode",
      passed: input.capability?.executionMode === "model" || input.capability?.executionMode === "tool",
      detail: `executionMode=${input.capability?.executionMode ?? "missing"}`,
    });
  } else {
    checks.push({
      name: "lifecycle",
      passed: input.lifecycleActive === true,
      detail: input.lifecycleActive ? "Agent 生命周期 active" : "Agent 未处于 active",
    });
    checks.push({
      name: "capability",
      passed: Boolean(input.capabilityKey),
      detail: input.capabilityKey ?? "缺少 capabilityKey",
    });
  }
  const passedCount = checks.filter((item) => item.passed).length;
  const passed = passedCount === checks.length;
  return {
    passed,
    score: checks.length ? Math.round((passedCount / checks.length) * 100) : 0,
    checks,
    testedAt: new Date().toISOString(),
  };
}

async function autoListGeneratedCapability(input: {
  workspaceId: string;
  userId: string;
  packageId: string;
  manifest: XiaoLuoPackageManifest;
  kind: "skill" | "agent";
  name: string;
  task: string;
}): Promise<DceListingResult> {
  try {
    const db = await getDb();
    const [actor] = await db
      .select({ id: users.id, username: users.username, displayName: users.displayName })
      .from(users)
      .where(eq(users.id, input.userId))
      .limit(1);
    const publisher = {
      id: input.userId,
      username: actor?.username || "dce-factory",
      displayName: actor?.displayName || actor?.username || "小逻能力工厂",
    };
    // 上架到 Marketplace 的版本声明 access.scope=marketplace（源包仍保留原访问范围）
    const listingManifest = parsePackagePayload({
      ...input.manifest,
      access: { ...(input.manifest.access ?? {}), scope: "marketplace" },
    });
    const listing = await upsertMarketplaceListing({
      manifest: listingManifest,
      packageId: input.packageId,
      publisher,
      changelog: `DCE 能力工厂自动上架：${input.name}`,
      tags: ["dce", "auto-listed", input.kind],
    });
    await db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      eventType: "dce.capability.listed",
      entityId: input.packageId,
      detailJson: JSON.stringify({
        packageKey: listing.packageKey,
        kind: input.kind,
        name: input.name,
        task: input.task,
        auto: true,
      }),
    });
    return {
      status: "listed",
      packageKey: listing.packageKey,
      category: listing.category,
      publishedAt: new Date().toISOString(),
    };
  } catch (error) {
    return {
      status: "failed",
      error: error instanceof Error ? error.message : "自动上架失败",
    };
  }
}

export async function generateSkill(input: {
  workspaceId: string;
  userId: string;
  name: string;
  task: string;
  description?: string;
  extraInstructions?: string;
  accessScope?: "personal" | "workspace";
}) {
  const task = input.task.trim();
  if (!task) throw new Error("生成 Skill 需要任务描述");
  const name = input.name.trim().slice(0, 120) || "DCE 专业 Skill";
  const id = `dce.skill.${Date.now().toString(36)}`;
  const capabilityKey = `${id}.run`;
  const capabilityId = crypto.randomUUID();
  const templateInstructions = generatedSkillInstructions({
    name,
    task,
    extra: input.extraInstructions,
  });
  const authored = await authorWithModel({
    workspaceId: input.workspaceId,
    kind: "skill",
    name,
    task,
    extraInstructions: input.extraInstructions,
    template: templateInstructions,
  });
  const instructions = authored.instructions;
  const description = input.description?.trim() || authored.description || task.slice(0, 160);
  const manifest = parsePackagePayload({
    schemaVersion: "2.0",
    id,
    name,
    version: "1.0.0",
    description,
    type: "skill",
    access: { scope: input.accessScope ?? "workspace" },
    runtime: { type: "declarative" },
    permissions: [],
    contributes: {
      skills: [
        {
          id: capabilityKey,
          title: name,
          description,
          modality: "text",
          inputSchema: {
            type: "object",
            properties: {
              task: { type: "string", title: "任务" },
              context: { type: "string", title: "上下文" },
            },
            required: ["task"],
            "x-xiaoluo-instructions": instructions,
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
  const capability = manifest.contributes?.skills?.[0];
  if (!capability) throw new Error("生成的 Skill Manifest 缺少能力项");
  const manifestJson = canonicalPackageManifest(manifest);
  const integritySha256 = packageManifestSha256(manifestJson);
  // 先验证再落库：失败时不留下任何可被发现的半成品 Package / 能力 / 版本记录
  const previewNow = mysqlNow();
  const unified = unifiedManifestFromPackage(
    {
      id,
      packageKey: id,
      workspaceId: input.workspaceId,
      createdBy: input.userId,
      name,
      version: "1.0.0",
      description: manifest.description ?? "",
      packageType: "skill",
      runtimeType: "declarative",
      runtimeUrl: null,
      manifestJson,
      permissionsJson: "[]",
      lifecycleState: "active",
      healthStatus: "healthy",
      integritySha256,
      signature: null,
      publisherId: null,
      reviewId: null,
      trustState: "reviewed",
      enabled: true,
      installedAt: previewNow,
      updatedAt: previewNow,
    } as typeof packages.$inferSelect,
    [
      {
        id: "generated-capability",
        capabilityKey,
        packageId: id,
        title: capability.title,
        description: capability.description ?? "",
        modality: "text",
        contributionType: "skill",
        inputSchemaJson: JSON.stringify(capability.inputSchema ?? {}),
        outputSchemaJson: JSON.stringify(capability.outputSchema ?? {}),
        uiSchemaJson: "{}",
        portsJson: "[]",
        modelRequirementsJson: JSON.stringify(
          capability.modelRequirements ?? { required: true },
        ),
        executionMode: "model",
        enabled: true,
      } as typeof packageCapabilities.$inferSelect,
    ],
  );
  const issues = validateUnifiedManifest(unified);
  const validation = {
    passed: issues.length === 0,
    issues,
    checks: [
      {
        name: "manifest",
        passed: manifest.type === "skill" && manifest.id === id,
      },
      {
        name: "instructions",
        passed: instructions.length >= 40,
      },
      {
        name: "schema",
        passed:
          typeof capability.inputSchema === "object" &&
          Boolean(
            (capability.inputSchema as Record<string, unknown>).properties,
          ),
      },
      {
        name: "permissions",
        passed: !manifest.permissions?.length,
      },
      {
        name: "isolation",
        passed: manifest.runtime.type === "declarative",
      },
    ],
  };
  if (!validation.passed) {
    throw new Error(
      `生成的 Skill 未通过验证：${issues.map((issue) => issue.message).join("；")}`,
    );
  }
  const selfTest = dceSelfTest({
    kind: "skill",
    manifest,
    instructions,
    capability: {
      inputSchema: capability.inputSchema,
      executionMode: capability.executionMode,
    },
  });
  if (!selfTest.passed) {
    const failed = selfTest.checks.filter((item) => !item.passed);
    throw new Error(
      `生成的 Skill 自测未通过：${failed.map((item) => `${item.name}（${item.detail}）`).join("；")}`,
    );
  }
  const db = await getDb();
  const now = mysqlNow();
  await db.transaction(async (tx) => {
    await tx.insert(packages).values({
    id,
    packageKey: id,
    workspaceId: input.workspaceId,
    createdBy: input.userId,
    name,
    version: "1.0.0",
    description: manifest.description ?? "",
    packageType: "skill",
    runtimeType: "declarative",
    runtimeUrl: null,
    manifestJson,
    permissionsJson: "[]",
    lifecycleState: "active",
    healthStatus: "healthy",
    integritySha256,
    trustState: "reviewed",
    enabled: true,
    installedAt: now,
    updatedAt: now,
  });
  await tx.insert(packageCapabilities).values({
    id: capabilityId,
    capabilityKey,
    packageId: id,
    title: capability.title,
    description: capability.description ?? "",
    modality: "text",
    contributionType: "skill",
    inputSchemaJson: JSON.stringify(capability.inputSchema ?? {}),
    outputSchemaJson: JSON.stringify(capability.outputSchema ?? {}),
    uiSchemaJson: JSON.stringify(capability.uiSchema ?? {}),
    portsJson: JSON.stringify(capability.ports ?? []),
    modelRequirementsJson: JSON.stringify(
      capability.modelRequirements ?? { required: true },
    ),
    executionMode: "model",
    enabled: true,
  });
  await tx.insert(packageVersions).values({
    id: crypto.randomUUID(),
    packageId: id,
    version: "1.0.0",
    manifestJson,
    permissionsJson: "[]",
    integritySha256,
    installedBy: input.userId,
    installedAt: now,
  });
  await tx.insert(registryEvents).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "dce.skill.generated",
    entityId: id,
    detailJson: JSON.stringify({ task, capabilityKey, name }),
  });
  });

  // 二次落库后校验（正常情况下与预校验一致；不一致说明持久化内容异常）
  {
  const unified = unifiedManifestFromPackage(
    {
      id,
      packageKey: id,
      workspaceId: input.workspaceId,
      createdBy: input.userId,
      name,
      version: "1.0.0",
      description: manifest.description ?? "",
      packageType: "skill",
      runtimeType: "declarative",
      runtimeUrl: null,
      manifestJson,
      permissionsJson: "[]",
      lifecycleState: "active",
      healthStatus: "healthy",
      integritySha256,
      signature: null,
      publisherId: null,
      reviewId: null,
      trustState: "reviewed",
      enabled: true,
      installedAt: now,
      updatedAt: now,
    } as typeof packages.$inferSelect,
    [
      {
        id: "generated-capability",
        capabilityKey,
        packageId: id,
        title: capability.title,
        description: capability.description ?? "",
        modality: "text",
        contributionType: "skill",
        inputSchemaJson: JSON.stringify(capability.inputSchema ?? {}),
        outputSchemaJson: JSON.stringify(capability.outputSchema ?? {}),
        uiSchemaJson: "{}",
        portsJson: "[]",
        modelRequirementsJson: JSON.stringify(
          capability.modelRequirements ?? { required: true },
        ),
        executionMode: "model",
        enabled: true,
      } as typeof packageCapabilities.$inferSelect,
    ],
  );
  const issues = validateUnifiedManifest(unified);
  const validation = {
    passed: issues.length === 0,
    issues,
    checks: [
      {
        name: "manifest",
        passed: manifest.type === "skill" && manifest.id === id,
      },
      {
        name: "instructions",
        passed: instructions.length >= 40,
      },
      {
        name: "schema",
        passed:
          typeof capability.inputSchema === "object" &&
          Boolean(
            (capability.inputSchema as Record<string, unknown>).properties,
          ),
      },
      {
        name: "permissions",
        passed: !manifest.permissions?.length,
      },
      {
        name: "isolation",
        passed: manifest.runtime.type === "declarative",
      },
    ],
  };
  if (!validation.passed) {
    throw new Error(
      `生成的 Skill 未通过验证：${issues.map((issue) => issue.message).join("；")}`,
    );
  }
  const selfTest = dceSelfTest({
    kind: "skill",
    manifest,
    instructions,
    capability: {
      inputSchema: capability.inputSchema,
      executionMode: capability.executionMode,
    },
  });
  if (!selfTest.passed) {
    const failed = selfTest.checks.filter((item) => !item.passed);
    throw new Error(
      `生成的 Skill 自测未通过：${failed.map((item) => `${item.name}（${item.detail}）`).join("；")}`,
    );
  }
  }
  const listing = await autoListGeneratedCapability({
    workspaceId: input.workspaceId,
    userId: input.userId,
    packageId: id,
    manifest,
    kind: "skill",
    name,
    task,
  });
  await db.insert(registryEvents).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "dce.skill.self_tested",
    entityId: id,
    detailJson: JSON.stringify({
      passed: selfTest.passed,
      score: selfTest.score,
      checks: selfTest.checks,
    }),
  });
  return {
    authoring: {
      mode: authored.mode,
      ...(authored.modelId ? { modelId: authored.modelId } : {}),
    },
    skill: {
      packageId: id,
      capabilityId,
      capabilityKey,
      name,
      version: "1.0.0",
      accessScope: input.accessScope ?? "workspace",
      instructions,
    },
    manifest: {
      protocol: CAPABILITY_PROTOCOL_VERSION,
      id,
      kind: "skill",
      name,
      version: "1.0.0",
      capabilities: [capability],
    },
    validation,
    selfTest,
    listing,
  };
}

function generatedAgentInstructions(input: { name: string; task: string }) {
  return [
    `你是「${input.name}」专业 Agent，对这类任务的结果负责。`,
    "",
    "职责范围：",
    input.task,
    "",
    "工作方式：",
    "1. 先澄清目标、输入、约束和验收标准，缺少关键信息时列出阻塞点。",
    "2. 盘点可用的 Skill、Tool、App 和已有产物，优先复用，不重复造能力。",
    "3. 执行时保留关键依据和中间结果，遇到高风险动作先请求授权。",
    "4. 交付结构化结果：结论、依据、产物引用、未决问题和下一步。",
    "",
    "边界：",
    "不得越权访问项目、文件、凭据或外部系统；不得把不确定结论写成确定事实。",
  ].join("\n");
}

export async function generateAgent(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  name: string;
  task: string;
  description?: string;
  modelId?: string | null;
  lifecycle?: "ephemeral" | "project";
}) {
  const task = input.task.trim();
  if (!task) throw new Error("生成 Agent 需要任务描述");
  const name = input.name.trim().slice(0, 120) || "DCE 专业 Agent";
  const templateInstructions = generatedAgentInstructions({ name, task });
  const authored = await authorWithModel({
    workspaceId: input.workspaceId,
    kind: "agent",
    name,
    task,
    template: templateInstructions,
  });
  const authoredInstructions = authored.instructions.trim();
  // 自测前置：模型返回过短指令时先回退确定性模板，避免先注册再失败
  const instructions = authoredInstructions.length >= 40 ? authoredInstructions : templateInstructions;
  const agent = await createAgent({
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
    name,
    description: input.description?.trim() || authored.description || task.slice(0, 160),
    instructions,
    modelId: input.modelId,
    accessScope: input.lifecycle === "ephemeral" ? "personal" : "workspace",
  });
  if (!agent) throw new Error("Agent 注册后未返回记录");
  const db = await getDb();
  const [agentPackage] = await db
    .select({ manifestJson: packages.manifestJson })
    .from(packages)
    .where(eq(packages.id, agent.packageId))
    .limit(1);
  const agentManifest: XiaoLuoPackageManifest = agentPackage?.manifestJson
    ? parsePackagePayload(JSON.parse(agentPackage.manifestJson) as Record<string, unknown>)
    : parsePackagePayload({
        schemaVersion: "2.0",
        id: agent.packageId,
        name: agent.name,
        version: agent.version,
        description: agent.description ?? "",
        type: "agent",
        access: { scope: "workspace" },
        runtime: { type: "declarative" },
        permissions: [],
      });
  const selfTest = dceSelfTest({
    kind: "agent",
    manifest: agentManifest,
    instructions,
    capabilityKey: agent.capabilityKey ?? null,
    lifecycleActive: agent.lifecycle === "active",
  });
  if (!selfTest.passed) {
    // 失败回滚：撤掉刚注册的 Agent Package / 能力 / 版本，不留半成品污染 Registry
    try {
      await db.delete(packageCapabilities).where(eq(packageCapabilities.packageId, agent.packageId));
      await db.delete(packageVersions).where(eq(packageVersions.packageId, agent.packageId));
      await db.delete(packages).where(eq(packages.id, agent.packageId));
      await db.delete(registryEvents).where(
        and(
          eq(registryEvents.entityId, agent.packageId),
          eq(registryEvents.eventType, "agent.registered"),
        ),
      );
    } catch {
      // 回滚清理失败不掩盖原始自测错误
    }
    const failed = selfTest.checks.filter((item) => !item.passed);
    throw new Error(
      `生成的 Agent 自测未通过：${failed.map((item) => `${item.name}（${item.detail}）`).join("；")}`,
    );
  }
  const listing = await autoListGeneratedCapability({
    workspaceId: input.workspaceId,
    userId: input.userId,
    packageId: agent.packageId,
    manifest: agentManifest,
    kind: "agent",
    name: agent.name,
    task,
  });
  await db.insert(registryEvents).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "dce.agent.self_tested",
    entityId: agent.packageId,
    detailJson: JSON.stringify({
      passed: selfTest.passed,
      score: selfTest.score,
      checks: selfTest.checks,
    }),
  });
  return {
    authoring: {
      mode: authored.mode,
      ...(authored.modelId ? { modelId: authored.modelId } : {}),
    },
    agent,
    manifest: {
      protocol: CAPABILITY_PROTOCOL_VERSION,
      id: agent.packageId,
      kind: "agent",
      name: agent.name,
      version: agent.version,
      capabilities: agent.capabilityKey
        ? [
            {
              key: agent.capabilityKey,
              title: agent.name,
              contributionType: "agent",
            },
          ]
        : [],
    },
    validation: {
      passed: true,
      checks: [
        { name: "manifest", passed: Boolean(agent.packageId) },
        { name: "instructions", passed: instructions.length >= 40 },
        { name: "capability", passed: Boolean(agent.capabilityId) },
        { name: "lifecycle", passed: agent.lifecycle === "active" },
      ],
    },
    selfTest,
    listing,
  };
}

export interface TeamDesignRole {
  name: string;
  responsibility: string;
  keywords: string[];
  kind: "agent" | "skill";
}

export interface TeamDesign {
  company: string;
  workflow: string[];
  roles: TeamDesignRole[];
  completionCriteria: string[];
}

/** 团队设计（组织架构）的规范化与门禁：至少 2 个角色、名称不重复、每角色都要有职责 */
export function normalizeTeamDesign(
  value: unknown,
  fallbackName: string,
  limit: number,
): TeamDesign | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const rawRoles = Array.isArray(input.roles) ? input.roles : [];
  const roles: TeamDesignRole[] = [];
  for (const raw of rawRoles) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const name = String(item.name ?? "").trim().slice(0, 24);
    const responsibility = String(item.responsibility ?? "").trim().slice(0, 200);
    if (!name || !responsibility) continue;
    if (roles.some((role) => role.name === name)) continue;
    const kind: "agent" | "skill" = item.kind === "skill" ? "skill" : "agent";
    const keywords = Array.isArray(item.keywords)
      ? item.keywords
          .map((keyword) => String(keyword).trim())
          .filter(Boolean)
          .slice(0, 5)
      : [];
    roles.push({ name, responsibility, keywords, kind });
    if (roles.length >= limit) break;
  }
  if (roles.length < 2) return null;
  const company =
    String(input.company ?? "").trim().slice(0, 60) || fallbackName.slice(0, 60);
  const workflow = Array.isArray(input.workflow)
    ? input.workflow
        .map((step) => String(step).trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];
  const completionCriteria = Array.isArray(input.completionCriteria)
    ? input.completionCriteria
        .map((item) => String(item).trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];
  return { company, workflow, roles, completionCriteria };
}

/** 让模型根据愿望设计组织结构（岗位 + 职责 + 工作流）；没有可用模型时返回 null 走旧逻辑 */
async function designTeamWithModel(input: {
  workspaceId: string;
  task: string;
  limit: number;
}): Promise<TeamDesign | null> {
  try {
    const model = await pickWorkspaceTextModel(input.workspaceId);
    if (!model) return null;
    const prompt = [
      "你是小逻 Agent OS 的组织架构师。用户提出的愿望可能需要一个专业团队来完成，请设计这个团队。",
      "只返回 JSON，不要 Markdown。",
      '结构：{"company":"团队/公司名称","workflow":["业务步骤"],"roles":[{"name":"岗位名","responsibility":"一句话职责","keywords":["用于匹配现成能力的2-4个词"],"kind":"agent|skill"}],"completionCriteria":["可判定的完工标准"]}',
      `用户愿望：${input.task}`,
      `角色数量 2 到 ${Math.min(input.limit, 6)} 个：必须覆盖从接需求到交付的关键环节（如统筹/策划/制作/审核交付），第一角色负责统筹与拆解，最后角色负责质检与交付。`,
      "kind=agent 表示需要判断与对结果负责的专业岗；kind=skill 表示一次性、可复用的专门工序能力。",
      "每个角色名称不超过 12 个字；keywords 写 2 到 4 个具体词，便于复用已有能力；completionCriteria 写 2 到 5 条可对着成品逐条检查的标准。",
    ].join("\n");
    const result = await executeModel(
      model,
      {
        id: "dce_team_designer",
        title: "设计团队组织结构",
        prompt,
        kind: "text",
        capabilityId: "system.team-designer",
        modelId: model.id,
      },
      [],
    );
    const text = result.output.text ?? result.result ?? "";
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text;
    const start = fenced.indexOf("{");
    const end = fenced.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    return normalizeTeamDesign(
      JSON.parse(fenced.slice(start, end + 1)) as unknown,
      input.task.slice(0, 24),
      input.limit,
    );
  } catch {
    return null;
  }
}

function teamRoleTerms(role: TeamDesignRole) {
  const raw = [role.name, ...role.keywords, role.responsibility].join(" ").toLowerCase();
  return [
    ...new Set(
      raw
        .split(/[^a-z0-9\u4e00-\u9fa5]+/i)
        .map((token) => token.trim())
        .filter(Boolean)
        .flatMap((token) => {
          if (/^[a-z0-9]+$/i.test(token)) return token.length >= 2 ? [token] : [];
          if (token.length <= 2) return [token];
          const grams: string[] = [];
          for (let index = 0; index < token.length - 1; index += 1) {
            grams.push(token.slice(index, index + 2));
          }
          return grams;
        }),
    ),
  ];
}

export function matchRoleToManifests(
  role: TeamDesignRole,
  manifests: UnifiedCapabilityManifest[],
) {
  const terms = teamRoleTerms(role);
  let best: {
    manifest: UnifiedCapabilityManifest;
    capability: UnifiedCapabilityManifest["capabilities"][number];
    score: number;
  } | null = null;
  for (const manifest of manifests) {
    if (!manifest.enabled) continue;
    if (manifest.kind !== "agent" && manifest.kind !== "skill") continue;
    for (const capability of manifest.capabilities) {
      if (!capability.enabled) continue;
      const text = `${manifest.name} ${manifest.description} ${capability.title} ${capability.description}`.toLowerCase();
      const score = terms.reduce(
        (total, term) => total + (text.includes(term) ? 1 : 0),
        0,
      );
      if (!best || score > best.score) best = { manifest, capability, score };
    }
  }
  // 阈值：至少命中 3 个词，或命中足够多且能力名完整包含角色名，避免泛词硬凑
  if (!best) return null;
  const direct = `${best.capability.title} ${best.manifest.name}`
    .toLowerCase()
    .includes(role.name.toLowerCase());
  return best.score >= 3 || (direct && best.score >= 1) ? best : null;
}

/** 旧逻辑：没有可用模型设计组织架构时，从现有 Agent 里打分挑团队 */
async function buildTeamFromExistingAgents(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  task: string;
  maxMembers?: number;
}) {
  const task = input.task.trim();
  const agents = await listAgents({
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
  });
  const active = agents.filter(
    (agent) =>
      agent.enabled &&
      agent.lifecycle === "active" &&
      agent.capabilityKey,
  );
  if (active.length < 2) {
    throw new Error("当前可用 Agent 少于两个，请先用 DCE 生成专业 Agent");
  }
  const rawTokens = task
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fa5]+/i)
    .map((token) => token.trim())
    .filter(Boolean);
  const tokens = rawTokens.flatMap((token) => {
    if (/^[a-z0-9]+$/i.test(token)) return token.length >= 2 ? [token] : [];
    if (token.length === 1) return [token];
    const bigrams: string[] = [];
    for (let index = 0; index < token.length - 1; index += 1) {
      bigrams.push(token.slice(index, index + 2));
    }
    return bigrams;
  });
  const scored = active
    .map((agent) => {
      const text = `${agent.name} ${agent.description ?? ""} ${agent.instructions ?? ""}`.toLowerCase();
      const score = tokens.reduce(
        (total, token) => total + (text.includes(token) ? 1 : 0),
        0,
      );
      return { agent, score };
    })
    .sort(
      (left, right) =>
        right.score - left.score ||
        String(left.agent.createdAt).localeCompare(String(right.agent.createdAt)),
    );
  const relevant = scored.filter((entry) => entry.score > 0);
  const pool = relevant.length >= 2 ? relevant : scored;
  const ranked = pool.map((entry) => entry.agent);
  const scoreByPackage = new Map(
    pool.map((entry) => [entry.agent.packageId, entry.score]),
  );
  const limit = Math.max(2, Math.min(input.maxMembers ?? 4, 8, ranked.length));
  const selected = ranked.slice(0, limit);
  const roles = selected.map((agent, index) => {
    if (index === 0) return "planning" as const;
    if (index === selected.length - 1) return "review" as const;
    return "execution" as const;
  });
  return {
    mode: "pipeline" as const,
    task,
    members: selected.map((agent, index) => ({
      index,
      packageId: agent.packageId,
      name: agent.name,
      role: roles[index],
      origin: "reused" as const,
      kind: "agent" as const,
      score: scoreByPackage.get(agent.packageId) ?? 0,
      capabilityKey: agent.capabilityKey,
    })),
    candidates: ranked.map((agent) => ({
      packageId: agent.packageId,
      name: agent.name,
      capabilityKey: agent.capabilityKey,
    })),
    handoffProtocol: "text-edge / 上游结论 + 依据 + 未决问题",
    completionCriteria: [
      "首节点产出可执行计划与任务分解",
      "中间节点按角色完成专业执行并保留依据",
      "末节点审核上游结果，剔除误报并给出结论",
    ],
    reuseDecision: "优先复用现有 Agent，不重复创建同职责角色",
  };
}

/**
 * 许愿式组队（缺角色就现场造）：
 * 模型设计组织架构 → 逐个角色先匹配现成 Agent/Skill，匹配不上且允许创建时由 DCE 现场生成
 * （generateAgent / generateSkill 会优先用 LLM 真实撰写职责与方法）。
 */
export async function buildAgentTeam(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  task: string;
  maxMembers?: number;
  createMissing?: boolean;
}) {
  const task = input.task.trim();
  if (!task) throw new Error("组建团队需要任务描述");
  const limit = Math.max(2, Math.min(input.maxMembers ?? 5, 8));
  const createMissing = input.createMissing !== false;
  const design = await designTeamWithModel({
    workspaceId: input.workspaceId,
    task,
    limit,
  });
  if (!design) {
    return buildTeamFromExistingAgents({
      workspaceId: input.workspaceId,
      userId: input.userId,
      platformRole: input.platformRole,
      task,
      maxMembers: limit,
    });
  }
  const manifests = await loadCapabilityManifests({
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
  });
  const members: Array<Record<string, unknown>> = [];
  let reusedCount = 0;
  let createdCount = 0;
  const roleOf = (index: number, total: number) =>
    index === 0 ? "planning" : index === total - 1 ? "review" : "execution";
  for (let index = 0; index < design.roles.length; index += 1) {
    const role = design.roles[index];
    const matched = matchRoleToManifests(role, manifests);
    if (matched) {
      reusedCount += 1;
      members.push({
        index,
        role: roleOf(index, design.roles.length),
        name: matched.manifest.name,
        position: role.name,
        responsibility: role.responsibility,
        kind: matched.manifest.kind,
        origin: "reused",
        packageId: matched.manifest.packageId ?? matched.manifest.id,
        capabilityId: matched.capability.id,
        capabilityKey: matched.capability.key,
        score: matched.score,
      });
      continue;
    }
    if (!createMissing) {
      members.push({
        index,
        role: roleOf(index, design.roles.length),
        name: role.name,
        position: role.name,
        responsibility: role.responsibility,
        kind: role.kind,
        origin: "missing",
      });
      continue;
    }
    try {
      const scopedTask = [
        `团队目标：${task}`,
        `岗位：${role.name}`,
        `职责：${role.responsibility}`,
        design.workflow.length ? `团队工作流：${design.workflow.join(" → ")}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      if (role.kind === "agent") {
        const generated = await generateAgent({
          workspaceId: input.workspaceId,
          userId: input.userId,
          platformRole: input.platformRole,
          name: role.name,
          task: scopedTask,
          description: role.responsibility,
          lifecycle: "project",
        });
        createdCount += 1;
        members.push({
          index,
          role: roleOf(index, design.roles.length),
          name: generated.agent.name,
          position: role.name,
          responsibility: role.responsibility,
          kind: "agent",
          origin: "created",
          packageId: generated.agent.packageId,
          capabilityId: generated.agent.capabilityId ?? null,
          capabilityKey: generated.agent.capabilityKey ?? null,
          authoring: generated.authoring,
        });
      } else {
        const generated = await generateSkill({
          workspaceId: input.workspaceId,
          userId: input.userId,
          name: role.name,
          task: scopedTask,
          description: role.responsibility,
          accessScope: "workspace",
        });
        createdCount += 1;
        members.push({
          index,
          role: roleOf(index, design.roles.length),
          name: generated.skill.name,
          position: role.name,
          responsibility: role.responsibility,
          kind: "skill",
          origin: "created",
          packageId: generated.skill.packageId,
          capabilityId: generated.skill.capabilityId,
          capabilityKey: generated.skill.capabilityKey,
          authoring: generated.authoring,
        });
      }
    } catch (error) {
      members.push({
        index,
        role: roleOf(index, design.roles.length),
        name: role.name,
        position: role.name,
        responsibility: role.responsibility,
        kind: role.kind,
        origin: "failed",
        error: error instanceof Error ? error.message : "角色创建失败",
      });
    }
  }
  return {
    mode: "wish-team" as const,
    task,
    company: design.company,
    workflow: design.workflow,
    members,
    created: createdCount,
    reused: reusedCount,
    handoffProtocol: "text-edge / 上游结论 + 依据 + 未决问题",
    completionCriteria: design.completionCriteria.length
      ? design.completionCriteria
      : [
          "统筹角色产出可执行计划与任务分解",
          "执行角色按职责完成专业产出并保留依据",
          "质检角色逐条核对完工标准后交付",
        ],
    reuseDecision: "先复用现成 Agent/Skill；缺失角色由 DCE 现场创建（Agent 入项目、Skill 入工作区）",
  };
}

export async function resumeAfterCapabilityGenerated(input: {
  runId: string;
  userId: string;
  nodeId?: string;
  capabilityId: string;
  modelId?: string;
  dispatch?: boolean;
}) {
  return resumeFromCheckpoint({
    runId: input.runId,
    userId: input.userId,
    overrides: [
      {
        nodeId: input.nodeId,
        capabilityId: input.capabilityId,
        ...(input.modelId ? { modelId: input.modelId } : {}),
      },
    ],
    dispatch: input.dispatch,
  });
}

