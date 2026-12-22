/**
 * 愿望理解：真实多轮对话回放评测引擎。
 *
 * 按对话消息路由的真实状态机顺序回放：
 * 澄清追问 → 用户补充合并 → required/冲突门禁 → 计划规范化 → 续聊 diff/冲突 → 偏好记录/继承 → 会话记忆。
 * 模型输出由回放脚本提供（录制的规划结果），因此评测可重复、无网络依赖，同时覆盖真实多轮交互逻辑。
 */
import {
  detectWishConflicts,
  diffWishPlans,
  explicitlyStatedValue,
  normalizeClarification,
  normalizeIntentPlan,
  type WishComparablePlan,
} from "./intent-analysis";
import { extractPreferenceCandidates } from "./wish-preferences";
import {
  buildClarificationProgress,
  nextWishClarificationState,
  type WishClarificationState,
} from "./wish-clarification";
import { parseDeclaredWishSlots } from "./intent-analysis";
import type { IntentGap, IntentPlan } from "../types";

export type ReplayPlannerTurn = Record<string, unknown>;

export interface ReplayTurn {
  user: string;
  planner: ReplayPlannerTurn;
}

export interface ReplayExpectation {
  planTurns?: number[];
  clarifyTurns?: number[];
  conflictTurns?: number[];
  finalGoalIncludes?: string;
  finalSlots?: Record<string, string>;
  revisionFields?: string[];
  correctionFields?: string[];
  preferenceNotes?: string[];
  memoryContains?: Array<{ turn: number; text: string }>;
}

export interface ReplayScenario {
  name: string;
  turns: ReplayTurn[];
  expect?: ReplayExpectation;
}

export interface ReplayTrace {
  turn: number;
  user: string;
  outcome: "plan" | "clarify" | "conflict" | "chat" | "think";
  planningInput: string;
  reply?: string;
  plan?: IntentPlan;
  pendingQuestions?: string[];
}

export interface ReplayMetrics {
  scenarios: number;
  turns: number;
  plans: number;
  clarifications: number;
  conflictQuestions: number;
  revisions: number;
  preferenceInherited: number;
  memoryInjectedTurns: number;
}

export interface ReplayResult {
  name: string;
  passed: boolean;
  failures: string[];
  traces: ReplayTrace[];
}

function buildPromptMemory(lines: string[]) {
  if (!lines.length) return "";
  return `【会话工作记忆（最近对话）】\n${lines.join("\n")}`;
}

function snapshotOf(plan: IntentPlan): WishComparablePlan {
  return {
    goal: plan.goal,
    deliverables: plan.deliverables ?? [],
    constraints: plan.constraints ?? [],
    acceptance: plan.acceptance ?? [],
    slots: plan.slots,
  };
}

