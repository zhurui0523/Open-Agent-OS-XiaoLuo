import type {
  IntentGap,
  IntentPlan,
  PlanTask,
  WishAcceptanceItem,
  WishSpec,
  WishSlot,
  WishConflict,
  WishRevisionChange,
} from "../types";
import { isRebuildIntent, rebuildSourceMode } from "./rebuild-plan";

const modalityPattern = /(文本|文案|脚本|文章|图片|图像|海报|视频|音频|文档|表格|PPT|演示|程序|应用|软件|工具|代码)/i;
const audiencePattern = /(面向|受众|用户|客户|观众|人群|消费者|学生|企业|品牌|年龄)/i;
const videoPattern = /(视频|短片|广告片|预演|动画)/i;
const durationPattern = /(\d+\s*(秒|分钟|分)|时长|duration)/i;
const ratioPattern = /(16[:：]9|9[:：]16|1[:：]1|横版|竖版|方形|画幅|尺寸)/i;
const concreteSourcePattern =
  /(https?:\/\/|github\.com\/|gitlab\.com\/|gitee\.com\/|D:\\|C:\\|安装目录|二进制|\.exe|\.dmg|\.zip|\.tar|源码路径|仓库地址)/i;
const platformPattern = /(小逻|Windows|macOS|Linux|Web|浏览器|桌面端|移动端|小程序|跨平台)/i;

export function detectIntentGaps(intent: string): IntentGap[] {
  const text = intent.trim();
  const gaps: IntentGap[] = [];

  // 重开发是工程任务，不能拿“交付文本/图片还是视频”这种通用问题挡路。
  if (isRebuildIntent(text)) {
    const mode = rebuildSourceMode(text);
    if (mode !== "idea" && !concreteSourcePattern.test(text)) {
      gaps.push({
        id: "source",
        field: "source",
        question:
          "要重开发的目标在哪里？请给仓库 URL、本地源码路径或安装目录；如果只有想法，直接回复“从想法开始”。",
        required: true,
      });
    }
    if (!platformPattern.test(text)) {
      gaps.push({
        id: "platform",
        field: "platform",
        question: "重建版要跑在小逻桌面端、Web、还是其他平台？不指定默认小逻桌面端。",
        required: false,
      });
    }
    return gaps.slice(0, 3);
  }
  if (!modalityPattern.test(text)) {
    gaps.push({
      id: "deliverable",
      field: "deliverable",
      question: "你希望最终交付什么形式的结果（文本、图片、视频、音频或文档）？",
      required: true,
    });
  }
  if (!audiencePattern.test(text) && text.length < 120) {
    gaps.push({
      id: "audience",
      field: "audience",
      question: "这个结果主要面向谁，或准备用在什么场景？",
      required: true,
    });
  }
  if (videoPattern.test(text) && !durationPattern.test(text)) {
    gaps.push({
      id: "duration",
      field: "duration",
      question: "视频目标时长是多少？",
      required: true,
    });
  }
  if (/(图片|图像|海报|视频|短片|动画)/i.test(text) && !ratioPattern.test(text)) {
    gaps.push({
      id: "format",
      field: "format",
      question: "画幅需要横版 16:9、竖版 9:16，还是其他尺寸？",
      required: false,
    });
  }
  return gaps.slice(0, 4);
}

const SUBJECTIVE_SIGNAL = /(高级感|高级|好看|有质感|质感|大气|精致|氛围感|年轻化|简约|爆款|抓人|吸引人|有创意|专业感|舒服|随便|差不多|感觉|调性)/;

/**
 * 主观模糊需求的主动追问策略：识别“高级/好看/有氛围感”等主观词，
 * 按交付模态追问可执行维度（风格参照、主色、受众场景、节奏/篇幅），
 * 每类最多 2 问，避免一次问爆；不阻塞计划，由确认卡提示可补充。
 */
export function deriveSubjectiveClarifications(intent: string, existingGaps: IntentGap[] = []): IntentGap[] {
  const text = String(intent ?? '').trim();
  if (!text || !SUBJECTIVE_SIGNAL.test(text)) return [];
  const askedFields = new Set(existingGaps.map((gap) => gap.field));
  const gaps: IntentGap[] = [];
  const push = (gap: IntentGap) => {
    if (askedFields.has(gap.field) || gaps.length >= 2) return;
    gaps.push(gap);
    askedFields.add(gap.field);
  };
  const isVisual = /(图片|图像|海报|封面|插画|视频|短片|动画)/.test(text);
  const isCopy = /(文案|文章|脚本|标题|推文|口播|文本)/.test(text);
  if (isVisual && !/(极简|国潮|赛博|写实|插画|胶片|清新|复古|商务|日系|韩系|扁平|3d|三维|摄影)/i.test(text)) {
    push({
      id: "subjective_style_ref",
      field: "constraints",
      question: "你说的「质感/高级感」更接近哪种参照？可选：极简留白、胶片写实、国潮、3D、商务科技；有参考图也可以直接说。",
      required: false,
    });
  }
  if (isVisual && !/(红|橙|黄|绿|青|蓝|紫|粉|黑|白|灰|金|银|暖色|冷色|低饱和|莫兰迪)/.test(text)) {
    push({
      id: "subjective_color",
      field: "constraints",
      question: "色彩希望偏哪一挂？例如低饱和莫兰迪、暖金高级感、黑白极简或品牌主色。",
      required: false,
    });
  }
  if (isCopy && !/(语气|口吻|专业|口语|俏皮|克制|热血|温柔|幽默|正式)/.test(text)) {
    push({
      id: "subjective_tone",
      field: "constraints",
      question: "希望文案是什么语气？例如克制专业、口语亲切、俏皮网感或热血燃向。",
      required: false,
    });
  }
  const isAudio = /(音频|配音|音乐|歌曲|播客|bgm|片头|铃声|语音)/.test(text);
  if (isAudio && !/(轻快|治愈|悬疑|史诗|电子|国风|爵士|摇滚|温柔|燃|舒缓|欢快|俏皮|科技感|钢琴|吉他)/.test(text)) {
    push({
      id: "subjective_audio_mood",
      field: "constraints",
      question: "音乐想要什么情绪和风格？例如轻快治愈、国风史诗、科技电子或温柔钢琴。",
      required: false,
    });
  }
  if (!isVisual && !isCopy && !isAudio && !/(简洁|详细|一句话|300|500|字|条|页|分钟)/.test(text)) {
    push({
      id: "subjective_scope",
      field: "constraints",
      question: "「做好/有质感」你更看重哪一点：更简短直接、更详实有依据，还是更口语好读？",
      required: false,
    });
  }
  return gaps;
}

export function formatGapQuestion(gaps: IntentGap[]) {
  const required = gaps.filter((gap) => gap.required);
  const optional = gaps.filter((gap) => !gap.required);
  const lines = [
    "在生成可执行计划前，我还需要确认：",
    ...required.map((gap, index) => `${index + 1}. ${gap.question}`),
  ];
  if (optional.length) {
    lines.push(
      ...optional.map(
        (gap, index) =>
          `${required.length + index + 1}. ${gap.question}（不指定将使用默认值）`,
      ),
    );
  }
  return lines.join("\n");
}

