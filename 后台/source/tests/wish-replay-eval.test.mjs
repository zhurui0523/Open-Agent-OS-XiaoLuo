import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runReplaySuite, replayScenario } from "../app/lib/wish-replay.ts";
import {
  shouldKeepPreviousPlan,
  shouldSkipHistoricalPreferences,
} from "../app/lib/intent-analysis.ts";

test("真实多轮对话回放评测：6 个场景全部通过", () => {
  const report = runReplaySuite();
  const failed = report.results.filter((item) => !item.passed);
  assert.equal(failed.length, 0, JSON.stringify(failed, null, 2));
  assert.equal(report.ok, true);
  assert.equal(report.metrics.scenarios, 6);
  assert.ok(report.metrics.turns >= 11);
  assert.ok(report.metrics.plans >= 5);
  assert.ok(report.metrics.clarifications >= 1);
  assert.ok(report.metrics.conflictQuestions >= 1);
  assert.ok(report.metrics.revisions >= 2);
  assert.ok(report.metrics.preferenceInherited >= 1);
  assert.ok(report.metrics.memoryInjectedTurns >= 2);
});

test("回放评测能发现回归：错误期望会失败", () => {
  const result = replayScenario({
    name: "故意错误期望",
    turns: [
      {
        user: "做一条视频",
        planner: {
          interaction: "execute",
          confidence: 0.4,
          clarification: [
            { id: "duration", field: "duration", question: "多长时间？", required: true },
          ],
          tasks: [{ id: "v1", title: "视频生成", capability: "标准视频生成", kind: "video", dependsOn: [] }],
        },
      },
    ],
    expect: { planTurns: [1], finalGoalIncludes: "30 秒" },
  });
  assert.equal(result.passed, false);
  assert.ok(result.failures.some((item) => item.includes("planTurns")));
  assert.ok(result.failures.some((item) => item.includes("最终目标")));
});

test("冲突选择：识别「保留原方案」与「本次不继承历史偏好」", () => {
  assert.equal(shouldKeepPreviousPlan("保留原方案，不改了"), true);
  assert.equal(shouldKeepPreviousPlan("还是原来的吧"), true);
  assert.equal(shouldKeepPreviousPlan("按新的来"), false);
  assert.equal(shouldSkipHistoricalPreferences("本次不继承历史偏好，请重新生成计划"), true);
  assert.equal(shouldSkipHistoricalPreferences("这次不用长期偏好"), true);
  assert.equal(shouldSkipHistoricalPreferences("做一个 30 秒竖版视频"), false);
});

test("支持从 JSON 文件加载录制对话回放（结构校验）", async () => {
  const file = new URL("./support/fixtures/wish-replay-sample.json", import.meta.url);
  const raw = JSON.parse(await readFile(file, "utf8"));
  assert.ok(Array.isArray(raw) && raw.length > 0);
  const report = runReplaySuite(raw);
  assert.equal(report.ok, true);
});