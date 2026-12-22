/**
 * Result Evaluator 共享验收内核：
 * 愿望式任务（kernel run）与普通工作任务（小逻大脑回合）共用同一套验收规则——
 * 1. 先跑确定性检查（wish-checks：文本长度 / 关键词 / 分辨率 / 时长 / 画幅）；
 * 2. 剩余项交给独立语义验收模型，逐条返回 passed + reason；
 * 3. 任一条未通过都汇总为 failed，由调用方决定返工或门禁失败。
 *
 * 本文件只依赖纯函数与类型，不碰数据库/网络，聊天内核与 Kernel Worker 都能直接引用。
 */
import type { WishAcceptanceItem, WishSpec } from "../types";
import type { WorkGoalContract } from "./work-goal-contract";
import {
  checkWishDeterministically,
  collectMediaFactsFromOutputs,
  isFormatCriterionText,
  type DeliverableFacts,
  type DeterministicVerdict,
} from "./wish-checks";

export type AcceptanceVia = "deterministic" | "model";

export interface AcceptanceFailure {
  id: string;
  text: string;
  kind: WishAcceptanceItem["kind"];
  reason: string;
  via: AcceptanceVia;
  /** 未提供实测证据/模型判为未验证（功能类验收项常见） */
  unverified?: boolean;
}

export interface AcceptanceItemVerdict {
  id: string;
  text: string;
  kind: WishAcceptanceItem["kind"];
  passed: boolean;
  via: AcceptanceVia;
  /** 直接可渲染进 checks.detail 的说明 */
  detail: string;
  /** 语义验收员引用的证据出处（有则回传，便于审计） */
  evidence?: string;
  /** 缺少实测证据、模型无法确认 */
  unverified?: boolean;
}

export interface AcceptanceVerificationResult {
  goal: string;
  total: number;
  passed: number;
  failed: AcceptanceFailure[];
  verdict: string;
  deterministicCount: number;
  verifierModelId?: string;
  unavailable?: {
    code: "no_model" | "call_failed";
    message: string;
    detail: string;
  };
  items: AcceptanceItemVerdict[];
}

export interface VerifyAcceptanceInput {
  wish: WishSpec;
  facts: DeliverableFacts;
  evidence: string;
  /** 独立验收模型调用（只喂验收 prompt，不带解题上下文）；缺省时只做确定性校验 */
  verify?: (prompt: string) => Promise<string>;
  verifierModelId?: string;
  /** 文案里的主体称呼：愿望单 / 任务 */
  subject?: string;
}

export function parseVerifierJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text;
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("验收模型未返回 JSON");
  return JSON.parse(fenced.slice(start, end + 1)) as unknown;
}