export function validateDependencyGraph(tasks: PlanTask[]) {
  const ids = new Set(tasks.map((task) => task.id));
  if (ids.size !== tasks.length) throw new Error("计划任务 ID 不能重复");
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (!ids.has(dependency)) throw new Error(`任务 ${task.id} 引用了不存在的依赖 ${dependency}`);
      if (dependency === task.id) throw new Error(`任务 ${task.id} 不能依赖自身`);
    }
  }
  const visit = (id: string) => {
    if (visiting.has(id)) throw new Error("计划依赖图存在循环");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  tasks.forEach((task) => visit(task.id));
}

function normalizeStringList(value: unknown, maxItems: number, maxLength: number) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const items: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const text = raw.trim().replace(/\s+/g, " ").slice(0, maxLength);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    items.push(text);
    if (items.length >= maxItems) break;
  }
  return items;
}

function normalizeAcceptance(value: unknown): WishAcceptanceItem[] {
  if (!Array.isArray(value)) return [];
  const items: WishAcceptanceItem[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const source =
      typeof raw === "string"
        ? raw
        : raw && typeof raw === "object"
          ? String((raw as { text?: unknown }).text ?? "")
          : "";
    const text = source.trim().replace(/\s+/g, " ").slice(0, 240);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const kindRaw =
      raw && typeof raw === "object"
        ? (raw as { kind?: unknown }).kind
        : undefined;
    const kind =
      kindRaw === "format" || kindRaw === "constraint" ? kindRaw : "content";
    const idRaw =
      raw && typeof raw === "object"
        ? String((raw as { id?: unknown }).id ?? "").trim()
        : "";
    items.push({
      id: idRaw.slice(0, 60) || `crit_${items.length + 1}`,
      text,
      kind,
    });
    if (items.length >= 8) break;
  }
  return items;
}

/** 澄清问题的规范化：模型给出的待确认问题（最多 4 条，问题必须非空） */
export function normalizeClarification(value: unknown): IntentGap[] {
  if (!Array.isArray(value)) return [];
  const allowedFields: IntentGap["field"][] = [
    "deliverable",
    "audience",
    "duration",
    "format",
    "constraints",
    "source",
    "platform",
  ];
  const items: IntentGap[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const question = String(item.question ?? "").trim().replace(/\s+/g, " ").slice(0, 200);
    if (!question || seen.has(question)) continue;
    seen.add(question);
    const fieldRaw = String(item.field ?? "").trim();
    const field = (allowedFields as string[]).includes(fieldRaw)
      ? (fieldRaw as IntentGap["field"])
      : "constraints";
    items.push({
      id: String(item.id ?? "").trim().slice(0, 60) || `clarify_${items.length + 1}`,
      field,
      question,
      required: item.required === true || item.required === "true",
    });
    if (items.length >= 4) break;
  }
  return items;
}

const WISH_SLOT_FIELDS: WishSlot["field"][] = [
  "goal",
  "deliverable",
  "audience",
  "platform",
  "duration",
  "format",
  "constraints",
  "acceptance",
];

const WISH_SLOT_SOURCE_VALUES = new Set(["user", "inferred", "default"]);

/** 解析模型声明的槽位（不补齐默认项）；供多轮澄清状态与最终计划共用 */
export function parseDeclaredWishSlots(value: unknown): WishSlot[] {
  const byField = new Map<WishSlot["field"], WishSlot>();
  if (Array.isArray(value)) {
    for (const raw of value.slice(0, 12)) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const field = String(item.field ?? "").trim() as WishSlot["field"];
      if (!WISH_SLOT_FIELDS.includes(field) || byField.has(field)) continue;
      const text = String(item.value ?? "").trim().replace(/\s+/g, " ").slice(0, 300);
      if (!text) continue;
      const sourceRaw = String(item.source ?? "").trim();
      const source: WishSlot["source"] = WISH_SLOT_SOURCE_VALUES.has(sourceRaw)
        ? (sourceRaw as WishSlot["source"])
        : "inferred";
      const confidenceRaw = Number(item.confidence);
      const confidence = Number.isFinite(confidenceRaw)
        ? Math.max(0, Math.min(1, Math.round(confidenceRaw * 100) / 100))
        : source === "user"
          ? 0.95
          : source === "inferred"
            ? 0.75
            : 0.55;
      byField.set(field, {
        field,
        value: text,
        source,
        confidence,
        required: item.required === true || item.required === "true",
      });
    }
  }
  return WISH_SLOT_FIELDS.map((field) => byField.get(field)).filter(
    (slot): slot is WishSlot => Boolean(slot),
  );
}

export type ExplicitSlotField = "duration" | "format" | "platform" | "audience";

const CORRECTION_CUE_PATTERN =
  /(不对|不是|改成|改为|换成|换为|还是|算了|其实|纠正|说错|重来|更正|改成|不要.{0,6}要)/;

function canonicalPlatform(value: string) {
  const lower = value.trim().toLowerCase();
  if (lower === "windows") return "Windows";
  if (lower === "macos") return "macOS";
  if (lower === "linux") return "Linux";
  if (lower === "web") return "Web";
  return value.trim();
}

