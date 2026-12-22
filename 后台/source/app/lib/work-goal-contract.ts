/**
 * 普通工作任务的轻量目标合同：
 * 不改变「小逻直接干」的执行路径，只在派发给大脑前自动生成目标 / 交付物 / 约束 / 验收标准，
 * 让普通任务也带有可核对的交付标准，而不是只靠原始 prompt。
 */
import { extractQuantTargets } from "./intent-analysis";

export interface WorkGoalContract {
  goal: string;
  deliverables: string[];
  constraints: string[];
  acceptance: string[];
  quantTargets: string[];
}

const CHAT_ONLY =
  /^(?:你好|您好|hi|hello|嗨|在吗|谢谢|感谢|好的|好|嗯|收到|ok|okay|明白|知道了|继续|可以)[!！?？。.\s]*$/i;

const ACTION_PATTERN =
  /(帮我|帮忙|做|写|生成|创建|实现|修复|修改|改一下|优化|整理|分析|总结|翻译|设计|制作|开发|检查|排查|导出|转换|发布|搭建|配置|润色|列出|给我|补上|加上|删除|去掉)/;

export function isActionableWorkTask(raw: string) {
  const text = raw.trim();
  if (!text || text.length < 2) return false;
  if (CHAT_ONLY.test(text)) return false;
  return ACTION_PATTERN.test(text);
}

function normalize(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * 在自然边界收口：超过长度上限时优先退到最后一个中文标点，
 * 未闭合的左括号连同后面的半句一起丢掉——不能把「（能正常」这种半截话当成交付物/验收项。
 */
function cutAtBoundary(value: string, max: number): string {
  let out = normalize(value);
  if (out.length > max) {
    out = out.slice(0, max);
    const lastPunct = Math.max(
      out.lastIndexOf("，"),
      out.lastIndexOf("、"),
      out.lastIndexOf("；"),
      out.lastIndexOf(";"),
      out.lastIndexOf("。"),
      out.lastIndexOf("："),
      out.lastIndexOf(":"),
    );
    if (lastPunct >= Math.floor(max * 0.4)) out = out.slice(0, lastPunct);
  }
  const open = Math.max(out.lastIndexOf("（"), out.lastIndexOf("("));
  if (open >= 0 && !/[）)]/.test(out.slice(open))) out = out.slice(0, open);
  return out.replace(/[，、；;：:（(]+$/g, "").trim();
}

/** 「改完/做完」后面再接的「再预览自检」是过程指令，不是交付物 */
const PROCESS_TAIL_PREFIX = /^(?:完|成|好|掉|过|再|并|然后|接着|一下)/;

/** 格式/载体词不是独立交付物：「单文件」「HTML」「代码」这类只说明形态，不能单列成验收项 */
const META_DELIVERABLE = /^(?:单文件|多文件|整个?文件|文件|html?|css|js|jsx|tsx?|源码|代码|项目|程序|页面|网页|应用|组件|模块|接口|脚本|样式)$/i;

/** 功能点前的引导词；「支持/包含/具备…」后面的顿号/逗号清单是用户点名的要测功能 */
const FEATURE_TRIGGER = /(?:支持|包含|具备|实现|带有|提供|能够|可以)([^。；\n]+)/g;
/** 界面/版式要求归约束，不当作可执行的功能点 */
const VISUAL_FEATURE = /^(?:界面|页面|画面|版式|样式|配色|风格|排版|布局|外观|好看|美观|简洁|响应式|手机端|移动端)/;

function extractFeatureItems(text: string) {
  const results: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(FEATURE_TRIGGER)) {
    const body = match[1] ?? "";
    for (const rawPart of body.split(/[、，,；;]|以及|并且|和/)) {
      const cleaned = normalize(rawPart)
        .replace(/^[：:\s]+/, "")
        .replace(/^(?:要|需要|能|可|可以|直接|用|正常)+/, "")
        .replace(/[。.!！]+$/, "")
        .trim();
      if (!cleaned || cleaned.length < 2 || cleaned.length > 30) continue;
      if (PROCESS_TAIL_PREFIX.test(cleaned) || VISUAL_FEATURE.test(cleaned)) continue;
      if (/自检|截图|预览|检查/.test(cleaned)) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(cleaned);
      if (results.length >= 6) return results;
    }
  }
  return results;
}

