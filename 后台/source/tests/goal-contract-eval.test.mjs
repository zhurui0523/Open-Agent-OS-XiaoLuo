import test from "node:test";
import assert from "node:assert/strict";
import { runGoalContractEval } from "../app/lib/goal-contract-eval.ts";

test("目标转化评测：8 类目标转化样例全部通过且覆盖率为 100%", () => {
  const report = runGoalContractEval();
  const failed = report.results.filter((item) => !item.passed);
  assert.equal(failed.length, 0, JSON.stringify(failed, null, 2));
  assert.equal(report.ok, true);
  assert.equal(report.metrics.cases, 8);
  assert.equal(report.metrics.passed, 8);
  assert.equal(report.metrics.deliverablesCoverage, 1);
  assert.equal(report.metrics.acceptanceCoverage, 1);
  assert.equal(report.metrics.taskCoverage, 1);
  assert.equal(report.metrics.verifiableRate, 1);
  assert.ok(report.metrics.vagueRejectedCases >= 1);
  assert.ok(report.metrics.mappingRepairedCases >= 1);
});