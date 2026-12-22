import test from "node:test";
import assert from "node:assert/strict";
import { normalizeIntentPlan, extractQuantTargets } from "../app/lib/intent-analysis.ts";

function plan(overrides = {}) {
  return normalizeIntentPlan(
    {
      interaction: "execute",
      confidence: 0.9,
      goal: "制作一张竖版活动海报",
      deliverables: ["竖版活动海报 PNG", "朋友圈九宫格配图"],
      constraints: ["竖版"],
      acceptance: [
        { id: "a1", text: "海报尺寸为 1080x1920 竖版", kind: "format" },
        { id: "a2", text: "配图共 9 张且每张含活动主题", kind: "content" },
      ],
      tasks: [
        {
          id: "t1",
          title: "撰写活动海报文案",
          capability: "标准文本生成",
          kind: "text",
          dependsOn: [],
          deliverableRefs: [1],
          acceptanceRefs: ["a1"],
        },
        {
          id: "t2",
          title: "生成竖版海报与九宫格配图",
          capability: "标准图像生成",
          kind: "image",
          dependsOn: ["t1"],
          deliverableRefs: [1, 2],
          acceptanceRefs: ["a1", "a2"],
        },
      ],
      ...overrides,
    },
    "做一张海报",
  );
}

test("目标合同：保留显式任务映射并报告覆盖率", () => {
  const result = plan();
  assert.deepEqual(result.tasks[0].deliverableRefs, [1]);
  assert.deepEqual(result.tasks[0].acceptanceRefs, ["a1"]);
  assert.deepEqual(result.tasks[1].deliverableRefs, [1, 2]);
  assert.equal(result.goalContract.deliverableCoverage, 1);
  assert.equal(result.goalContract.acceptanceCoverage, 1);
  assert.equal(result.goalContract.taskCoverage, 1);
  assert.equal(result.goalContract.verifiableRate, 1);
});

test("目标合同：过滤空泛验收并自动补齐", () => {
  const result = plan({
    acceptance: [{ text: "质量高", kind: "content" }, { text: "效果好", kind: "content" }],
  });
  assert.ok(!result.acceptance.some((item) => item.text === "质量高"));
  assert.ok(!result.acceptance.some((item) => item.text === "效果好"));
  assert.ok(result.acceptance.length >= 2);
  assert.ok(result.goalContract.issues.some((issue) => issue.includes("过滤 2 条空泛")));
});

test("目标合同：模型漏写映射时自动补齐交付物与验收引用", () => {
  const result = plan({
    tasks: [
      { id: "t1", title: "写活动主题文案", capability: "标准文本生成", kind: "text", dependsOn: [] },
      { id: "t2", title: "做竖版活动海报图", capability: "标准图像生成", kind: "image", dependsOn: ["t1"] },
      { id: "t3", title: "做九宫格配图", capability: "标准图像生成", kind: "image", dependsOn: ["t2"] },
    ],
  });
  for (const task of result.tasks) {
    assert.ok((task.deliverableRefs?.length ?? 0) >= 1, `${task.id} 应有交付物映射`);
  }
  for (const index of [1, 2]) {
    assert.ok(
      result.tasks.some((task) => task.deliverableRefs?.includes(index)),
      `交付物 ${index} 应被任务覆盖`,
    );
  }
  for (const item of result.acceptance) {
    assert.ok(
      result.tasks.some((task) => task.acceptanceRefs?.includes(item.id)),
      `验收 ${item.id} 应被任务承接`,
    );
  }
  assert.equal(result.goalContract.deliverableCoverage, 1);
  assert.equal(result.goalContract.acceptanceCoverage, 1);
  assert.ok(result.goalContract.issues.some((issue) => issue.includes("自动补齐映射")));
});

test("量化目标：抽取时长/画幅/数量/预算/截止时间并挂到计划", () => {
  const targets = extractQuantTargets(
    "做 5 张竖版主图，预算不超过 5000 元，截止 12 月 30 日",
    "画幅 9:16，至少 3 个卖点",
  );
  assert.ok(targets.includes("5 张"));
  assert.ok(targets.includes("9:16"));
  assert.ok(targets.some((item) => item.includes("5000")));
  assert.ok(targets.some((item) => item.includes("截止")));
  const result = plan({
    constraints: ["30 秒", "竖版 9:16", "共 5 张"],
  });
  assert.ok(result.quantTargets.includes("30 秒"));
  assert.ok(result.quantTargets.includes("9:16"));
});

test("目标合同：未覆盖交付物自动补验收，无效引用被忽略", () => {
  const result = plan({
    deliverables: ["主视觉海报", "活动落地页 HTML"],
    acceptance: [{ id: "a1", text: "海报尺寸为 1080x1920 竖版", kind: "format" }],
    tasks: [
      {
        id: "t1",
        title: "制作主视觉海报",
        capability: "标准图像生成",
        kind: "image",
        dependsOn: [],
        deliverableRefs: [99],
        acceptanceRefs: ["not-exist"],
      },
    ],
  });
  assert.deepEqual(result.tasks[0].deliverableRefs, [1, 2]);
  assert.equal(result.goalContract.deliverableCoverage, 1);
  assert.ok(
    result.acceptance.some((item) => item.id.startsWith("auto_deliverable_")),
    "应为未覆盖的交付物自动补验收",
  );
  assert.ok(result.goalContract.issues.some((issue) => issue.includes("未覆盖交付物")));
});