function extractDeliverables(text: string) {
  const results: string[] = [];
  const seen = new Set<string>();
  const push = (value: string, source: "action" | "object" = "action") => {
    const cleaned = normalize(value)
      .replace(/^(?:帮我|帮忙)?(?:做|写|生成|创建|实现|设计|制作|开发|整理|修复|优化|修改|改)(?:一个|一份|一张|一条|一套|个|份|张|条|套)?/, "")
      .replace(/^[的\s]+/, "");
    if (!cleaned) return;
    // 「改成 X」捕获到的前导「成/为」去掉，避免交付物以半个动词开头
    const trimmed = cleaned.replace(/^(?:成|为)\s*/, "");
    if (!trimmed || PROCESS_TAIL_PREFIX.test(trimmed)) return;
    // 「清单：支持添加待办、…」冒号后的功能描述归验收，不进交付物名称
    const specAt = trimmed.search(/[：:]\s*(?:支持|包含|具备|实现|要求|需要|功能)/);
    const base = specAt > 0 ? trimmed.slice(0, specAt) : trimmed;
    const bounded = cutAtBoundary(base, 40);
    if (bounded.length < 2) return;
    // knownObject 只用来兜底找「XX文档/XX插件」；纯格式词（单文件、HTML）不单列
    if (source === "object" && META_DELIVERABLE.test(bounded)) return;
    const key = bounded.toLowerCase();
    if (seen.has(key)) return;
    // 被更完整的交付物包含（如「单文件 index.html…清单」已包含「html」）→ 不重复列
    const existingIdx = results.findIndex(
      (item) => item.toLowerCase().includes(key) || key.includes(item.toLowerCase()),
    );
    if (existingIdx >= 0) return;
    seen.add(key);
    results.push(bounded);
  };
  // 动作动词：长词优先（修改 在 改 前面）；(?!完|好|掉) 防止「改完再预览」被当成交付物
  const actionPhrase =
    /(?:帮我|帮忙)?(?:做|写|生成|创建|实现|设计|制作|开发|整理|修复|优化|修改|改)(?:成|为|一下)?(?:一个|一份|一张|一条|一套|个|份|张|条|套)?(?!完|好|掉)([^，。；;\n]{2,40})/g;
  for (const match of text.matchAll(actionPhrase)) push(match[1] ?? "", "action");
  const knownObject =
    /([\u4e00-\u9fa5A-Za-z0-9]{0,8}(?:插件|脚本|文档|报告|海报|图片|视频|网页|页面|HTML|表格|代码|方案|文案|PPT|邮件|接口|组件|模块|文件|应用|小程序|游戏))/gi;
  for (const match of text.matchAll(knownObject)) push(match[1] ?? "", "object");
  return results.slice(0, 4);
}

function extractConstraints(text: string) {
  const results: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    const cleaned = normalize(value).slice(0, 60);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(cleaned);
  };
  const patterns: RegExp[] = [
    /禁用词[：:，,\s]*[^，。；;\n]{1,40}/g,
    /(?:不要用|别用|不要出现|不要包含|避免使用|禁止使用)[^，。；;\n]{1,40}/g,
    /(?:必须|务必|一定要)[^，。；;\n]{1,40}/g,
    /(?:保持|沿用|只用|仅用)[^，。；;\n]{1,30}/g,
    /(?:中文|英文|简体中文|繁體中文)(?:回复|输出|回答)?/g,
    /(?:简洁|简短|详细|口语化|正式)(?:一点|一些|风格)?/g,
    /(?:界面|页面|画面|版面|版式|样式|配色|风格|排版|布局)[^，。；;\n]{0,30}/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) push(match[0]);
  }
  return results.slice(0, 6);
}

export function buildWorkGoalContract(raw: string): WorkGoalContract {
  const text = normalize(raw).slice(0, 500);
  const goal = cutAtBoundary(text, 180) || "完成用户请求";
  const quantTargets = extractQuantTargets(text);
  const deliverablesRaw = extractDeliverables(text);
  const deliverables = deliverablesRaw.length ? deliverablesRaw : ["可直接查看的任务结果"];
  const features = extractFeatureItems(text);
  const constraintHits = extractConstraints(text);
  const constraints = [...new Set([...constraintHits, ...quantTargets])].slice(0, 8);
  const acceptance: string[] = [];
  const seen = new Set<string>();
  const pushAcceptance = (value: string) => {
    const cleaned = normalize(value).slice(0, 120);
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    acceptance.push(cleaned);
  };
  for (const deliverable of deliverables) {
    pushAcceptance(`交付物「${cutAtBoundary(deliverable, 50)}」已产出且可直接查看`);
  }
  // 用户点名的功能点 → 行为级验收项（不是只看文件在不在）
  for (const feature of features.slice(0, 5)) {
    pushAcceptance(`功能可用：${cutAtBoundary(feature, 40)}`);
  }
  for (const target of quantTargets.slice(0, 3)) {
    pushAcceptance(`满足量化要求：${target}`);
  }
  for (const constraint of constraintHits.slice(0, 2)) {
    pushAcceptance(`满足约束：${constraint}`);
  }
  if (!acceptance.length) pushAcceptance("结果直接回应用户请求且可查看");
  return {
    goal,
    deliverables: deliverables.slice(0, 4),
    constraints,
    acceptance: acceptance.slice(0, 7),
    quantTargets,
  };
}

/** 生成目标合同与前置提示词块；非可执行任务返回 null */
export function buildWorkGoalContractContext(
  raw: string,
): { contract: WorkGoalContract; prompt: string } | null {
  if (!isActionableWorkTask(raw)) return null;
  const contract = buildWorkGoalContract(raw);
  const prompt = [
    "【目标合同（系统自动生成，请严格按此执行并自检）】",
    `目标：${contract.goal}`,
    `交付物：${contract.deliverables.map((item, index) => `${index + 1}. ${item}`).join("；")}`,
    contract.constraints.length
      ? `约束：${contract.constraints.map((item, index) => `${index + 1}. ${item}`).join("；")}`
      : "约束：无额外约束",
    "验收标准：",
    ...contract.acceptance.map((item, index) => `${index + 1}. ${item}`),
    "执行要求：先按上述目标完成任务；「功能可用：…」类验收项必须给出实测证据（有 verify_preview 工具就用它按功能点写步骤跑出 ✓/✗ 结果，或 render_screenshot 看图自检、交互/运行/测试输出），不能只凭源码或口头声称；最终回复末尾逐条自检验收标准是否满足，未满足或未实测的要明确说明原因。",
  ].join("\n");
  return { contract, prompt };
}

/** 供大脑模式前置注入的目标合同块；非可执行任务返回空字符串 */
export function buildWorkGoalContractPrompt(raw: string) {
  return buildWorkGoalContractContext(raw)?.prompt ?? "";
}