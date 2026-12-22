/**
 * P2 — Agent Runtime 最小实现。
 *
 * Agent 以 Package(type=agent) 持久化，生命周期复用 Package 的 enabled /
 * lifecycleState / healthStatus；执行复用 Kernel Run，因此 Agent 自带运行记录、
 * 状态、事件、重试和审计，不再只是对话内的角色提示词。
 */

import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { getDb } from "../../db";
import {
  kernelRuns,
  kernelTasks,
  modelConnections,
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
import {
  canAccessRegistryResource,
  modelAccessScope,
  packageAccessScope,
} from "./registry-access";
import { sharedModelWorkspaceIds } from "./organization-workspaces";
import { createKernelRun } from "./kernel-run-create";
import type { CanvasEdge, CanvasNode, NodeKind } from "../types";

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
  const ascii = value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  return ascii || "worker";
}

function agentPackageId(name: string) {
  return `agent.${slug(name)}.${Date.now().toString(36)}`;
}

function agentCapabilityId(packageId: string) {
  return `${packageId}.run`;
}

function readAgentConfig(manifest: XiaoLuoPackageManifest | null) {
  return manifest?.agent ?? null;
}

function textInputSchema(instructions: string) {
  return {
    type: "object",
    properties: {
      task: {
        type: "string",
        title: "任务",
        description: "交给 Agent 执行的任务描述",
      },
      context: {
        type: "string",
        title: "上下文",
        description: "可选的项目、文件或约束信息",
      },
    },
    required: ["task"],
    "x-xiaoluo-instructions": instructions,
  };
}

function agentOutputSchema() {
  return {
    type: "object",
    properties: {
      result: { type: "string" },
      artifacts: {
        type: "array",
        items: { type: "string" },
      },
    },
  };
}

async function accessiblePackages(
  workspaceId: string,
  userId: string,
  platformRole: "system_admin" | "user",
) {
  const db = await getDb();
  const rows = await db
    .select()
    .from(packages)
    .where(
      and(
        eq(packages.packageType, "agent"),
        packageAvailableToUser(workspaceId, userId),
        ne(packages.lifecycleState, "uninstalled"),
      ),
    )
    .orderBy(desc(packages.updatedAt));
  return rows.filter((row) => {
    const manifest = parseJson<XiaoLuoPackageManifest | null>(
      row.manifestJson,
      null,
    );
    return canAccessRegistryResource({
      scope: packageAccessScope(manifest),
      createdBy: row.createdBy,
      userId,
      platformRole,
    });
  });
}

export async function listAgents(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
}) {
  const rows = await accessiblePackages(
    input.workspaceId,
    input.userId,
    input.platformRole,
  );
  if (!rows.length) return [];
  const db = await getDb();
  const capabilities = await db
    .select()
    .from(packageCapabilities)
    .where(
      inArray(
        packageCapabilities.packageId,
        rows.map((row) => row.id),
      ),
    );
  const capabilityByPackage = new Map<string, CapabilityRow>();
  for (const capability of capabilities) {
    if (capability.contributionType === "agent") {
      capabilityByPackage.set(capability.packageId, capability);
    }
  }
  return rows.map((row) => {
    const manifest = parseJson<XiaoLuoPackageManifest | null>(
      row.manifestJson,
      null,
    );
    const config = readAgentConfig(manifest);
    const capability = capabilityByPackage.get(row.id);
    return {
      packageId: row.id,
      name: row.name,
      version: row.version,
      description: row.description,
      enabled: row.enabled,
      lifecycle: row.lifecycleState,
      health: row.healthStatus,
      trust: row.trustState,
      capabilityId: capability?.id ?? null,
      capabilityKey: capability?.capabilityKey ?? null,
      capabilityTitle: capability?.title ?? null,
      instructions: config?.instructions ?? "",
      modelId: config?.modelId ?? null,
      skillCapabilityId: config?.skillCapabilityId ?? null,
      createdAt: row.installedAt ?? row.updatedAt,
      updatedAt: row.updatedAt,
    };
  });
}

