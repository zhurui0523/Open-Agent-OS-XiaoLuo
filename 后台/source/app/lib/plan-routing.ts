/**
 * 任务入口自动路由：计划任务 → Agent Router → 无匹配则 DCE 补能力。
 *
 * 设计原则：
 * 1. 先复用：名称/能力/意图必须有信号，不允许“所有 Agent 都有一点分”就硬选。
 * 2. 缺则补：只有 DCE 明确判定 create_skill / create_agent 时才自动创建，
 *    且默认 personal / ephemeral，不污染全局能力库。
 * 3. 可审计：每个任务保留命中分数、理由、新建类型和 packageId。
 */

import { generateAgent, generateSkill, analyzeCapabilityGap, loadCapabilityManifests } from "./dce";
import { routeAgent } from "./agent-router";
import type { IntentPlan, PlanTask, PlanTaskRouting } from "../types";

// P0 闭环最多 5 个；七站重建流水线需要 7 个，留 1 个余量。
const MAX_AUTO_CREATE_PER_PLAN = 8;

function routeIntent(plan: IntentPlan, task: PlanTask) {
  return [
    `目标：${plan.goal}`,
    `任务：${task.title}`,
    `能力：${task.capability}`,
    task.parameters ? `参数：${JSON.stringify(task.parameters).slice(0, 800)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function generatedName(task: PlanTask) {
  const title = task.title.trim().slice(0, 60);
  if (title) return title;
  return task.capability.trim().slice(0, 60) || "任务专业能力";
}

function isRebuildTask(task: PlanTask) {
  return task.parameters?.pipelineKind === "rebuild";
}

/**
 * 重建七站各有固定产物与门槛，不能靠泛词复用别的专业能力。
 * 只有能力名与本站声明的 capability 完全一致时才允许复用；
 * 否则交给 DCE 新建这一站自己的 Skill。
 */
function exactRebuildCapability(
  task: PlanTask,
  candidate: { name?: string | null; capabilityTitle?: string | null },
) {
  if (!isRebuildTask(task)) return true;
  const target = (task.title.trim() || task.capability.trim()).slice(0, 180);
  return [candidate.name, candidate.capabilityTitle]
    .map((value) => value?.trim())
    .some((value) => value === target);
}

function attach(
  task: PlanTask,
  input: {
    capabilityId?: string | null;
    capabilityName?: string | null;
    agentPackageId?: string | null;
    agentName?: string | null;
    routing: PlanTaskRouting;
  },
): PlanTask {
  return {
    ...task,
    ...(input.capabilityId ? { capabilityId: input.capabilityId } : {}),
    ...(input.agentPackageId ? { agentPackageId: input.agentPackageId } : {}),
    ...(input.agentName ? { agentName: input.agentName } : {}),
    ...(input.capabilityName ? { capability: input.capabilityName.slice(0, 180) } : {}),
    routing: input.routing,
  };
}

export interface TeamRoutingMember {
  name?: string;
  position?: string;
  kind?: string;
  responsibility?: string;
  packageId?: string;
  capabilityId?: string | null;
}

/**
 * 愿望组队后，任务优先派给团队里岗位名/职责最对口的成员：
 * 否则 routeAgent 会拿整段目标去打分，四个任务全落到同一个高分 Agent 上。
 */
function pickTeamMember(task: PlanTask, members: TeamRoutingMember[]) {
  const hay = `${task.title} ${task.capability}`;
  let best: TeamRoutingMember | null = null;
  let bestScore = 0;
  for (const member of members) {
    if (!member.capabilityId) continue;
    const label = (member.position || member.name || "").trim();
    if (!label) continue;
    let score = 0;
    if (hay.includes(label)) score += 20 + label.length;
    if (member.name && member.name.trim() !== label && hay.includes(member.name.trim())) {
      score += 12;
    }
    const resp = `${member.responsibility || ""}${member.position || ""}${member.name || ""}`;
    const bigrams = new Set<string>();
    for (let i = 0; i < resp.length - 1; i += 1) {
      const pair = resp.slice(i, i + 2);
      if (/^[\u4e00-\u9fa5]{2}$/.test(pair)) bigrams.add(pair);
    }
    let overlap = 0;
    for (const pair of bigrams) if (hay.includes(pair)) overlap += 1;
    score += Math.min(overlap * 2, 16);
    if (score > bestScore) {
      bestScore = score;
      best = member;
    }
  }
  return best && bestScore >= 12 ? { member: best, score: bestScore } : null;
}

export async function attachPlanRouting(input: {
  plan: IntentPlan;
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  teamMembers?: TeamRoutingMember[];
}): Promise<IntentPlan> {
  const manifests = await loadCapabilityManifests({
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
  });
  const exactRebuildCapabilities = new Map<
    string,
    { capabilityId: string; title: string; packageId: string; name: string }
  >();
  for (const manifest of manifests) {
    if (!manifest.enabled) continue;
    for (const capability of manifest.capabilities) {
      if (!capability.enabled) continue;
      const record = {
        capabilityId: capability.id,
        title: capability.title,
        packageId: manifest.packageId ?? manifest.id,
        name: manifest.name,
      };
      // 自动生成的 Skill 能力标题常是“XX 执行能力”，包名才是站名；两者都可精确复用。
      for (const alias of [capability.title, manifest.name]) {
        const key = alias.trim();
        if (key && !exactRebuildCapabilities.has(key)) {
          exactRebuildCapabilities.set(key, record);
        }
      }
    }
  }
  const createdByIntent = new Map<
    string,
    { capabilityId: string; capabilityName: string; packageId: string; kind: "agent" | "skill" }
  >();
  let autoCreated = 0;
  let matched = 0;
  let created = 0;
  let unmatched = 0;

  const tasks: PlanTask[] = [];
  for (const task of input.plan.tasks) {
    const intent = routeIntent(input.plan, task);

    // 七站固定能力优先按名称精确命中，避免每次规划都重复造 Skill。
    if (isRebuildTask(task)) {
      const station = task.title.trim();
      const exact =
        exactRebuildCapabilities.get(station) ??
        exactRebuildCapabilities.get(task.capability.trim());
      if (exact) {        matched += 1;
        tasks.push(
          attach(task, {
            capabilityId: exact.capabilityId,
            capabilityName: exact.title,
            agentPackageId: null,
            agentName: exact.name,
            routing: {
              status: "matched",
              policy: "rebuild.exact",
              score: 100,
              reasons: ["rebuild.exact-capability", `stage:${task.parameters?.pipelineStage ?? ""}`],
            },
          }),
        );
        continue;
      }
    }

    // 团队已为这次愿望组建/复用：任务优先派给最对口的岗位成员
    if (input.teamMembers?.length) {
      const teamMatch = pickTeamMember(task, input.teamMembers);
      const member = teamMatch?.member;
      if (teamMatch && member?.capabilityId) {
        const label = (member.position || member.name || "团队成员").trim();
        matched += 1;
        tasks.push(
          attach(task, {
            capabilityId: member.capabilityId,
            capabilityName: label,
            agentPackageId:
              member.kind === "agent" ? member.packageId ?? null : null,
            agentName: label,
            routing: {
              status: "matched",
              policy: "team.member",
              score: teamMatch.score,
              reasons: ["team.member.match", `position:${label}`],
            },
          }),
        );
        continue;
      }
    }

    const decision = await routeAgent({
      workspaceId: input.workspaceId,
      userId: input.userId,
      platformRole: input.platformRole,
      intent,
      requireSignal: true,
      minScore: 40,
      preference: "balanced",
    });

    if (decision.selected && exactRebuildCapability(task, decision.selected)) {
      matched += 1;
      tasks.push(
        attach(task, {
          capabilityId: decision.selected.capabilityId,
          capabilityName: decision.selected.capabilityTitle ?? decision.selected.name,
          agentPackageId: decision.selected.packageId,
          agentName: decision.selected.name,
          routing: {
            status: "matched",
            policy: "agent-router.v1",
            score: decision.selected.score,
            reasons: decision.selected.reasons.slice(0, 6),
          },
        }),
      );
      continue;
    }

    const repeated = createdByIntent.get(intent);
    if (repeated) {
      created += 1;
      tasks.push(
        attach(task, {
          capabilityId: repeated.capabilityId,
          capabilityName: repeated.capabilityName,
          agentPackageId: repeated.kind === "agent" ? repeated.packageId : null,
          agentName: repeated.kind === "agent" ? repeated.capabilityName : null,
          routing: {
            status: "created",
            policy: "dce.auto",
            reasons: ["reuse.auto-created-for-same-intent"],
            createdKind: repeated.kind,
            createdPackageId: repeated.packageId,
          },
        }),
      );
      continue;
    }

    const analysis = analyzeCapabilityGap(intent, manifests);
    const reuse = analysis.candidates[0];
    if (
      analysis.decision === "reuse" &&
      reuse?.capabilityId &&
      reuse.capabilityTitle &&
      reuse.score >= 8 &&
      exactRebuildCapability(task, reuse)
    ) {
      matched += 1;
      tasks.push(
        attach(task, {
          capabilityId: reuse.capabilityId,
          capabilityName: reuse.capabilityTitle,
          agentPackageId: reuse.kind === "agent" ? reuse.packageId : null,
          agentName: reuse.kind === "agent" ? reuse.name : null,
          routing: {
            status: "matched",
            policy: "dce.auto",
            score: reuse.score,
            reasons: [
              "dce.reuse",
              ...reuse.matchedTerms.slice(0, 4).map((term) => `term:${term}`),
            ],
          },
        }),
      );
      continue;
    }

    const canCreateAgent =
      autoCreated < MAX_AUTO_CREATE_PER_PLAN &&
      analysis.confidence >= 0.55 &&
      analysis.decision === "create_agent";
    const canCreateSkill =
      autoCreated < MAX_AUTO_CREATE_PER_PLAN &&
      analysis.confidence >= 0.55 &&
      analysis.decision === "create_skill";

    if (!canCreateAgent && !canCreateSkill) {
      if (autoCreated < MAX_AUTO_CREATE_PER_PLAN && analysis.confidence >= 0.5) {
        const fallback = await generateSkill({
          workspaceId: input.workspaceId,
          userId: input.userId,
          name: generatedName(task),
          task: intent,
          description: `按任务「${task.title}」自动创建`,
          accessScope: "personal",
        });
        const record = {
          capabilityId: fallback.skill.capabilityId,
          capabilityName: fallback.skill.name,
          packageId: fallback.skill.packageId,
          kind: "skill" as const,
        };
        createdByIntent.set(intent, record);
        autoCreated += 1;
        created += 1;
        tasks.push(
          attach(task, {
            capabilityId: record.capabilityId,
            capabilityName: record.capabilityName,
            routing: {
              status: "created",
              policy: "dce.fallback",
              reasons: [
                `dce:${analysis.decision}`,
                analysis.reason.slice(0, 120),
                "dce.fallback-skill",
                "skill.scope:personal",
              ],
              createdKind: "skill",
              createdPackageId: record.packageId,
            },
          }),
        );
        continue;
      }

      unmatched += 1;
      tasks.push(
        attach(task, {
          routing: {
            status: "unmatched",
            policy: "agent-router.v1",
            reasons: [
              `no-agent-signal`,
              `dce:${analysis.decision}`,
              analysis.reason.slice(0, 120),
            ],
          },
        }),
      );
      continue;
    }

    const name = generatedName(task);
    if (analysis.decision === "create_agent") {
      const generated = await generateAgent({
        workspaceId: input.workspaceId,
        userId: input.userId,
        platformRole: input.platformRole,
        name,
        task: intent,
        description: `按任务「${task.title}」自动创建`,
        lifecycle: "ephemeral",
      });
      const capabilityId = generated.agent.capabilityId;
      if (!capabilityId) throw new Error("自动创建的 Agent 缺少可执行能力");
      const record = {
        capabilityId,
        capabilityName: generated.agent.name,
        packageId: generated.agent.packageId,
        kind: "agent" as const,
      };
      createdByIntent.set(intent, record);
      autoCreated += 1;
      created += 1;
      tasks.push(
        attach(task, {
          capabilityId: record.capabilityId,
          capabilityName: record.capabilityName,
          agentPackageId: record.packageId,
          agentName: record.capabilityName,
          routing: {
            status: "created",
            policy: "dce.auto",
            reasons: [
              `dce:${analysis.decision}`,
              analysis.reason.slice(0, 120),
              `agent.lifecycle:ephemeral`,
            ],
            createdKind: "agent",
            createdPackageId: record.packageId,
          },
        }),
      );
      continue;
    }

    const generated = await generateSkill({
      workspaceId: input.workspaceId,
      userId: input.userId,
      name,
      task: intent,
      description: `按任务「${task.title}」自动创建`,
      accessScope: "personal",
    });
    const record = {
      capabilityId: generated.skill.capabilityId,
      capabilityName: generated.skill.name,
      packageId: generated.skill.packageId,
      kind: "skill" as const,
    };
    createdByIntent.set(intent, record);
    autoCreated += 1;
    created += 1;
    tasks.push(
      attach(task, {
        capabilityId: record.capabilityId,
        capabilityName: record.capabilityName,
        routing: {
          status: "created",
          policy: "dce.auto",
          reasons: [
            `dce:${analysis.decision}`,
            analysis.reason.slice(0, 120),
            `skill.scope:personal`,
          ],
          createdKind: "skill",
          createdPackageId: record.packageId,
        },
      }),
    );
  }

  return {
    ...input.plan,
    tasks,
    routing: { policy: "auto", matched, created, unmatched },
  };
}
