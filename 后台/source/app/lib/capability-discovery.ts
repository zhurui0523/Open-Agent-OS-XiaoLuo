/**
 * 能力发现（Capability Discovery）——统一 Manifest 之上的自然语言检索与推荐。
 *
 * 与 DCE 的“缺口分析”不同：这里只回答“已经有什么、哪个最对口、为什么”，
 * 不创建能力。检索覆盖 Registry 的全部类型（skill/agent/workflow/app/plugin/...），
 * 调用方传入的 manifests 已由 loadCapabilityManifests 做过工作区 + 权限过滤，
 * 这里只做纯函数打分，便于 API、大脑工具和前端复用与测试。
 */

import type {
  UnifiedCapabilityKind,
  UnifiedCapabilityManifest,
} from "./capability-registry";

export const CAPABILITY_KINDS: UnifiedCapabilityKind[] = [
  "skill",
  "agent",
  "workflow",
  "app",
  "plugin",
  "tool",
  "adapter",
  "model-provider",
];

export const CAPABILITY_KIND_LABELS: Record<UnifiedCapabilityKind, string> = {
  skill: "技能",
  agent: "智能体",
  workflow: "工作流",
  app: "应用",
  plugin: "插件",
  tool: "工具",
  adapter: "软件适配器",
  "model-provider": "模型服务",
};

const STOP_TERMS = new Set([
  "一个", "这个", "那个", "我们", "你们", "可以", "需要", "帮我", "请问", "请", "做", "的", "了",
  "和", "与", "及", "在", "为", "把", "将", "给", "我", "你", "他", "她", "它", "有", "没有",
  "什么", "怎么", "如何", "是否", "能否", "哪些", "哪个", "有没有", "一下", "现在", "目前",
  "the", "and", "for", "with", "this", "that", "from", "into", "you", "your", "use", "when", "can", "what",
]);

const CJK = /[\u4e00-\u9fff]/;

export function discoveryTokens(text: string): string[] {
  const out = new Set<string>();
  const lower = String(text ?? "").toLowerCase();
  for (const word of lower.match(/[a-z0-9]{2,}/g) ?? []) {
    if (!STOP_TERMS.has(word)) out.add(word);
  }
  for (const seg of lower.replace(/[a-z0-9]+/g, " ").split(/[^\u4e00-\u9fff]+/)) {
    const chars = Array.from(seg);
    if (!chars.length) continue;
    if (chars.length <= 4 && chars.length >= 2) {
      const whole = chars.join("");
      if (!STOP_TERMS.has(whole)) out.add(whole);
    }
    for (let i = 0; i + 1 < chars.length; i += 1) {
      const pair = chars[i] + chars[i + 1];
      if (!STOP_TERMS.has(pair)) out.add(pair);
    }
  }
  return [...out];
}

export interface CapabilityDiscoveryQuery {
  query?: string;
  kinds?: string[];
  /** 默认只返回启用/可用的能力；true 时把停用/已弃用也列出（removed 永远排除） */
  includeDisabled?: boolean;
  limit?: number;
  minScore?: number;
  /** 运行期健康探测：对带 healthPath 的能力做真实探活 */
  probeRuntime?: boolean;
}

export interface CapabilityDiscoveryHit {
  id: string;
  kind: UnifiedCapabilityKind;
  kindLabel: string;
  name: string;
  description: string;
  version: string;
  lifecycle: string;
  enabled: boolean;
  health: string;
  packageId: string | null;
  packageKey: string | null;
  score: number;
  matchedTerms: string[];
  reasons: string[];
  capabilities: Array<{ id: string; title: string; description: string; enabled: boolean }>;
  actionHint: string;
  /** 向量语义召回相关度 0–100（关键词之外的第二路召回） */
  semanticScore?: number;
  /** 静态可执行性评估（权限/生命周期/运行时/能力项） */
  executionReady?: boolean;
  executionChecks?: string[];
  /** 服务端真实探活结果（probeRuntime=true 时写回） */
  runtimeProbe?: { status: "ready" | "degraded" | "unavailable"; checkedAt: string; latencyMs: number; detail: string };
}

