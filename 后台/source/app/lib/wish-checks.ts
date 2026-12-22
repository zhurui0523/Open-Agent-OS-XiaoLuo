/**
 * 愿望单确定性验收：对格式 / 时长 / 尺寸 / 数量 / 文本长度 / 关键词这类可客观判定的验收标准，
 * 不依赖模型，直接从产出证据里取事实做检查；证据不足（例如没有宽高信息）时返回未知，
 * 交给语义验收模型兜底。
 */

import type { CanvasNode, WishAcceptanceItem, WishSpec } from "../types";

export type WishCheckVia = "deterministic" | "model";

export type WishCheckerName =
  | "text-length"
  | "keyword"
  | "duration"
  | "resolution"
  | "aspect-ratio";

export interface DeterministicVerdict {
  id: string;
  passed: boolean;
  reason: string;
  checker: WishCheckerName;
}

export interface MediaFact {
  kind: "image" | "video" | "audio" | "unknown";
  width?: number;
  height?: number;
  /** 秒 */
  duration?: number;
  url?: string;
}

export interface DeliverableFacts {
  texts: string[];
  media: MediaFact[];
}

type TaskLike = {
  nodeId: string;
  status: string;
  outputJson: string | null;
};

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string") {
    const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*(s|sec|秒|ms|毫秒)?$/i);
    if (!match) return undefined;
    const n = Number(match[1]);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    if (/^ms$|^毫秒$/i.test(match[2] ?? "")) return n / 1000;
    return n;
  }
  return undefined;
}

function mediaKind(hint: string, mime?: string): MediaFact["kind"] {
  const hay = `${hint} ${mime ?? ""}`.toLowerCase();
  if (/video|\.mp4|\.mov|\.webm|\.mkv/.test(hay)) return "video";
  if (/image|\.png|\.jpe?g|\.webp|\.gif|\.bmp/.test(hay)) return "image";
  if (/audio|\.mp3|\.wav|\.m4a|\.aac|\.ogg/.test(hay)) return "audio";
  return "unknown";
}

function walkFacts(
  value: unknown,
  out: DeliverableFacts,
  depth: number,
  hint = "",
): void {
  if (depth > 5 || value === null || value === undefined) return;
  if (typeof value === "string") return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (out.media.length > 80) break;
      walkFacts(item, out, depth + 1, hint);
    }
    return;
  }
  if (typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const url =
    typeof record.url === "string"
      ? record.url
      : typeof record.uri === "string"
        ? record.uri
        : undefined;
  const mime =
    typeof record.mimeType === "string"
      ? record.mimeType
      : typeof record.mime === "string"
        ? record.mime
        : undefined;
  const kindHint = [record.kind, record.type, record.mediaType, hint]
    .filter((item) => typeof item === "string")
    .join(" ");
  let width = toNumber(record.width);
  let height = toNumber(record.height);
  if ((!width || !height) && typeof record.resolution === "string") {
    const m = record.resolution.match(/(\d{2,5})\s*[x×*]\s*(\d{2,5})/i);
    if (m) {
      width = width ?? Number(m[1]);
      height = height ?? Number(m[2]);
    }
  }
  const duration =
    toNumber(record.duration) ??
    toNumber(record.durationSeconds) ??
    toNumber(record.duration_seconds) ??
    toNumber(record.durationMs !== undefined && Number(record.durationMs) > 1000
      ? Number(record.durationMs) / 1000
      : undefined);
  const looksMedia =
    Boolean(url) || Boolean(mime) || Boolean(width && height) || Boolean(duration);
  if (looksMedia) {
    const kind = mediaKind(kindHint, mime);
    if (kind !== "unknown" || width || height || duration) {
      out.media.push({
        kind,
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(duration ? { duration } : {}),
        ...(url ? { url } : {}),
      });
    }
  }
  for (const [key, child] of Object.entries(record)) {
    if (key === "text" || key === "result" || key === "prompt" || key === "error") continue;
    walkFacts(child, out, depth + 1, `${kindHint} ${key}`);
  }
}