export async function createAgent(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  name: string;
  description?: string;
  instructions: string;
  modelId?: string | null;
  skillCapabilityId?: string | null;
  accessScope?: "personal" | "workspace";
}) {
  const name = input.name.trim().slice(0, 120);
  const instructions = input.instructions.trim().slice(0, 8000);
  if (!name) throw new Error("Agent 名称不能为空");
  if (!instructions) throw new Error("Agent 指令不能为空");
  const id = agentPackageId(name);
  const capabilityKey = agentCapabilityId(id);
  const manifest = parsePackagePayload({
    schemaVersion: "2.0",
    id,
    name,
    version: "1.0.0",
    description: input.description?.trim() || instructions.slice(0, 160),
    type: "agent",
    access: { scope: input.accessScope ?? "workspace" },
    runtime: { type: "declarative" },
    permissions: [],
    contributes: {
      agents: [
        {
          id: capabilityKey,
          title: name,
          description: input.description?.trim() || instructions.slice(0, 160),
          modality: "text",
          inputSchema: textInputSchema(instructions),
          outputSchema: agentOutputSchema(),
          executionMode: "model",
          modelRequirements: { required: true },
        },
      ],
    },
    agent: {
      instructions,
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.skillCapabilityId
        ? { skillCapabilityId: input.skillCapabilityId }
        : {}),
      memoryScope: "project",
      maxSteps: 40,
      evaluator: { mode: "text", criteria: "输出必须直接回应任务目标" },
    },
  });
  const manifestJson = canonicalPackageManifest(manifest);
  const integritySha256 = packageManifestSha256(manifestJson);
  const db = await getDb();
  const now = mysqlNow();
  const capability = manifest.contributes?.agents?.[0];
  if (!capability) throw new Error("Agent Manifest 缺少能力项");

  await db.insert(packages).values({
    id,
    packageKey: id,
    workspaceId: input.workspaceId,
    createdBy: input.userId,
    name,
    version: "1.0.0",
    description: manifest.description ?? "",
    packageType: "agent",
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
  await db.insert(packageCapabilities).values({
    id: crypto.randomUUID(),
    capabilityKey,
    packageId: id,
    title: capability.title,
    description: capability.description ?? "",
    modality: "text",
    contributionType: "agent",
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
  await Promise.all([
    db.insert(packageVersions).values({
      id: crypto.randomUUID(),
      packageId: id,
      version: "1.0.0",
      manifestJson,
      permissionsJson: "[]",
      integritySha256,
      installedBy: input.userId,
      installedAt: now,
    }),
    db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      eventType: "agent.registered",
      entityId: id,
      detailJson: JSON.stringify({
        name,
        capabilityKey,
        modelId: input.modelId ?? null,
      }),
    }),
  ]);
  return listAgents(input).then((agents) =>
    agents.find((agent) => agent.packageId === id),
  );
}

async function getAgent(
  packageId: string,
  workspaceId: string,
  userId: string,
  platformRole: "system_admin" | "user",
) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(packages)
    .where(
      and(
        eq(packages.id, packageId),
        eq(packages.packageType, "agent"),
        packageAvailableToUser(workspaceId, userId),
      ),
    )
    .limit(1);
  if (!row) throw new Error("Agent 不存在或当前账号不可用");
  const manifest = parseJson<XiaoLuoPackageManifest | null>(
    row.manifestJson,
    null,
  );
  if (
    !canAccessRegistryResource({
      scope: packageAccessScope(manifest),
      createdBy: row.createdBy,
      userId,
      platformRole,
    })
  ) {
    throw new Error("没有访问该 Agent 的权限");
  }
  const [capability] = await db
    .select()
    .from(packageCapabilities)
    .where(
      and(
        eq(packageCapabilities.packageId, row.id),
        eq(packageCapabilities.contributionType, "agent"),
      ),
    )
    .limit(1);
  return { row, manifest, capability, config: readAgentConfig(manifest) };
}

