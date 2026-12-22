/**
 * 结果验证 · 媒体视觉质量抽检
 *  - 图片等距抽样、去重、过滤非图片；
 *  - 提示词与判定解析严格，缺失/空返回按未通过处理；
 *  - 视觉模型选择只认显式配置图片额度的健康文本模型；
 *  - 无模型/调用失败如实 unavailable，不阻断也不伪装通过；
 *  - 愿望单评估、普通工作任务门禁与 API 均已接线。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  buildMediaVisualAuditPrompt,
  collectMediaVisualFailures,
  formatMediaVisualAuditSummary,
  parseMediaVisualVerdicts,
  selectMediaVisualSamples,
  summarizeMediaVisualAudit,
  unavailableMediaVisualAudit,
} from "../app/lib/media-quality-audit.ts";
import {
  auditWorkspaceMediaVisuals,
  isVisionCapableTextModel,
} from "../app/lib/media-quality-audit-server.ts";

const root = new URL("../", import.meta.url);
const source = (p) => readFile(new URL(p, root), "utf8");

test("图片抽样：过滤非图片与空 URL，去重并按等距取样本", () => {
  const media = [
    { kind: "video", url: "https://x/v.mp4" },
    { kind: "image", url: "" },
    { kind: "image", url: "https://x/1.png", width: 800, height: 600 },
    { kind: "image", url: "https://x/1.png", width: 800, height: 600 },
    { kind: "image", url: "https://x/2.png" },
    { kind: "image", url: "https://x/3.png" },
    { kind: "image", url: "https://x/4.png" },
    { kind: "image", url: "https://x/5.png" },
  ];
  const samples = selectMediaVisualSamples(media, 2);
  assert.equal(samples.length, 2);
  assert.deepEqual(
    samples.map((item) => item.url),
    ["https://x/1.png", "https://x/3.png"],
  );
  assert.equal(samples[0].index, 1);
  assert.equal(samples[0].width, 800);
  assert.equal(selectMediaVisualSamples([], 4).length, 0);
});

test("抽检提示词：包含验收标准、任务目标与逐图 JSON 输出格式", () => {
  const samples = selectMediaVisualSamples(
    [
      { kind: "image", url: "https://x/1.png", width: 1024, height: 1024 },
      { kind: "image", url: "https://x/2.png" },
    ],
    4,
  );
  const prompt = buildMediaVisualAuditPrompt(samples, {
    criteria: ["主体是一只橘猫", "画面不得出现水印"],
    goal: "生成宠物主图",
  });
  assert.match(prompt, /主体是一只橘猫/);
  assert.match(prompt, /画面不得出现水印/);
  assert.match(prompt, /生成宠物主图/);
  assert.match(prompt, /1024x1024/);
  assert.match(prompt, /"results"/);
  assert.match(prompt, /只输出 JSON/);
});

test("判定解析：支持代码块 JSON，缺失样本与非法分数按未通过处理", () => {
  const samples = selectMediaVisualSamples(
    [
      { kind: "image", url: "https://x/1.png" },
      { kind: "image", url: "https://x/2.png" },
    ],
    4,
  );
  const verdicts = parseMediaVisualVerdicts(
    '```json\n{"results":[{"index":1,"passed":true,"score":120,"issues":[],"reason":"主体清晰"}]}\n```',
    samples,
  );
  assert.equal(verdicts.length, 2);
  assert.equal(verdicts[0].passed, true);
  assert.equal(verdicts[0].score, 100);
  assert.equal(verdicts[1].passed, false);
  assert.match(verdicts[1].issues[0], /未返回/);

  const broken = parseMediaVisualVerdicts("not json at all", samples);
  assert.equal(broken.every((item) => !item.passed), true);
});

test("汇总与文案：全部通过才通过，失败项带图片序号与原因", () => {
  const passed = summarizeMediaVisualAudit(
    [
      { index: 1, passed: true, score: 90, issues: [], reason: "清晰" },
      { index: 2, passed: true, score: 80, issues: ["边缘轻微瑕疵"], reason: "可用" },
    ],
    { totalImages: 5, sampled: 2, modelId: "m1" },
  );
  assert.equal(passed.ran, true);
  assert.equal(passed.passed, true);
  assert.equal(passed.averageScore, 85);
  assert.match(formatMediaVisualAuditSummary(passed), /2\/2/);

  const failed = summarizeMediaVisualAudit(
    [
      { index: 1, passed: true, score: 90, issues: [], reason: "清晰" },
      { index: 2, passed: false, score: 20, issues: ["文字乱码"], reason: "不可用" },
    ],
    { totalImages: 2, sampled: 2, modelId: "m1" },
  );
  assert.equal(failed.passed, false);
  assert.deepEqual(collectMediaVisualFailures(failed), ["图片#2：文字乱码"]);
  assert.match(formatMediaVisualAuditSummary(failed), /图片#2：文字乱码/);

  const unavailable = unavailableMediaVisualAudit("没有模型", 3);
  assert.equal(unavailable.ran, false);
  assert.match(formatMediaVisualAuditSummary(unavailable), /未执行/);
});

test("视觉模型选择：仅文本协议且显式配置图片额度的健康模型可用", () => {
  const ok = {
    protocol: "openai-compatible",
    modalitiesJson: JSON.stringify(["text"]),
    inputConstraintsJson: JSON.stringify({
      maxTotal: 4,
      maxByType: { image: 4, video: 0, audio: 0, document: 0 },
    }),
    name: "gpt-vision",
  };
  assert.equal(isVisionCapableTextModel(ok), true);
  assert.equal(
    isVisionCapableTextModel({ ...ok, inputConstraintsJson: JSON.stringify({ maxTotal: 5, maxByType: { image: 0 } }) }),
    false,
  );
  assert.equal(
    isVisionCapableTextModel({ ...ok, inputConstraintsJson: JSON.stringify({ maxByType: { image: 4 } }) }),
    false,
  );
  assert.equal(
    isVisionCapableTextModel({ ...ok, protocol: "dall-e-3", modalitiesJson: JSON.stringify(["image"]) }),
    false,
  );
});

test("视觉抽检服务：无图片/无模型如实不可用，注入模型按图片输入执行并解析", async () => {
  let picked = 0;
  const noImage = await auditWorkspaceMediaVisuals(
    { workspaceId: "ws", media: [{ kind: "video", url: "https://x/v.mp4" }] },
    {
      pickModel: async () => {
        picked += 1;
        return null;
      },
    },
  );
  assert.equal(noImage.ran, false);
  assert.match(noImage.unavailableReason, /没有可抽检的图片/);
  assert.equal(picked, 0);

  const noModel = await auditWorkspaceMediaVisuals(
    { workspaceId: "ws", media: [{ kind: "image", url: "https://x/1.png" }] },
    { pickModel: async () => null },
  );
  assert.equal(noModel.ran, false);
  assert.match(noModel.unavailableReason, /支持图片输入/);

  let seenInputs = [];
  let seenContext = null;
  const model = { id: "vision-1", name: "vision" };
  const passed = await auditWorkspaceMediaVisuals(
    {
      workspaceId: "ws",
      media: [{ kind: "image", url: "https://x/1.png", width: 512, height: 512 }],
      criteria: ["主体是一只猫"],
    },
    {
      pickModel: async () => model,
      runModel: async (_model, _node, inputs, _signal, context) => {
        seenInputs = inputs;
        seenContext = context;
        return {
          output: {
            text: JSON.stringify({
              results: [{ index: 1, passed: true, score: 88, issues: [], reason: "主体清晰" }],
            }),
          },
        };
      },
    },
  );
  assert.equal(passed.ran, true);
  assert.equal(passed.passed, true);
  assert.equal(passed.modelId, "vision-1");
  assert.equal(seenInputs.length, 1);
  assert.equal(seenInputs[0].kind, "image");
  assert.equal(seenInputs[0].output.url, "https://x/1.png");
  assert.deepEqual(seenContext, { workspaceId: "ws" });

  const failed = await auditWorkspaceMediaVisuals(
    { workspaceId: "ws", media: [{ kind: "image", url: "https://x/1.png" }] },
    {
      pickModel: async () => model,
      runModel: async () => ({
        output: {
          text: JSON.stringify({
            results: [{ index: 1, passed: false, score: 15, issues: ["明显变形"], reason: "主体畸变" }],
          }),
        },
      }),
    },
  );
  assert.equal(failed.ran, true);
  assert.equal(failed.passed, false);
  assert.deepEqual(collectMediaVisualFailures(failed), ["图片#1：明显变形"]);

  const empty = await auditWorkspaceMediaVisuals(
    { workspaceId: "ws", media: [{ kind: "image", url: "https://x/1.png" }] },
    {
      pickModel: async () => model,
      runModel: async () => ({ output: { text: "" } }),
    },
  );
  assert.equal(empty.ran, true);
  assert.equal(empty.passed, false);

  const callFailed = await auditWorkspaceMediaVisuals(
    { workspaceId: "ws", media: [{ kind: "image", url: "https://x/1.png" }] },
    {
      pickModel: async () => model,
      runModel: async () => {
        throw new Error("upstream timeout");
      },
    },
  );
  assert.equal(callFailed.ran, false);
  assert.match(callFailed.unavailableReason, /upstream timeout/);
});

test("接线检查：愿望单验收、普通工作任务门禁与服务端端口、API 均接入媒体抽检", async () => {
  const [evaluator, chatAgent, serverPorts, route] = await Promise.all([
    source("app/lib/result-evaluator.ts"),
    source("app/xiaoluo-brain/lib/brain/chat-agent.ts"),
    source("app/xiaoluo-brain/lib/brain/server-ports.ts"),
    source("app/api/v2/evaluator/media-audit/route.ts"),
  ]);
  assert.match(evaluator, /auditWorkspaceMediaVisuals/);
  assert.match(evaluator, /wish\.media_visual_failed/);
  assert.match(evaluator, /mediaAudit/);
  assert.match(chatAgent, /auditMediaVisuals/);
  assert.match(chatAgent, /媒体视觉质量抽检/);
  assert.match(chatAgent, /collectMediaVisualFailures/);
  assert.match(serverPorts, /auditWorkspaceMediaVisuals/);
  assert.match(serverPorts, /resolveCanvasWorkspaceId/);
  assert.match(route, /requireUser/);
  assert.match(route, /requireWorkspaceAccess/);
  assert.match(route, /auditWorkspaceMediaVisuals/);
});