export interface CapabilityDiscoveryResult {
  query: string;
  tokens: string[];
  browse: boolean;
  totalVisible: number;
  eligibleCount: number;
  matchedCount: number;
  kinds: Record<string, number>;
  matches: CapabilityDiscoveryHit[];
  note: string;
}

function normalizeKindFilter(kinds: string[] | undefined): Set<UnifiedCapabilityKind> | null {
  if (!kinds || !kinds.length) return null;
  const valid = new Set(CAPABILITY_KINDS as string[]);
  const picked = kinds.map((k) => String(k).trim().toLowerCase()).filter((k) => valid.has(k));
  return picked.length ? (new Set(picked) as Set<UnifiedCapabilityKind>) : null;
}

function isUsable(manifest: UnifiedCapabilityManifest): boolean {
  if (manifest.lifecycle === "removed") return false;
  if (!manifest.enabled) return false;
  if (manifest.lifecycle === "disabled" || manifest.lifecycle === "deprecated") return false;
  return true;
}

export function actionHintFor(kind: UnifiedCapabilityKind, name: string): string {
  switch (kind) {
    case "skill":
      return `可用 load_skill("${name}") 读取正文后照做；未出现在技能库时先 install_skill 或让宿主物化`;
    case "app":
      return "查看能力中心「应用」或按应用入口打开使用";
    case "plugin":
      return "已安装插件：查看插件台；若含技能可直接 load_skill 加载";
    case "adapter":
      return "可先 app_bridge action=list 查看软件与工具，再 action=call 调用";
    case "agent":
      return "已安装智能体：可在任务规划/团队协作中指派使用";
    case "workflow":
      return "已安装工作流：可在任务规划或能力中心运行";
    case "model-provider":
      return "已接入模型服务：在模型设置/节点里选择使用";
    default:
      return "已在能力注册表中可用";
  }
}

const SEMANTIC_CONCEPTS: Array<{ id: string; words: string[] }> = [
  { id: "image", words: ["图片", "图像", "海报", "插画", "配图", "主视觉", "封面", "视觉", "生图", "画图", "绘图", "设计", "kv", "poster", "image"] },
  { id: "video", words: ["视频", "短片", "成片", "剪辑", "动画", "镜头", "分镜", "影片", "video", "clip"] },
  { id: "audio", words: ["音频", "配音", "语音", "音乐", "歌曲", "播客", "bgm", "tts", "audio", "music"] },
  { id: "copy", words: ["文案", "写作", "文章", "稿件", "标题", "口播", "脚本", "推文", "text", "copy", "writing"] },
  { id: "report", words: ["周报", "日报", "报告", "汇报", "总结", "复盘", "report", "summary"] },
  { id: "data", words: ["数据", "表格", "报表", "excel", "统计", "分析", "chart", "bi"] },
  { id: "research", words: ["调研", "研究", "竞品", "检索", "查资料", "调查", "research", "survey"] },
  { id: "code", words: ["代码", "程序", "开发", "编程", "脚本", "应用", "软件", "code", "dev", "app"] },
  { id: "model3d", words: ["三维", "建模", "cad", "3d", "模型", "渲染", "blender"] },
  { id: "translate", words: ["翻译", "多语言", "translate", "translation"] },
  { id: "automation", words: ["自动化", "工作流", "流程", "编排", "workflow", "automation"] },
];

function semanticFeatures(text: string): Map<string, number> {
  const features = new Map<string, number>();
  const lower = String(text ?? "").toLowerCase();
  const tokens = discoveryTokens(lower);
  for (const token of tokens) {
    features.set("tok:" + token, (features.get("tok:" + token) ?? 0) + 1);
    for (const concept of SEMANTIC_CONCEPTS) {
      if (concept.words.some((word) => token.includes(word) || word.includes(token))) {
        features.set("concept:" + concept.id, (features.get("concept:" + concept.id) ?? 0) + 1.4);
      }
    }
  }
  // 中文二元组补足词形变化（如“报告/周报”）
  for (const seg of lower.replace(/[a-z0-9]+/g, " ").split(/[^\u4e00-\u9fff]+/)) {
    const chars = Array.from(seg);
    for (let i = 0; i + 1 < chars.length; i += 1) {
      const pair = chars[i] + chars[i + 1];
      if (!STOP_TERMS.has(pair)) features.set("bi:" + pair, (features.get("bi:" + pair) ?? 0) + 0.5);
    }
  }
  return features;
}