function sameSlotValue(field: string, a: string, b: string) {
  if (field === "format") return canonicalFormat(a) === canonicalFormat(b);
  if (field === "duration") return canonicalDuration(a) === canonicalDuration(b);
  if (field === "platform") {
    return canonicalPlatform(a).toLowerCase() === canonicalPlatform(b).toLowerCase();
  }
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** 按出现顺序收集一句话里明确提到的槽位值（同一字段可多次出现，用于识别改口） */
export function collectExplicitSlotMentions(
  text: string,
): Record<ExplicitSlotField, string[]> {
  const source = text.trim();
  const result: Record<ExplicitSlotField, string[]> = {
    duration: [],
    format: [],
    platform: [],
    audience: [],
  };
  if (!source) return result;
  // 否定语境（“不要竖版/别用横版/不是Windows”）里的值不算明确要求
  const isNegatedAt = (index: number) => {
    const before = source.slice(Math.max(0, index - 6), index);
    return /(不要|别用|别做|别给|不用|不是|取消|去掉|非|勿)/.test(before);
  };
  for (const match of source.matchAll(/(\d+(?:\.\d+)?)\s*(秒|分钟|分)/g)) {
    if (isNegatedAt(match.index ?? 0)) continue;
    result.duration.push(`${match[1]}${match[2] === "分" ? "分钟" : match[2]}`);
  }
  for (const match of source.matchAll(
    /(16\s*[:：]\s*9|9\s*[:：]\s*16|1\s*[:：]\s*1|横版|竖版|方形)/gi,
  )) {
    if (isNegatedAt(match.index ?? 0)) continue;
    result.format.push(match[1].replace(/\s+/g, "").replace("：", ":"));
  }
  for (const match of source.matchAll(
    /(Windows|macOS|Linux|Web|浏览器|桌面端|移动端|小程序|跨平台)/gi,
  )) {
    if (isNegatedAt(match.index ?? 0)) continue;
    result.platform.push(canonicalPlatform(match[1]));
  }
  // 受众识别需带明确指向词；"给小红书做视频"里的平台名不算受众，必须是“给<人群>做/看”
  const audienceExplicit =
    /(?:面向|受众(?:是|为|[:：])?|针对)([\p{L}\p{N}_-]{1,16}?)(?=做|制作|写|生成|策划|设计|开发|搭建|打造|出|提供|看|用于|在|的|来|搞|整|，|。|,|；|;|\s|$)/gu;
  for (const match of source.matchAll(audienceExplicit)) {
    const value = match[1].trim();
    if (value) result.audience.push(value);
  }
  const audiencePeople =
    /给([\p{L}\p{N}_-]{0,12}?(?:人|女生|男生|学生|用户|观众|客户|家长|孩子|宝妈|白领|员工|老板|新手|玩家|粉丝|年轻人|老年人|女性|男性|人群))(?=做|制作|写|生成|策划|设计|开发|搭建|打造|出|提供|看|用于|在|的|来|搞|整|，|。|,|；|;|\s|$)/gu;
  for (const match of source.matchAll(audiencePeople)) {
    const value = match[1].trim();
    if (value) result.audience.push(value);
  }
  if (!result.audience.length) {
    for (const match of source.matchAll(/(?:面向|受众(?:是|为|[:：])?|针对)([^，。,.；;\n]{1,24})/g)) {
      const value = match[1].trim();
      if (value) result.audience.push(value);
    }
  }
  return result;
}

/** 检测单轮表达里的自我改口：保留最后一次明确取值，并记录 旧值 → 新值 */
export function extractSelfCorrections(
  text: string,
  existingSlots?: WishSlot[],
): WishRevisionChange[] {
  const mentions = collectExplicitSlotMentions(text);
  const hasCue = CORRECTION_CUE_PATTERN.test(text);
  const corrections: WishRevisionChange[] = [];
  for (const field of ["duration", "format", "platform", "audience"] as const) {
    const values = mentions[field];
    if (!values.length) continue;
    const after = values[values.length - 1];
    let before = "";
    if (values.length > 1) {
      for (let index = values.length - 2; index >= 0; index -= 1) {
        if (!sameSlotValue(field, values[index], after)) {
          before = values[index];
          break;
        }
      }
    }
    if (!before) {
      const existingSlot = existingSlots?.find((slot) => slot.field === field);
      if (
        existingSlot &&
        !sameSlotValue(field, existingSlot.value, after) &&
        (hasCue || values.length > 1 || existingSlot.source !== "user")
      ) {
        before = existingSlot.value;
      }
    }
    if (!before || sameSlotValue(field, before, after)) continue;
    corrections.push({
      field,
      label: REVISION_FIELD_LABELS[field] ?? field,
      before,
      after,
    });
  }
  return corrections.slice(0, 6);
}

/** 愿望理解槽位规范化（详细版）：优先采用模型来源标注，合并上一轮已确认槽位，
 * 本轮明确说出的值覆盖旧值与模型推断，并输出自我改口记录。 */
export function normalizeWishSlotsDetailed(
  value: unknown,
  context: {
    goal: string;
    deliverables: string[];
    constraints: string[];
    acceptance: WishAcceptanceItem[];
    rawIntent?: string;
    latestUtterance?: string;
    previousSlots?: WishSlot[];
    deliverablesSynthesized?: boolean;
    acceptanceSynthesized?: boolean;
  },
): { slots: WishSlot[]; corrections: WishRevisionChange[] } {
  const byField = new Map<WishSlot["field"], WishSlot>();
  for (const slot of parseDeclaredWishSlots(value)) {
    byField.set(slot.field, slot);
  }
  // 多轮澄清继承：上一轮已确认的槽位不因本轮模型漏填而丢失；用户确认过的值优先于模型推断
  for (const previous of context.previousSlots ?? []) {
    if (!WISH_SLOT_FIELDS.includes(previous.field)) continue;
    const existing = byField.get(previous.field);
    if (!existing) {
      byField.set(previous.field, { ...previous });
    } else if (previous.source === "user") {
      // 上一轮用户已确认的值不被本轮模型重新推断覆盖；本轮若改口，由下面 latestUtterance 覆盖
      byField.set(previous.field, { ...previous });
    } else if (existing.source === "default" && previous.source === "inferred") {
      byField.set(previous.field, { ...previous });
    }
  }
  const ensure = (
    field: WishSlot["field"],
    text: string,
    source: WishSlot["source"],
    confidence: number,
    required: boolean,
  ) => {
    const cleaned = text.trim().replace(/\s+/g, " ").slice(0, 300);
    if (!cleaned || byField.has(field)) return;
    byField.set(field, { field, value: cleaned, source, confidence, required });
  };
  ensure("goal", context.goal, "inferred", 0.8, true);
  ensure(
    "deliverable",
    context.deliverables.join("；"),
    context.deliverablesSynthesized ? "default" : "inferred",
    context.deliverablesSynthesized ? 0.6 : 0.85,
    true,
  );
  ensure("constraints", context.constraints.join("；"), "inferred", 0.75, false);
  ensure(
    "acceptance",
    context.acceptance.map((item) => item.text).join("；"),
    context.acceptanceSynthesized ? "default" : "inferred",
    context.acceptanceSynthesized ? 0.6 : 0.85,
    true,
  );
  // 原文兜底抽取：取最后一次提及，避免一句话里先旧后新时取错
  const rawMentions = collectExplicitSlotMentions(context.rawIntent ?? "");
  if (rawMentions.audience.length) {
    ensure("audience", rawMentions.audience.at(-1)!, "user", 0.9, false);
  }
  if (rawMentions.platform.length) {
    ensure("platform", rawMentions.platform.at(-1)!, "user", 0.95, false);
  }
  if (rawMentions.duration.length) {
    ensure("duration", rawMentions.duration.at(-1)!, "user", 0.95, false);
  }
  if (rawMentions.format.length) {
    ensure("format", rawMentions.format.at(-1)!, "user", 0.9, false);
  }
  const utterance = (context.latestUtterance ?? context.rawIntent ?? "").trim();
  const corrections: WishRevisionChange[] = [];
  if (utterance) {
    const mentions = collectExplicitSlotMentions(utterance);
    const hasCue = CORRECTION_CUE_PATTERN.test(utterance);
    for (const field of ["duration", "format", "platform", "audience"] as const) {
      const values = mentions[field];
      if (!values.length) continue;
      const latest = values[values.length - 1];
      const current = byField.get(field);
      if (!current) {
        byField.set(field, {
          field,
          value: latest,
          source: "user",
          confidence: 0.95,
          required: false,
        });
        continue;
      }
      // 同一取值：保留原槽位（可能是信息更完整的推断值，如「竖版 9:16」），
      // 但同一句里先旧后新仍要记下改口，便于确认卡向用户展示
      if (sameSlotValue(field, current.value, latest)) {
        if (values.length > 1) {
          for (let index = values.length - 2; index >= 0; index -= 1) {
            if (!sameSlotValue(field, values[index], latest)) {
              corrections.push({
                field,
                label: REVISION_FIELD_LABELS[field] ?? field,
                before: values[index],
                after: latest,
              });
              break;
            }
          }
        }
        continue;
      }
      let before = "";
      if (current.source !== "user" || hasCue || values.length > 1) {
        before = current.value;
      }
      if (!before && values.length > 1) {
        for (let index = values.length - 2; index >= 0; index -= 1) {
          if (!sameSlotValue(field, values[index], latest)) {
            before = values[index];
            break;
          }
        }
      }
      if (before && !sameSlotValue(field, before, latest)) {
        corrections.push({
          field,
          label: REVISION_FIELD_LABELS[field] ?? field,
          before,
          after: latest,
        });
      }
      byField.set(field, {
        field,
        value: latest,
        source: "user",
        confidence: 0.95,
        required: false,
      });
    }
  }
  return {
    slots: WISH_SLOT_FIELDS.map((field) => byField.get(field)).filter(
      (slot): slot is WishSlot => Boolean(slot),
    ),
    corrections: corrections.slice(0, 6),
  };
}

/** 愿望理解槽位规范化（兼容旧调用）：返回槽位列表 */
export function normalizeWishSlots(
  value: unknown,
  context: {
    goal: string;
    deliverables: string[];
    constraints: string[];
    acceptance: WishAcceptanceItem[];
    rawIntent?: string;
    latestUtterance?: string;
    previousSlots?: WishSlot[];
    deliverablesSynthesized?: boolean;
    acceptanceSynthesized?: boolean;
  },
): WishSlot[] {
  return normalizeWishSlotsDetailed(value, context).slots;
}

export interface WishConfidenceCalibration {
  confidence: number;
  capped: boolean;
  reasons: string[];
}

/** 置信度校准：模型自评过高时，按关键槽位来源、默认前提数量做确定性封顶 */
export function calibrateWishConfidence(
  modelConfidence: number,
  slots: WishSlot[],
  options: { assumptions?: string[]; corrections?: WishRevisionChange[] } = {},
): WishConfidenceCalibration {
  const base = Math.max(0, Math.min(1, Math.round(modelConfidence * 100) / 100));
  const caps: Array<{ cap: number; reason: string }> = [];
  const requiredFields = new Set<WishSlot["field"]>(["goal", "deliverable", "acceptance"]);
  for (const slot of slots) {
    if (slot.source === "default") {
      caps.push({
        cap: requiredFields.has(slot.field) ? 0.7 : 0.8,
        reason: `${slot.field} 使用默认值（${slot.value.slice(0, 40)}）`,
      });
    } else if (slot.source === "inferred" && requiredFields.has(slot.field)) {
      caps.push({
        cap: 0.85,
        reason: `${slot.field} 来自推断（${slot.value.slice(0, 40)}）`,
      });
    }
    if (slot.confidence > 0 && slot.confidence < 0.6) {
      caps.push({
        cap: Math.min(0.8, Math.round((slot.confidence + 0.1) * 100) / 100),
        reason: `${slot.field} 槽位置信度仅 ${Math.round(slot.confidence * 100)}%`,
      });
    }
  }
  const assumptions = (options.assumptions ?? []).filter(Boolean);
  if (assumptions.length >= 2) {
    caps.push({ cap: 0.8, reason: `含 ${assumptions.length} 条默认前提` });
  } else if (assumptions.length === 1) {
    caps.push({ cap: 0.85, reason: "含 1 条默认前提" });
  }
  const cap = caps.reduce(
    (lowest, item) => Math.min(lowest, item.cap),
    1,
  );
  const confidence = Math.round(Math.min(base, cap) * 100) / 100;
  const reasons: string[] = [];
  if (confidence < base) {
    const reasonsAtCap = caps.filter((item) => item.cap <= confidence + 0.001);
    for (const item of reasonsAtCap.slice(0, 3)) {
      if (!reasons.includes(item.reason)) reasons.push(item.reason);
    }
    reasons.push(`模型自评 ${Math.round(base * 100)}%，综合校准为 ${Math.round(confidence * 100)}%`);
  }
  if ((options.corrections?.length ?? 0) > 0) {
    reasons.push(
      `已按最新改口更新 ${options.corrections!.length} 处（后续以新值为准）`,
    );
  }
  return { confidence, capped: confidence < base, reasons };
}

/** 续聊修改对比所用的计划快照 */
export interface WishComparablePlan {
  goal?: string;
  deliverables?: string[];
  constraints?: string[];
  acceptance?: Array<{ text: string }>;
  tasks?: Array<{ id?: string; title?: string; capability?: string }>;
  slots?: WishSlot[];
}

const REVISION_FIELD_LABELS: Record<string, string> = {
  goal: "目标",
  deliverables: "交付物",
  constraints: "约束",
  acceptance: "验收标准",
  duration: "时长",
  format: "画幅",
  audience: "受众",
  platform: "平台",
};

function combinedConstraintText(plan: WishComparablePlan) {
  return `${(plan.constraints ?? []).join("；")}；${plan.goal ?? ""}`;
}

function resolvePlanFieldValue(plan: WishComparablePlan, field: string) {
  const fromSlot = plan.slots?.find((slot) => slot.field === field)?.value?.trim();
  if (fromSlot) return fromSlot;
  const text = combinedConstraintText(plan);
  if (field === "format") {
    return text.match(/(16[:：]9|9[:：]16|1[:：]1|横版|竖版|方形|画幅[^，。,.；;\n]{0,12})/)?.[0]?.trim() ?? "";
  }
  if (field === "duration") {
    return text.match(/(\d+\s*(?:秒|分钟|分)|时长[^，。,.；;\n]{0,12})/)?.[0]?.trim() ?? "";
  }
  if (field === "platform") {
    return text.match(/(Windows|macOS|Linux|Web|浏览器|桌面端|移动端|小程序|跨平台)/i)?.[0]?.trim() ?? "";
  }
  if (field === "audience") {
    return text.match(/(?:面向|受众|针对|给)([^，。,.；;\n]{1,24})/)?.[1]?.trim() ?? "";
  }
  return "";
}

function canonicalFormat(value: string) {
  const text = value.trim().toLowerCase();
  if (/竖|9[:：]16/.test(text)) return "竖版";
  if (/横|16[:：]9/.test(text)) return "横版";
  if (/1[:：]1|方形/.test(text)) return "方形";
  return text.replace(/\s+/g, "");
}

function canonicalDuration(value: string) {
  const text = value.trim();
  const minute = text.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分)/);
  if (minute) return String(Math.round(Number(minute[1]) * 60));
  const second = text.match(/(\d+(?:\.\d+)?)\s*秒/);
  if (second) return String(Math.round(Number(second[1])));
  return text.replace(/\s+/g, "");
}

