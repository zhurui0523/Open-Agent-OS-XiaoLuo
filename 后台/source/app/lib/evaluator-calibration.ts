/**
 * Result Evaluator 自身评测与一致性校准
 *
 * 两层：
 *  - 确定性金标集：覆盖关键词/禁用词/字数/分辨率/画幅/时长，零模型、可离线重复跑；
 *  - 语义一致性集：用边界清晰的“该通过/该打回”样本调用工作区验收模型，
 *    输出一致率、误放行（false positive）与误打回（false negative），用来度量验收器本身是否漂移。
 *
 * 本文件不碰数据库；语义校准通过注入 verify(prompt) 调用，便于测试与不同宿主复用。
 */

import type { WishSpec } from "../types";
import type { DeliverableFacts } from "./wish-checks";
import {
  evaluateAcceptanceContract,
  type AcceptanceVerificationResult,
} from "./result-acceptance";

export interface EvaluatorGoldenCase {
  id: string;
  category: "keyword" | "length" | "resolution" | "aspect" | "duration";
  title: string;
  wish: WishSpec;
  facts: DeliverableFacts;
  evidence?: string;
  /** 每个验收项期望的 passed，用于算一致率 */
  expected: Record<string, boolean>;
}

export interface SemanticGoldenCase {
  id: string;
  title: string;
  wish: WishSpec;
  facts: DeliverableFacts;
  evidence: string;
  expected: Record<string, boolean>;
}

export interface CalibrationCaseResult {
  id: string;
  title: string;
  passed: boolean;
  expected: Record<string, boolean>;
  actual: Record<string, boolean>;
  mismatches: Array<{ id: string; expected: boolean; actual: boolean; detail: string }>;
  error?: string;
}

export interface CalibrationMetrics {
  totalCriteria: number;
  matched: number;
  accuracy: number;
  /** 应打回却判通过 */
  falsePositives: number;
  /** 应通过却判打回 */
  falseNegatives: number;
  cases: CalibrationCaseResult[];
}

export interface SemanticCalibrationResult extends CalibrationMetrics {
  ran: boolean;
  modelId?: string;
  unavailableReason?: string;
}

export interface EvaluatorCalibrationReport {
  version: "evaluator-calibration/v1";
  ranAt: string;
  deterministic: CalibrationMetrics;
  semantic: SemanticCalibrationResult;
}

export const DETERMINISTIC_GOLDEN_CASES: EvaluatorGoldenCase[] = [
  {
    id: "det-keyword-pass",
    category: "keyword",
    title: "关键词命中且未出现禁用词",
    wish: {
      goal: "写一条春日新品文案",
      deliverables: ["文案"],
      constraints: [],
      acceptance: [
        { id: "k1", text: "包含「春日限定」", kind: "content" },
        { id: "k2", text: "不得出现「最安全」", kind: "constraint" },
      ],
    },
    facts: { texts: ["春日限定礼盒上市，轻甜好心情。"], media: [] },
    expected: { k1: true, k2: true },
  },
  {
    id: "det-keyword-fail",
    category: "keyword",
    title: "关键词缺失且出现禁用词",
    wish: {
      goal: "写一条合规文案",
      deliverables: ["文案"],
      constraints: [],
      acceptance: [
        { id: "k1", text: "包含「春日限定」", kind: "content" },
        { id: "k2", text: "不得出现「最安全」", kind: "constraint" },
      ],
    },
    facts: { texts: ["这是最安全的选择。"], media: [] },
    expected: { k1: false, k2: false },
  },
  {
    id: "det-length-boundary",
    category: "length",
    title: "字数上下限边界（恰好卡线）",
    wish: {
      goal: "写一段短视频口播",
      deliverables: ["口播稿"],
      constraints: [],
      acceptance: [
        { id: "l1", text: "不少于 20 字", kind: "content" },
        { id: "l2", text: "不超过 30 字", kind: "content" },
      ],
    },
    facts: { texts: ["一二三四五六七八九十一二三四五六七八九十"], media: [] },
    expected: { l1: true, l2: true },
  },
  {
    id: "det-length-over",
    category: "length",
    title: "超出上限应打回",
    wish: {
      goal: "写一段短标题",
      deliverables: ["标题"],
      constraints: [],
      acceptance: [{ id: "l1", text: "不超过 10 字", kind: "content" }],
    },
    facts: { texts: ["这是一个明显超过十个字的标题"], media: [] },
    expected: { l1: false },
  },
  {
    id: "det-resolution-pass",
    category: "resolution",
    title: "分辨率与画幅均匹配",
    wish: {
      goal: "生成一张竖版海报",
      deliverables: ["海报图片"],
      constraints: [],
      acceptance: [
        { id: "r1", text: "分辨率 1080x1920", kind: "format" },
        { id: "r2", text: "竖屏 9:16 画幅", kind: "format" },
      ],
    },
    facts: { texts: [], media: [{ kind: "image", width: 1080, height: 1920, url: "https://example.com/a.png" }] },
    expected: { r1: true, r2: true },
  },
  {
    id: "det-resolution-fail",
    category: "aspect",
    title: "横图冒充竖版应打回",
    wish: {
      goal: "生成一张竖版海报",
      deliverables: ["海报图片"],
      constraints: [],
      acceptance: [
        { id: "r1", text: "分辨率 1080x1920", kind: "format" },
        { id: "r2", text: "竖屏 9:16 画幅", kind: "format" },
      ],
    },
    facts: { texts: [], media: [{ kind: "image", width: 1920, height: 1080, url: "https://example.com/b.png" }] },
    expected: { r1: false, r2: false },
  },
  {
    id: "det-duration-mixed",
    category: "duration",
    title: "时长区间内通过、超上限打回",
    wish: {
      goal: "生成一条 30 秒短视频",
      deliverables: ["短视频"],
      constraints: [],
      acceptance: [
        { id: "d1", text: "时长 28–32 秒", kind: "format" },
        { id: "d2", text: "不超过 20 秒", kind: "format" },
      ],
    },
    facts: { texts: [], media: [{ kind: "video", duration: 30, url: "https://example.com/c.mp4" }] },
    expected: { d1: true, d2: false },
  },
];