export async function setAgentEnabled(input: {
  packageId: string;
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  enabled: boolean;
}) {
  const agent = await getAgent(
    input.packageId,
    input.workspaceId,
    input.userId,
    input.platformRole,
  );
  const db = await getDb();
  const now = mysqlNow();
  await db
    .update(packages)
    .set({
      enabled: input.enabled,
      lifecycleState: input.enabled ? "active" : "disabled",
      healthStatus: input.enabled ? "healthy" : "stopped",
      updatedAt: now,
    })
    .where(eq(packages.id, input.packageId));
  await db.insert(registryEvents).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: input.enabled ? "agent.started" : "agent.stopped",
    entityId: input.packageId,
    detailJson: "{}",
  });
  return listAgents({
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
  }).then((agents) =>
    agents.find((candidate) => candidate.packageId === input.packageId),
  );
}

async function resolveModel(input: {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  requestedId?: string | null;
}) {
  const db = await getDb();
  const workspaceIds = await sharedModelWorkspaceIds(
    input.workspaceId,
    input.userId,
  );
  const rows = await db
    .select()
    .from(modelConnections)
    .where(
      and(
        inArray(modelConnections.workspaceId, workspaceIds),
        eq(modelConnections.enabled, true),
      ),
    )
    .orderBy(modelConnections.priority);
  const candidate = rows.find((row) => {
    if (input.requestedId && row.id !== input.requestedId) return false;
    const modalities = parseJson<NodeKind[]>(row.modalitiesJson, []);
    if (!modalities.includes("text")) return false;
    const uiSchema = parseJson<Record<string, unknown>>(row.uiSchemaJson, {});
    return canAccessRegistryResource({
      scope: modelAccessScope(uiSchema),
      createdBy: row.createdBy,
      userId: input.userId,
      platformRole: input.platformRole,
    });
  });
  if (!candidate) {
    throw new Error(
      input.requestedId
        ? "Agent 指定的模型不可用，请检查模型是否启用且支持文本"
        : "没有可用的文本模型，请先在设置中启用一个模型",
    );
  }
  return candidate;
}

