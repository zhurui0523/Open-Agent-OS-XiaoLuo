/**
 * L1 策略型 Agent Router
 *
 * 不是按名字硬编码，而是按能力、模态、健康、信任等级、风险与用户偏好打分。
 * 硬约束不满足直接淘汰，剩余候选按加权分数排序。
 */

import { inArray } from "drizzle-orm";
import { getDb } from "../../db";
import { packageCapabilities } from "../../db/schema";
import { listAgents } from "./agent-runtime";

export type RoutingPreference = "quality" | "cost" | "latency" | "balanced";
export type RoutingRisk = "low" | "medium" | "high";

export interface AgentRoutingInput {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
  intent: string;
  requiredCapabilities?: string[];
  requiredModalities?: string[];
  risk?: RoutingRisk;
  preference?: RoutingPreference;
  excludeAgentIds?: string[];
  /** 任务入口使用：没有名称/能力/意图信号时不允许“矮子里拔将军” */
  requireSignal?: boolean;
  /** 低于该分数视为无合适 Agent，交给 DCE 补能力 */
  minScore?: number;
}

export interface AgentCandidate {
  packageId: string;
  name: string;
  capabilityId: string | null;
  capabilityKey: string | null;
  capabilityTitle: string | null;
  modality: string;
  trust: string;
  health: string;
  enabled: boolean;
  score: number;
  signalHits: number;
  reasons: string[];
}

export interface AgentRoutingDecision {
  policy: "agent-router.v1";
  selected: AgentCandidate | null;
  fallback: boolean;
  candidates: AgentCandidate[];
  rejected: Array<{ packageId: string; name: string; reason: string }>;
  input: {
    intent: string;
    risk: RoutingRisk;
    preference: RoutingPreference;
    requiredCapabilities: string[];
    requiredModalities: string[];
  };
  decidedAt: string;
}

const SIGNAL_STOP_WORDS = new Set([
  "输入",
  "输出",
  "任务",
  "目标",
  "能力",
  "结果",
  "内容",
  "方式",
  "标准",
  "要求",
  "检查",
  "执行",
  "确认",
  "报告",
  "编写",
  "生成",
  "处理",
  "支持",
  "相关",
  "工作",
  "文件",
  "数据",
  "用户",
  "使用",
  "通过",
  "系统",
  "平台",
  "专业",
  "自动",
  "变更",
  "测试",
  "审核",
]);

function keywords(text: string) {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[\s，。；、,:;.!?/\\|()[\]{}<>"'“”‘’\-_]+/)
        .map((item) => item.trim())
        .filter(
          (item) =>
            item.length >= 2 &&
            item.length <= 24 &&
            !SIGNAL_STOP_WORDS.has(item),
        ),
    ),
  ];
}

function modalityMatches(candidate: string, required: string) {
  const value = (candidate || "text").toLowerCase();
  const wanted = required.toLowerCase();
  return (
    value === wanted ||
    value === "multimodal" ||
    value === "any" ||
    wanted === "multimodal"
  );
}

/**
 * 中文任务/能力名经常被拆开说（“竞品监控” vs “竞品官网变化监控”），
 * 全串匹配会漏掉。这里用连续二字片段做弱匹配：至少命中两个非通用二字片段才算一个信号。
 * 长句式的“Agent 名称/能力标题”不是真正的能力名，只接受完整包含，避免“负责/清单”这类通用词误命中。
 * 返回 0=无信号，1=弱命中，2=完整包含。
 */
function phraseSignal(intentText: string, phrase: string): number {
  const normalized = phrase.trim().toLowerCase();
  if (normalized.length < 2) return 0;
  if (intentText.includes(normalized)) return 2;
  if (!/[\u4e00-\u9fa5]/.test(normalized)) return 0;
  if (normalized.length > 12) return 0;
  const generic = new Set([
    "负责",
    "一个",
    "创建",
    "输出",
    "能力",
    "任务",
    "工作",
    "内容",
    "进行",
    "可以",
    "需要",
    "支持",
    "使用",
    "通过",
    "以及",
    "相关",
    "这个",
    "那个",
    "系统",
    "平台",
    "专业",
  ]);
  const grams = new Set<string>();
  for (let index = 0; index < normalized.length - 1; index += 1) {
    const gram = normalized.slice(index, index + 2);
    if (/^[\u4e00-\u9fa5]{2}$/.test(gram) && !generic.has(gram)) {
      grams.add(gram);
    }
  }
  let hits = 0;
  for (const gram of grams) {
    if (intentText.includes(gram)) hits += 1;
  }
  return hits >= 2 ? 1 : 0;
}

