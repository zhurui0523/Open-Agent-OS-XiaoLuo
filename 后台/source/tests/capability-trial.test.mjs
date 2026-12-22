/**
 * 能力功能性试跑：真实跑样本任务 + 同一套 Result Evaluator 打分 + 失败带原因重试。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  buildCapabilitySampleTask,
  buildCapabilitySolvePrompt,
  buildCapabilityTrialWish,
  formatCapabilityTrialSummary,
  runCapabilityTrial,
} from "../app/lib/capability-trial.ts";

const root = new URL("../", import.meta.url);
const source = (p) => readFile(new URL(p, root), "utf8");

test("试跑样本构造：默认验收标准与样本任务可用，重试提示包含上次失败原因", () => {
  const wish = buildCapabilityTrialWish("写周报", []);
  assert.ok(wish.acceptance.length >= 1);
  assert.match(wish.goal, /写周报/);
  const task = buildCapabilitySampleTask("写周报", "整理本周工作并输出周报");
  assert.match(task, /样本任务/);
  assert.match(task, /整理本周工作并输出周报/);
  const prompt = buildCapabilitySolvePrompt("你是周报助手", task, {
    output: "旧输出",
    feedback: "- 缺少下周计划",
  });
  assert.match(prompt, /【能力指令】/);
  assert.match(prompt, /【样本任务】/);
  assert.match(prompt, /上一次试跑未通过/);
  assert.match(prompt, /缺少下周计划/);
});

test("功能试跑：首轮通过得 100 分，确定性验收直接生效", async () => {
  const result = await runCapabilityTrial({
    instructions: "按步骤产出文案，包含品牌词",
    sampleTask: "写一条新品文案",
    acceptance: ["包含「春日限定」", "不少于 5 字"],
    solve: async () => "春日限定新品上市，轻盈好心情。",
  });
  assert.equal(result.ran, true);
  assert.equal(result.passed, true);
  assert.equal(result.score, 100);
  assert.equal(result.attempts, 1);
  assert.equal(result.checks.length, 2);
  assert.equal(result.checks.every((item) => item.passed), true);
  assert.match(formatCapabilityTrialSummary(result), /功能试跑 通过：得分 100/);
});

test("功能试跑：首轮失败带原因重试，第二轮修正通过", async () => {
  const prompts = [];
  let attemptSeen = 0;
  const result = await runCapabilityTrial({
    instructions: "文案必须带品牌词",
    sampleTask: "写一条新品文案",
    acceptance: ["包含「春日限定」"],
    maxAttempts: 2,
    solve: async (prompt, attempt) => {
      prompts.push(prompt);
      attemptSeen = attempt;
      return attempt === 1 ? "新品上市，欢迎大家选购" : "春日限定新品上市";
    },
  });
  assert.equal(attemptSeen, 2);
  assert.equal(result.ran, true);
  assert.equal(result.passed, true);
  assert.equal(result.score, 100);
  assert.equal(result.attempts, 2);
  assert.match(prompts[1], /未出现「春日限定」|缺少|未通过/);
  assert.match(prompts[1], /上一次试跑未通过/);
});

test("功能试跑：重试耗尽仍未通过 → 0 分且列出失败项，不得放行", async () => {
  let calls = 0;
  const result = await runCapabilityTrial({
    instructions: "文案必须带品牌词",
    sampleTask: "写一条新品文案",
    acceptance: ["包含「春日限定」"],
    maxAttempts: 2,
    solve: async () => {
      calls += 1;
      return "新品上市，欢迎大家选购";
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.ran, true);
  assert.equal(result.passed, false);
  assert.equal(result.score, 0);
  assert.equal(result.attempts, 2);
  assert.equal(result.failed[0].text, "包含「春日限定」");
  assert.match(formatCapabilityTrialSummary(result), /功能试跑 未通过/);
});

test("功能试跑：语义验收通过/不可用/执行异常都如实回报", async () => {
  const pass = await runCapabilityTrial({
    instructions: "写活泼文案",
    sampleTask: "写一段年轻化文案",
    acceptance: ["文案语气活泼"],
    solve: async () => "姐妹们！这波新色直接美到心巴上！",
    verify: async (prompt) => {
      const id = prompt.match(/\[([a-z0-9_]+)\]（/)?.[1] ?? "trial_1";
      return JSON.stringify({ results: [{ id, passed: true, reason: "语气活泼" }] });
    },
  });
  assert.equal(pass.passed, true);
  assert.equal(pass.score, 100);
  assert.equal(pass.checks[0].via, "model");

  const unavailable = await runCapabilityTrial({
    instructions: "写活泼文案",
    sampleTask: "写一段年轻化文案",
    acceptance: ["文案语气活泼"],
    solve: async () => "普通文案",
  });
  assert.equal(unavailable.ran, true);
  assert.equal(unavailable.passed, false);
  assert.ok(unavailable.unavailableReason);

  const broken = await runCapabilityTrial({
    instructions: "写活泼文案",
    sampleTask: "写一段年轻化文案",
    acceptance: ["文案语气活泼"],
    solve: async () => {
      throw new Error("模型不可用");
    },
  });
  assert.equal(broken.ran, false);
  assert.equal(broken.passed, false);
  assert.match(broken.unavailableReason, /模型不可用/);
});

test("接线：Factory 测试阶段接入功能试跑门禁，API 路由鉴权/模型调用完整", async () => {
  const [factory, contract, route] = await Promise.all([
    source("app/lib/factory.ts"),
    source("app/lib/factory-contract.ts"),
    source("app/api/v2/capabilities/trial/route.ts"),
  ]);
  assert.match(factory, /async function attachFunctionalTrial/);
  assert.match(factory, /await attachFunctionalTrial\(run\)/);
  assert.equal((factory.match(/await attachFunctionalTrial\(run\)/g) ?? []).length >= 2, true);
  assert.match(factory, /name: "functional\/trial"/);
  assert.match(factory, /run\.trial = trial/);
  assert.match(contract, /trial\?: CapabilityTrialResult/);
  assert.match(route, /requireUser/);
  assert.match(route, /requireRequestedWorkspace/);
  assert.match(route, /requireWorkspaceAccess/);
  assert.match(route, /pickWorkspaceTextModel/);
  assert.match(route, /runCapabilityTrial/);
  assert.match(route, /buildCapabilitySampleTask/);
});