/** 检测续聊修改里与上一版互斥的约束（时长 / 画幅 / 平台 / 受众） */
export function detectWishConflicts(
  previous: WishComparablePlan | null | undefined,
  next: WishComparablePlan,
): WishConflict[] {
  if (!previous) return [];
  const conflicts: WishConflict[] = [];
  for (const field of ["duration", "format", "platform", "audience"] as const) {
    const before = resolvePlanFieldValue(previous, field);
    const after = resolvePlanFieldValue(next, field);
    if (!before || !after) continue;
    const same =
      field === "format"
        ? canonicalFormat(before) === canonicalFormat(after)
        : field === "duration"
          ? canonicalDuration(before) === canonicalDuration(after)
          : before.trim().toLowerCase() === after.trim().toLowerCase();
    if (same) continue;
    const label = REVISION_FIELD_LABELS[field] ?? field;
    conflicts.push({
      field,
      label,
      before,
      after,
      question: `检测到与上一版计划冲突：${label}原本是「${before}」，这次拟改为「${after}」。要按新要求更新为「${after}」，还是保留原来的「${before}」？`,
    });
  }
  return conflicts;
}

/** 用户这句话里是否明确说出了新值（明确改口直接采纳，只在冲突不是用户明说时追问） */
export function explicitlyStatedValue(content: string, field: string, value: string) {
  const text = content.trim().toLowerCase();
  if (!text) return false;
  if (field === "duration") {
    const parseSeconds = (raw: string) => {
      const minute = raw.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分)/);
      if (minute) return String(Math.round(Number(minute[1]) * 60));
      const second = raw.match(/(\d+(?:\.\d+)?)\s*秒/);
      if (second) return String(Math.round(Number(second[1])));
      return "";
    };
    const target = parseSeconds(value);
    if (target) {
      const matches = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:秒|分钟|分)/g)];
      return matches.some((match) => parseSeconds(match[0]) === target);
    }
  }
  if (field === "format") {
    if (/竖|9[:：]16/.test(value)) return /竖|9[:：]16/.test(text);
    if (/横|16[:：]9/.test(value)) return /横|16[:：]9/.test(text);
    if (/1[:：]1|方形/.test(value)) return /1[:：]1|方形/.test(text);
  }
  return text.includes(value.trim().toLowerCase());
}

