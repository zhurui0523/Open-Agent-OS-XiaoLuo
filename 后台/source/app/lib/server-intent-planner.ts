import { createIntentPlan } from "./intent-plan";
import { pickWorkspaceTextModel } from "./text-model";
import {
  deriveSubjectiveClarifications,
  detectIntentGaps,
  formatGapQuestion,
  normalizeClarification,
  normalizeIntentPlan,
  parseDeclaredWishSlots,
} from "./intent-analysis";
import { createRebuildPlan, isRebuildIntent } from "./rebuild-plan";
import { executeModel } from "./kernel-executors";
import {
  findRelevantWishExperiences,
  formatExperiencesForPrompt,
  recordWishExperience,
  tokenizeIntent,
} from "./wish-experience";
import {
  findRelevantWishPreferences,
  formatPreferencesForPrompt,
} from "./wish-preferences";
import type { IntentGap, IntentPlan, WishInteraction, WishSlot } from "../types";

function jsonObject(text: string) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text;
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Planner 未返回 JSON");
  return JSON.parse(fenced.slice(start, end + 1)) as unknown;
}

export interface PlannedIntent {
  /** 需要追问 / 只是聊天思考时为 null，不生成计划 */
  plan: IntentPlan | null;
  planner: string;
  interaction: WishInteraction;
  confidence: number;
  clarification: IntentGap[];
  /** 非执行类输入或追问时给用户的回复正文 */
  reply?: string;
  /** 本次规划参考过的历史经验摘要（最多 3 条） */
  experienceNotes?: string[];
  /** 本次计划继承的用户长期偏好 */
  preferenceNotes?: string[];
  /** 仅追问时带出的模型已声明槽位（供下一轮结构化继承） */
  slots?: WishSlot[];
}

/** 多轮澄清 / 自我改口上下文（路由传入） */
export interface PlanUnderstandingContext {
  previousSlots?: WishSlot[];
  latestUtterance?: string;
  clarificationRounds?: number;
}

/** 同一会话里上一版计划的最小上下文，用于把续聊修改合并进目标合同 */
export interface PlanRevisionContext {
  previousGoal: string;
  previousDeliverables: string[];
  previousConstraints: string[];
  previousTasks: Array<{ title: string; kind?: string }>;
  previousAcceptance: string[];
}

export function formatRevisionContextBlock(context?: PlanRevisionContext | null) {
  if (!context?.previousGoal) return "";
  const lines = [
    "【对话续接】当前会话已有一版计划，以下是上一版摘要：",
    `上一版目标：${context.previousGoal.slice(0, 300)}`,
  ];
  if (context.previousDeliverables.length) {
    lines.push(`上一版交付物：${context.previousDeliverables.slice(0, 6).join("；")}`);
  }
  if (context.previousConstraints.length) {
    lines.push(`上一版约束：${context.previousConstraints.slice(0, 6).join("；")}`);
  }
  if (context.previousTasks.length) {
    lines.push(
      `上一版任务：${context.previousTasks
        .slice(0, 10)
        .map((task) => task.title)
        .join("；")}`,
    );
  }
  if (context.previousAcceptance.length) {
    lines.push(`上一版验收：${context.previousAcceptance.slice(0, 6).join("；")}`);
  }
  lines.push(
    "请先判断本次表达是「修改上一版」还是「全新目标」：",
    "- 如果是修改（如改成 30 秒、换竖版、去掉某段、再加一条要求）：保留上一版未被改动的目标、交付物、约束、任务与验收，把新要求合并进去，输出更新后的完整计划和愿望单；interaction 仍为 execute。",
    "- 如果明显是全新目标：忽略上一版，按全新表达重新规划。",
  );
  return lines.join("\n");
}

function clampConfidence(value: unknown, fallback: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(1, Math.round(parsed * 100) / 100));
}

/** 没有可用模型或模型输出不可用时的规则兜底：保留旧的缺口检测行为 */
function rulesFallback(intent: string, planner: string): PlannedIntent {
  const gaps = detectIntentGaps(intent);
  if (gaps.some((gap) => gap.required)) {
    return {
      plan: null,
      planner,
      interaction: "execute",
      confidence: 0.35,
      clarification: gaps,
      reply: formatGapQuestion(gaps),
    };
  }
  return {
    plan: createIntentPlan(intent),
    planner,
    interaction: "execute",
    confidence: 0.5,
    clarification: gaps,
  };
}

