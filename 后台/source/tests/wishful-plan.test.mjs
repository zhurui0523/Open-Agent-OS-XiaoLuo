import assert from "node:assert/strict";
import test from "node:test";
import { normalizeIntentPlan, normalizeWishSpec } from "../app/lib/intent-analysis.ts";
import { createIntentPlan } from "../app/lib/intent-plan.ts";

const basePlan = {
  goal: "做一个王老吉 30 秒 AI 广告",
  estimate: "5 个节点",
  tasks: [
    { id: "t1", title: "写脚本", capability: "标准文本生成", kind: "text", dependsOn: [] },
    { id: "t2", title: "生成分镜图", capability: "标准图像生成", kind: "image", dependsOn: ["t1"] },
  ],
};

test("计划保留愿望单：交付物、约束、验收标准", () => {
  const plan = normalizeIntentPlan(
    {
      ...basePlan,
      deliverables: ["30 秒 16:9 成片 MP4", "3 张分镜图", "30 秒 16:9 成片 MP4"],
      constraints: ["品牌名必须出现王老吉", "整体红色调"],
      acceptance: [
        { text: "视频时长在 28–32 秒之间", kind: "format" },
        { text: "文案包含品牌名王老吉" },
        "画面主体是红色罐装饮料",
      ],
    },
    basePlan.goal,
  );
  assert.deepEqual(plan.deliverables, ["30 秒 16:9 成片 MP4", "3 张分镜图"]);
  assert.deepEqual(plan.constraints, ["品牌名必须出现王老吉", "整体红色调"]);
  assert.equal(plan.acceptance.length, 3);
  assert.equal(plan.acceptance[0].id, "crit_1");
  assert.equal(plan.acceptance[0].kind, "format");
  assert.equal(plan.acceptance[1].kind, "content");
  assert.equal(plan.acceptance[2].text, "画面主体是红色罐装饮料");
});

test("缺愿望单字段的计划：规范化自动兜底交付物与验收", () => {
  const plan = normalizeIntentPlan({ ...basePlan }, basePlan.goal);
  assert.deepEqual(plan.deliverables, ["写脚本", "生成分镜图"]);
  assert.equal(plan.constraints, undefined);
  assert.ok(plan.acceptance.length > 0);
  assert.ok(plan.goalContract);
});

test("normalizeWishSpec：三样全空返回 null；只有验收标准也算有效愿望单", () => {
  assert.equal(normalizeWishSpec({ goal: "x", deliverables: [], constraints: [], acceptance: [] }, "x"), null);
  assert.equal(normalizeWishSpec(null, "x"), null);
  const wish = normalizeWishSpec({ goal: "做广告", acceptance: ["必须有品牌名"] }, "做广告");
  assert.equal(wish?.goal, "做广告");
  assert.equal(wish?.acceptance.length, 1);
});

test("兜底计划带交付物、不带凭空验收项", () => {
  const plan = createIntentPlan("做一个王老吉的30秒广告");
  assert.equal(plan.deliverables?.length, 1);
  assert.deepEqual(plan.acceptance, []);
});