/** 抽取目标里的量化条件（时长、数量、尺寸/比例、预算、截止时间、百分比等） */
export function extractQuantTargets(...texts: string[]): string[] {
  const source = texts.filter(Boolean).join("；");
  if (!source.trim()) return [];
  const patterns: RegExp[] = [
    /\d+(?:\.\d+)?\s*(?:[:：xX×]\s*\d+(?:\.\d+)?)+/g,
    /\d+(?:\.\d+)?\s*%/g,
    /\d+(?:\.\d+)?\s*(?:秒|分钟|分|小时|天|周|个月|年)/g,
    /\d+(?:\.\d+)?\s*(?:张|个|条|页|份|字|套|版|组|款|次|人|家)/g,
    /(?:预算|费用|报价|成本)[^，。；;\n]{0,12}?\d+(?:\.\d+)?\s*(?:元|万|千|块)?/g,
    /(?:截止|最晚|不迟于|deadline)[^，。；;\n]{0,16}/gi,
    /(?:至少|不少于|不超过|最多|至多|大于|小于|≥|≤)\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分|张|个|条|页|份|字|%|元)?/g,
  ];
  const results: string[] = [];
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const value = match[0].replace(/\s+/g, " ").trim().slice(0, 60);
      if (!value) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(value);
      if (results.length >= 12) return results;
    }
  }
  return results;
}

/** 冲突确认时用户选择保留上一版计划 */
export function shouldKeepPreviousPlan(content: string) {
  return /(保留原方案|维持原方案|保留上一版|还是原来|不改了|不修改|放弃修改|算了)/.test(
    content,
  );
}

/** 用户明确说本次不继承历史偏好（偏好本身保留，下次仍可继承） */
export function shouldSkipHistoricalPreferences(content: string) {
  return /(不继承|不用|不使用|别用|取消|忽略|去掉).{0,8}(历史|长期|之前)?偏好|(历史|长期|之前).{0,4}偏好.{0,6}(不继承|不用|不使用|取消|忽略)/.test(
    content,
  );
}

/** 生成续聊修改差异：只列出相对上一版有变化的项（最多 8 条） */
export interface WishPlanTaskChange {
  added: string[];
  removed: string[];
  changed: Array<{ before: string; after: string }>;
}

/** 跨任务目标变更追溯：对比前后两版计划的任务清单（新增/删除/改标题） */
export function diffWishPlanTasks(
  previous: WishComparablePlan | null | undefined,
  next: WishComparablePlan,
): WishPlanTaskChange {
  const titleOf = (task: { id?: string; title?: string; capability?: string } | string) => {
    if (typeof task === "string") return task.trim();
    const title = String(task.title ?? "").trim();
    const cap = String(task.capability ?? "").trim();
    return cap && cap !== "标准文本生成" ? `${title}（${cap}）` : title;
  };
  const prevTasks = (previous?.tasks ?? []).map(titleOf).filter(Boolean);
  const nextTasks = (next.tasks ?? []).map(titleOf).filter(Boolean);
  const prevSet = new Set(prevTasks);
  const nextSet = new Set(nextTasks);
  const added = nextTasks.filter((title) => !prevSet.has(title));
  const removed = prevTasks.filter((title) => !nextSet.has(title));
  const changed: Array<{ before: string; after: string }> = [];
  // 同位置且标题相似度低：视为任务改目标（例如“写脚本”→“写脚本并出分镜”）
  const overlap = Math.min(prevTasks.length, nextTasks.length);
  for (let index = 0; index < overlap && changed.length < 4; index += 1) {
    const before = prevTasks[index];
    const after = nextTasks[index];
    if (before === after) continue;
    const beforeTokens = new Set(discoveryBigrams(before));
    const afterTokens = discoveryBigrams(after);
    const hit = afterTokens.filter((token) => beforeTokens.has(token)).length;
    const ratio = afterTokens.length ? hit / Math.max(beforeTokens.size, afterTokens.length) : 0;
    if (ratio >= 0.35) changed.push({ before, after });
  }
  return { added: added.slice(0, 6), removed: removed.slice(0, 6), changed: changed.slice(0, 4) };
}

function discoveryBigrams(text: string): string[] {
  const clean = text.replace(/[^\u4e00-\u9fffa-z0-9]/gi, "").toLowerCase();
  const out: string[] = [];
  for (let i = 0; i + 1 < clean.length; i += 1) out.push(clean.slice(i, i + 2));
  return out;
}

export function diffWishPlans(
  previous: WishComparablePlan | null | undefined,
  next: WishComparablePlan,
): WishRevisionChange[] {
  if (!previous) return [];
  const changes: WishRevisionChange[] = [];
  const push = (field: keyof typeof REVISION_FIELD_LABELS, before: string, after: string) => {
    const left = before.trim().replace(/\s+/g, " ");
    const right = after.trim().replace(/\s+/g, " ");
    if (!right || left === right) return;
    changes.push({
      field,
      label: REVISION_FIELD_LABELS[field] ?? field,
      before: left || "未指定",
      after: right,
    });
  };
  push("goal", previous.goal ?? "", next.goal ?? "");
  push(
    "deliverables",
    (previous.deliverables ?? []).join("；"),
    (next.deliverables ?? []).join("；"),
  );
  push(
    "constraints",
    (previous.constraints ?? []).join("；"),
    (next.constraints ?? []).join("；"),
  );
  push(
    "acceptance",
    (previous.acceptance ?? []).map((item) => item.text).join("；"),
    (next.acceptance ?? []).map((item) => item.text).join("；"),
  );
  for (const field of ["duration", "format", "audience", "platform"] as const) {
    const before = resolvePlanFieldValue(previous, field);
    const after = resolvePlanFieldValue(next, field);
    if (before || after) push(field, before, after);
  }
  return changes.slice(0, 8);
}