export function replayScenario(scenario: ReplayScenario): ReplayResult {
  const traces: ReplayTrace[] = [];
  let pending: WishClarificationState | null = null;
  let latest: { plan: IntentPlan; snapshot: WishComparablePlan } | null = null;
  const memory: string[] = [];
  const preferences = new Map<string, { label: string; value: string }>();
  let memoryInjectedTurns = 0;

  for (let index = 0; index < scenario.turns.length; index += 1) {
    const turnNo = index + 1;
    const { user, planner } = scenario.turns[index];
    let originalIntent = user;
    let answeringClarification = false;
    let followingRevision = false;
    let clarificationNote = "";
    if (pending?.pendingGaps?.length && pending.originalIntent) {
      const progress = buildClarificationProgress(pending, user);
      originalIntent = progress.originalIntent;
      answeringClarification = true;
      followingRevision = pending.fromRevision;
      clarificationNote = progress.clarificationNote;
    }
    const revisionContext =
      latest && (!answeringClarification || followingRevision) ? latest : null;
    const memoryBlock = buildPromptMemory(memory);
    if (memoryBlock) memoryInjectedTurns += 1;
    const planningInput = [originalIntent, clarificationNote, memoryBlock]
      .filter(Boolean)
      .join("\n\n");

    const interaction =
      planner.interaction === "chat" || planner.interaction === "think"
        ? planner.interaction
        : "execute";
    const confidence = Number(planner.confidence ?? 0.8);
    // 与消息路由一致：偏好抽取发生在本次规划之后，下一次规划开始生效
    const newPrefs = extractPreferenceCandidates(user);
    for (const pref of newPrefs) {
      preferences.set(pref.key, { label: pref.label, value: pref.value });
    }
    const pushMemory = (role: "用户" | "小逻", text: string) => {
      const cleaned = text.replace(/\s+/g, " ").trim().slice(0, 220);
      if (!cleaned) return;
      memory.push(`${role}：${cleaned}`);
      while (memory.length > 6) memory.shift();
    };
    pushMemory("用户", user);

    if (interaction === "chat" || interaction === "think") {
      const reply =
        typeof planner.reply === "string" && planner.reply.trim()
          ? planner.reply.trim()
          : interaction === "chat"
            ? "收到。"
            : "这是一个思路问题。";
      traces.push({ turn: turnNo, user, outcome: interaction, planningInput, reply });
      pushMemory("小逻", reply);
      pending = null;
      continue;
    }

    const clarification = normalizeClarification(planner.clarification);
    const requiredClarification = clarification.filter((gap) => gap.required);
    if (requiredClarification.length) {
      const reply =
        typeof planner.reply === "string" && planner.reply.trim()
          ? planner.reply.trim()
          : "在生成计划前还需要确认一些信息。";
      pending = nextWishClarificationState(pending, {
        plannedClarification: clarification,
        plannedSlots: parseDeclaredWishSlots(planner.slots),
        originalIntent,
        fromRevision: false,
      });
      traces.push({
        turn: turnNo,
        user,
        outcome: "clarify",
        planningInput,
        reply,
        pendingQuestions: clarification.map((gap) => gap.question),
      });
      pushMemory("小逻", reply);
      continue;
    }

    const candidate = normalizeIntentPlan(
      { ...planner, interaction: "execute", confidence, clarification },
      user,
      {
        previousSlots: followingRevision ? undefined : pending?.knownSlots,
        latestUtterance: user,
        clarificationRounds: pending?.rounds,
      },
    );
    const nextSnapshot = snapshotOf(candidate);
    let conflicts: ReturnType<typeof detectWishConflicts> = [];
    let changes: ReturnType<typeof diffWishPlans> = [];
    if (revisionContext?.snapshot) {
      conflicts = detectWishConflicts(revisionContext.snapshot, nextSnapshot);
      changes = diffWishPlans(revisionContext.snapshot, nextSnapshot);
      const acceptingRevisionDecision = answeringClarification && followingRevision;
      if (conflicts.length && !acceptingRevisionDecision) {
        const unresolved = conflicts.filter(
          (conflict) => !explicitlyStatedValue(user, conflict.field, conflict.after),
        );
        if (unresolved.length) {
          const conflictGaps: IntentGap[] = unresolved.map((conflict) => ({
            id: `conflict_${conflict.field}`,
            field: "constraints",
            question: conflict.question,
            required: true,
          }));
          const conflictOriginalIntent = [
            `上一版计划目标：${revisionContext.plan.goal}`,
            revisionContext.plan.deliverables?.length
              ? `上一版交付物：${revisionContext.plan.deliverables.join("；")}`
              : "",
            revisionContext.plan.constraints?.length
              ? `上一版约束：${revisionContext.plan.constraints.join("；")}`
              : "",
            `用户本轮修改：${user}`,
          ]
            .filter(Boolean)
            .join("\n");
          const reply = [
            "检测到与上一版计划有冲突，请确认后我再更新：",
            ...unresolved.map((conflict, i) => `${i + 1}. ${conflict.question}`),
          ].join("\n");
          pending = nextWishClarificationState(pending, {
            plannedClarification: conflictGaps,
            originalIntent: conflictOriginalIntent,
            fromRevision: true,
          });
          traces.push({
            turn: turnNo,
            user,
            outcome: "conflict",
            planningInput,
            reply,
            pendingQuestions: conflictGaps.map((gap) => gap.question),
          });
          pushMemory("小逻", reply);
          continue;
        }
      }
      if (changes.length || conflicts.length) {
        candidate.revision = { changes, conflicts };
      }
    }
    if (preferences.size) {
      candidate.preferenceNotes = [...preferences.values()].map(
        (pref) => `${pref.label}：${pref.value}`,
      );
    }
    latest = { plan: candidate, snapshot: nextSnapshot };
    pending = null;
    traces.push({
      turn: turnNo,
      user,
      outcome: "plan",
      planningInput,
      plan: candidate,
    });
    pushMemory("小逻", `计划已经生成：${candidate.goal}`);
  }

  const failures = checkExpectations(scenario, traces, latest?.plan ?? null);
  return {
    name: scenario.name,
    passed: failures.length === 0,
    failures,
    traces,
  };
}

