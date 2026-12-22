/**
 * 能力功能性试跑（Capability Trial）
 *
 * 生成能力（DCE / Creation Factory）不能只看结构合规：还要真实跑一个样本任务，
 * 用同一套 Result Evaluator（确定性 + 语义验收）逐条打分；不通过可带失败原因重试。
 * solve/verify 由宿主注入模型调用，本文件保持纯函数、可测试。
 */

import type { WishAcceptanceItem, WishSpec } from "../types";
import {
  evaluateAcceptanceContract,
  type AcceptanceVerificationResult,
} from "./result-acceptance";

export interface CapabilityTrialInput {
  instructions: string;
  sampleTask: string;
  /** 验收标准文本；为空时使用通用交付标准 */
  acceptance?: string[];
  /** 调被测能力产出结果（system=能力指令，user=样本任务/重试反馈） */
  solve: (prompt: string, attempt: number) => Promise<string>;
  /** 独立验收模型调用（未提供时只做确定性校验） */
  verify?: (prompt: string) => Promise<string>;
  verifierModelId?: string;
  maxAttempts?: number;
  /** 功能验收失败后的自动迭代：根据失败项改写能力指令，最多迭代 1 轮 */
  reviseInstructions?: (instructions: string, failed: Array<{ text: string; reason: string }>, iteration: number) => Promise<string> | string;
  maxSpecIterations?: number;
}

export interface CapabilityTrialCheck {
  id: string;
  text: string;
  passed: boolean;
  via: "deterministic" | "model";
  detail: string;
}

export interface CapabilityTrialResult {
  ran: boolean;
  passed: boolean;
  /** 0–100 分：最后一次尝试的验收项通过率 */
  score: number;
  attempts: number;
  maxAttempts: number;
  checks: CapabilityTrialCheck[];
  failed: Array<{ id: string; text: string; reason: string; via: string }>;
  outputPreview: string;
  sampleTask: string;
  acceptance: string[];
  unavailableReason?: string;
  /** 生成后自动迭代的规格修订轮数（0=未触发） */
  specIterations?: number;
  /** 自动迭代后改写的能力指令；通过时由调用方写回规格 */
  revisedInstructions?: string;
}

const DEFAULT_ACCEPTANCE = [
  "给出与样本任务目标一致的可执行结果",
  "结果包含结论与可复核依据，不编造未提供的事实",
];

export function buildCapabilityTrialWish(goal: string, acceptance?: string[]): WishSpec {
  const criteria = (acceptance ?? []).map((item) => String(item ?? "").trim()).filter(Boolean);
  const texts = criteria.length ? criteria : DEFAULT_ACCEPTANCE;
  const items: WishAcceptanceItem[] = texts.map((text, index) => ({
    id: `trial_${index + 1}`,
    text,
    kind: /(分辨率|画幅|时长|字数|不超过|不少于|格式)/.test(text) ? "format" : "content",
  }));
  return {
    goal: goal.trim() || "完成样本任务",
    deliverables: ["可复核的样本任务结果"],
    constraints: [],
    acceptance: items,
  };
}

export function buildCapabilitySampleTask(goal: string, brief?: string): string {
  const target = (brief || goal || "").trim().slice(0, 800);
  return [
    "这是一个用于验证能力是否可用的样本任务，请直接产出完整结果，不要只写计划。",
    `任务：${target || "按能力说明完成一个典型小任务"}`,
    "请按能力指令中的步骤执行，输出结论、依据与可复核产物。",
  ].join("\n");
}

export function buildCapabilitySolvePrompt(
  instructions: string,
  sampleTask: string,
  previous?: { output: string; feedback: string },
): string {
  const parts = [
    "【能力指令】",
    instructions.trim(),
    "",
    "【样本任务】",
    sampleTask.trim(),
  ];
  if (previous) {
    parts.push(
      "",
      "【上一次试跑未通过，请在本次修正】",
      `上次输出摘要：${previous.output.trim().slice(0, 600) || "（空）"}`,
      `需修正问题：\n${previous.feedback.trim().slice(0, 1200)}`,
    );
  }
  return parts.join("\n");
}

/** 根据功能试跑失败项自动追加返工约束（确定性兜底，不依赖二次模型改写） */
export function reviseInstructionsFromTrial(
  instructions: string,
  failed: Array<{ text: string; reason: string }>,
): string {
  const base = String(instructions ?? "").trim();
  const lines = failed
    .slice(0, 5)
    .map((item, index) => `${index + 1}. 必须满足验收项「${item.text}」——上次失败原因：${item.reason}`)
    .join("\n");
  if (!lines) return base;
  return (base + "\n\n【自动返工补充】\n" + lines).slice(0, 4000);
}