/** 愿望单（交付物 / 约束 / 验收标准）；三样都为空时返回 null，老计划与直连画布保持原样 */
export function normalizeWishSpec(value: unknown, fallbackGoal: string): WishSpec | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Partial<IntentPlan>;
  const deliverables = normalizeStringList(input.deliverables, 8, 160);
  const constraints = normalizeStringList(input.constraints, 12, 200);
  const acceptance = normalizeAcceptance(input.acceptance);
  if (!deliverables.length && !constraints.length && !acceptance.length) {
    return null;
  }
  return {
    goal:
      (typeof input.goal === "string" ? input.goal.trim().slice(0, 500) : "") ||
      fallbackGoal.slice(0, 500),
    deliverables,
    constraints,
    acceptance,
  };
}

/** 空泛、不可逐条判定的验收标准（如「质量高」「有创意」） */
function isVagueAcceptance(text: string) {
  const raw = text.trim();
  if (!raw) return true;
  if (
    /(\d|时长|包含|至少|不超过|不少于|大于|小于|等于|秒|分钟|像素|字|条|页|份|张|%|≥|≤|封面|标题|品牌|禁用词|关键词)/.test(
      raw,
    )
  ) {
    return false;
  }
  if (raw.length <= 5) return true;
  return /(质量高|效果好|有创意|好看|精美|专业|优质|吸引人|高质量|有质感|不错|优秀|大气|高级|流畅|清晰|合理|完整|丰富|生动)/.test(
    raw,
  );
}

function contractTokens(text: string) {
  const tokens = new Set<string>();
  const lower = text.toLowerCase();
  for (const match of lower.matchAll(/[a-z0-9]+/g)) {
    if (match[0].length >= 2) tokens.add(match[0]);
  }
  const cjk = [...lower].filter((char) => /[\u4e00-\u9fa5]/.test(char));
  for (let index = 0; index < cjk.length - 1; index += 1) {
    tokens.add(`${cjk[index]}${cjk[index + 1]}`);
  }
  return tokens;
}

function contractOverlap(a: string, b: string) {
  const left = contractTokens(a);
  const right = contractTokens(b);
  let score = 0;
  for (const token of left) {
    if (right.has(token)) score += 1;
  }
  return score;
}

/**
 * 复杂任务自动拆解粒度治理：当单个任务被映射到多个交付物时，
 * 按交付物拆成可独立路由/验收的子任务（保留原依赖与能力），避免模型给出“一个大任务包全部”的粗粒度计划。
 */
function inferKindFromDeliverable(text: string, fallback: PlanTask["kind"]): PlanTask["kind"] {
  if (/视频|短片|动画|成片|mp4/i.test(text)) return "video";
  if (/图片|海报|插画|封面|配图|png|jpg/i.test(text)) return "image";
  if (/音频|配音|音乐|语音|bgm|播客/i.test(text)) return "audio";
  if (/文档|报告|方案|ppt|表格|word|pdf|脚本|文案/i.test(text)) return "document";
  return fallback;
}

export function refineTaskGranularity(
  tasks: PlanTask[],
  deliverables: string[],
  options: { skipTaskIds?: Set<string> } = {},
): { tasks: PlanTask[]; splitCount: number; before: number; after: number } {
  if (deliverables.length < 2 || tasks.length > 6) {
    return { tasks, splitCount: 0, before: tasks.length, after: tasks.length };
  }
  const out: PlanTask[] = [];
  let splitCount = 0;
  for (const task of tasks) {
    if (options.skipTaskIds?.has(task.id)) {
      out.push(task);
      continue;
    }
    const refs = [...new Set((task.deliverableRefs ?? []).filter((ref) => Number.isInteger(ref) && ref >= 1 && ref <= deliverables.length))];
    if (refs.length < 2 || out.length + refs.length > 12) {
      out.push(task);
      continue;
    }
    splitCount += 1;
    const childIds = refs.map((ref, index) => (index === refs.length - 1 ? task.id : task.id + "__d" + ref));
    refs.forEach((ref, index) => {
      const deliverable = deliverables[ref - 1] ?? ("交付物 " + ref);
      const titleBase = task.title.includes(deliverable.slice(0, 8)) ? task.title : task.title + "（" + deliverable.slice(0, 28) + "）";
      out.push({
        ...task,
        id: childIds[index],
        title: titleBase.slice(0, 180),
        kind: inferKindFromDeliverable(deliverable, task.kind),
        deliverableRefs: [ref],
        dependsOn: index === 0 ? [...task.dependsOn] : [...task.dependsOn, childIds[index - 1]],
      });
    });
  }
  return { tasks: out, splitCount, before: tasks.length, after: out.length };
}

