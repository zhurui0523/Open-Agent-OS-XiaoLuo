import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  checkWishDeterministically,
  collectDeliverableFacts,
  extractFormatTargets,
  isFormatCriterionText,
} from "../app/lib/wish-checks.ts";

const root = new URL("../", import.meta.url);

function buildFacts() {
  const nodes = new Map([
    ["n-text", { id: "n-text", title: "文案", kind: "text" }],
    ["n-video", { id: "n-video", title: "成片", kind: "video" }],
  ]);
  const tasks = [
    {
      nodeId: "n-text",
      status: "succeeded",
      outputJson: JSON.stringify({ output: { text: "王老吉 春日限定，清爽好喝" } }),
    },
    {
      nodeId: "n-video",
      status: "succeeded",
      outputJson: JSON.stringify({
        output: { url: "https://cdn.example/a.mp4", width: 1280, height: 720, duration: 30 },
      }),
    },
    {
      nodeId: "n-failed",
      status: "failed",
      outputJson: JSON.stringify({ output: { url: "https://cdn.example/b.mp4", duration: 99 } }),
    },
  ];
  return collectDeliverableFacts(tasks, nodes);
}

function check(text, kind = "format") {
  const facts = buildFacts();
  return checkWishDeterministically(
    {
      goal: "测试",
      deliverables: [],
      constraints: [],
      acceptance: [{ id: "c1", text, kind }],
    },
    facts,
  );
}

test("deterministic checks judge duration, resolution, aspect ratio, keyword and length", () => {
  assert.equal(new Set(buildFacts().texts).size >= 1, true);
  assert.equal(buildFacts().media.length, 1);

  assert.equal(check("视频时长在 28–32 秒之间")[0].passed, true);
  assert.equal(check("视频时长在 60–90 秒之间")[0].passed, false);
  assert.equal(check("分辨率 1280x720")[0].passed, true);
  assert.equal(check("分辨率 1920x1080")[0].passed, false);
  assert.equal(check("画幅为 16:9")[0].passed, true);
  assert.equal(check("画幅为 9:16")[0].passed, false);
  assert.equal(check("文案包含「王老吉」")[0].passed, true);
  assert.equal(check("文案包含「加多宝」")[0].passed, false);
  assert.equal(check("文案不少于 5 字", "content")[0].passed, true);
  assert.equal(check("文案不少于 300 字", "content")[0].passed, false);

  // 无法确定性判定的标准不出结论，留给语义验收
  assert.equal(check("整体风格清新自然", "content").length, 0);
  // 没有媒体事实时，时长/画幅不硬判
  const empty = checkWishDeterministically(
    {
      goal: "测试",
      deliverables: [],
      constraints: [],
      acceptance: [{ id: "c1", text: "视频时长在 28–32 秒之间", kind: "format" }],
    },
    { texts: [], media: [] },
  );
  assert.equal(empty.length, 0);
});

test("format targets are extracted and format criteria are recognised", () => {
  assert.deepEqual(
    extractFormatTargets([
      "画幅为 9:16",
      "视频时长在 28–32 秒之间",
      "分辨率 1080x1920",
    ]),
    { aspectRatio: "9:16", resolution: "1080x1920", width: 1080, height: 1920, durationSeconds: 30 },
  );
  assert.equal(isFormatCriterionText("视频时长在 28–32 秒之间"), true);
  assert.equal(isFormatCriterionText("画幅为 9:16"), true);
  assert.equal(isFormatCriterionText("文案包含「王老吉」"), false);
  assert.equal(isFormatCriterionText("文案不少于 300 字"), false);
});

test("evaluator and worker wire deterministic checks and typed rework", async () => {
  const evaluator = await readFile(
    new URL("app/lib/result-evaluator.ts", root),
    "utf8",
  );
  const acceptance = await readFile(
    new URL("app/lib/result-acceptance.ts", root),
    "utf8",
  );
  assert.match(evaluator, /evaluateAcceptanceContract/);
  assert.match(evaluator, /checkWishDeterministically/);
  assert.match(evaluator, /collectDeliverableFacts/);
  assert.match(evaluator, /deterministicCount/);
  assert.match(acceptance, /checkWishDeterministically/);
  assert.match(acceptance, /const pending = wish\.acceptance\.filter/);
  assert.match(acceptance, /if \(!pending\.length\)/);
  assert.match(acceptance, /deterministicCount/);
  assert.match(acceptance, /via: "deterministic"/);
  assert.match(acceptance, /via: "model"/);

  const worker = await readFile(new URL("app/lib/kernel-worker.ts", root), "utf8");
  assert.match(worker, /isFormatCriterionText/);
  assert.match(worker, /extractFormatTargets/);
  assert.match(worker, /reworkType/);
  assert.match(worker, /【格式返工】/);
  assert.match(worker, /run\.rework\.skipped/);
  assert.match(worker, /reworkHistory/);
  assert.match(worker, /WISH_REWORK_BUDGET_MS/);
  assert.match(worker, /applyFormatTargets/);
});