function checkExpectations(
  scenario: ReplayScenario,
  traces: ReplayTrace[],
  finalPlan: IntentPlan | null,
): string[] {
  const expect = scenario.expect;
  if (!expect) return [];
  const failures: string[] = [];
  if (expect.planTurns) {
    const actual = traces.filter((t) => t.outcome === "plan").map((t) => t.turn);
    if (JSON.stringify(actual) !== JSON.stringify(expect.planTurns)) {
      failures.push(`planTurns 期望 ${expect.planTurns.join(",")}，实际 ${actual.join(",")}`);
    }
  }
  if (expect.clarifyTurns) {
    const actual = traces.filter((t) => t.outcome === "clarify").map((t) => t.turn);
    if (JSON.stringify(actual) !== JSON.stringify(expect.clarifyTurns)) {
      failures.push(`clarifyTurns 期望 ${expect.clarifyTurns.join(",")}，实际 ${actual.join(",")}`);
    }
  }
  if (expect.conflictTurns) {
    const actual = traces.filter((t) => t.outcome === "conflict").map((t) => t.turn);
    if (JSON.stringify(actual) !== JSON.stringify(expect.conflictTurns)) {
      failures.push(`conflictTurns 期望 ${expect.conflictTurns.join(",")}，实际 ${actual.join(",")}`);
    }
  }
  if (expect.finalGoalIncludes) {
    if (!finalPlan?.goal?.includes(expect.finalGoalIncludes)) {
      failures.push(`最终目标未包含「${expect.finalGoalIncludes}」，实际：${finalPlan?.goal ?? "无计划"}`);
    }
  }
  if (expect.finalSlots) {
    for (const [field, expectedValue] of Object.entries(expect.finalSlots)) {
      const slot = finalPlan?.slots?.find((item) => item.field === field);
      if (!slot || !slot.value.includes(expectedValue)) {
        failures.push(`最终槽位 ${field} 应包含「${expectedValue}」，实际：${slot?.value ?? "缺失"}`);
      }
    }
  }
  if (expect.revisionFields) {
    const fields = new Set((finalPlan?.revision?.changes ?? []).map((item) => item.field));
    for (const field of expect.revisionFields) {
      if (!fields.has(field)) failures.push(`最终 diff 缺少字段「${field}」`);
    }
  }
  if (expect.correctionFields) {
    const fields = new Set((finalPlan?.corrections ?? []).map((item) => item.field));
    for (const field of expect.correctionFields) {
      if (!fields.has(field)) failures.push(`改口记录缺少字段「${field}」`);
    }
  }
  if (expect.preferenceNotes) {
    const notes = finalPlan?.preferenceNotes ?? [];
    for (const expected of expect.preferenceNotes) {
      if (!notes.some((note) => note.includes(expected))) {
        failures.push(`最终偏好继承缺少「${expected}」`);
      }
    }
  }
  if (expect.memoryContains) {
    for (const entry of expect.memoryContains) {
      const trace = traces.find((item) => item.turn === entry.turn);
      if (!trace || !trace.planningInput.includes(entry.text)) {
        failures.push(`第 ${entry.turn} 轮规划输入未包含会话记忆「${entry.text}」`);
      }
    }
  }
  return failures;
}

const videoSlots = (duration: string, format: string, source: "user" | "inferred" = "user") => [
  { field: "audience", value: "年轻用户", source: "user", confidence: 0.95, required: true },
  { field: "duration", value: duration, source, confidence: source === "user" ? 0.95 : 0.7, required: true },
  { field: "format", value: format, source, confidence: source === "user" ? 0.95 : 0.7, required: false },
];