function cosineFeatureSimilarity(left: Map<string, number>, right: Map<string, number>): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (const value of left.values()) leftNorm += value * value;
  for (const value of right.values()) rightNorm += value * value;
  if (!leftNorm || !rightNorm) return 0;
  for (const [key, value] of left) {
    const other = right.get(key);
    if (other) dot += value * other;
  }
  return dot / Math.sqrt(leftNorm * rightNorm);
}

/** 向量语义召回：概念/词元哈希向量余弦，弥补“配图 vs 主视觉”这类无字面重叠的召回 */
export function semanticVectorScore(query: string, manifestText: string): number {
  if (!query.trim() || !manifestText.trim()) return 0;
  const left = semanticFeatures(query);
  const right = semanticFeatures(manifestText);
  const raw = cosineFeatureSimilarity(left, right);
  return Math.max(0, Math.min(1, Math.round(raw * 100) / 100));
}

const HEALTH_BAD = new Set(["failed", "unavailable", "error", "build_required"]);

/** 能力是否真的可执行（静态检查）：启停、生命周期、健康、运行时、可调用能力项 */
export function evaluateCapabilityExecutability(manifest: UnifiedCapabilityManifest): {
  ready: boolean;
  checks: string[];
} {
  const checks: string[] = [];
  if (manifest.lifecycle !== "enabled" || !manifest.enabled) checks.push("已停用或未启用");
  if (HEALTH_BAD.has(manifest.health)) checks.push("健康状态异常：" + manifest.health);
  if (manifest.source === "package" && !manifest.packageId) checks.push("缺少对应 Package 记录");
  const runtimeType = String(manifest.runtime?.type ?? "").trim();
  if (!runtimeType) checks.push("缺少运行时声明");
  if (runtimeType === "remote-api" && !manifest.runtime?.entry && !manifest.runtime?.healthPath) {
    checks.push("远程 API 缺少入口或健康检查地址");
  }
  const enabledCaps = (manifest.capabilities ?? []).filter((item) => item.enabled);
  if (manifest.kind !== "app" && manifest.kind !== "model-provider" && !enabledCaps.length) {
    checks.push("没有启用中的可调用能力项");
  }
  return { ready: checks.length === 0, checks: checks.length ? checks : ["生命周期、权限、运行时与能力项均可用"] };
}