export async function runAgentTeam(input: {
  packageIds: string[];
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  task: string;
  context?: string;
  modelId?: string | null;
  mode?: "pipeline" | "parallel";
}) {
  const ids = [...new Set(input.packageIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length < 2 || ids.length > 8) {
    throw new Error("Agent 团队需要 2–8 个不同的 Agent");
  }
  const task = input.task.trim();
  if (!task) throw new Error("团队任务不能为空");
  const members = await Promise.all(
    ids.map(async (packageId) => {
      const agent = await getAgent(
        packageId,
        input.workspaceId,
        input.userId,
        input.platformRole,
      );
      if (!agent.row.enabled) throw new Error(`Agent「${agent.row.name}」已停止`);
      if (!agent.capability) throw new Error(`Agent「${agent.row.name}」缺少运行能力`);
      const model = await resolveModel({
        workspaceId: input.workspaceId,
        userId: input.userId,
        platformRole: input.platformRole,
        requestedId: input.modelId ?? agent.config?.modelId ?? null,
      });
      return { agent, model };
    }),
  );
  const teamMode = input.mode ?? "pipeline";
  // 团队协作看板：把每个成员的分工、上下游交接与共享上下文固定进运行元数据，运行历史可直接复盘
  const teamRoles = members.map((member, index) => ({
    index,
    packageId: member.agent.row.id,
    name: member.agent.row.name,
    role:
      index === 0
        ? ("planning" as const)
        : index === members.length - 1
          ? ("review" as const)
          : ("execution" as const),
    modelId: member.model.id,
    handoffFrom:
      teamMode === "pipeline" && index > 0 ? members[index - 1].agent.row.name : null,
    handoffTo:
      teamMode === "pipeline" && index < members.length - 1 ? members[index + 1].agent.row.name : null,
  }));
  const teamBoard = [
    ...teamRoles.map((role) => ({
      kind: "assign" as const,
      from: "coordinator" as const,
      to: role.name,
      text: `${role.name} · ${role.role}`,
    })),
    ...(teamMode === "pipeline"
      ? teamRoles.slice(1).map((role) => ({
          kind: "handoff" as const,
          from: teamRoles[role.index - 1].name,
          to: role.name,
          text: `上游 ${teamRoles[role.index - 1].name} 输出交接给 ${role.name}`,
        }))
      : [
          {
            kind: "handoff" as const,
            from: "并行分支",
            to: "汇总裁决",
            text: "并行分支全部完成后，由内置汇总/冲突裁决节点统一对齐与定稿",
          },
        ]),
  ];
  const memberNodes: CanvasNode[] = members.map((member, index) => {
    const teamRole = teamRoles[index].role;
    const role = "execution";
    const instructions =
      member.agent.config?.instructions?.trim() ||
      member.agent.row.description ||
      "你是专业 Agent，请直接完成用户任务并输出结果。";
    const prompt = [
      `【团队角色】第 ${index + 1}/${members.length} 位 · ${teamRole}`,
      instructions,
      "",
      "【团队任务】",
      task,
      input.context?.trim() ? `\n【共享上下文】\n${input.context.trim()}` : "",
      index > 0 && (input.mode ?? "pipeline") === "pipeline"
        ? "\n【上游交接】\n阅读上游节点输出，在其基础上继续；不要重复已完成工作。"
        : index > 0
          ? "\n【并行分支】\n独立完成本角色任务，不等待其他分支；结论由协调者汇总。"
          : "\n【起点】\n先给出可执行计划，再产出本节点结果。",
      "",
      "【输出要求】",
      "输出结论、依据、产物或交接说明；缺少必要信息时明确列出阻塞点。",
    ]
      .filter(Boolean)
      .join("\n");
    return {
      id: `agent.team.${index + 1}`,
      title: `${member.agent.row.name} · ${teamRole}`,
      prompt,
      kind: "text",
      role,
      capabilityId: member.agent.capability!.id,
      modelId: member.model.id,
      status: "waiting",
      x: index * 320,
      y: 0,
      parameters: {
        agentPackageId: member.agent.row.id,
        agentRun: true,
        agentTeamIndex: index,
        agentTeamRole: teamRole,
        agentInstructions: instructions,
      },
    };
  });
  // 并行团队内置最终汇总/冲突裁决节点：所有并行分支完成后汇入，主持人按证据定稿、显式裁决冲突
  const summaryNode: CanvasNode | null =
    teamMode === "parallel"
      ? {
          id: "agent.team.summary",
          title: "团队汇总与冲突裁决",
          prompt: [
            "【团队角色】最终汇总与冲突裁决节点",
            "你负责汇总所有并行分支的结论并产出最终交付物。",
            "",
            "【团队任务】",
            task,
            input.context?.trim() ? `\n【共享上下文】\n${input.context.trim()}` : "",
            "",
            "【汇总规则】",
            "1. 逐条读取所有并行分支输出，提取共识结论与可复用产物；",
            "2. 分支之间冲突时按证据充分度、可验证性与风险约束裁决，并写清冲突双方与裁决理由，不得含糊折中；",
            "3. 补齐遗漏与重复内容，保留少数派风险提示；",
            "4. 直接输出面向用户的最终结果，不要罗列流水账。",
          ]
            .filter(Boolean)
            .join("\n"),
          kind: "text",
          role: "execution",
          capabilityId: members[0].agent.capability!.id,
          modelId: members[0].model.id,
          status: "waiting",
          x: members.length * 320,
          y: 0,
          parameters: {
            agentPackageId: members[0].agent.row.id,
            agentRun: true,
            agentTeamIndex: members.length,
            agentTeamRole: "synthesis",
            agentTeamSummary: true,
            agentInstructions: "你是并行团队的内置最终汇总与冲突裁决节点。",
          },
        }
      : null;
  const nodes: CanvasNode[] = summaryNode ? [...memberNodes, summaryNode] : memberNodes;
  const edges: CanvasEdge[] =
    teamMode === "pipeline"
      ? nodes.slice(1).map((node, index) => ({
          id: `agent.team.edge.${index + 1}`,
          source: nodes[index].id,
          target: node.id,
          sourcePort: "out",
          targetPort: "in",
          dataType: "text",
        }))
      : summaryNode
        ? memberNodes.map((node, index) => ({
            id: `agent.team.edge.branch.${index + 1}`,
            source: node.id,
            target: summaryNode.id,
            sourcePort: "out",
            targetPort: "in",
            dataType: "text",
          }))
        : [];
  const created = await createKernelRun({
    workspaceId: input.workspaceId,
    userId: input.userId,
    canvasId: null,
    idempotencyKey: `agent-team:${ids.join(",")}:${crypto.randomUUID()}`,
    nodes,
    edges,
    metadata: {
      kind: "agent-team-run",
      teamMode,
      teamAgentPackageIds: ids,
      teamAgentNames: members.map((member) => member.agent.row.name),
      teamRoles,
      teamBoard,
      memberCount: members.length,
      ...(summaryNode
        ? {
            teamSummaryNodeId: summaryNode.id,
            teamSummary: {
              nodeId: summaryNode.id,
              role: "synthesis",
              sourceNodeIds: memberNodes.map((node) => node.id),
            },
          }
        : {}),
    },
  });
  return {
    runId: created.runId,
    status: created.status,
    queued: true,
    mode: teamMode,
    teamBoard,
    team: members.map((member, index) => ({
      index,
      packageId: member.agent.row.id,
      name: member.agent.row.name,
      role:
        index === 0
          ? "planning"
          : index === members.length - 1
            ? "review"
            : "execution",
      modelId: member.model.id,
      capabilityId: member.agent.capability!.id,
    })),
  };
}

export async function listAgentRuns(input: {
  workspaceId: string;
  userId: string;
  agentPackageId?: string;
  limit?: number;
}) {
  const db = await getDb();
  const rows = await db
    .select({
      id: kernelRuns.id,
      status: kernelRuns.status,
      graphJson: kernelRuns.graphJson,
      error: kernelRuns.error,
      createdAt: kernelRuns.createdAt,
      startedAt: kernelRuns.startedAt,
      completedAt: kernelRuns.completedAt,
    })
    .from(kernelRuns)
    .where(
      and(
        eq(kernelRuns.workspaceId, input.workspaceId),
        eq(kernelRuns.createdBy, input.userId),
      ),
    )
    .orderBy(desc(kernelRuns.createdAt))
    .limit(Math.min(Math.max(input.limit ?? 30, 1), 100));
  const agentRuns = rows
    .map((row) => {
      const graph = parseJson<{
        metadata?: Record<string, unknown>;
      }>(row.graphJson, {});
      const metadata = graph.metadata ?? {};
      if (
        metadata.kind !== "agent-run" &&
        metadata.kind !== "agent-team-run"
      ) {
        return null;
      }
      if (
        input.agentPackageId &&
        metadata.agentPackageId !== input.agentPackageId &&
        !(Array.isArray(metadata.teamAgentPackageIds) &&
          metadata.teamAgentPackageIds.includes(input.agentPackageId))
      ) {
        return null;
      }
      return {
        runId: row.id,
        kind: metadata.kind as string,
        status: row.status,
        error: row.error,
        agentPackageId: (metadata.agentPackageId as string | undefined) ?? null,
        agentName: (metadata.agentName as string | undefined) ?? null,
        teamAgentPackageIds:
          (metadata.teamAgentPackageIds as string[] | undefined) ?? [],
        teamAgentNames:
          (metadata.teamAgentNames as string[] | undefined) ?? [],
        teamMode: (metadata.teamMode as string | undefined) ?? null,
        teamRoles:
          (metadata.teamRoles as Array<{ index: number; name: string; role: string; handoffFrom: string | null; handoffTo: string | null }> | undefined) ?? [],
        teamBoard:
          (metadata.teamBoard as Array<{ kind: string; from: string; to: string; text: string }> | undefined) ?? [],
        createdAt: row.createdAt,
        startedAt: row.startedAt,
        completedAt: row.completedAt,
      };
    })
    .filter((run): run is NonNullable<typeof run> => Boolean(run));
  if (!agentRuns.length) return [];
  const tasks = await db
    .select({
      runId: kernelTasks.runId,
      nodeId: kernelTasks.nodeId,
      status: kernelTasks.status,
      executor: kernelTasks.executor,
    })
    .from(kernelTasks)
    .where(inArray(kernelTasks.runId, agentRuns.map((run) => run.runId)));
  const tasksByRun = new Map<string, typeof tasks>();
  for (const task of tasks) {
    const list = tasksByRun.get(task.runId) ?? [];
    list.push(task);
    tasksByRun.set(task.runId, list);
  }
  return agentRuns.map((run) => ({
    ...run,
    nodes: (tasksByRun.get(run.runId) ?? []).map((task) => ({
      nodeId: task.nodeId,
      status: task.status,
      executor: task.executor,
    })),
  }));
}

export async function runAgent(input: {
  packageId: string;
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  task: string;
  modelId?: string | null;
  context?: string;
}) {
  const agent = await getAgent(
    input.packageId,
    input.workspaceId,
    input.userId,
    input.platformRole,
  );
  if (!agent.row.enabled) {
    throw new Error("Agent 已停止，请先启动");
  }
  if (!agent.capability) throw new Error("Agent 缺少运行能力");
  const task = input.task.trim();
  if (!task) throw new Error("任务不能为空");
  const model = await resolveModel({
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
    requestedId: input.modelId ?? agent.config?.modelId ?? null,
  });
  const instructions =
    agent.config?.instructions?.trim() ||
    agent.row.description ||
    "你是专业 Agent，请直接完成用户任务并输出结果。";
  const prompt = [
    "【Agent 角色】",
    instructions,
    "",
    "【任务】",
    task,
    input.context?.trim() ? `\n【上下文】\n${input.context.trim()}` : "",
    "",
    "【输出要求】",
    "直接给出可交付结果；如果缺少必要信息，明确列出阻塞点，不要编造。",
  ]
    .filter(Boolean)
    .join("\n");
  const node: CanvasNode = {
    id: "agent.run",
    title: agent.row.name,
    prompt,
    kind: "text",
    role: "execution",
    capabilityId: agent.capability.id,
    modelId: model.id,
    status: "waiting",
    x: 0,
    y: 0,
    parameters: {
      agentPackageId: agent.row.id,
      agentRun: true,
      agentInstructions: instructions,
    },
  };
  const edges: CanvasEdge[] = [];
  const created = await createKernelRun({
    workspaceId: input.workspaceId,
    userId: input.userId,
    canvasId: null,
    idempotencyKey: `agent:${agent.row.id}:${crypto.randomUUID()}`,
    nodes: [node],
    edges,
    metadata: {
      kind: "agent-run",
      agentPackageId: agent.row.id,
      agentName: agent.row.name,
      capabilityId: agent.capability.id,
      modelId: model.id,
    },
  });
  return {
    runId: created.runId,
    status: created.status,
    dispatched: null,
    queued: true,
    agent: {
      packageId: agent.row.id,
      name: agent.row.name,
      modelId: model.id,
      capabilityId: agent.capability.id,
    },
  };
}