/** 从已成功的执行/结果节点产出里抽取可核对的事实（文本与媒体元数据） */
export function collectDeliverableFacts(
  tasks: TaskLike[],
  nodeById: Map<string, CanvasNode>,
): DeliverableFacts {
  const out: DeliverableFacts = { texts: [], media: [] };
  for (const task of tasks) {
    if (task.status !== "succeeded" || !task.outputJson) continue;
    const node = nodeById.get(task.nodeId);
    if (!node) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(task.outputJson);
    } catch {
      continue;
    }
    const root = (parsed ?? {}) as Record<string, unknown>;
    const output = (root.output ?? root) as Record<string, unknown>;
    if (typeof output.text === "string" && output.text.trim()) {
      out.texts.push(output.text.trim());
    }
    if (typeof output.result === "string" && output.result.trim()) {
      out.texts.push(output.result.trim());
    }
    if (typeof output.assetId === "string" && output.assetId) {
      // 仅记录资产引用，不虚构元数据
    }
    walkFacts(output, out, 0, `${node.kind ?? ""} ${node.title ?? ""}`);
  }
  return out;
}

/** 从聊天工具输出（JSON 文本）里抽取媒体事实，供普通工作任务验收复用确定性校验 */
export function collectMediaFactsFromOutputs(outputs: string[]): MediaFact[] {
  const out: DeliverableFacts = { texts: [], media: [] };
  for (const raw of outputs) {
    if (!raw.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      if (start < 0 || end <= start) continue;
      try {
        parsed = JSON.parse(raw.slice(start, end + 1));
      } catch {
        continue;
      }
    }
    walkFacts(parsed, out, 0, "");
    if (out.media.length > 40) break;
  }
  return out.media.slice(0, 40);
}

function stripSpaces(text: string) {
  return text.replace(/\s+/g, "");
}

function maxTextLength(facts: DeliverableFacts) {
  return facts.texts.reduce((max, text) => Math.max(max, [...text].length), 0);
}

export function isFormatCriterionText(text: string) {
  return (
    /(\d{1,2})\s*[:：]\s*(\d{1,2})/.test(text) ||
    /\d{3,4}\s*[x×*]\s*\d{3,4}/i.test(text) ||
    /(时长|秒|分辨率|画幅|宽高|横屏|竖屏|帧率|fps)/i.test(text)
  );
}