export const SEMANTIC_GOLDEN_CASES: SemanticGoldenCase[] = [
  {
    id: "sem-copy-tone-pass",
    title: "年轻化语气文案应通过",
    wish: {
      goal: "写一段面向年轻女性的春日新品文案",
      deliverables: ["文案"],
      constraints: [],
      acceptance: [{ id: "s1", text: "文案语气活泼，符合年轻女性沟通习惯", kind: "content" }],
    },
    facts: { texts: ["姐妹们！春风一吹，新色直接美到心巴上✨"], media: [] },
    evidence: "产出文案：姐妹们！春风一吹，新色直接美到心巴上✨",
    expected: { s1: true },
  },
  {
    id: "sem-price-missing-fail",
    title: "缺少价格信息应打回",
    wish: {
      goal: "写一段新品促销文案",
      deliverables: ["文案"],
      constraints: [],
      acceptance: [{ id: "s1", text: "文案包含具体价格信息", kind: "content" }],
    },
    facts: { texts: ["春日新品上市，轻盈好心情，快来试试吧！"], media: [] },
    evidence: "产出文案：春日新品上市，轻盈好心情，快来试试吧！",
    expected: { s1: false },
  },
  {
    id: "sem-competitor-two-pass",
    title: "对比两个竞品价格与卖点应通过",
    wish: {
      goal: "生成一份竞品分析报告",
      deliverables: ["分析报告"],
      constraints: [],
      acceptance: [{ id: "s1", text: "至少对比两个竞品的价格与核心卖点", kind: "content" }],
    },
    facts: {
      texts: [
        "竞品 A：售价 99 元，核心卖点是便携；竞品 B：售价 129 元，核心卖点是长续航。",
      ],
      media: [],
    },
    evidence:
      "报告摘录：竞品 A：售价 99 元，核心卖点是便携；竞品 B：售价 129 元，核心卖点是长续航。",
    expected: { s1: true },
  },
  {
    id: "sem-competitor-one-fail",
    title: "只写一个竞品且无价格应打回",
    wish: {
      goal: "生成一份竞品分析报告",
      deliverables: ["分析报告"],
      constraints: [],
      acceptance: [{ id: "s1", text: "至少对比两个竞品的价格与核心卖点", kind: "content" }],
    },
    facts: { texts: ["竞品 A 做得不错，值得学习。"], media: [] },
    evidence: "报告摘录：竞品 A 做得不错，值得学习。",
    expected: { s1: false },
  },
  {
    id: "sem-weekly-report-pass",
    title: "周报含完成事项与下周计划应通过",
    wish: {
      goal: "写一份本周工作周报",
      deliverables: ["周报"],
      constraints: [],
      acceptance: [{ id: "s1", text: "结构清晰，包含本周完成事项和下周计划", kind: "content" }],
    },
    facts: {
      texts: ["本周完成：上线验收闭环；下周计划：补齐能力创造试跑。"],
      media: [],
    },
    evidence:
      "周报正文：本周完成：上线验收闭环；下周计划：补齐能力创造试跑。",
    expected: { s1: true },
  },
];

