import test from "node:test";
import assert from "node:assert/strict";
import { summarizeGoalContractPlans } from "../app/lib/goal-contract-stats.ts";

const planWithContract = (overrides = {}) =>
  JSON.stringify({
    goal: "目标",
    deliverables: ["成片"],
    acceptance: [{ id: "a1", text: "时长 30 秒" }],
    quantTargets: ["30 秒"],
    goalContract: {
      deliverableCoverage: 1,
      acceptanceCoverage: 1,
      taskCoverage: 1,
      verifiableRate: 1,
      issues: [],
    },
    ...overrides,
  });

test("目标合同统计：汇总覆盖率、量化目标与修复计划数", () => {
  const stats = summarizeGoalContractPlans([
    {
      id: "p1",
      goal: "做 30 秒竖版视频",
      planJson: planWithContract(),
      createdAt: "2026-12-17T10:00:00.000Z",
    },
    {
      id: "p2",
      goal: "做海报",
      planJson: planWithContract({
        quantTargets: [],
        goalContract: {
          deliverableCoverage: 1,
          acceptanceCoverage: 0.5,
          taskCoverage: 1,
          verifiableRate: 1,
          issues: ["已过滤 1 条空泛验收标准"],
        },
      }),
      createdAt: "2026-12-17T09:00:00.000Z",
    },
    { id: "p3", goal: "旧计划", planJson: "{}", createdAt: "2026-12-16" },
    { id: "p4", goal: "坏数据", planJson: "not-json" },
  ]);
  assert.equal(stats.totalPlans, 4);
  assert.equal(stats.avgDeliverableCoverage, 100);
  assert.equal(stats.avgAcceptanceCoverage, 75);
  assert.equal(stats.avgTaskCoverage, 100);
  assert.equal(stats.avgVerifiableRate, 100);
  assert.equal(stats.quantTargetPlans, 1);
  assert.equal(stats.repairedPlans, 1);
  assert.equal(stats.recent.length, 2);
  assert.equal(stats.recent[0].goal, "做 30 秒竖版视频");
  assert.equal(stats.workContracts, 0);
  assert.equal(stats.recentWork.length, 0);
});

test("目标合同统计：合并普通工作任务合同", () => {
  const stats = summarizeGoalContractPlans(
    [],
    [
      {
        id: "w1",
        text: "做一张 1080x1920 竖版海报",
        goal: "做一张 1080x1920 竖版海报",
        deliverables: ["竖版海报"],
        constraints: ["1080x1920"],
        acceptance: ["交付物「竖版海报」已产出且可直接查看"],
        quantTargets: ["1080x1920"],
        createdAt: "2026-12-17T11:00:00.000Z",
      },
      {
        id: "w2",
        text: "写一份周报",
        goal: "写一份周报",
        deliverables: ["周报"],
        constraints: [],
        acceptance: ["交付物「周报」已产出且可直接查看"],
        quantTargets: [],
        createdAt: "2026-12-17T10:00:00.000Z",
      },
    ],
  );
  assert.equal(stats.workContracts, 2);
  assert.equal(stats.quantTargetWorkContracts, 1);
  assert.equal(stats.recentWork.length, 2);
  assert.equal(stats.recentWork[0].id, "w1");
});

test("目标合同统计：无计划或坏数据时返回零值", () => {
  const stats = summarizeGoalContractPlans([{ id: "x", goal: "旧", planJson: "{}" }]);
  assert.equal(stats.withContract, 0);
  assert.equal(stats.avgDeliverableCoverage, 0);
  assert.equal(stats.avgAcceptanceCoverage, 0);
  assert.equal(stats.recent.length, 0);
});