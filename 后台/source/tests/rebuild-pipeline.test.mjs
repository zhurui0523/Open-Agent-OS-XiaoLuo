import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  createRebuildPlan,
  isRebuildIntent,
  rebuildSourceMode,
} from "../app/lib/rebuild-plan.ts";
import { detectIntentGaps } from "../app/lib/intent-analysis.ts";

const root = new URL("../", import.meta.url);

test("open-source rebuild intent produces the fixed seven-stage pipeline", () => {
  const intent = "把 GitHub 上的 MIT 开源截图工具重开发成小逻原生程序";
  assert.equal(isRebuildIntent(intent), true);
  assert.equal(rebuildSourceMode(intent), "open-source");
  const plan = createRebuildPlan(intent);
  assert.equal(plan.tasks.length, 7);
  assert.match(plan.tasks[0].title, /源码取证/);
  assert.equal(plan.tasks[0].parameters?.sourceMode, "open-source");
});

test("idea-only rebuild intent starts from requirement decomposition", () => {
  const intent = "我有个想法：做一个本地优先的截图标注工具，重开发成小逻程序";
  assert.equal(isRebuildIntent(intent), true);
  assert.equal(rebuildSourceMode(intent), "idea");
  const plan = createRebuildPlan(intent);
  assert.match(plan.tasks[0].title, /想法拆解/);
  assert.equal(plan.tasks[0].parameters?.sourceMode, "idea");
});

test("rebuild pipeline keeps the evidence gates before development", () => {
  const plan = createRebuildPlan("复刻一个开源 Markdown 编辑器并适配小逻");
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const spec = byId.get("rebuild_04_spec");
  const code = byId.get("rebuild_05_code");
  assert.equal(byId.get("rebuild_03_style")?.kind, "document");
  assert.deepEqual(spec?.dependsOn, [
    "rebuild_01_evidence",
    "rebuild_02_prototype",
    "rebuild_03_style",
  ]);
  assert.equal(code?.dependsOn.length, 4);
  assert.match(String(spec?.parameters?.gate), /六项缺一不可/);
  assert.match(String(spec?.parameters?.gate), /输入→期望输出/);
  for (const task of plan.tasks) {
    assert.equal(task.parameters?.pipelineKind, "rebuild");
    assert.ok(task.parameters?.pipelineStage);
    assert.ok(task.parameters?.artifact);
    assert.ok(task.parameters?.gate);
  }
});

test("rebuild intents ask for source instead of generic deliverable gaps", () => {
  const vague = detectIntentGaps("把 GitHub 上那个开源截图工具重开发成小逻程序");
  assert.equal(vague.some((gap) => gap.field === "source" && gap.required), true);
  assert.equal(vague.some((gap) => gap.field === "deliverable"), false);
  assert.equal(vague.some((gap) => gap.field === "audience"), false);

  const concrete = detectIntentGaps(
    "把 https://github.com/example/shot 这个 MIT 开源截图工具重开发成小逻桌面端程序",
  );
  assert.equal(concrete.filter((gap) => gap.required).length, 0);

  const idea = detectIntentGaps(
    "我有个想法：做一个本地优先的截图标注工具，重开发成小逻桌面端程序，面向设计师",
  );
  assert.equal(idea.filter((gap) => gap.required).length, 0);

  // 对话补充会把上一轮模糊目标一起拼进来；明确“我有个想法”必须压过“GitHub 上那个”。
  const combined = detectIntentGaps(
    "把 GitHub 上那个 MIT 许可的开源截图工具重开发成小逻原生程序\n\n用户补充：我有个想法：做一个本地优先的截图标注工具，重开发成小逻桌面端程序",
  );
  assert.equal(combined.filter((gap) => gap.required).length, 0);
});

test("intent planner short-circuits rebuild requests before model selection", async () => {
  const planner = await readFile(
    new URL("app/lib/server-intent-planner.ts", root),
    "utf8",
  );
  const rebuildIndex = planner.indexOf("isRebuildIntent(intent)");
  const modelIndex = planner.indexOf("await pickWorkspaceTextModel(");
  assert.ok(rebuildIndex >= 0, "planner must detect rebuild intents");
  assert.ok(modelIndex > rebuildIndex, "rebuild detection must precede model lookup");
  assert.match(planner, /createRebuildPlan/);
  assert.match(planner, /kernel\.rebuild-pipeline/);

  const routing = await readFile(new URL("app/lib/plan-routing.ts", root), "utf8");
  assert.match(routing, /MAX_AUTO_CREATE_PER_PLAN = 8/);
  assert.match(routing, /exactRebuildCapability/);
  assert.match(routing, /pipelineKind === "rebuild"/);
  assert.match(routing, /exactRebuildCapabilities/);
  assert.match(routing, /manifest\.name/);
  assert.match(routing, /exactRebuildCapabilities\.get\(station\)/);
  assert.match(routing, /rebuild\.exact/);
});
