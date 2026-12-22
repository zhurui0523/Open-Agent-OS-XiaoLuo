/**
 * 真实用户语料校准集：收集口语化/带改口/带主观词的愿望表达，
 * 用来回归槽位抽取、自我改口、主动追问策略的准确率（不依赖外部评测平台）。
 */
import {
  collectExplicitSlotMentions,
  deriveSubjectiveClarifications,
  extractSelfCorrections,
  type ExplicitSlotField,
} from "./intent-analysis";

export interface WishCorpusCase {
  id: string;
  text: string;
  /** 每个字段期望取到的最新人话值 */
  expectSlots?: Partial<Record<ExplicitSlotField, string>>;
  /** 期望出现的改口：旧值 → 新值 */
  expectCorrections?: Array<{ field: ExplicitSlotField; before: string; after: string }>;
  /** 是否应触发主观模糊追问 */
  subjective?: boolean;
}

export const WISH_REAL_CORPUS: WishCorpusCase[] = [
  { id: "r01", text: "帮我做条15秒竖版的口红种草视频，给20-30岁女生看的", expectSlots: { duration: "15秒", format: "竖版", audience: "20-30岁女生" } },
  { id: "r02", text: "给小红书做一张9:16封面图，不要太花", expectSlots: { format: "9:16" } },
  { id: "r03", text: "做个30秒的横版片头，先30秒吧不对改成45秒", expectSlots: { duration: "45秒", format: "横版" }, expectCorrections: [{ field: "duration", before: "30秒", after: "45秒" }] },
  { id: "r04", text: "写一篇公众号推文，面向30岁职场白领，1000字左右", expectSlots: { audience: "30岁职场白领" } },
  { id: "r05", text: "做个桌面端工具，运行在Windows上，别搞成网页的", expectSlots: { platform: "Windows" } },
  { id: "r06", text: "给公司员工做一份年度总结PPT", expectSlots: { audience: "公司员工" } },
  { id: "r07", text: "来个1:1方形头像，简约一点", expectSlots: { format: "1:1" } },
  { id: "r08", text: "剪个2分钟的视频，算了太长，还是60秒吧", expectSlots: { duration: "60秒" }, expectCorrections: [{ field: "duration", before: "2分钟", after: "60秒" }] },
  { id: "r09", text: "针对新手用户写一份上手指南，别太专业", expectSlots: { audience: "新手用户" } },
  { id: "r10", text: "想做个跨平台的小程序点单页面", expectSlots: { platform: "小程序" } },
  { id: "r11", text: "做张海报，要高级感、有质感", subjective: true },
  { id: "r12", text: "写条文案，要好看一点抓人一点", subjective: true },
  { id: "r13", text: "来段15秒的竖版视频，要氛围感拉满，参考韩系清新风", expectSlots: { duration: "15秒", format: "竖版" }, subjective: true },
  { id: "r14", text: "面向宝妈群体写一篇育儿科普，语气温柔一点", expectSlots: { audience: "宝妈群体" } },
  { id: "r15", text: "做一张16：9横版PPT封面，不要竖版", expectSlots: { format: "16:9" } },
  { id: "r16", text: "先按竖版做，哦不还是横版吧", expectSlots: { format: "横版" }, expectCorrections: [{ field: "format", before: "竖版", after: "横版" }] },
  { id: "r17", text: "帮我写个给老板看的周报，别太口语", expectSlots: { audience: "老板" } },
  { id: "r18", text: "做个2.5分钟的播客片头，音乐要高级", expectSlots: { duration: "2.5分钟" }, subjective: true },
  { id: "r19", text: "针对大学生做一套课程海报，竖版9:16", expectSlots: { audience: "大学生", format: "9:16" } },
  { id: "r20", text: "来个1分钟的视频，改成90秒，平台放移动端", expectSlots: { duration: "90秒", platform: "移动端" }, expectCorrections: [{ field: "duration", before: "1分钟", after: "90秒" }] },
];

export interface WishCorpusReport {
  total: number;
  checks: number;
  passed: number;
  accuracy: number;
  failures: Array<{ id: string; issue: string }>;
}

function canonicalWishFormat(value: string): string {
  const text = value.replace(/\s+/g, "").replace("：", ":");
  if (text === "16:9" || text === "横版") return "横版";
  if (text === "9:16" || text === "竖版") return "竖版";
  if (text === "1:1" || text === "方形") return "方形";
  return text;
}

export function evaluateWishCorpus(cases: WishCorpusCase[] = WISH_REAL_CORPUS): WishCorpusReport {
  let checks = 0;
  let passed = 0;
  const failures: Array<{ id: string; issue: string }> = [];
  for (const item of cases) {
    const mentions = collectExplicitSlotMentions(item.text);
    const corrections = extractSelfCorrections(item.text);
    const subjective = deriveSubjectiveClarifications(item.text);
    if (item.expectSlots) {
      for (const [field, expected] of Object.entries(item.expectSlots) as Array<[ExplicitSlotField, string]>) {
        checks += 1;
        const values = mentions[field] ?? [];
        const actual = values[values.length - 1] ?? "";
        const same =
          field === "format"
            ? canonicalWishFormat(actual) === canonicalWishFormat(expected)
            : actual.replace(/\s+/g, "") === expected.replace(/\s+/g, "");
        if (same) passed += 1;
        else failures.push({ id: item.id, issue: `slots.${field}: 期望「${expected}」实际「${actual || "未识别"}」` });
      }
    }
    if (item.expectCorrections) {
      for (const expected of item.expectCorrections) {
        checks += 1;
        const found = corrections.some(
          (change) =>
            change.field === expected.field &&
            change.before.replace(/\s+/g, "") === expected.before.replace(/\s+/g, "") &&
            change.after.replace(/\s+/g, "") === expected.after.replace(/\s+/g, ""),
        );
        if (found) passed += 1;
        else failures.push({ id: item.id, issue: `correction.${expected.field}: 未检出 ${expected.before} → ${expected.after}` });
      }
    }
    if (typeof item.subjective === "boolean") {
      checks += 1;
      const hit = subjective.length > 0;
      if (hit === item.subjective) passed += 1;
      else failures.push({ id: item.id, issue: `subjective: 期望 ${item.subjective} 实际 ${hit}` });
    }
  }
  return {
    total: cases.length,
    checks,
    passed,
    accuracy: checks ? Math.round((passed / checks) * 1000) / 1000 : 1,
    failures,
  };
}