export const BUILTIN_REPLAY_SCENARIOS: ReplayScenario[] = [
  {
    name: "澄清追问 → 用户补充 → 生成计划",
    turns: [
      {
        user: "帮我做一条视频",
        planner: {
          interaction: "execute",
          confidence: 0.45,
          clarification: [
            { id: "deliverable", field: "deliverable", question: "视频要面向谁、多长时间、什么画幅？", required: true },
          ],
          tasks: [{ id: "s1", title: "占位", capability: "标准文本生成", kind: "text", dependsOn: [] }],
        },
      },
      {
        user: "面向年轻用户，30 秒竖版品牌宣传",
        planner: {
          interaction: "execute",
          confidence: 0.9,
          goal: "面向年轻用户制作 30 秒竖版品牌宣传视频",
          deliverables: ["30 秒 9:16 品牌宣传成片"],
          constraints: ["30秒", "竖版 9:16"],
          acceptance: [{ text: "时长在 28–32 秒之间", kind: "format" }],
          slots: videoSlots("30秒", "竖版"),
          tasks: [
            { id: "s1", title: "创意脚本", capability: "标准文本生成", kind: "text", dependsOn: [] },
            { id: "v1", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: ["s1"] },
          ],
        },
      },
    ],
    expect: {
      clarifyTurns: [1],
      planTurns: [2],
      finalGoalIncludes: "30 秒竖版",
      finalSlots: { format: "竖版", duration: "30秒" },
    },
  },
  {
    name: "用户明说改口：直接采纳并展示旧→新 diff",
    turns: [
      {
        user: "做一个 60 秒横版品牌宣传视频",
        planner: {
          interaction: "execute",
          confidence: 0.9,
          goal: "制作 60 秒横版品牌宣传视频",
          deliverables: ["60 秒 16:9 成片"],
          constraints: ["60秒", "横版 16:9"],
          acceptance: [{ text: "时长 58–62 秒", kind: "format" }],
          slots: videoSlots("60秒", "横版"),
          tasks: [{ id: "v1", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: [] }],
        },
      },
      {
        user: "改成 30 秒竖版",
        planner: {
          interaction: "execute",
          confidence: 0.92,
          goal: "制作 30 秒竖版品牌宣传视频",
          deliverables: ["30 秒 9:16 成片"],
          constraints: ["30秒", "竖版 9:16"],
          acceptance: [{ text: "时长 28–32 秒", kind: "format" }],
          slots: videoSlots("30秒", "竖版"),
          tasks: [{ id: "v1", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: [] }],
        },
      },
    ],
    expect: {
      planTurns: [1, 2],
      finalGoalIncludes: "30 秒竖版",
      finalSlots: { format: "竖版", duration: "30秒" },
      revisionFields: ["goal", "deliverables", "duration", "format"],
    },
  },
  {
    name: "模型推断式冲突：先追问确认，不静默改计划",
    turns: [
      {
        user: "做一个 60 秒横版品牌宣传视频",
        planner: {
          interaction: "execute",
          confidence: 0.9,
          goal: "制作 60 秒横版品牌宣传视频",
          deliverables: ["60 秒 16:9 成片"],
          constraints: ["60秒", "横版 16:9"],
          acceptance: [{ text: "时长 58–62 秒", kind: "format" }],
          slots: videoSlots("60秒", "横版"),
          tasks: [{ id: "v1", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: [] }],
        },
      },
      {
        user: "画面再活泼一点",
        planner: {
          interaction: "execute",
          confidence: 0.8,
          goal: "制作 30 秒竖版活泼风格品牌宣传视频",
          deliverables: ["30 秒 9:16 成片"],
          constraints: ["30秒", "竖版 9:16", "活泼风格"],
          acceptance: [{ text: "时长 28–32 秒", kind: "format" }],
          slots: videoSlots("30秒", "竖版", "inferred"),
          tasks: [{ id: "v1", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: [] }],
        },
      },
      {
        user: "按新的来",
        planner: {
          interaction: "execute",
          confidence: 0.9,
          goal: "制作 30 秒竖版活泼风格品牌宣传视频",
          deliverables: ["30 秒 9:16 成片"],
          constraints: ["30秒", "竖版 9:16", "活泼风格"],
          acceptance: [{ text: "时长 28–32 秒", kind: "format" }],
          slots: videoSlots("30秒", "竖版"),
          tasks: [{ id: "v1", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: [] }],
        },
      },
    ],
    expect: {
      planTurns: [1, 3],
      conflictTurns: [2],
      finalGoalIncludes: "30 秒竖版",
      revisionFields: ["goal", "duration", "format"],
    },
  },
  {
    name: "长期偏好记录 → 下一轮自动继承",
    turns: [
      {
        user: "记住：以后风格要克制，禁用词：最便宜",
        planner: { interaction: "chat", reply: "记住了。" },
      },
      {
        user: "做一张新品海报",
        planner: {
          interaction: "execute",
          confidence: 0.85,
          goal: "为新品制作一张风格克制的海报",
          deliverables: ["新品海报 PNG"],
          constraints: ["风格克制"],
          acceptance: [{ text: "海报不含禁用词「最便宜」", kind: "constraint" }],
          slots: [{ field: "style", value: "克制", source: "user", confidence: 0.9, required: false }],
          tasks: [{ id: "p1", title: "海报生成", capability: "标准图像生成", kind: "image", dependsOn: [] }],
        },
      },
    ],
    expect: {
      planTurns: [2],
      preferenceNotes: ["风格：克制", "禁用词：最便宜"],
    },
  },
  {
    name: "指代会话记忆：「第二个方案」可带入规划输入",
    turns: [
      {
        user: "给我两个方案：A 极简黑白，B 国潮插画",
        planner: { interaction: "think", reply: "方案 A：极简黑白；方案 B：国潮插画。" },
      },
      {
        user: "按第二个方案做一张海报",
        planner: {
          interaction: "execute",
          confidence: 0.85,
          goal: "按国潮插画方案制作一张海报",
          deliverables: ["国潮插画海报"],
          constraints: ["国潮插画风格"],
          acceptance: [{ text: "海报为国潮插画风格", kind: "content" }],
          slots: [{ field: "style", value: "国潮插画", source: "inferred", confidence: 0.8, required: false }],
          tasks: [{ id: "p1", title: "海报生成", capability: "标准图像生成", kind: "image", dependsOn: [] }],
        },
      },
    ],
    expect: {
      planTurns: [2],
      memoryContains: [{ turn: 2, text: "国潮插画" }],
      finalGoalIncludes: "国潮插画",
    },
  },
  {
    name: "单轮自我改口：同一句里以最后说出的值为准",
    turns: [
      {
        user: "做一条 60 秒横版品牌视频，不对，改成 30 秒竖版，面向年轻用户",
        planner: {
          interaction: "execute",
          confidence: 0.96,
          goal: "制作 30 秒竖版品牌宣传视频",
          deliverables: ["30 秒 9:16 成片"],
          constraints: ["30秒", "竖版 9:16"],
          acceptance: [{ text: "时长在 28–32 秒之间", kind: "format" }],
          tasks: [
            { id: "v1", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: [] },
          ],
        },
      },
    ],
    expect: {
      planTurns: [1],
      finalGoalIncludes: "30 秒竖版",
      finalSlots: { duration: "30秒", format: "竖版", audience: "年轻用户" },
      correctionFields: ["duration", "format"],
    },
  },
];

export function runReplaySuite(scenarios: ReplayScenario[] = BUILTIN_REPLAY_SCENARIOS) {
  const results = scenarios.map(replayScenario);
  const metrics: ReplayMetrics = {
    scenarios: results.length,
    turns: 0,
    plans: 0,
    clarifications: 0,
    conflictQuestions: 0,
    revisions: 0,
    preferenceInherited: 0,
    memoryInjectedTurns: 0,
  };
  for (const result of results) {
    metrics.turns += result.traces.length;
    for (const trace of result.traces) {
      if (trace.outcome === "plan") metrics.plans += 1;
      if (trace.outcome === "clarify") metrics.clarifications += 1;
      if (trace.outcome === "conflict") metrics.conflictQuestions += 1;
      if (trace.plan?.revision?.changes?.length) metrics.revisions += 1;
      if (trace.plan?.preferenceNotes?.length) metrics.preferenceInherited += 1;
      if (trace.planningInput.includes("【会话工作记忆")) metrics.memoryInjectedTurns += 1;
    }
  }
  return {
    ok: results.every((result) => result.passed),
    metrics,
    results: results.map((result) => ({
      name: result.name,
      passed: result.passed,
      failures: result.failures,
    })),
  };
}