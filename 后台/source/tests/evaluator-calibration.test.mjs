/**
 * 结果验证 · 验收器自评测与一致性校准
 *  - 确定性金标集零模型全通过，且能覆盖关键词/字数/分辨率/画幅/时长；
 *  - 语义一致性校准能识别“全判通过”的漂移验收器（误放行）；
 *  - 无模型/调用失败时明确 unavailable，不伪装成通过；
 *  - 校准档案落盘保存历史，API 鉴权与接线完整。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import {
  DETERMINISTIC_GOLDEN_CASES,
  SEMANTIC_GOLDEN_CASES,
  formatCalibrationSummary,
  runDeterministicCalibration,
  runEvaluatorCalibration,
  runSemanticCalibration,
} from "../app/lib/evaluator-calibration.ts";
import {
  readCalibrationArchive,
  saveCalibrationReport,
} from "../app/lib/evaluator-calibration-store.ts";

const root = new URL("../", import.meta.url);
const source = (p) => readFile(new URL(p, root), "utf8");

function goodVerifier(prompt) {
  const idMatch = prompt.match(/\[([a-z0-9_]+)\]（/);
  const id = idMatch?.[1] ?? "s1";
  let passed = true;
  if (prompt.includes("具体价格信息")) passed = false;
  if (prompt.includes("至少对比两个竞品")) passed = /售价 99 元/.test(prompt) && /售价 129 元/.test(prompt);
  return Promise.resolve(
    JSON.stringify({ overall: "校准样本", results: [{ id, passed, reason: "stub" }] }),
  );
}

test("确定性金标集：零模型全部判对，准确率 100%，误放行/误打回为 0", async () => {
  assert.ok(DETERMINISTIC_GOLDEN_CASES.length >= 6);
  const metrics = await runDeterministicCalibration();
  assert.equal(metrics.cases.every((item) => item.passed), true, JSON.stringify(metrics.cases.filter((c) => !c.passed)));
  assert.ok(metrics.totalCriteria >= 10);
  assert.equal(metrics.matched, metrics.totalCriteria);
  assert.equal(metrics.accuracy, 1);
  assert.equal(metrics.falsePositives, 0);
  assert.equal(metrics.falseNegatives, 0);
});

test("语义一致性校准：正常验收器 100% 一致；全判通过会暴露误放行", async () => {
  assert.ok(SEMANTIC_GOLDEN_CASES.length >= 4);
  const good = await runSemanticCalibration({ verify: goodVerifier, modelId: "stub-model" });
  assert.equal(good.ran, true);
  assert.equal(good.accuracy, 1, JSON.stringify(good.cases));
  assert.equal(good.modelId, "stub-model");
  assert.equal(good.falsePositives, 0);
  assert.equal(good.falseNegatives, 0);

  const rubberStamp = await runSemanticCalibration({
    verify: async (prompt) => {
      const id = prompt.match(/\[([a-z0-9_]+)\]（/)?.[1] ?? "s1";
      return JSON.stringify({ results: [{ id, passed: true, reason: "都通过" }] });
    },
  });
  assert.equal(rubberStamp.ran, true);
  assert.ok(rubberStamp.falsePositives >= 2, "该打回的样本被放行");
  assert.equal(rubberStamp.falseNegatives, 0);
  assert.ok(rubberStamp.accuracy < 1);
});

test("无模型/调用失败：语义校准明确不可用，不伪装通过", async () => {
  const none = await runSemanticCalibration({});
  assert.equal(none.ran, false);
  assert.match(none.unavailableReason, /没有可用验收模型/);

  const broken = await runSemanticCalibration({
    verify: async () => {
      throw new Error("模型超时");
    },
  });
  assert.equal(broken.ran, false);
  assert.match(broken.unavailableReason, /失败/);
  assert.ok(broken.cases.every((item) => item.error));

  const report = await runEvaluatorCalibration({});
  assert.equal(report.version, "evaluator-calibration/v1");
  assert.equal(report.deterministic.accuracy, 1);
  assert.equal(report.semantic.ran, false);
  assert.match(formatCalibrationSummary(report), /确定性一致率 100/);
  assert.match(formatCalibrationSummary(report), /语义校准未运行/);
});

test("校准档案：落盘最新报告并保留最近 5 次历史；API 路由鉴权与接线完整", async () => {
  const workspaceId = "calibration-test-" + Date.now();
  const report = await runEvaluatorCalibration({ verify: goodVerifier, modelId: "stub-model" });
  for (let i = 0; i < 6; i += 1) {
    saveCalibrationReport(workspaceId, { ...report, ranAt: `2026-12-17T00:0${i}:00.000Z` });
  }
  const archive = readCalibrationArchive(workspaceId);
  assert.equal(archive.latest.ranAt, "2026-12-17T00:05:00.000Z");
  assert.equal(archive.history.length, 5, "历史只保留最近 5 次");
  assert.equal(archive.history[4].semanticRan, true);
  assert.equal(archive.history[4].semanticAccuracy, 1);
  await rm(path.join(process.cwd(), ".data", "evaluator-calibration", `${workspaceId}.json`), { force: true });

  const [route, store] = await Promise.all([
    source("app/api/v2/evaluator/calibrate/route.ts"),
    source("app/lib/evaluator-calibration-store.ts"),
  ]);
  assert.match(route, /requireUser/);
  assert.match(route, /requireRequestedWorkspace/);
  assert.match(route, /requireWorkspaceAccess/);
  assert.match(route, /pickWorkspaceTextModel/);
  assert.match(route, /runEvaluatorCalibration/);
  assert.match(route, /saveCalibrationReport/);
  assert.match(route, /formatCalibrationSummary/);
  assert.match(store, /\.data", "evaluator-calibration"/);
  assert.match(store, /slice\(-5\)/);
});