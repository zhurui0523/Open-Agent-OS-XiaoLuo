import test from "node:test";
import assert from "node:assert/strict";
import {
  extractPreferenceCandidates,
  formatPreferencesForPrompt,
} from "../app/lib/wish-preferences.ts";

test("长期偏好记忆：只抽取明确的持久偏好，不把单次任务要求记成偏好", () => {
  const oneOff = extractPreferenceCandidates("帮我做一个 30 秒竖版品牌宣传视频");
  assert.equal(oneOff.length, 0);

  const format = extractPreferenceCandidates("以后都用竖版 9:16 做视频");
  assert.ok(format.some((item) => item.key === "format" && item.value.includes("竖版")));

  const style = extractPreferenceCandidates("记住：风格要克制，禁用词：最便宜、第一");
  assert.ok(style.some((item) => item.key === "style" && item.value.includes("克制")));
  assert.ok(style.some((item) => item.key === "forbidden" && item.value.includes("最便宜")));

  const tone = extractPreferenceCandidates("我习惯语气要专业但不端着");
  assert.ok(tone.some((item) => item.key === "tone" && item.value.includes("专业")));

  const color = extractPreferenceCandidates("默认主色用墨绿");
  assert.ok(color.some((item) => item.key === "color" && item.value.includes("墨绿")));
});

test("长期偏好记忆：同句多偏好按类别去重并格式化注入提示词", () => {
  const items = extractPreferenceCandidates("以后默认用竖版，风格要克制");
  const keys = items.map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length);
  const prompt = formatPreferencesForPrompt([
    {
      id: "p1",
      workspaceId: "w1",
      userId: "u1",
      key: "tone",
      label: "语气",
      value: "克制",
      confidence: 0.9,
      updatedAt: "2026-12-17",
    },
  ]);
  assert.match(prompt, /用户长期偏好/);
  assert.match(prompt, /语气：克制/);
  assert.match(prompt, /以本次为准/);
});