function scoreManifest(
  manifest: UnifiedCapabilityManifest,
  rawQuery: string,
  queryLower: string,
  tokens: string[],
): { score: number; matchedTerms: string[]; reasons: string[]; semantic: number } {
  const nameLower = String(manifest.name ?? "").toLowerCase();
  const descLower = String(manifest.description ?? "").toLowerCase();
  const kindLabel = CAPABILITY_KIND_LABELS[manifest.kind] ?? manifest.kind;
  const capabilities = manifest.capabilities ?? [];
  const reasons: string[] = [];
  const matched = new Set<string>();
  let score = 0;

  if (rawQuery && nameLower) {
    if (nameLower === queryLower) {
      score += 40;
      reasons.push(`名称完全匹配「${manifest.name}」`);
    } else if (nameLower.length >= 2 && queryLower.includes(nameLower)) {
      score += 26;
      reasons.push(`原话包含能力名「${manifest.name}」`);
    } else if (queryLower.length >= 2 && nameLower.includes(queryLower)) {
      score += 30;
      reasons.push(`名称包含查询词「${rawQuery}」`);
    }
  }

  let nameHits = 0;
  let descHits = 0;
  let capTitleHits = 0;
  let capDescHits = 0;
  let kindHit = false;

  for (const token of tokens) {
    if (nameLower.includes(token)) {
      nameHits += 1;
      matched.add(token);
      continue;
    }
    let hitCapability: string | null = null;
    let hitCapDesc = false;
    for (const capability of capabilities) {
      const title = String(capability.title ?? "").toLowerCase();
      if (title.includes(token)) {
        hitCapability = capability.title;
        capTitleHits += 1;
        matched.add(token);
        break;
      }
      const description = String(capability.description ?? "").toLowerCase();
      if (description.includes(token)) {
        hitCapDesc = true;
      }
    }
    if (hitCapability) {
      if (reasons.length < 5) reasons.push(`能力「${hitCapability}」命中`);
      continue;
    }
    if (hitCapDesc) {
      capDescHits += 1;
      matched.add(token);
      continue;
    }
    if (kindLabel.toLowerCase().includes(token) || manifest.kind.includes(token)) {
      kindHit = true;
      matched.add(token);
      continue;
    }
    if (descLower.includes(token)) {
      descHits += 1;
      matched.add(token);
    }
  }

  score += Math.min(30, nameHits * 10);
  score += Math.min(24, capTitleHits * 8);
  score += Math.min(16, descHits * 4);
  score += Math.min(10, capDescHits * 3);
  if (kindHit) score += 3;
  const semanticRaw = semanticVectorScore(
    rawQuery,
    [manifest.name, manifest.description ?? "", kindLabel, ...capabilities.flatMap((item) => [item.title, item.description])]
      .filter(Boolean)
      .join(" "),
  );
  // 关键词无命中时也能靠概念向量召回；有字面命中则作为加权补充
  if (semanticRaw >= 0.16) {
    score += Math.round(semanticRaw * 16);
    if (reasons.length < 6) reasons.push("语义向量召回相关度 " + Math.round(semanticRaw * 100) + "%");
  }
  if (score > 0 && manifest.health === "healthy") score += 1;
  if (!isUsable(manifest)) score = Math.max(0, Math.round(score * 0.4));

  if (nameHits && reasons.length < 5) reasons.push(`名称命中 ${nameHits} 个关键词`);
  if (descHits && reasons.length < 5) reasons.push(`描述命中 ${descHits} 个关键词`);
  if (!reasons.length && score > 0) reasons.push("能力信息相关");
  if (kindHit && reasons.length < 6) reasons.push(`类型匹配：${kindLabel}`);

  return { score, matchedTerms: [...matched].slice(0, 8), reasons: reasons.slice(0, 6), semantic: Math.round(semanticRaw * 100) };
}

function toHit(
  manifest: UnifiedCapabilityManifest,
  score: number,
  matchedTerms: string[],
  reasons: string[],
  semantic = 0,
): CapabilityDiscoveryHit {
  const exec = evaluateCapabilityExecutability(manifest);
  return {
    id: manifest.id,
    kind: manifest.kind,
    kindLabel: CAPABILITY_KIND_LABELS[manifest.kind] ?? manifest.kind,
    name: manifest.name,
    description: manifest.description ?? "",
    version: manifest.version,
    lifecycle: manifest.lifecycle,
    enabled: manifest.enabled,
    health: manifest.health,
    packageId: manifest.packageId ?? null,
    packageKey: manifest.packageKey ?? null,
    score,
    matchedTerms,
    reasons,
    capabilities: (manifest.capabilities ?? []).slice(0, 4).map((capability) => ({
      id: capability.id,
      title: capability.title,
      description: capability.description,
      enabled: capability.enabled,
    })),
    actionHint: actionHintFor(manifest.kind, manifest.name),
    ...(semantic > 0 ? { semanticScore: semantic } : {}),
    executionReady: exec.ready,
    executionChecks: exec.checks,
  };
}

/**
 * 在给定可见 Manifest 列表里做自然语言检索。
 * - 空查询 = 浏览全部可用能力；
 * - 非空 = 按名称/能力标题/描述/类型打分，只返回超过阈值的命中，并附带理由；
 * - removed 永远排除，权限过滤由调用方加载 manifests 时完成。
 */