function checkOne(
  criterion: WishAcceptanceItem,
  facts: DeliverableFacts,
): DeterministicVerdict | null {
  const text = criterion.text;

  // 禁用词约束：不包含「最安全」「第一」「国家级」/ 不得出现“最佳” / 禁止使用「顶级」
  // 必须先于正向“包含”判断，否则「不包含」里的“包含”会被当成正向要求。
  const forbidden = text.match(
    /(?:不包含|不含有|不得包含|不得出现|不出现|禁止(?:出现|使用|包含)?|禁用|避免使用|避免出现)[^。；]{0,24}?((?:[「“"《『][^」”"》』]{1,30}[」”"》』][、，,和与及\s]*)+)/,
  );
  if (forbidden && facts.texts.length) {
    const targets = Array.from(
      forbidden[1].matchAll(/[「“"《『]([^」”"》』]{1,30})[」”"》』]/g),
    ).map((item) => item[1]);
    if (targets.length) {
      const lowered = facts.texts.map((t) => stripSpaces(t).toLowerCase());
      const hits = targets.filter((target) => {
        const needle = stripSpaces(target).toLowerCase();
        return lowered.some((t) => t.includes(needle));
      });
      const passed = hits.length === 0;
      return {
        id: criterion.id,
        passed,
        checker: "keyword",
        reason: passed
          ? `产出文本未出现禁用词「${targets.join("」「")}」`
          : `产出文本出现禁用词「${hits.join("」「")}」`,
      };
    }
  }

  // 关键词包含：包含「王老吉」 / 文案出现“春日”
  const keyword = text.match(
    /(?:包含|含有|出现|提及|写上|注明|带上|标注)[^，。；]{0,10}[「“"《『]([^」”"》』]{2,30})[」”"》』]/,
  );
  if (keyword && facts.texts.length) {
    const target = stripSpaces(keyword[1]).toLowerCase();
    const hit = facts.texts.some((t) => stripSpaces(t).toLowerCase().includes(target));
    return {
      id: criterion.id,
      passed: hit,
      checker: "keyword",
      reason: hit
        ? `产出文本中包含「${keyword[1]}」`
        : `产出文本中未出现「${keyword[1]}」`,
    };
  }

  // 文本长度：不少于 300 字 / 不超过 80 字
  if (facts.texts.length && /字/.test(text)) {
    const min = text.match(/(?:不少于|至少|不低于|大于等于|>=|≥|多于)\s*(\d{1,5})\s*字/)
      ?? text.match(/(\d{1,5})\s*字(?:以上|起)/);
    const max = text.match(/(?:不超过|最多|不多于|小于等于|<=|≤)\s*(\d{1,5})\s*字/);
    if (min || max) {
      const length = maxTextLength(facts);
      const okMin = min ? length >= Number(min[1]) : true;
      const okMax = max ? length <= Number(max[1]) : true;
      const passed = okMin && okMax;
      return {
        id: criterion.id,
        passed,
        checker: "text-length",
        reason: passed
          ? `文本长度 ${length} 字，符合「${text}」`
          : `文本长度 ${length} 字，不满足「${text}」`,
      };
    }
  }

  // 分辨率：1920x1080 / 1080×1920
  const resolution = text.match(/(\d{3,4})\s*[x×*]\s*(\d{3,4})/i);
  if (resolution) {
    const targetW = Number(resolution[1]);
    const targetH = Number(resolution[2]);
    const sized = facts.media.filter((m) => m.width && m.height);
    if (!sized.length) return null;
    const hit = sized.some((m) => m.width === targetW && m.height === targetH);
    return {
      id: criterion.id,
      passed: hit,
      checker: "resolution",
      reason: hit
        ? `产出分辨率匹配 ${targetW}x${targetH}`
        : `产出分辨率为 ${sized
            .map((m) => `${m.width}x${m.height}`)
            .join("、")}，不是 ${targetW}x${targetH}`,
    };
  }

  // 画幅比例：9:16 / 16:9 / 1:1（带画幅/比例/横屏/竖屏语境，避免把“3 到 5 条”误判成比例）
  const ratioMatch =
    text.match(/(?:画幅|比例|宽高比|横屏|竖屏)[^。；]{0,8}?(\d{1,2})\s*[:：]\s*(\d{1,2})/) ??
    text.match(/(\d{1,2})\s*[:：]\s*(\d{1,2})[^。；]{0,8}(?:画幅|比例|横屏|竖屏)/);
  if (ratioMatch) {
    const target = Number(ratioMatch[1]) / Number(ratioMatch[2]);
    const sized = facts.media.filter((m) => m.width && m.height);
    if (!sized.length) return null;
    const hit = sized.some(
      (m) => Math.abs(m.width! / m.height! - target) <= 0.02,
    );
    return {
      id: criterion.id,
      passed: hit,
      checker: "aspect-ratio",
      reason: hit
        ? `产出画幅匹配 ${ratioMatch[1]}:${ratioMatch[2]}`
        : `产出画幅为 ${sized
            .map((m) => `${m.width}x${m.height}`)
            .join("、")}，不是 ${ratioMatch[1]}:${ratioMatch[2]}`,
    };
  }

  // 时长：28–32 秒 / 不超过 60 秒 / 不少于 15 秒 / 时长 30 秒
  const range = text.match(
    /(\d+(?:\.\d+)?)\s*(?:秒)?\s*[-–—~至到]\s*(\d+(?:\.\d+)?)\s*秒/,
  );
  const upper = text.match(/(?:不超过|最多|不多于|短于|小于等于|<=|≤)\s*(\d+(?:\.\d+)?)\s*秒/);
  const lower = text.match(/(?:不少于|至少|长于|大于等于|>=|≥)\s*(\d+(?:\.\d+)?)\s*秒/);
  const exact = !range && !upper && !lower
    ? text.match(/(?:时长|持续时间)[^\d]{0,6}(\d+(?:\.\d+)?)\s*秒/)
    : null;
  if (range || upper || lower || exact) {
    const durations = facts.media
      .filter((m) => (m.kind === "video" || m.kind === "audio" || m.kind === "unknown") && m.duration)
      .map((m) => m.duration!);
    if (!durations.length) return null;
    const min = range ? Number(range[1]) : lower ? Number(lower[1]) : undefined;
    const max = range ? Number(range[2]) : upper ? Number(upper[1]) : undefined;
    const target = exact ? Number(exact[1]) : undefined;
    const tolerance = target !== undefined ? Math.max(1, target * 0.1) : 0;
    const ok = (d: number) =>
      (min === undefined || d >= min) &&
      (max === undefined || d <= max) &&
      (target === undefined || Math.abs(d - target) <= tolerance);
    const passed = durations.some(ok);
    const list = durations.map((d) => `${Number(d.toFixed(2))} 秒`).join("、");
    return {
      id: criterion.id,
      passed,
      checker: "duration",
      reason: passed
        ? `产出时长 ${list}，符合「${text}」`
        : `产出时长 ${list}，不满足「${text}」`,
    };
  }

  return null;
}

/** 对可确定性判定的验收项给出结论；无法判定的不返回（留给语义验收） */
export function checkWishDeterministically(
  wish: WishSpec,
  facts: DeliverableFacts,
): DeterministicVerdict[] {
  const verdicts: DeterministicVerdict[] = [];
  for (const criterion of wish.acceptance) {
    const verdict = checkOne(criterion, facts);
    if (verdict) verdicts.push(verdict);
  }
  return verdicts;
}

/** 从失败的格式类验收标准里提取目标格式参数，用于返工时回写/提示 */
export function extractFormatTargets(criteriaTexts: string[]): {
  aspectRatio?: string;
  resolution?: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
} {
  const result: ReturnType<typeof extractFormatTargets> = {};
  for (const text of criteriaTexts) {
    const resolution = text.match(/(\d{3,4})\s*[x×*]\s*(\d{3,4})/i);
    if (resolution && !result.resolution) {
      result.resolution = `${Number(resolution[1])}x${Number(resolution[2])}`;
      result.width = Number(resolution[1]);
      result.height = Number(resolution[2]);
    }
    const ratio =
      text.match(/(?:画幅|比例|宽高比|横屏|竖屏)[^。；]{0,8}?(\d{1,2})\s*[:：]\s*(\d{1,2})/) ??
      text.match(/(\d{1,2})\s*[:：]\s*(\d{1,2})[^。；]{0,8}(?:画幅|比例|横屏|竖屏)/);
    if (ratio && !result.aspectRatio) {
      result.aspectRatio = `${Number(ratio[1])}:${Number(ratio[2])}`;
    }
    if (result.durationSeconds === undefined) {
      const range = text.match(/(\d+(?:\.\d+)?)\s*(?:秒)?\s*[-–—~至到]\s*(\d+(?:\.\d+)?)\s*秒/);
      const single = text.match(/(?:时长|不超过|最多|秒)[^\d]{0,4}(\d+(?:\.\d+)?)\s*秒/) ??
        text.match(/(\d+(?:\.\d+)?)\s*秒/);
      if (range) {
        result.durationSeconds = Math.round(((Number(range[1]) + Number(range[2])) / 2) * 100) / 100;
      } else if (single) {
        result.durationSeconds = Number(single[1]);
      }
    }
  }
  return result;
}