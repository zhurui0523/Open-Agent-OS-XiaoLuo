/**
 * 愿望理解补齐：
 *  - 多轮澄清状态机：结构化记录已确认槽位 / 已问问题 / 追问轮数，避免重复追问与无限追问；
 *  - 单轮自我改口：同一句先旧后新时以最后一次明确说出的值为准，并输出旧→新改口记录；
 *  - 上一轮已确认槽位跨轮继承；
 *  - 置信度校准：模型自评过高时按默认槽位/推断/默认前提确定性封顶并说明原因；
 *  - 路由、规划器、回放评测与确认卡均已接线。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  calibrateWishConfidence,
  collectExplicitSlotMentions,
  extractSelfCorrections,
  normalizeIntentPlan,
} from "../app/lib/intent-analysis.ts";
import {
  buildClarificationProgress,
  mergeWishKnownSlots,
  nextWishClarificationState,
  parseWishClarificationState,
} from "../app/lib/wish-clarification.ts";

const root = new URL("../", import.meta.url);
const source = (p) => readFile(new URL(p, root), "utf8");

const basePlan = {
  interaction: "execute",
  goal: "制作 30 秒竖版品牌视频",
  deliverables: ["30 秒 9:16 成片"],
  constraints: ["30秒", "竖版"],
  acceptance: [{ id: "a1", text: "时长在 28–32 秒之间", kind: "format" }],
  tasks: [
    { id: "t1", title: "写脚本", capability: "标准文本生成", kind: "text", dependsOn: [] },
    { id: "t2", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: ["t1"] },
  ],
};

test("多轮澄清状态：解析历史 metadata、带出已确认槽位与轮数，并收敛连续追问", () => {
  const metadata = JSON.stringify({
    pendingGaps: [
      { id: "g1", field: "audience", question: "面向谁？", required: true },
      { id: "g2", field: "format", question: "画幅？", required: false },
    ],
    originalIntent: "帮我做一条宣传视频",
    askedQuestions: ["面向谁？", "画幅？"],
    rounds: 2,
    knownSlots: [
      { field: "duration", value: "30秒", source: "user", confidence: 0.95, required: true },
      { field: "platform", value: "Web", source: "inferred", confidence: 0.75, required: false },
    ],
  });
  const state = parseWishClarificationState(metadata);
  assert.ok(state);
  assert.equal(state.rounds, 2);
  assert.equal(state.knownSlots.length, 2);
  assert.equal(state.fromRevision, false);

  const progress = buildClarificationProgress(state, "受众是年轻用户，平台用移动端");
  assert.match(progress.originalIntent, /帮我做一条宣传视频/);
  assert.match(progress.originalIntent, /用户补充：受众是年轻用户/);
  assert.match(progress.clarificationNote, /【已确认槽位】/);
  assert.match(progress.clarificationNote, /时长：30秒（用户已确认）/);
  assert.match(progress.clarificationNote, /已连续追问 2 轮/);
  assert.match(progress.clarificationNote, /非阻塞信息一律写入 assumptions/);
  assert.equal(progress.rounds, 2);

  assert.equal(parseWishClarificationState("not-json"), null);
  assert.equal(parseWishClarificationState(JSON.stringify({ interaction: "chat" })), null);
});

test("澄清槽位继承与状态推进：用户确认值优先，轮数递增且有上限", () => {
  const previous = parseWishClarificationState(
    JSON.stringify({
      pendingGaps: [{ id: "g1", field: "audience", question: "面向谁？", required: true }],
      originalIntent: "做一条宣传视频",
      rounds: 1,
      knownSlots: [
        { field: "audience", value: "企业客户", source: "user", confidence: 0.95, required: true },
        { field: "format", value: "横版", source: "inferred", confidence: 0.7, required: false },
      ],
    }),
  );
  assert.ok(previous);
  const merged = mergeWishKnownSlots(previous.knownSlots, [
    { field: "audience", value: "学生群体", source: "inferred", confidence: 0.7, required: true },
    { field: "format", value: "竖版 9:16", source: "user", confidence: 0.95, required: false },
    { field: "duration", value: "30秒", source: "user", confidence: 0.95, required: true },
  ]);
  assert.equal(merged.find((slot) => slot.field === "audience")?.value, "企业客户");
  assert.equal(merged.find((slot) => slot.field === "format")?.value, "竖版 9:16");
  assert.equal(merged.find((slot) => slot.field === "duration")?.value, "30秒");

  const next = nextWishClarificationState(previous, {
    plannedClarification: [{ id: "g2", field: "duration", question: "多长？", required: true }],
    plannedSlots: merged,
    originalIntent: "做一条宣传视频\n\n用户补充：30 秒",
    fromRevision: false,
  });
  assert.equal(next.rounds, 2);
  assert.deepEqual(next.askedQuestions, ["多长？"]);
  assert.equal(next.knownSlots.length, 3);

  const capped = nextWishClarificationState(
    { ...previous, rounds: 5 },
    { plannedClarification: [], originalIntent: "x", fromRevision: false },
  );
  assert.equal(capped.rounds, 5);
});

test("单轮自我改口：同一句先旧后新时最后一次明确说出的值生效并记录旧→新", () => {
  const utterance = "做一条 60 秒横版品牌视频，不对，改成 30 秒竖版，面向年轻用户，用 Web";
  const mentions = collectExplicitSlotMentions(utterance);
  assert.deepEqual(mentions.duration, ["60秒", "30秒"]);
  assert.deepEqual(mentions.format, ["横版", "竖版"]);
  assert.deepEqual(mentions.audience, ["年轻用户"]);
  assert.equal(mentions.platform.at(-1).toLowerCase(), "web");

  const corrections = extractSelfCorrections(utterance);
  assert.ok(corrections.some((item) => item.field === "duration" && item.before === "60秒" && item.after === "30秒"));
  assert.ok(corrections.some((item) => item.field === "format" && item.after === "竖版"));

  const plan = normalizeIntentPlan(
    {
      ...basePlan,
      confidence: 0.92,
      slots: [
        { field: "duration", value: "60秒", source: "inferred", confidence: 0.7, required: true },
        { field: "format", value: "横版", source: "inferred", confidence: 0.7, required: false },
      ],
    },
    utterance,
    { latestUtterance: utterance },
  );
  const slot = (field) => plan.slots?.find((item) => item.field === field);
  assert.equal(slot("duration")?.value, "30秒");
  assert.equal(slot("duration")?.source, "user");
  assert.equal(slot("format")?.value, "竖版");
  assert.equal(slot("audience")?.value, "年轻用户");
  assert.equal(slot("platform")?.value.toLowerCase(), "web");
  const durationCorrection = plan.corrections?.find((item) => item.field === "duration");
  assert.equal(durationCorrection?.before, "60秒");
  assert.equal(durationCorrection?.after, "30秒");
  assert.ok(plan.corrections?.some((item) => item.field === "format"));
});

test("跨轮继承：上一轮用户确认槽位不丢，本轮明确新值可覆盖", () => {
  const previousSlots = [
    { field: "audience", value: "企业客户", source: "user", confidence: 0.95, required: true },
    { field: "platform", value: "Web", source: "user", confidence: 0.95, required: false },
  ];
  const keep = normalizeIntentPlan(
    { ...basePlan, confidence: 0.9, slots: [] },
    "画面再高级一点，节奏快一些",
    {
      previousSlots,
      latestUtterance: "画面再高级一点，节奏快一些",
    },
  );
  assert.equal(keep.slots?.find((item) => item.field === "audience")?.value, "企业客户");
  assert.equal(keep.slots?.find((item) => item.field === "platform")?.value, "Web");

  const override = normalizeIntentPlan(
    { ...basePlan, confidence: 0.9, slots: [] },
    "面向学生群体，用移动端",
    {
      previousSlots,
      latestUtterance: "面向学生群体，用移动端",
    },
  );
  assert.equal(override.slots?.find((item) => item.field === "audience")?.value, "学生群体");
  assert.equal(override.slots?.find((item) => item.field === "platform")?.value, "移动端");
});

test("置信度校准：默认/低置信槽位与多条默认前提会确定性封顶并给出原因", () => {
  const defaultHeavy = calibrateWishConfidence(
    0.98,
    [
      { field: "goal", value: "做视频", source: "inferred", confidence: 0.8, required: true },
      { field: "deliverable", value: "自动合成交付物", source: "default", confidence: 0.6, required: true },
      { field: "acceptance", value: "自动合成验收", source: "default", confidence: 0.6, required: true },
    ],
    { assumptions: ["默认竖版", "默认 30 秒"] },
  );
  assert.ok(defaultHeavy.confidence <= 0.7);
  assert.equal(defaultHeavy.capped, true);
  assert.ok(defaultHeavy.reasons.some((reason) => reason.includes("默认值")));
  assert.ok(defaultHeavy.reasons.some((reason) => reason.includes("综合校准")));

  const lowSlot = calibrateWishConfidence(0.95, [
    { field: "duration", value: "大概 30 秒", source: "user", confidence: 0.5, required: false },
  ]);
  assert.ok(lowSlot.confidence <= 0.6);
  assert.ok(lowSlot.reasons.some((reason) => reason.includes("置信度")));

  const solid = calibrateWishConfidence(0.92, [
    { field: "goal", value: "制作品牌视频", source: "user", confidence: 0.95, required: true },
    { field: "deliverable", value: "30 秒成片", source: "user", confidence: 0.95, required: true },
    { field: "acceptance", value: "时长 28-32 秒", source: "user", confidence: 0.95, required: true },
  ]);
  assert.equal(solid.confidence, 0.92);
  assert.equal(solid.capped, false);
  assert.equal(solid.reasons.length, 0);

  const plan = normalizeIntentPlan(
    {
      ...basePlan,
      goal: "做一条视频",
      deliverables: [],
      acceptance: [],
      confidence: 0.96,
      slots: [
        { field: "audience", value: "年轻用户", source: "user", confidence: 0.95, required: true },
      ],
    },
    "帮我做一条视频，面向年轻用户",
  );
  assert.ok(plan.confidence <= 0.7);
  assert.ok((plan.confidenceNotes?.length ?? 0) >= 1);
});

test("接线检查：路由/规划器/确认卡接入多轮状态、改口与置信度校准", async () => {
  const [route, planner, consoleSource, replay] = await Promise.all([
    source("app/api/v2/intent/messages/route.ts"),
    source("app/lib/server-intent-planner.ts"),
    source("app/components/intent-console.tsx"),
    source("app/lib/wish-replay.ts"),
  ]);
  assert.match(route, /parseWishClarificationState/);
  assert.match(route, /buildClarificationProgress/);
  assert.match(route, /nextWishClarificationState/);
  assert.match(route, /previousSlots: followingRevision \? undefined : clarificationState\?\.knownSlots/);
  assert.match(route, /latestUtterance: content/);
  assert.match(route, /rounds: nextClarification\.rounds/);
  assert.match(route, /knownSlots: nextClarification\.knownSlots/);
  assert.match(route, /correctionLine = plan\.corrections/);
  assert.match(planner, /PlanUnderstandingContext/);
  assert.match(planner, /parseDeclaredWishSlots/);
  assert.match(planner, /latestUtterance: understanding\?\.latestUtterance/);
  assert.match(planner, /连续追问/);
  assert.match(planner, /纠正自己/);
  assert.match(consoleSource, /plan\.corrections/);
  assert.match(consoleSource, /plan\.confidenceNotes/);
  assert.match(consoleSource, /已按最新改口更新/);
  assert.match(replay, /nextWishClarificationState/);
  assert.match(replay, /correctionFields/);
});