export async function routeAgent(
  input: AgentRoutingInput,
): Promise<AgentRoutingDecision> {
  const agents = await listAgents({
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
  });
  const excluded = new Set(input.excludeAgentIds ?? []);
  const requiredCapabilities = (input.requiredCapabilities ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const requiredModalities = (input.requiredModalities ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const risk = input.risk ?? "low";
  const preference = input.preference ?? "balanced";
  const requireSignal = input.requireSignal ?? false;
  const minScore = input.minScore ?? 0;

  let capabilityRows: Array<typeof packageCapabilities.$inferSelect> = [];
  if (agents.length) {
    const db = await getDb();
    capabilityRows = await db
      .select()
      .from(packageCapabilities)
      .where(
        inArray(
          packageCapabilities.packageId,
          agents.map((agent) => agent.packageId),
        ),
      );
  }
  const capabilityByPackage = new Map(
    capabilityRows.map((row) => [row.packageId, row]),
  );
  const intentText = input.intent.toLowerCase();
  const candidates: AgentCandidate[] = [];
  const rejected: AgentRoutingDecision["rejected"] = [];

  for (const agent of agents) {
    if (excluded.has(agent.packageId)) {
      rejected.push({
        packageId: agent.packageId,
        name: agent.name,
        reason: "excluded",
      });
      continue;
    }
    if (!agent.enabled) {
      rejected.push({
        packageId: agent.packageId,
        name: agent.name,
        reason: "disabled",
      });
      continue;
    }
    if (["failed", "unavailable", "build_required"].includes(agent.health)) {
      rejected.push({
        packageId: agent.packageId,
        name: agent.name,
        reason: `health:${agent.health}`,
      });
      continue;
    }
    if (["rejected", "revoked", "quarantined"].includes(agent.trust)) {
      rejected.push({
        packageId: agent.packageId,
        name: agent.name,
        reason: `trust:${agent.trust}`,
      });
      continue;
    }
    if (risk === "high" && agent.trust !== "trusted") {
      rejected.push({
        packageId: agent.packageId,
        name: agent.name,
        reason: "high-risk requires trusted agent",
      });
      continue;
    }

    const capability = capabilityByPackage.get(agent.packageId);
    const capabilityKey = capability?.capabilityKey ?? agent.capabilityKey ?? null;
    const capabilityTitle = capability?.title ?? agent.capabilityTitle ?? null;
    if (
      requiredCapabilities.length &&
      (!capabilityKey || !requiredCapabilities.includes(capabilityKey))
    ) {
      rejected.push({
        packageId: agent.packageId,
        name: agent.name,
        reason: `missing-capability:${requiredCapabilities.join(",")}`,
      });
      continue;
    }

    const modality = capability?.modality ?? "text";
    if (
      requiredModalities.length &&
      !requiredModalities.every((item) => modalityMatches(modality, item))
    ) {
      rejected.push({
        packageId: agent.packageId,
        name: agent.name,
        reason: `missing-modality:${requiredModalities.join(",")}`,
      });
      continue;
    }

    const reasons: string[] = [];
    let score = 20;
    let signalHits = 0;

    // 中文意图通常没有空格，不能只靠分词命中：名称/能力标题直接包含即算强信号。
    const agentCoreName = agent.name
      .replace(/\s*(agent|智能体|助手)\s*$/gi, "")
      .trim()
      .toLowerCase();
    const nameSignal = phraseSignal(intentText, agentCoreName);
    if (nameSignal > 0) {
      signalHits += 1;
      const bonus = nameSignal === 2 ? 14 : 9;
      score += bonus;
      reasons.push(`agent.name.match +${bonus}`);
    }
    const titleSignal = capabilityTitle
      ? phraseSignal(intentText, capabilityTitle.replace(/\s*(agent|智能体|助手)\s*$/gi, ""))
      : 0;
    if (titleSignal > 0) {
      signalHits += 1;
      const bonus = titleSignal === 2 ? 12 : 8;
      score += bonus;
      reasons.push(`capability.title.match +${bonus}`);
    }

    if (requiredCapabilities.length) {
      signalHits += 1;
      score += 35;
      reasons.push("capability.match +35");
    }
    if (requiredModalities.length) {
      signalHits += 1;
      score += 12;
      reasons.push("modality.match +12");
    }
    if (agent.health === "healthy") {
      score += 10;
      reasons.push("health.healthy +10");
    } else if (agent.health === "degraded") {
      score += 3;
      reasons.push("health.degraded +3");
    }
    if (agent.trust === "trusted") {
      score += 14;
      reasons.push("trust.trusted +14");
    } else if (agent.trust === "reviewed") {
      score += 6;
      reasons.push("trust.reviewed +6");
    }

    const candidateKeywords = keywords(
      `${agent.name} ${agent.description ?? ""} ${agent.instructions ?? ""}`,
    );
    let keywordHits = 0;
    for (const keyword of candidateKeywords) {
      if (intentText.includes(keyword)) keywordHits += 1;
    }
    if (keywordHits) {
      signalHits += keywordHits;
      const bonus = Math.min(18, keywordHits * 3);
      score += bonus;
      reasons.push(`intent.keyword +${bonus}`);
    }
    if (risk === "high") {
      score += 6;
      reasons.push("risk.high.trusted +6");
    }
    if (preference === "quality" && agent.trust === "trusted") {
      score += 5;
      reasons.push("preference.quality +5");
    }
    if (preference === "latency" && agent.health === "healthy") {
      score += 5;
      reasons.push("preference.latency +5");
    }
    if (preference === "cost") {
      score += agent.lifecycle === "installed" ? 4 : 1;
      reasons.push("preference.cost.local +4");
    }

    if (requireSignal && signalHits === 0) {
      rejected.push({
        packageId: agent.packageId,
        name: agent.name,
        reason: "no-intent-signal",
      });
      continue;
    }

    candidates.push({
      packageId: agent.packageId,
      name: agent.name,
      capabilityId: agent.capabilityId,
      capabilityKey,
      capabilityTitle,
      modality,
      trust: agent.trust,
      health: agent.health,
      enabled: agent.enabled,
      score,
      signalHits,
      reasons,
    });
  }

  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const selected =
    candidates[0] && candidates[0].score >= minScore ? candidates[0] : null;
  return {
    policy: "agent-router.v1",
    selected,
    fallback: !selected,
    candidates: candidates.slice(0, 10),
    rejected: rejected.slice(0, 20),
    input: {
      intent: input.intent.slice(0, 4_000),
      risk,
      preference,
      requiredCapabilities,
      requiredModalities,
    },
    decidedAt: new Date().toISOString(),
  };
}