export async function runCapabilityTrial(
  input: CapabilityTrialInput,
): Promise<CapabilityTrialResult> {
  const instructions = String(input.instructions ?? "").trim();
  const sampleTask = String(input.sampleTask ?? "").trim();
  const acceptanceTexts =
    (input.acceptance ?? []).map((item) => String(item ?? "").trim()).filter(Boolean).length > 0
      ? input.acceptance!.map((item) => String(item).trim()).filter(Boolean)
      : [...DEFAULT_ACCEPTANCE];
  const wish = buildCapabilityTrialWish(sampleTask, acceptanceTexts);
  const maxAttempts = Math.min(3, Math.max(1, Math.trunc(Number(input.maxAttempts) || 1)));
  const base: CapabilityTrialResult = {
    ran: false,
    passed: false,
    score: 0,
    attempts: 0,
    maxAttempts,
    checks: [],
    failed: [],
    outputPreview: "",
    sampleTask,
    acceptance: acceptanceTexts,
  };
  if (!instructions) {
    return { ...base, unavailableReason: "缺少能力指令，无法试跑" };
  }
  if (!sampleTask) {
    return { ...base, unavailableReason: "缺少样本任务，无法试跑" };
  }

  let lastVerification: AcceptanceVerificationResult | null = null;
  let lastOutput = "";
  let attempts = 0;
  let activeInstructions = instructions;
  const maxSpecIterations = Math.min(
    1,
    Math.max(0, Math.trunc(Number(input.maxSpecIterations ?? (input.reviseInstructions ? 1 : 0)) || 0)),
  );
  let specIterations = 0;

  for (let specRound = 0; specRound <= maxSpecIterations; specRound += 1) {
    if (specRound > 0) {
      const failedForRevision = lastVerification?.failed ?? [];
      if (!input.reviseInstructions || !failedForRevision.length) break;
      try {
        const revised = String(
          (await input.reviseInstructions(activeInstructions, failedForRevision, specRound)) ?? "",
        ).trim();
        if (!revised || revised === activeInstructions) break;
        activeInstructions = revised.slice(0, 4000);
        specIterations = specRound;
      } catch {
        break;
      }
    }
    let previous: { output: string; feedback: string } | undefined;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts = attempt;
      const prompt = buildCapabilitySolvePrompt(activeInstructions, sampleTask, previous);
      let output = "";
      try {
        output = String((await input.solve(prompt, attempt)) ?? "").trim();
      } catch (error) {
        return {
          ...base,
          attempts,
          unavailableReason: `能力执行失败：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      lastOutput = output;
      if (!output) {
        lastVerification = null;
        previous = {
          output: "",
          feedback: "上一次没有任何输出，请直接产出完整结果。",
        };
        if (attempt === maxAttempts) {
          const errorResult: CapabilityTrialResult = {
            ...base,
            ran: true,
            passed: false,
            score: 0,
            attempts,
            checks: [],
            failed: wish.acceptance.map((criterion) => ({
              id: criterion.id,
              text: criterion.text,
              reason: "能力试跑没有产出任何结果",
              via: "deterministic",
            })),
            outputPreview: "",
            unavailableReason: "能力试跑输出为空",
          };
          if (specRound >= maxSpecIterations || !input.reviseInstructions) return errorResult;
        }
        continue;
      }

      const verification = await evaluateAcceptanceContract({
        wish,
        facts: { texts: [output], media: [] },
        evidence: output,
        subject: "能力试跑",
        ...(input.verify
          ? {
              verify: input.verify,
              ...(input.verifierModelId ? { verifierModelId: input.verifierModelId } : {}),
            }
          : {}),
      });
      lastVerification = verification;
      if (!verification.unavailable && verification.failed.length === 0) break;
      previous = {
        output,
        feedback:
          verification.failed.length > 0
            ? verification.failed.map((item) => `- ${item.text}：${item.reason}`).join("\n")
            : verification.unavailable?.message ?? "验收模型不可用",
      };
    }
    if (lastVerification && !lastVerification.unavailable && lastVerification.failed.length === 0) break;
  }

  const verification = lastVerification;
  const checks: CapabilityTrialCheck[] = (verification?.items ?? []).map((item) => ({
    id: item.id,
    text: item.text,
    passed: item.passed,
    via: item.via,
    detail: item.detail,
  }));
  const failed = verification?.failed ?? [];
  const score =
    verification && verification.total > 0
      ? Math.round((verification.passed / verification.total) * 100)
      : 0;
  const unavailableReason = verification?.unavailable?.message;
  const revisedInstructions =
    specIterations > 0 && verification && !verification.unavailable && verification.failed.length === 0
      ? activeInstructions
      : undefined;
  const passed =
    Boolean(verification) &&
    !verification?.unavailable &&
    failed.length === 0 &&
    score >= 100;

  return {
    ran: true,
    passed,
    score,
    attempts,
    maxAttempts,
    checks,
    failed,
    outputPreview: lastOutput.slice(0, 600),
    sampleTask,
    acceptance: acceptanceTexts,
    ...(unavailableReason ? { unavailableReason } : {}),
    ...(specIterations > 0 ? { specIterations } : {}),
    ...(revisedInstructions ? { revisedInstructions } : {}),
  };
}

export function formatCapabilityTrialSummary(result: CapabilityTrialResult): string {
  if (!result.ran) {
    return `功能试跑未完成：${result.unavailableReason ?? "未知原因"}`;
  }
  return `功能试跑 ${result.passed ? "通过" : "未通过"}：得分 ${result.score}（第 ${result.attempts}/${result.maxAttempts} 次）${
    result.unavailableReason ? `；${result.unavailableReason}` : ""
  }`;
}