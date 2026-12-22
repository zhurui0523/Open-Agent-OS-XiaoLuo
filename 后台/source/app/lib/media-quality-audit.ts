/**
 * 结果验证：媒体视觉质量抽检纯内核。
 *
 * 分辨率 / 画幅 / 时长只能证明文件规格正确，不能证明画面可用。
 * 这里把图片素材按固定规则抽样，交给具备视觉能力的模型逐张判定，
 * 输出可追踪的判定与问题原因；不依赖数据库与模型网关，便于测试。
 */

import type { MediaFact } from "./wish-checks";

export interface MediaVisualSample {
  /** 1-based 序号，与模型返回结果对应 */
  index: number;
  url: string;
  width?: number;
  height?: number;
}

export interface MediaVisualVerdict {
  index: number;
  passed: boolean;
  score: number;
  issues: string[];
  reason: string;
}

export interface MediaVisualAuditResult {
  ran: boolean;
  passed: boolean;
  totalImages: number;
  sampled: number;
  passedCount: number;
  averageScore: number | null;
  modelId?: string;
  verdicts: MediaVisualVerdict[];
  unavailableReason?: string;
}

export interface MediaVisualAuditInput {
  media: MediaFact[];
  criteria?: string[];
  goal?: string;
  limit?: number;
}

const DEFAULT_LIMIT = 4;
export const DEFAULT_MEDIA_VISUAL_CRITERIA = [
  "画面主体清晰可辨，无明显残缺、变形或严重模糊",
  "画面内文字无乱码、错字或明显拼接痕迹",
  "构图与内容符合任务目标及验收要求，无与需求明显冲突的元素",
];

function clampLimit(value: number | undefined) {
  if (!Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(8, Math.trunc(value as number)));
}

function finitePositive(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : undefined;
}

/** 从媒体事实里筛选可访问的图片并按等距抽样，保证样本可预期、可复现 */
export function selectMediaVisualSamples(
  media: MediaFact[],
  limit = DEFAULT_LIMIT,
): MediaVisualSample[] {
  const seen = new Set<string>();
  const images: Array<Omit<MediaVisualSample, "index">> = [];
  for (const fact of media) {
    if (fact.kind !== "image") continue;
    const url = typeof fact.url === "string" ? fact.url.trim() : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    images.push({
      url,
      ...(finitePositive(fact.width) ? { width: finitePositive(fact.width) } : {}),
      ...(finitePositive(fact.height) ? { height: finitePositive(fact.height) } : {}),
    });
  }
  const max = clampLimit(limit);
  if (images.length <= max) {
    return images.map((item, i) => ({ index: i + 1, ...item }));
  }
  const picked: Array<Omit<MediaVisualSample, "index">> = [];
  for (let i = 0; i < max; i += 1) {
    const at = Math.floor((i * images.length) / max);
    picked.push(images[at]);
  }
  return picked.map((item, i) => ({ index: i + 1, ...item }));
}