/** 把任务逐条映射到交付物（序号）与验收标准（id），并补齐未覆盖项 */
function assignGoalContractRefs(
  tasks: PlanTask[],
  deliverables: string[],
  acceptance: WishAcceptanceItem[],
) {
  const deliverableRefs = new Map<string, number[]>();
  const acceptanceRefs = new Map<string, string[]>();
  for (const task of tasks) {
    const validDeliverables = [
      ...new Set(
        (task.deliverableRefs ?? [])
          .map((value) => Number(value))
          .filter((value) => Number.isInteger(value) && value >= 1 && value <= deliverables.length),
      ),
    ];
    deliverableRefs.set(task.id, validDeliverables);
    const validAcceptanceIds = new Set(acceptance.map((item) => item.id));
    const validAcceptance = [
      ...new Set((task.acceptanceRefs ?? []).filter((id) => validAcceptanceIds.has(id))),
    ];
    acceptanceRefs.set(task.id, validAcceptance);
  }
  const leafTasks = tasks.filter(
    (task) => !tasks.some((other) => other.dependsOn.includes(task.id)),
  );
  const fallbackTasks = leafTasks.length ? leafTasks : tasks;
  const pickBestTask = (query: string, index: number) => {
    let best = fallbackTasks[index % fallbackTasks.length];
    let bestScore = 0;
    for (const task of tasks) {
      const score = contractOverlap(`${task.title} ${task.capability}`, query);
      if (score > bestScore) {
        best = task;
        bestScore = score;
      }
    }
    return best;
  };
  let repairedDeliverableLinks = 0;
  deliverables.forEach((deliverable, index) => {
    const position = index + 1;
    const alreadyCovered = tasks.some((task) =>
      deliverableRefs.get(task.id)?.includes(position),
    );
    if (alreadyCovered) return;
    const task = pickBestTask(deliverable, index);
    const refs = deliverableRefs.get(task.id) ?? [];
    refs.push(position);
    deliverableRefs.set(task.id, refs);
    repairedDeliverableLinks += 1;
  });
  // 每个任务至少有明确产出的交付物
  for (const task of tasks) {
    if (deliverableRefs.get(task.id)?.length) continue;
    let bestPosition = deliverables.length;
    let bestScore = 0;
    deliverables.forEach((deliverable, index) => {
      const score = contractOverlap(task.title, deliverable);
      if (score > bestScore) {
        bestScore = score;
        bestPosition = index + 1;
      }
    });
    deliverableRefs.set(task.id, [bestPosition]);
    repairedDeliverableLinks += 1;
  }
  let repairedAcceptanceLinks = 0;
  acceptance.forEach((item, index) => {
    const alreadyCovered = tasks.some((task) =>
      acceptanceRefs.get(task.id)?.includes(item.id),
    );
    if (alreadyCovered) return;
    const task = pickBestTask(item.text, index);
    const refs = acceptanceRefs.get(task.id) ?? [];
    refs.push(item.id);
    acceptanceRefs.set(task.id, refs);
    repairedAcceptanceLinks += 1;
  });
  for (const task of tasks) {
    const refs = deliverableRefs.get(task.id) ?? [];
    task.deliverableRefs = [...new Set(refs)].sort((a, b) => a - b);
    task.acceptanceRefs = [...new Set(acceptanceRefs.get(task.id) ?? [])];
  }
  const coveredDeliverables = deliverables.filter((_, index) =>
    tasks.some((task) => task.deliverableRefs?.includes(index + 1)),
  ).length;
  const coveredAcceptance = acceptance.filter((item) =>
    tasks.some((task) => task.acceptanceRefs?.includes(item.id)),
  ).length;
  const tasksWithRefs = tasks.filter(
    (task) => (task.deliverableRefs?.length ?? 0) > 0 || (task.acceptanceRefs?.length ?? 0) > 0,
  ).length;
  return {
    deliverableCoverage: deliverables.length
      ? Math.round((coveredDeliverables / deliverables.length) * 100) / 100
      : 1,
    acceptanceCoverage: acceptance.length
      ? Math.round((coveredAcceptance / acceptance.length) * 100) / 100
      : 1,
    taskCoverage: tasks.length ? Math.round((tasksWithRefs / tasks.length) * 100) / 100 : 1,
    repairedDeliverableLinks,
    repairedAcceptanceLinks,
  };
}

export interface WishPlanNormalizeOptions {
  /** 上一轮已确认槽位（多轮澄清继承） */
  previousSlots?: WishSlot[];
  /** 本轮用户原始表达（用于识别自我改口与最新取值） */
  latestUtterance?: string;
  /** 已追问轮数（达到上限时不再继续无限追问） */
  clarificationRounds?: number;
}