export function buildAcceptancePrompt(
  wish: WishSpec,
  pending: WishAcceptanceItem[],
  evidence: string,
): string {
  const criteria = pending
    .map((item, index) => `${index + 1}. [${item.id}]（${item.kind}）${item.text}`)
    .join("\n");
  return [
    "你是独立的验收员，只依据给出的产出证据逐条判定验收标准，不替产出辩护。",
    "只返回 JSON，不要 Markdown。",
    '结构：{"overall":"string","results":[{"id":"验收项 id","status":"passed|failed|unverified","passed":true|false,"evidence":"引用的证据出处或摘录（不超过120字）","reason":"不超过80字"}]}',
    `用户目标：${wish.goal}`,
    wish.deliverables.length ? `交付物：\n${wish.deliverables.map((d) => `- ${d}`).join("\n")}` : "",
    wish.constraints.length ? `约束：\n${wish.constraints.map((c) => `- ${c}`).join("\n")}` : "",
    `验收标准（每条都必须给出 id、status、passed、evidence、reason）：\n${criteria}`,
    "判定规则：",
    "1. 证据明确支持 → status=passed、passed=true；证据不足、缺失、矛盾或明显不达标 → status=failed、passed=false，并在 reason 写清缺什么；不得猜测。",
    "2. 每条结果必须填 evidence：引用证据里的具体工具输出、产物路径或最终回复片段；没有证据支撑就不能判 passed。",
    "3. 标有「功能可用：…」的验收项属于行为验证：必须有实测/运行证据（交互测试或自动化校验结果、浏览器操作记录、命令/测试输出、或截图配合交互记录）；只有源码实现、最终回复自述或静态截图 → 不能判 passed，必须 status=unverified、passed=false，reason 写明缺哪项实测证据。",
    `待验收的产出证据：\n${evidence || "（没有任何产出证据）"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function evaluateAcceptanceContract(
  input: VerifyAcceptanceInput,
): Promise<AcceptanceVerificationResult> {
  const { wish } = input;
  const subject = input.subject ?? "愿望单";
  const total = wish.acceptance.length;
  const deterministic = new Map<string, DeterministicVerdict>(
    checkWishDeterministically(wish, input.facts).map((verdict) => [verdict.id, verdict]),
  );
  const pending = wish.acceptance.filter((criterion) => !deterministic.has(criterion.id));
  let passedCount = 0;
  const failed: AcceptanceFailure[] = [];
  const items: AcceptanceItemVerdict[] = [];

  for (const criterion of wish.acceptance) {
    const verdict = deterministic.get(criterion.id);
    if (!verdict) continue;
    const reason = `确定性校验（${verdict.checker}）：${verdict.reason}`;
    if (verdict.passed) {
      passedCount += 1;
    } else {
      failed.push({
        id: criterion.id,
        text: criterion.text,
        kind: criterion.kind,
        reason,
        via: "deterministic",
      });
    }
    items.push({
      id: criterion.id,
      text: criterion.text,
      kind: criterion.kind,
      passed: verdict.passed,
      via: "deterministic",
      detail: `[${criterion.kind}] ${criterion.text} —— ${reason}`,
    });
  }
  const deterministicCount = deterministic.size;

  if (!pending.length) {
    return {
      goal: wish.goal,
      total,
      passed: passedCount,
      failed,
      verdict: failed.length
        ? `确定性校验：${passedCount}/${total} 项通过，${failed.length} 项未达标`
        : `确定性校验：${total} 项全部通过`,
      deterministicCount,
      items,
    };
  }

  if (!input.verify) {
    return {
      goal: wish.goal,
      total,
      passed: passedCount,
      failed,
      verdict:
        deterministicCount > 0
          ? `部分验证：${deterministicCount} 项完成确定性校验，${pending.length} 项未验证`
          : "未验证：没有可用文本模型",
      deterministicCount,
      items,
      unavailable: {
        code: "no_model",
        message:
          deterministicCount > 0
            ? `未找到可用的文本模型，${pending.length} 项验收标准未做语义判定（其余 ${deterministicCount} 项已完成确定性校验）`
            : `未找到可用的文本模型，${subject}验收标准未做语义判定（仅完成结构验收）`,
        detail: "没有可用文本模型",
      },
    };
  }

  const prompt = buildAcceptancePrompt(wish, pending, input.evidence);
  try {
    const text = await input.verify(prompt);
    const parsed = parseVerifierJson(text) as {
      overall?: unknown;
      results?: unknown;
    };
    const verdictMap = new Map<
      string,
      { passed: boolean; status: "passed" | "failed" | "unverified"; evidence: string; reason: string }
    >();
    if (Array.isArray(parsed.results)) {
      for (const raw of parsed.results) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as { id?: unknown; passed?: unknown; status?: unknown; evidence?: unknown; reason?: unknown };
        const id = String(item.id ?? "").trim();
        if (!id) continue;
        const statusRaw = String(item.status ?? "").trim().toLowerCase();
        const status: "passed" | "failed" | "unverified" =
          statusRaw === "passed" || statusRaw === "failed" || statusRaw === "unverified"
            ? statusRaw
            : item.passed === true || item.passed === "true"
              ? "passed"
              : "failed";
        verdictMap.set(id, {
          passed: status === "passed",
          status,
          evidence: String(item.evidence ?? "").trim().slice(0, 200),
          reason: String(item.reason ?? "").trim().slice(0, 200),
        });
      }
    }
    for (const criterion of pending) {
      const verdict = verdictMap.get(criterion.id);
      const needsRuntimeEvidence = /^功能可用[：:]/.test(criterion.text);
      let ok = verdict?.passed === true;
      let unverified = verdict?.status === "unverified";
      let reason = verdict?.reason || (verdict ? "验收未通过" : "验收模型未返回该条判定");
      // 行为级验收项必须有实测证据：只判通过但没引用任何证据 → 按未验证处理
      if (ok && needsRuntimeEvidence && !verdict?.evidence) {
        ok = false;
        unverified = true;
        reason = "未验证：功能项判定通过但未提供实测证据（交互/运行/测试输出）";
      }
      if (unverified && !/^未验证/.test(reason)) reason = `未验证：${reason}`;
      if (ok) {
        passedCount += 1;
      } else {
        failed.push({
          id: criterion.id,
          text: criterion.text,
          kind: criterion.kind,
          reason,
          via: "model",
          ...(unverified ? { unverified: true } : {}),
        });
      }
      const evidenceNote = verdict?.evidence ? `（证据：${verdict.evidence}）` : "";
      items.push({
        id: criterion.id,
        text: criterion.text,
        kind: criterion.kind,
        passed: ok,
        via: "model",
        detail: `[${criterion.kind}] ${criterion.text} —— ${reason}${evidenceNote}`,
        ...(verdict?.evidence ? { evidence: verdict.evidence } : {}),
        ...(unverified ? { unverified: true } : {}),
      });
    }
    return {
      goal: wish.goal,
      total,
      passed: passedCount,
      failed,
      verdict:
        String(parsed.overall ?? "").trim().slice(0, 300) ||
        (failed.length ? "存在未通过的验收项" : "全部验收项通过"),
      deterministicCount,
      ...(input.verifierModelId ? { verifierModelId: input.verifierModelId } : {}),
      items,
    };
  } catch (error) {
    return {
      goal: wish.goal,
      total,
      passed: passedCount,
      failed,
      verdict: "部分验证：语义验收模型调用失败",
      deterministicCount,
      items,
      unavailable: {
        code: "call_failed",
        message: `${subject}验收模型调用失败，未做语义判定：${error instanceof Error ? error.message : "未知错误"}`,
        detail: "验收模型调用失败",
      },
    };
  }
}

/** 普通工作任务的验收文本 → 愿望单同款验收项（同走确定性 + 语义两层判定） */
export function workContractToWishSpec(contract: WorkGoalContract): WishSpec {
  const acceptance: WishAcceptanceItem[] = contract.acceptance.map((text, index) => {
    const kind: WishAcceptanceItem["kind"] = isFormatCriterionText(text)
      ? "format"
      : /(禁用|不要|禁止|不得|必须|包含|不少于|不超过|约束)/.test(text)
        ? "constraint"
        : "content";
    return { id: `work_crit_${index + 1}`, text, kind };
  });
  return {
    goal: contract.goal,
    deliverables: contract.deliverables,
    constraints: contract.constraints,
    acceptance,
  };
}

/** 从一轮聊天产出里收集确定性检查可用的事实：最终回复作为文本，工具输出 JSON 里的媒体元数据 */
export function buildWorkTaskFacts(finalContent: string, toolOutputs: string[]): DeliverableFacts {
  const texts = finalContent.trim() ? [finalContent.trim()] : [];
  return { texts, media: collectMediaFactsFromOutputs(toolOutputs) };
}