export function buildMediaVisualAuditPrompt(
  samples: MediaVisualSample[],
  input: Pick<MediaVisualAuditInput, "criteria" | "goal"> = {},
): string {
  const criteria = (input.criteria ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const rules = criteria.length ? criteria : DEFAULT_MEDIA_VISUAL_CRITERIA;
  const goal = input.goal?.trim();
  const lines = [
    "你是独立的媒体视觉质检员。请逐张查看随附图片，只依据画面中实际可见的内容判定，不替产出辩护。",
    "质检重点：",
    ...rules.map((rule, i) => `${i + 1}. ${rule}`),
  ];
  if (goal) lines.push(`任务目标：${goal.slice(0, 600)}`);
  lines.push(
    "判断要求：",
    "- 每张图片必须给出 passed（是否达到可用标准）、score（0-100）、issues（具体问题列表，无问题给空数组）与 reason（一句话依据）。",
    "- 主体缺失、严重变形/畸变、明显乱码文字、严重模糊、素材无法读取或无法确认时，passed 必须为 false，并在 issues 中写明原因。",
    "- 只有轻微瑕疵且不影响使用时可 passed=true，但需在 issues 中如实记录。",
    `图片清单：${samples
      .map((sample) => {
        const size =
          sample.width && sample.height
            ? `，${sample.width}x${sample.height}`
            : "";
        return `#${sample.index}（${size ? size.slice(1) : "尺寸未知"}）`;
      })
      .join("；")}`,
    "只输出 JSON，不要 Markdown 代码块或额外解释，格式：",
    '{"results":[{"index":1,"passed":true,"score":85,"issues":[],"reason":"..."}]}',
  );
  return lines.join("\n");
}

function extractJsonObject(raw: string): unknown {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function normalizeIssues(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : JSON.stringify(item)))
      .filter(Boolean)
      .slice(0, 8);
  }
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function normalizeScore(value: unknown, fallback: number) {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(100, Math.round(parsed)));
}

/** 解析模型判定；缺失/格式错误的样本按未通过处理，不静默放行 */
export function parseMediaVisualVerdicts(
  raw: string,
  samples: MediaVisualSample[],
): MediaVisualVerdict[] {
  const parsed = extractJsonObject(raw);
  const record =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  const list = Array.isArray(record?.results)
    ? (record.results as unknown[])
    : Array.isArray(record?.verdicts)
      ? (record.verdicts as unknown[])
      : Array.isArray(parsed)
        ? (parsed as unknown[])
        : [];
  const byIndex = new Map<number, Record<string, unknown>>();
  list.forEach((item, position) => {
    if (!item || typeof item !== "object") return;
    const entry = item as Record<string, unknown>;
    const rawIndex = Number(entry.index);
    const index =
      Number.isFinite(rawIndex) && rawIndex > 0 ? Math.trunc(rawIndex) : position + 1;
    if (!byIndex.has(index)) byIndex.set(index, entry);
  });
  return samples.map((sample) => {
    const entry = byIndex.get(sample.index);
    if (!entry) {
      return {
        index: sample.index,
        passed: false,
        score: 0,
        issues: ["模型未返回该图片的质检结论"],
        reason: "缺少判定，按未通过处理",
      };
    }
    const issues = normalizeIssues(entry.issues);
    const passed = entry.passed === true;
    const rawReason =
      typeof entry.reason === "string"
        ? entry.reason.trim()
        : typeof entry.summary === "string"
          ? entry.summary.trim()
          : "";
    return {
      index: sample.index,
      passed,
      score: normalizeScore(entry.score, passed ? 80 : 30),
      issues,
      reason: rawReason || (passed ? "视觉质检通过" : issues[0] || "视觉质检未通过"),
    };
  });
}

export function summarizeMediaVisualAudit(
  verdicts: MediaVisualVerdict[],
  options: { totalImages: number; sampled: number; modelId?: string },
): MediaVisualAuditResult {
  const passedCount = verdicts.filter((item) => item.passed).length;
  const averageScore = verdicts.length
    ? Math.round(
        verdicts.reduce((sum, item) => sum + item.score, 0) / verdicts.length,
      )
    : null;
  return {
    ran: true,
    passed: verdicts.length > 0 && passedCount === verdicts.length,
    totalImages: options.totalImages,
    sampled: options.sampled,
    passedCount,
    averageScore,
    ...(options.modelId ? { modelId: options.modelId } : {}),
    verdicts,
  };
}

export function unavailableMediaVisualAudit(
  unavailableReason: string,
  totalImages = 0,
): MediaVisualAuditResult {
  return {
    ran: false,
    passed: false,
    totalImages,
    sampled: 0,
    passedCount: 0,
    averageScore: null,
    verdicts: [],
    unavailableReason,
  };
}

export function collectMediaVisualFailures(result: MediaVisualAuditResult) {
  return result.verdicts
    .filter((item) => !item.passed)
    .map((item) => {
      const detail = item.issues.length ? item.issues.join("；") : item.reason;
      return `图片#${item.index}：${detail}`;
    });
}

export function formatMediaVisualAuditSummary(result: MediaVisualAuditResult) {
  if (!result.ran) {
    return `媒体视觉抽检未执行：${result.unavailableReason ?? "不可用"}`;
  }
  if (result.passed) {
    return `媒体视觉抽检通过（${result.passedCount}/${result.sampled} 张，均分 ${
      result.averageScore ?? "-"
    }）`;
  }
  const failures = collectMediaVisualFailures(result);
  return `媒体视觉抽检未通过（${result.passedCount}/${result.sampled} 张）：${failures
    .slice(0, 3)
    .join("；")}`;
}