export function normalizeIntentPlan(
  value: unknown,
  fallbackGoal: string,
  options?: WishPlanNormalizeOptions,
): IntentPlan {
  if (!value || typeof value !== "object") throw new Error("计划格式无效");
  const input = value as Partial<IntentPlan>;
  let tasks = Array.isArray(input.tasks)
    ? input.tasks
        .slice(0, 12)
        .map((task, index): PlanTask | null => {
          if (!task || typeof task !== "object") return null;
          const item = task as Partial<PlanTask>;
          const title = item.title?.trim().slice(0, 180);
          if (!title) return null;
          const kind =
            item.kind && ["text", "image", "video", "audio", "document"].includes(item.kind)
              ? item.kind
              : "text";
          return {
            id: item.id?.trim().slice(0, 120) || `plan_task_${index + 1}`,
            title,
            capability: item.capability?.trim().slice(0, 180) || "标准文本生成",
            duration: item.duration?.trim().slice(0, 80) || "待模型评估",
            kind,
            dependsOn: Array.isArray(item.dependsOn)
              ? [...new Set(item.dependsOn.map(String).map((id) => id.trim()).filter(Boolean))]
              : [],
            ...(item.parameters && typeof item.parameters === "object"
              ? { parameters: item.parameters }
              : {}),
            ...(item.capabilityId?.trim()
              ? { capabilityId: item.capabilityId.trim().slice(0, 120) }
              : {}),
            ...(item.agentPackageId?.trim()
              ? { agentPackageId: item.agentPackageId.trim().slice(0, 160) }
              : {}),
            ...(item.agentName?.trim()
              ? { agentName: item.agentName.trim().slice(0, 120) }
              : {}),
            ...(item.routing &&
            typeof item.routing === "object" &&
            ["matched", "created", "unmatched"].includes(item.routing.status)
              ? {
                  routing: {
                    status: item.routing.status,
                    policy:
                      item.routing.policy === "dce.auto"
                        ? "dce.auto"
                        : "agent-router.v1",
                    ...(typeof item.routing.score === "number"
                      ? { score: item.routing.score }
                      : {}),
                    reasons: Array.isArray(item.routing.reasons)
                      ? item.routing.reasons
                          .map(String)
                          .map((reason) => reason.trim())
                          .filter(Boolean)
                          .slice(0, 8)
                      : [],
                    ...(item.routing.createdKind === "agent" ||
                    item.routing.createdKind === "skill"
                      ? { createdKind: item.routing.createdKind }
                      : {}),
                    ...(item.routing.createdPackageId?.trim()
                      ? {
                          createdPackageId: item.routing.createdPackageId
                            .trim()
                            .slice(0, 160),
                        }
                      : {}),
                  },
                }
              : {}),
            ...(Array.isArray(item.deliverableRefs)
              ? {
                  deliverableRefs: [
                    ...new Set(
                      item.deliverableRefs
                        .map((ref) => Number(ref))
                        .filter((ref) => Number.isInteger(ref)),
                    ),
                  ],
                }
              : {}),
            ...(Array.isArray(item.acceptanceRefs)
              ? {
                  acceptanceRefs: [
                    ...new Set(
                      item.acceptanceRefs
                        .map((ref) => String(ref).trim())
                        .filter(Boolean),
                    ),
                  ],
                }
              : {}),
          };
        })
        .filter((task): task is PlanTask => task !== null)
    : [];
  if (!tasks.length) throw new Error("计划中没有可执行任务");
  validateDependencyGraph(tasks);
  const goal = input.goal?.trim().slice(0, 500) || fallbackGoal.slice(0, 500);
  const rawDeliverables = normalizeStringList(input.deliverables, 8, 160);
  const constraints = normalizeStringList(input.constraints, 12, 200);
  const rawAcceptance = normalizeAcceptance(input.acceptance);
  let deliverables = rawDeliverables;
  let acceptance = rawAcceptance;
  let goalContract:
    | {
        deliverableCoverage: number;
        acceptanceCoverage: number;
        taskCoverage: number;
        verifiableRate: number;
        issues: string[];
        decomposedTasks?: number;
      }
    | undefined;
  let quantTargets: string[] = [];
  const deliverablesSynthesized = deliverables.length === 0;
    const rawAcceptanceCount = acceptance.length;
    const vagueAcceptanceCount = acceptance.filter((item) => isVagueAcceptance(item.text)).length;
    acceptance = acceptance.filter((item) => !isVagueAcceptance(item.text));
    let acceptanceSynthesized = acceptance.length === 0;
    // 通用计划兜底：模型漏写交付物 / 验收清单时，用任务列表合成可核对的验收项，
    // 保证每个可执行计划都带着交付标准进入 Result Evaluator，验收不通过才能打回返工。
    if (!deliverables.length) {
      deliverables = tasks.slice(0, 4).map((task) => task.title);
    }
    if (!acceptance.length) {
      acceptance = [
        ...tasks.slice(0, 4).map((task, index) => ({
          id: `auto_task_${index + 1}`,
          text: `已完成「${task.title}」并产出可查看的非空内容`,
          kind: "content" as const,
        })),
        {
          id: "auto_goal",
          text: `最终交付物符合目标：${goal.slice(0, 60)}`,
          kind: "content" as const,
        },
      ].slice(0, 8);
      acceptanceSynthesized = true;
    }
    // 验收硬性校验：只有当模型给的验收标准数量明显少于交付物时才主动补覆盖，避免覆盖用户已有验收清单
    let autoAcceptanceForDeliverables = 0;
    if (!acceptanceSynthesized && rawAcceptanceCount < deliverables.length) {
      for (let index = 0; index < deliverables.length; index += 1) {
        const deliverable = deliverables[index];
        const covered = acceptance.some((item) => contractOverlap(deliverable, item.text) > 0);
        if (covered) continue;
        acceptance.push({
          id: `auto_deliverable_${index + 1}`,
          text: `交付物「${deliverable.slice(0, 60)}」已产出且可查看、符合目标`,
          kind: "content",
        });
        autoAcceptanceForDeliverables += 1;
      }
    }
    acceptance = acceptance.slice(0, 10);
    // 模型显式给出的任务映射保持原样，只拆“自动补齐映射后仍是一个大任务包多个交付物”的粗粒度任务
    const explicitRefTaskIds = new Set(
      tasks.filter((task) => Array.isArray(task.deliverableRefs) && task.deliverableRefs.length > 0).map((task) => task.id),
    );
    const granularity = refineTaskGranularity(tasks, deliverables, { skipTaskIds: explicitRefTaskIds });
    if (granularity.splitCount > 0) {
      tasks = granularity.tasks;
      validateDependencyGraph(tasks);
    }
    const refsSummary = assignGoalContractRefs(tasks, deliverables, acceptance);
    const goalContractIssues: string[] = [];
    if (granularity.splitCount > 0) {
      goalContractIssues.push("已将 " + granularity.splitCount + " 个粗粒度任务按交付物拆为 " + granularity.after + " 个子任务");
    }
    if (deliverablesSynthesized) goalContractIssues.push("模型未给出交付物，已按任务自动合成");
    if (vagueAcceptanceCount > 0) {
      goalContractIssues.push(`已过滤 ${vagueAcceptanceCount} 条空泛验收标准`);
    }
    if (acceptanceSynthesized) {
      goalContractIssues.push("模型未给出有效验收标准，已按任务自动合成");
    }
    if (autoAcceptanceForDeliverables > 0) {
      goalContractIssues.push(`已为 ${autoAcceptanceForDeliverables} 条未覆盖交付物补齐验收`);
    }
    if (refsSummary.repairedDeliverableLinks > 0 || refsSummary.repairedAcceptanceLinks > 0) {
      goalContractIssues.push(
        `已自动补齐映射：交付物 ${refsSummary.repairedDeliverableLinks} 处、验收 ${refsSummary.repairedAcceptanceLinks} 处`,
      );
    }
    const verifiableRate =
      rawAcceptanceCount > 0 && !acceptanceSynthesized
        ? Math.round(((rawAcceptanceCount - vagueAcceptanceCount) / rawAcceptanceCount) * 100) / 100
        : 1;
    quantTargets = extractQuantTargets(
      ...normalizeStringList(input.quantTargets, 12, 60),
      goal,
      fallbackGoal,
      ...deliverables,
      ...constraints,
      ...acceptance.map((item) => item.text),
    );
    goalContract = {
      deliverableCoverage: refsSummary.deliverableCoverage,
      acceptanceCoverage: refsSummary.acceptanceCoverage,
      taskCoverage: refsSummary.taskCoverage,
      verifiableRate,
      issues: goalContractIssues.slice(0, 5),
      ...(granularity.splitCount > 0 ? { decomposedTasks: granularity.after - granularity.before } : {}),
    };
  const slotResult = normalizeWishSlotsDetailed(input.slots, {
    goal,
    deliverables,
    constraints,
    acceptance,
    rawIntent: fallbackGoal,
    latestUtterance: options?.latestUtterance,
    previousSlots: options?.previousSlots,
    deliverablesSynthesized: !rawDeliverables.length,
    acceptanceSynthesized: !rawAcceptance.length,
  });
  const slots = slotResult.slots;
  const corrections = slotResult.corrections;
  const assumptions = normalizeStringList(input.assumptions, 6, 160);
  const clarification = normalizeClarification(input.clarification);
  const interaction =
    input.interaction === "chat" || input.interaction === "think" || input.interaction === "execute"
      ? input.interaction
      : undefined;
  const confidenceRaw = Number(input.confidence);
  const modelConfidence = Number.isFinite(confidenceRaw)
    ? Math.max(0, Math.min(1, Math.round(confidenceRaw * 100) / 100))
    : undefined;
  const hadDeclaredSlots = Array.isArray(input.slots) && input.slots.length > 0;
  const calibration =
    modelConfidence !== undefined && hadDeclaredSlots
      ? calibrateWishConfidence(modelConfidence, slots, {
          assumptions,
          corrections,
        })
      : null;
  const confidence = calibration ? calibration.confidence : modelConfidence;
  const confidenceNotes = calibration?.reasons.length
    ? calibration.reasons
    : undefined;
  return {
    goal,
    tasks,
    estimate: input.estimate?.trim().slice(0, 120) || `${tasks.length} 个节点`,
    ...(input.warning?.trim() ? { warning: input.warning.trim().slice(0, 500) } : {}),
    ...(deliverables.length ? { deliverables } : {}),
    ...(constraints.length ? { constraints } : {}),
    ...(acceptance.length ? { acceptance } : {}),
    ...(interaction ? { interaction } : {}),
    ...(confidence !== undefined ? { confidence } : {}),
    ...(confidenceNotes?.length ? { confidenceNotes } : {}),
    ...(assumptions.length ? { assumptions } : {}),
    ...(clarification.length ? { clarification } : {}),
    ...(slots.length ? { slots } : {}),
    ...(corrections.length ? { corrections } : {}),
    ...(goalContract ? { goalContract } : {}),
    ...(quantTargets.length ? { quantTargets } : {}),
    ...(input.routing && typeof input.routing === "object"
      ? {
          routing: {
            policy: "auto" as const,
            matched: Math.max(0, Number(input.routing.matched) || 0),
            created: Math.max(0, Number(input.routing.created) || 0),
            unmatched: Math.max(0, Number(input.routing.unmatched) || 0),
          },
        }
      : {}),
  };
}