export function searchCapabilityManifests(
  manifests: UnifiedCapabilityManifest[],
  options: CapabilityDiscoveryQuery = {},
): CapabilityDiscoveryResult {
  const query = String(options.query ?? "").trim();
  const queryLower = query.toLowerCase();
  const tokens = query ? discoveryTokens(query) : [];
  const kindFilter = normalizeKindFilter(options.kinds);
  const includeDisabled = options.includeDisabled === true;
  const limit = Math.min(50, Math.max(1, Math.trunc(Number(options.limit) || 8)));
  const minScore = Math.max(1, Math.trunc(Number(options.minScore) || 3));

  const kinds: Record<string, number> = {};
  let totalVisible = 0;
  let eligibleCount = 0;
  const candidates: Array<{ manifest: UnifiedCapabilityManifest; score: number; matchedTerms: string[]; reasons: string[]; semantic: number; browse: boolean }> = [];

  for (const manifest of manifests) {
    if (manifest.lifecycle === "removed") continue;
    if (kindFilter && !kindFilter.has(manifest.kind)) continue;
    totalVisible += 1;
    const usable = isUsable(manifest);
    if (!usable && !includeDisabled) continue;
    eligibleCount += 1;
    kinds[manifest.kind] = (kinds[manifest.kind] ?? 0) + 1;
    if (!query) {
      candidates.push({
        manifest,
        score: 0,
        matchedTerms: [],
        reasons: ["浏览全部可用能力"],
        semantic: 0,
        browse: true,
      });
      continue;
    }
    const scored = scoreManifest(manifest, query, queryLower, tokens);
    if (scored.score < minScore) continue;
    candidates.push({ ...scored, manifest, browse: false });
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const usableDelta = Number(isUsable(b.manifest)) - Number(isUsable(a.manifest));
    if (usableDelta !== 0) return usableDelta;
    const kindDelta = CAPABILITY_KINDS.indexOf(a.manifest.kind) - CAPABILITY_KINDS.indexOf(b.manifest.kind);
    if (kindDelta !== 0) return kindDelta;
    return a.manifest.name.localeCompare(b.manifest.name);
  });

  const matches = candidates.slice(0, limit).map((candidate) =>
    toHit(candidate.manifest, candidate.score, candidate.matchedTerms, candidate.reasons, candidate.semantic),
  );

  let note = "";
  if (!query) {
    note = `当前可见 ${eligibleCount} 个可用能力${includeDisabled ? "（含停用）" : ""}，按类型浏览。`;
  } else if (!matches.length) {
    note = `没有匹配「${query}」的可用能力（已检索 ${eligibleCount} 个）。可以换关键词，或通过 DCE 缺口分析创建/安装新能力。`;
  } else {
    note = `匹配「${query}」命中 ${candidates.length} 个，展示前 ${matches.length} 个（已检索 ${eligibleCount} 个可用能力）。`;
  }

  return {
    query,
    tokens,
    browse: !query,
    totalVisible,
    eligibleCount,
    matchedCount: candidates.length,
    kinds,
    matches,
    note,
  };
}

/** 给大脑工具返回的紧凑文本：模型能直接判断“哪个能力对口、下一步怎么用”。 */
export function formatCapabilityDiscovery(result: CapabilityDiscoveryResult, limit = 8): string {
  const header =
    (result.browse ? "能力发现（浏览全部可用能力）" : `能力发现「${result.query}」`) +
    `：${result.note}`;
  if (!result.matches.length) return header;
  const kindSummary = Object.entries(result.kinds)
    .map(([kind, count]) => `${CAPABILITY_KIND_LABELS[kind as UnifiedCapabilityKind] ?? kind} ${count}`)
    .join(" / ");
  const lines = result.matches.slice(0, limit).map((hit) => {
    const reason = hit.reasons.length ? `；理由：${hit.reasons.join("、")}` : "";
    const caps = hit.capabilities.length
      ? `；能力：${hit.capabilities.map((c) => c.title).filter(Boolean).slice(0, 3).join("、")}`
      : "";
    const status = (hit.enabled ? "" : "（已停用，仅供参考）") + (hit.executionReady === false ? "（运行期不可执行：" + (hit.executionChecks ?? []).join("、") + "）" : "");
    return (
      `- [${hit.kindLabel}] ${hit.name}${status}（${hit.score} 分）` +
      `${hit.description ? "：" + hit.description.slice(0, 120) : ""}${caps}${reason}` +
      `\n  下一步：${hit.actionHint}`
    );
  });
  return [header, kindSummary ? `可用类型：${kindSummary}` : "", ...lines].filter(Boolean).join("\n");
}