export async function planIntent(
  workspaceId: string,
  intent: string,
  revisionContext?: PlanRevisionContext | null,
  userId?: string,
  understanding?: PlanUnderstandingContext,
): Promise<PlannedIntent> {
  // 第①条主线的七站是固定契约，不能被模型的自由发挥改掉。
  // 需求/源码一进来就落到重建模板，执行阶段再交给具体 Agent/Skill。
  if (isRebuildIntent(intent)) {
    return {
      plan: createRebuildPlan(intent),
      planner: "kernel.rebuild-pipeline",
      interaction: "execute",
      confidence: 1,
      clarification: [],
    };
  }
  const model = await pickWorkspaceTextModel(workspaceId);
  if (!model) {
    return rulesFallback(intent, "kernel.fallback-planner");
  }

  try {
    // 经验沉淀：同类愿望的历史做法与踩坑，最多取 4 条注入提示词（失败不影响规划）
    const experiences = await findRelevantWishExperiences(workspaceId, intent, 4).catch(
      () => [],
    );
    const experienceBlock = formatExperiencesForPrompt(experiences);
    const preferences = userId
      ? await findRelevantWishPreferences({
          workspaceId,
          userId,
          query: intent,
          limit: 6,
        }).catch(() => [])
      : [];
    const preferenceBlock = formatPreferencesForPrompt(preferences, understanding?.latestUtterance ?? intent);
    const result = await executeModel(
      model,
      {
        id: "intent_planner",
        title: "愿望理解 → 目标合同 → 可编辑 DAG",
        prompt: [
          "你是小逻的愿望理解与规划引擎。先判断用户这次表达属于哪一类，再决定要不要生成执行计划。",
          "只返回 JSON，不要 Markdown。",
          '结构：{"interaction":"chat|think|execute","reply":"string","confidence":0.0,"assumptions":["string"],"clarification":[{"field":"deliverable|audience|duration|format|constraints|source|platform","question":"string","required":true|false}],"slots":[{"field":"goal|deliverable|audience|platform|duration|format|constraints|acceptance","value":"string","source":"user|inferred|default","confidence":0.0,"required":true|false}],"goal":"string","deliverables":["string"],"constraints":["string"],"quantTargets":["string"],"acceptance":[{"id":"a1","text":"string","kind":"content|format|constraint"}],"estimate":"string","warning":"string","tasks":[{"id":"string","title":"string","capability":"string","kind":"text|image|video|audio|document","duration":"string","dependsOn":["上游任务ID"],"deliverableRefs":[1],"acceptanceRefs":["a1"],"parameters":{}}]}',
          "交互类型判定：",
          "- chat：只是在聊、问候、评价、确认收到，不需要产出任何东西 → 只填 interaction 和 reply。",
          "- think：在问思路、方案、建议、可行性，还没要求真的做出来 → 只填 interaction 和 reply（给出简洁思路或建议）。",
          "- execute：明确要你做出东西或完成任务 → 填完整计划和愿望单。",
          "追问要克制（只有 execute 才考虑追问）：",
          "- 遇到“高级感/好看/有质感/大气/氛围感”等主观模糊需求时，主动追问 1–2 个可执行维度（风格参照、主色、受众场景、节奏或篇幅），写入 clarification 并标 required=false；不要只凭主观词猜。",
          "- 只有缺少“会导致整体做错或返工成本很高”的关键信息时，才写 clarification 并标 required=true（如“帮我创建一家公司”却完全不知道业务范围与交付形态；“做一条视频”没有主题）。",
          "- 能用合理默认值继续推进的，不要追问：把默认前提写进 assumptions（1–4 条），对应问题最多标 required=false。",
          "- confidence 是你对“理解了用户真正想要什么”的把握（0–1）；有 assumptions 时一般不超过 0.85。",
          "计划与愿望单（execute 时必填）：",
          "- 任务数量 1 到 12。用 dependsOn 构造真实无环依赖图；可以并行的任务不要强行串行。",
          "- deliverables：用户最终要拿到的成品清单，写具体（如「30 秒 16:9 成片 MP4」），1 到 4 条。",
          "- constraints：用户明确或默认继承的约束（时长、画幅、受众、平台、风格禁区），0 到 6 条；不要编造用户没提的硬约束。",
          "- quantTargets：把目标里的量化条件单独抽成结构化列表（如「30 秒」「9:16」「5 张」「预算 5000 元」「截止 12 月 30 日」）；用户没提就留空，不要编造。",
          "- acceptance：2 到 5 条可逐条判定的验收标准，建议带 id（a1、a2…）。每条必须包含可检查的事实/数量/格式/约束（如「视频时长在 28–32 秒之间」「文案包含品牌名王老吉」），禁止写「质量高」「有创意」「好看」这类空话；交付物中的每一条都要至少被一条验收标准覆盖。",
          "任务—目标映射（tasks 必填）：",
          "- deliverableRefs：该任务产出对应的 deliverables 序号（从 1 开始，如 [1] 或 [1,2]）；确保每条交付物至少被一个任务负责产出。",
          "- acceptanceRefs：该任务承接的验收标准 id（如 [\"a1\"]）；确保每条验收至少被一个任务承接，不要留空。",
          "槽位标注（slots，execute 时尽量填）：",
          "- 逐个列出已理解的槽位：goal、deliverable、audience、platform、duration、format、constraints、acceptance（有值才列）。",
          "- source 必须如实：用户原话明确提到的填 user（confidence 0.9+）；你从上下文推断的填 inferred（0.6–0.85）；套用默认值的填 default（0.5–0.65）。不要把推断写成 user。",
          "- 如果本轮用户在纠正自己或修改口径（如“不对，改成30秒”），以最后一次明确说出的值为准，并在 slots 中如实标 user；不要保留被否掉的旧值。",
          understanding?.clarificationRounds && understanding.clarificationRounds >= 2
            ? `- 已经连续追问 ${understanding.clarificationRounds} 轮：本轮优先直接生成可执行计划，非阻塞信息写入 assumptions 用默认值推进，不要重复追问已回答过的问题。`
            : "",
          preferenceBlock,
          experienceBlock,
          formatRevisionContextBlock(revisionContext),
          `用户表达：${intent}`,
        ]
          .filter(Boolean)
          .join("\n"),
        kind: "text",
        capabilityId: "system.intent-planner",
        modelId: model.id,
      },
      [],
    );
    const text = result.output.text ?? result.result ?? "";
    const parsed = jsonObject(text) as Record<string, unknown>;
    const interaction: WishInteraction =
      parsed.interaction === "chat" || parsed.interaction === "think"
        ? parsed.interaction
        : "execute";
    const confidence = clampConfidence(parsed.confidence, 0.6);
    const modelClarification = normalizeClarification(parsed.clarification);
    const subjective = deriveSubjectiveClarifications(intent, modelClarification);
    const clarification = [...modelClarification, ...subjective].slice(0, 4);
    const reply =
      typeof parsed.reply === "string" ? parsed.reply.trim().slice(0, 2000) : "";

    if (interaction === "chat" || interaction === "think") {
      return {
        plan: null,
        planner: `model:${model.id}`,
        interaction,
        confidence,
        clarification: [],
        reply:
          reply ||
          (interaction === "chat"
            ? "收到。有想实现的目标时直接说，我来帮你做成。"
            : "这是一个思路问题，还没有要求真的做出来。想让我开始做的话，说「帮我做成」即可。"),
      };
    }

    // 关键信息缺失：只追问 required 的问题，不生成半成品计划
    const requiredClarification = clarification.filter((item) => item.required);
    if (requiredClarification.length) {
      const declaredSlots = parseDeclaredWishSlots(parsed.slots);
      return {
        plan: null,
        planner: `model:${model.id}`,
        interaction,
        confidence,
        clarification,
        reply: reply || formatGapQuestion(clarification),
        ...(declaredSlots.length ? { slots: declaredSlots } : {}),
      };
    }

    try {
      const plan = normalizeIntentPlan({ ...parsed, interaction, confidence, clarification }, intent, {
        previousSlots: understanding?.previousSlots,
        latestUtterance: understanding?.latestUtterance,
        clarificationRounds: understanding?.clarificationRounds,
      });
      // 经验沉淀：成功的规划写一条“可参考做法”
      await recordWishExperience({
        workspaceId,
        kind: "plan",
        intent,
        summary: `愿望「${plan.goal}」交付物：${
          (plan.deliverables ?? []).join("、") || "未列"
        }；验收：${
          (plan.acceptance ?? []).map((item) => item.text).join("；") || "无"
        }`,
        payload: {
          tags: tokenizeIntent(intent).slice(0, 24),
          tasks: plan.tasks.map((task) => ({
            title: task.title,
            capability: task.capability,
          })),
          deliverables: plan.deliverables ?? [],
        },
        score: 1,
      }).catch(() => undefined);
      return {
        plan,
        planner: `model:${model.id}`,
        interaction,
        confidence,
        clarification,
        ...(experiences.length
          ? {
              experienceNotes: experiences.slice(0, 3).map((item) => {
                const label =
                  item.kind === "failure" || item.kind === "rework"
                    ? "踩坑"
                    : "做法";
                return `${label}：${item.summary.slice(0, 160)}`;
              }),
            }
          : {}),
        ...(preferences.length
          ? {
              preferenceNotes: preferences
                .slice(0, 6)
                .map((item) => `${item.label}：${item.value}`),
            }
          : {}),
      };
    } catch {
      // 模型给了 execute 但任务结构不合规：退回规则兜底
      return rulesFallback(intent, `model:${model.id}:fallback`);
    }
  } catch {
    return rulesFallback(intent, "kernel.fallback-planner");
  }
}