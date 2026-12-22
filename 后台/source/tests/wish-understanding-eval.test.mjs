import test from "node:test";
import assert from "node:assert/strict";
import {
  detectIntentGaps,
  detectWishConflicts,
  diffWishPlans,
  normalizeIntentPlan,
  normalizeWishSlots,
} from "../app/lib/intent-analysis.ts";

// 愿望理解评测集 v1：80 条对话样例 + 槽位标注用例
// 指标：必填缺口召回率、误追问率、显式槽位抽取率
const completeIntents = [
  ...["文案", "海报", "视频", "音频", "文档", "表格", "PPT", "演示", "图片", "文章"].flatMap((modality) =>
    ["年轻用户", "企业客户", "学生群体", "品牌受众"].map(
      (audience) => `面向${audience}制作一份${modality}${modality === "视频" ? "，时长30秒，16:9" : ""}`,
    ),
  ),
];
const ambiguousBases = [
  "帮我搞一下那个",
  "我想弄一个东西",
  "来个方案",
  "帮我处理一下",
  "弄个东西出来",
  "我想要一个成果",
  "帮忙整一下",
  "搞个出来看看",
  "帮我安排一下",
  "帮我做一个东西",
];
const ambiguousIntents = ["", "麻烦", "能不能", "我想"].flatMap((prefix) =>
  ambiguousBases.map((base) => `${prefix}${base}`),
);

test("愿望理解评测集：80 条样例的缺口召回与误追问指标达标", () => {
  assert.equal(completeIntents.length, 40);
  assert.equal(ambiguousIntents.length, 40);
  let completeClean = 0;
  for (const intent of completeIntents) {
    const gaps = detectIntentGaps(intent).filter((gap) => gap.required);
    if (gaps.length === 0) completeClean += 1;
  }
  let ambiguousHit = 0;
  for (const intent of ambiguousIntents) {
    const gaps = detectIntentGaps(intent).filter((gap) => gap.required);
    if (gaps.length > 0) ambiguousHit += 1;
  }
  const falseClarificationRate = 1 - completeClean / completeIntents.length;
  const requiredGapRecall = ambiguousHit / ambiguousIntents.length;
  console.log(
    JSON.stringify({
      metric: "wish-understanding-v1",
      samples: completeIntents.length + ambiguousIntents.length,
      requiredGapRecall,
      falseClarificationRate,
    }),
  );
  assert.ok(requiredGapRecall >= 0.95, `必填缺口召回率过低：${requiredGapRecall}`);
  assert.ok(falseClarificationRate <= 0.05, `误追问率过高：${falseClarificationRate}`);
});

test("愿望理解评测集：显式槽位抽取率与来源标注正确", () => {
  const audiences = ["年轻用户", "企业客户", "学生群体", "品牌受众"];
  const durations = ["30秒", "60秒", "15分钟", "2分钟"];
  const formats = ["16:9", "9:16", "横版", "竖版"];
  const platforms = ["Windows", "Web", "移动端", "桌面端"];
  const cases = audiences.flatMap((audience, index) => [
    {
      intent: `面向${audience}在${platforms[index]}制作${durations[index]}${formats[index]}的宣传视频`,
      expect: { audience, platform: platforms[index], duration: durations[index], format: formats[index] },
    },
    {
      intent: `给${audience}做一个${platforms[(index + 1) % 4]}端${formats[(index + 2) % 4]}展示页面`,
      expect: { audience, platform: platforms[(index + 1) % 4], format: formats[(index + 2) % 4] },
    },
  ]);
  assert.equal(cases.length, 8);
  let passed = 0;
  let total = 0;
  for (const item of cases) {
    const slots = normalizeWishSlots([], {
      goal: "测试目标",
      deliverables: ["测试交付物"],
      constraints: [],
      acceptance: [{ id: "c1", text: "测试验收", kind: "content" }],
      rawIntent: item.intent,
    });
    for (const [field, expected] of Object.entries(item.expect)) {
      total += 1;
      const slot = slots.find((entry) => entry.field === field);
      if (slot && slot.source === "user" && slot.value.includes(expected)) passed += 1;
    }
  }
  const explicitSlotRecall = passed / total;
  console.log(JSON.stringify({ metric: "wish-slot-extraction", explicitSlotRecall, total }));
  assert.ok(explicitSlotRecall >= 0.9, `显式槽位抽取率过低：${explicitSlotRecall}`);
});

test("愿望理解槽位：模型标注来源被保留，兜底项标记为默认值", () => {
  const plan = normalizeIntentPlan(
    {
      goal: "为品牌做视频",
      slots: [
        { field: "audience", value: "年轻用户", source: "user", confidence: 0.95, required: true },
        { field: "format", value: "竖版 9:16", source: "inferred", confidence: 0.7, required: false },
      ],
      tasks: [
        { id: "a", title: "写脚本", capability: "标准文本生成", duration: "10s", kind: "text", dependsOn: [] },
      ],
    },
    "帮我做一个面向年轻用户的竖版视频",
  );
  const audience = plan.slots?.find((slot) => slot.field === "audience");
  const format = plan.slots?.find((slot) => slot.field === "format");
  const deliverable = plan.slots?.find((slot) => slot.field === "deliverable");
  const acceptance = plan.slots?.find((slot) => slot.field === "acceptance");
  assert.equal(audience?.source, "user");
  assert.equal(audience?.confidence, 0.95);
  assert.equal(format?.source, "inferred");
  assert.equal(format?.confidence, 0.7);
  assert.equal(deliverable?.source, "default");
  assert.equal(acceptance?.source, "default");
  assert.ok(plan.slots && plan.slots.length >= 4);
});

test("续聊修改：检测时长/画幅冲突并生成旧→新 diff", () => {
  const previous = {
    goal: "制作 60 秒横版品牌宣传视频",
    deliverables: ["60 秒 16:9 成片"],
    constraints: ["60秒", "横版 16:9"],
    acceptance: [{ text: "时长在 58–62 秒之间" }],
    slots: [
      { field: "duration", value: "60秒", source: "user", confidence: 0.95, required: true },
      { field: "format", value: "16:9", source: "user", confidence: 0.95, required: false },
    ],
  };
  const next = {
    goal: "制作 30 秒竖版品牌宣传视频",
    deliverables: ["30 秒 9:16 成片"],
    constraints: ["30秒", "竖版 9:16"],
    acceptance: [{ text: "时长在 28–32 秒之间" }],
    slots: [
      { field: "duration", value: "30秒", source: "user", confidence: 0.95, required: true },
      { field: "format", value: "9:16", source: "user", confidence: 0.95, required: false },
    ],
  };
  const conflicts = detectWishConflicts(previous, next);
  assert.deepEqual(conflicts.map((item) => item.field).sort(), ["duration", "format"]);
  assert.equal(conflicts.find((item) => item.field === "duration")?.before, "60秒");
  assert.equal(conflicts.find((item) => item.field === "duration")?.after, "30秒");
  assert.match(conflicts[0].question, /冲突/);
  // 仅改交付物文案、时长画幅相同则不应报冲突
  const same = detectWishConflicts(previous, {
    ...next,
    slots: [
      { field: "duration", value: "60秒", source: "user", confidence: 0.95, required: true },
      { field: "format", value: "横版", source: "user", confidence: 0.95, required: false },
    ],
  });
  assert.equal(same.length, 0);
  const changes = diffWishPlans(previous, next);
  assert.ok(changes.some((change) => change.field === "goal" && change.after.includes("30 秒")));
  assert.ok(changes.some((change) => change.field === "deliverables"));
  assert.ok(changes.some((change) => change.field === "duration"));
});