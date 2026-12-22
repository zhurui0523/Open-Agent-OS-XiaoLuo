/**
 * 愿望理解：多轮澄清状态机（纯函数）。
 *
 * 每次追问都把「原愿望 + 已确认槽位 + 已问问题 + 追问轮数」随助手消息落 metadata，
 * 下一轮补充回答时按结构化状态继续，而不是让模型在自由文本里反复猜、重复问。
 */

import type { IntentGap, WishSlot } from "../types";
import { normalizeClarification, parseDeclaredWishSlots } from "./intent-analysis";

const MAX_CLARIFICATION_ROUNDS = 5;

export interface WishClarificationState {
  pendingGaps: IntentGap[];
  originalIntent: string;
  askedQuestions: string[];
  fromRevision: boolean;
  rounds: number;
  knownSlots: WishSlot[];
}

function normalizeRound(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(MAX_CLARIFICATION_ROUNDS, Math.trunc(parsed));
}

/** 读取历史助手消息 metadata 中的澄清状态；非追问消息返回 null */
export function parseWishClarificationState(
  metadataJson: string | null | undefined,
): WishClarificationState | null {
  if (!metadataJson) return null;
  try {
    const raw = JSON.parse(metadataJson) as Record<string, unknown>;
    if (!Array.isArray(raw.pendingGaps) || !raw.pendingGaps.length) return null;
    const originalIntent =
      typeof raw.originalIntent === "string" ? raw.originalIntent.trim() : "";
    if (!originalIntent) return null;
    const pendingGaps = normalizeClarification(raw.pendingGaps);
    if (!pendingGaps.length) return null;
    const askedQuestions = Array.isArray(raw.askedQuestions)
      ? raw.askedQuestions
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    return {
      pendingGaps,
      originalIntent,
      askedQuestions: askedQuestions.length
        ? askedQuestions
        : pendingGaps.map((gap) => gap.question),
      fromRevision: raw.fromRevision === true,
      rounds: normalizeRound(raw.rounds),
      knownSlots: parseDeclaredWishSlots(raw.knownSlots),
    };
  } catch {
    return null;
  }
}

/** 合并多轮澄清槽位：用户确认过的值优先；模型新声明且更明确的值可覆盖默认/推断值 */
export function mergeWishKnownSlots(
  previous: WishSlot[] | undefined,
  update: WishSlot[] | undefined,
): WishSlot[] {
  const byField = new Map<WishSlot["field"], WishSlot>();
  for (const slot of previous ?? []) byField.set(slot.field, { ...slot });
  for (const slot of update ?? []) {
    const existing = byField.get(slot.field);
    if (!existing) {
      byField.set(slot.field, { ...slot });
      continue;
    }
    if (existing.source === "user" && slot.source !== "user") continue;
    if (slot.source === "default" && existing.source !== "default") continue;
    byField.set(slot.field, { ...slot });
  }
  return [...byField.values()];
}

/** 构造下一轮追问的状态：轮数递增，合并本轮已声明的槽位 */
export function nextWishClarificationState(
  previous: WishClarificationState | null | undefined,
  input: {
    plannedClarification: IntentGap[];
    plannedSlots?: WishSlot[];
    originalIntent: string;
    fromRevision: boolean;
  },
): WishClarificationState {
  const pendingGaps = normalizeClarification(input.plannedClarification);
  return {
    pendingGaps,
    originalIntent: input.originalIntent,
    askedQuestions: pendingGaps.map((gap) => gap.question).filter(Boolean),
    fromRevision: input.fromRevision,
    rounds: previous ? normalizeRound(previous.rounds + 1) : 1,
    knownSlots: mergeWishKnownSlots(previous?.knownSlots, input.plannedSlots),
  };
}

/** 生成下一轮规划用的澄清进度提示；轮数偏多时明确要求收敛，避免无限追问 */
export function buildClarificationProgress(
  state: WishClarificationState,
  userReply: string,
): {
  originalIntent: string;
  clarificationNote: string;
  rounds: number;
  knownSlots: WishSlot[];
} {
  const originalIntent = `${state.originalIntent}\n\n用户补充：${userReply}`;
  const asked = state.askedQuestions.length
    ? state.askedQuestions
    : state.pendingGaps.map((gap) => gap.question).filter(Boolean);
  const slotLabels: Record<WishSlot["field"], string> = {
    goal: "目标",
    deliverable: "交付物",
    audience: "受众",
    platform: "平台",
    duration: "时长",
    format: "画幅",
    constraints: "约束",
    acceptance: "验收",
  };
  const lines = [
    "【澄清进度】上一轮已追问过以下问题：",
    ...asked.map((question, index) => `${index + 1}. ${question}`),
  ];
  if (state.knownSlots.length) {
    lines.push(
      "【已确认槽位】",
      ...state.knownSlots.map(
        (slot) =>
          `- ${slotLabels[slot.field] ?? slot.field}：${slot.value}（${slot.source === "user" ? "用户已确认" : slot.source === "inferred" ? "推断" : "默认"}）`,
      ),
    );
  }
  lines.push(
    `用户本轮已补充：「${userReply}」。`,
    "请把补充合并进原愿望：已被回答的槽位直接采用并确认，只继续追问仍然缺失且必须确认的信息，不要重复追问同样的问题。",
  );
  if (state.rounds >= 2) {
    lines.push(
      `已连续追问 ${state.rounds} 轮：本轮请优先直接生成计划；非阻塞信息一律写入 assumptions 使用默认值推进，只有缺失会导致整体做错的关键信息才继续追问。`,
    );
  }
  return {
    originalIntent,
    clarificationNote: lines.join("\n"),
    rounds: state.rounds,
    knownSlots: state.knownSlots,
  };
}