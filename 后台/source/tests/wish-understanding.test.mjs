import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  normalizeClarification,
  normalizeIntentPlan,
} from "../app/lib/intent-analysis.ts";

const root = new URL("../", import.meta.url);

test("clarification questions are normalized and capped", () => {
  const items = normalizeClarification([
    { field: "deliverable", question: "你要的是宣传视频还是图文海报？", required: true },
    { field: "unknown-field", question: "  ", required: true },
    { field: "audience", question: "面向谁？", required: false },
    { field: "format", question: "你要的是宣传视频还是图文海报？", required: true },
    "bad",
  ]);
  assert.equal(items.length, 2);
  assert.equal(items[0].required, true);
  assert.equal(items[0].field, "deliverable");
  assert.equal(items[1].field, "audience");
  assert.equal(items[1].required, false);
  assert.ok(items[0].id.startsWith("clarify_"));
});

test("intent plan keeps wish interaction fields and clamps confidence", () => {
  const plan = normalizeIntentPlan(
    {
      interaction: "execute",
      confidence: 1.42,
      assumptions: ["默认面向年轻女性受众", "默认 16:9 横版"],
      clarification: [{ field: "audience", question: "面向谁？", required: false }],
      goal: "做一条香水种草视频",
      deliverables: ["30 秒 16:9 成片 MP4"],
      constraints: ["时长 30 秒"],
      acceptance: [{ text: "视频时长在 28–32 秒之间", kind: "format" }],
      tasks: [{ id: "t1", title: "写脚本", capability: "copy.writer" }],
    },
    "做一条香水种草视频",
  );
  assert.equal(plan.interaction, "execute");
  assert.equal(plan.confidence, 1);
  assert.deepEqual(plan.assumptions, ["默认面向年轻女性受众", "默认 16:9 横版"]);
  assert.equal(plan.clarification?.length, 1);
  assert.equal(plan.clarification?.[0].required, false);

  const plain = normalizeIntentPlan(
    {
      interaction: "weird",
      confidence: "not-a-number",
      goal: "写个脚本",
      tasks: [{ id: "t1", title: "写脚本", capability: "copy.writer" }],
    },
    "写个脚本",
  );
  assert.equal(plain.interaction, undefined);
  assert.equal(plain.confidence, undefined);
  assert.equal(plain.assumptions, undefined);
  assert.equal(plain.clarification, undefined);
});

test("planner decides interaction and asks only for required clarifications", async () => {
  const planner = await readFile(
    new URL("app/lib/server-intent-planner.ts", root),
    "utf8",
  );
  assert.match(planner, /interaction === "chat"/);
  assert.match(planner, /interaction === "think"/);
  assert.match(planner, /assumptions/);
  assert.match(planner, /filter\(\(item\) => item\.required\)/);
  assert.match(planner, /rulesFallback/);
  assert.match(planner, /detectIntentGaps/);

  const route = await readFile(
    new URL("app/api/v2/intent/messages/route.ts", root),
    "utf8",
  );
  // 规则式缺口检测不再在路由里提前硬拦截，由规划器决定是否追问
  assert.ok(!route.includes("detectIntentGaps("));
  assert.ok(!route.includes("formatGapQuestion("));
  assert.match(route, /if \(!planned\.plan\)/);
  assert.match(route, /pendingGaps: planned\.clarification/);
  assert.match(route, /interaction: planned\.interaction/);

  const consoleSource = await readFile(
    new URL("app/components/intent-console.tsx", root),
    "utf8",
  );
  assert.match(consoleSource, /plan-confirm-confidence/);
  assert.match(consoleSource, /AI 推测前提/);
  assert.match(consoleSource, /plan\.assumptions/);
  // 愿望单可编辑：确认前可改交付物 / 约束 / 验收标准，并在确认时作为 wish 覆盖下发
  assert.match(consoleSource, /wishEditing/);
  assert.match(consoleSource, /confirmWithWishDraft/);
  assert.match(consoleSource, /onConfirmPlan\(cleaned\)/);
  assert.match(consoleSource, /plan-wish-edit/);

  const hook = await readFile(new URL("app/hooks/use-intent-os.ts", root), "utf8");
  assert.match(hook, /function applyPlanToCanvas\(wishOverride/);
  assert.match(hook, /async function confirmPlan\(wishOverride/);
  assert.match(hook, /const wishAcceptance = wishOverride\?\.acceptance \?\? plan\.acceptance \?\? \[\]/);
});