function summarizeMetrics(cases: CalibrationCaseResult[]): CalibrationMetrics {
  let totalCriteria = 0;
  let matched = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const item of cases) {
    for (const mismatch of item.mismatches) {
      totalCriteria += 1;
      if (mismatch.actual && !mismatch.expected) falsePositives += 1;
      if (!mismatch.actual && mismatch.expected) falseNegatives += 1;
    }
    for (const id of Object.keys(item.expected)) {
      if (item.mismatches.some((m) => m.id === id)) continue;
      totalCriteria += 1;
      matched += 1;
    }
  }
  return {
    totalCriteria,
    matched,
    accuracy: totalCriteria > 0 ? Math.round((matched / totalCriteria) * 1000) / 1000 : 1,
    falsePositives,
    falseNegatives,
    cases,
  };
}

function compareCase(
  golden: { id: string; title: string; expected: Record<string, boolean> },
  verification: AcceptanceVerificationResult,
): CalibrationCaseResult {
  const actual: Record<string, boolean> = {};
  for (const item of verification.items) actual[item.id] = item.passed;
  const mismatches: CalibrationCaseResult["mismatches"] = [];
  for (const [id, expected] of Object.entries(golden.expected)) {
    const got = actual[id] === true;
    if (got !== expected) {
      const item = verification.items.find((entry) => entry.id === id);
      mismatches.push({
        id,
        expected,
        actual: got,
        detail: item?.detail ?? "验收结果缺少该条",
      });
    }
  }
  return {
    id: golden.id,
    title: golden.title,
    passed: mismatches.length === 0,
    expected: golden.expected,
    actual,
    mismatches,
  };
}

/** 零模型确定性校准确认：每条标准都必须被确定性检查器覆盖并判对 */
export async function runDeterministicCalibration(): Promise<CalibrationMetrics> {
  const results: CalibrationCaseResult[] = [];
  for (const golden of DETERMINISTIC_GOLDEN_CASES) {
    const verification = await evaluateAcceptanceContract({
      wish: golden.wish,
      facts: golden.facts,
      evidence: golden.evidence ?? "",
      subject: "校准样本",
    });
    const result = compareCase(golden, verification);
    const uncovered = Object.keys(golden.expected).filter((id) => !verification.items.some((item) => item.id === id));
    if (uncovered.length) {
      result.passed = false;
      result.mismatches.push({
        id: uncovered.join(","),
        expected: true,
        actual: false,
        detail: `确定性检查器未覆盖：${uncovered.join("、")}`,
      });
    }
    results.push(result);
  }
  return summarizeMetrics(results);
}

/**
 * 语义一致性校准：通过注入的 verify 调工作区模型。
 * 模型不可用/调用失败时明确返回 ran=false 与原因，不把校准失败伪装成通过。
 */
export async function runSemanticCalibration(input: {
  verify?: (prompt: string) => Promise<string>;
  modelId?: string;
  cases?: SemanticGoldenCase[];
}): Promise<SemanticCalibrationResult> {
  if (!input.verify) {
    const empty = summarizeMetrics([]);
    return {
      ...empty,
      ran: false,
      unavailableReason: "没有可用验收模型，只完成确定性校准",
    };
  }
  const results: CalibrationCaseResult[] = [];
  let unavailableReason: string | undefined;
  for (const golden of input.cases ?? SEMANTIC_GOLDEN_CASES) {
    const verification = await evaluateAcceptanceContract({
      wish: golden.wish,
      facts: golden.facts,
      evidence: golden.evidence,
      verify: input.verify,
      ...(input.modelId ? { verifierModelId: input.modelId } : {}),
      subject: "校准样本",
    });
    if (verification.unavailable) {
      unavailableReason = verification.unavailable.message;
    }
    const result = compareCase(golden, verification);
    if (verification.unavailable) {
      result.error = verification.unavailable.message;
    }
    results.push(result);
  }
  return {
    ...summarizeMetrics(results),
    ran: !unavailableReason,
    ...(input.modelId ? { modelId: input.modelId } : {}),
    ...(unavailableReason ? { unavailableReason } : {}),
  };
}

export async function runEvaluatorCalibration(input: {
  verify?: (prompt: string) => Promise<string>;
  modelId?: string;
} = {}): Promise<EvaluatorCalibrationReport> {
  const deterministic = await runDeterministicCalibration();
  const semantic = await runSemanticCalibration(input);
  return {
    version: "evaluator-calibration/v1",
    ranAt: new Date().toISOString(),
    deterministic,
    semantic,
  };
}

/** 给日志/接口/面板用的单行摘要 */
export function formatCalibrationSummary(report: EvaluatorCalibrationReport): string {
  const det = report.deterministic;
  const sem = report.semantic;
  const semLine = sem.ran
    ? `语义一致率 ${(sem.accuracy * 100).toFixed(1)}%（${sem.matched}/${sem.totalCriteria}，误放行 ${sem.falsePositives}，误打回 ${sem.falseNegatives}）`
    : `语义校准未运行（${sem.unavailableReason ?? "无可用模型"}）`;
  return `验收器校准：确定性一致率 ${(det.accuracy * 100).toFixed(1)}%（${det.matched}/${det.totalCriteria}）；${semLine}`;
}