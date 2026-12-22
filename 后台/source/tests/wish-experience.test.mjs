import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  formatExperiencesForPrompt,
  overlapScore,
  tokenizeIntent,
} from "../app/lib/wish-experience.ts";

const root = new URL("../", import.meta.url);

test("tokenizer and overlap score match similar wishes", () => {
  const tokens = tokenizeIntent("帮我做一条 30 秒的王老吉种草视频");
  assert.ok(tokens.includes("30"));
  assert.ok(tokens.includes("王老"));
  assert.ok(tokens.includes("种草"));
  const query = tokenizeIntent("做一条王老吉 30 秒种草视频");
  const similar = overlapScore(query, "愿望「做一条 30 秒王老吉种草视频」交付物：成片 MP4");
  const unrelated = overlapScore(query, "帮我创建一个公司组织架构，招聘设计师");
  assert.ok(similar >= 4, `expected similar score >= 4, got ${similar}`);
  assert.ok(similar > unrelated);
});

test("experience prompt block labels pitfalls and returns empty for no items", () => {
  assert.equal(formatExperiencesForPrompt([]), "");
  const block = formatExperiencesForPrompt([
    {
      id: "e1",
      workspaceId: "w1",
      kind: "failure",
      intent: "x",
      summary: "愿望「9:16 成片」未通过验收；未通过：画幅为 9:16",
      payload: {},
      score: 0,
      createdAt: "",
    },
    {
      id: "e2",
      workspaceId: "w1",
      kind: "success",
      intent: "y",
      summary: "愿望「香水种草视频」通过验收",
      payload: {},
      score: 1,
      createdAt: "",
    },
  ]);
  assert.match(block, /历史经验/);
  assert.match(block, /\[踩坑\]/);
  assert.match(block, /\[可参考做法\]/);
});

test("planner and worker wire experience memory", async () => {
  const store = await readFile(
    new URL("app/lib/wish-experience.ts", root),
    "utf8",
  );
  assert.match(store, /CREATE TABLE IF NOT EXISTS xiaoluo_v2_wish_experiences/);
  assert.match(store, /export async function recordWishExperience/);
  assert.match(store, /export async function findRelevantWishExperiences/);
  // 去重 + 过期清理 + 每工作区最多 200 条
  assert.match(store, /INTERVAL 7 DAY/);
  assert.match(store, /INTERVAL 90 DAY/);
  assert.match(store, /LIMIT 200/);

  const planner = await readFile(
    new URL("app/lib/server-intent-planner.ts", root),
    "utf8",
  );
  assert.match(planner, /findRelevantWishExperiences/);
  assert.match(planner, /formatExperiencesForPrompt/);
  assert.match(planner, /experienceBlock/);
  assert.match(planner, /recordWishExperience/);
  assert.match(planner, /kind: "plan"/);
  assert.match(planner, /experienceNotes/);

  const route = await readFile(
    new URL("app/api/v2/intent/messages/route.ts", root),
    "utf8",
  );
  assert.match(route, /plan\.experienceNotes = planned\.experienceNotes/);

  const consoleSource = await readFile(
    new URL("app/components/intent-console.tsx", root),
    "utf8",
  );
  assert.match(consoleSource, /plan\.experienceNotes/);
  assert.match(consoleSource, /参考历史经验/);

  const worker = await readFile(new URL("app/lib/kernel-worker.ts", root), "utf8");
  assert.match(worker, /recordWishExperience/);
  assert.match(worker, /tokenizeIntent/);
  assert.match(worker, /reworkHistory/);
  assert.match(worker, /kind: reworkCount > 0 \? "rework" : "failure"/);
  assert.match(worker, /kind: reworkCount > 0 \? "rework" : "success"/);
});