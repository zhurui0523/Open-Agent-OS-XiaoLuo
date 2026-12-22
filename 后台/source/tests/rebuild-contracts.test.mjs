import assert from "node:assert/strict";
import test from "node:test";

const planLib = "../app/lib/rebuild-plan.ts";
const contractLib = "../app/lib/rebuild-contracts.ts";

test("every rebuild stage carries a fixed output contract", async () => {
  const { createRebuildPlan } = await import(planLib);
  const { rebuildContractPrompt } = await import(contractLib);
  const plan = createRebuildPlan("从想法重开发一个截图标注工具");
  assert.equal(plan.tasks.length, 7);
  for (const task of plan.tasks) {
    const contract = task.parameters?.outputContract;
    assert.ok(contract, `${task.id} 缺少 outputContract`);
    assert.equal(contract.stage, task.parameters?.pipelineStage);
    assert.ok(contract.requiredSections.length > 0);
    const prompt = rebuildContractPrompt(contract);
    assert.match(prompt, /输出契约/);
    assert.ok(prompt.includes(contract.requiredSections[0]));
  }
});

test("stage 7 requires three artifacts and stage 2 requires one HTML fence", async () => {
  const { createRebuildPlan } = await import(planLib);
  const plan = createRebuildPlan("从想法重开发一个截图标注工具");
  const stage2 = plan.tasks.find((task) => task.parameters?.pipelineStage === 2);
  const stage5 = plan.tasks.find((task) => task.parameters?.pipelineStage === 5);
  const stage7 = plan.tasks.find((task) => task.parameters?.pipelineStage === 7);
  assert.equal(stage2?.parameters?.outputContract?.codeFence, "html");
  assert.equal(stage5?.parameters?.executionMode, "coding-session");
  assert.equal(stage5?.parameters?.outputContract?.fileBlocks, undefined);
  assert.deepEqual(stage5?.parameters?.outputContract?.requiredSections, [
    "## 重开发说明",
    "## 自验收",
    "## 文件清单",
  ]);
  assert.ok(
    plan.tasks
      .find((task) => task.parameters?.pipelineStage === 4)
      ?.parameters?.outputContract?.requiredSections?.includes("## 宿主适配契约"),
  );
  assert.deepEqual(stage7?.parameters?.outputContract?.requiredSections, [
    "### 产物一：SKILL.md",
    "### 产物二：canvas.template.yaml",
    "### 产物三：result-routing.yaml",
  ]);
});

test("合同缺章节会被判失败，且第③站要求 1/2/3 三套文字风格", async () => {
  const { createRebuildPlan } = await import(planLib);
  const { missingRebuildSections } = await import(contractLib);
  const plan = createRebuildPlan("从想法重开发一个截图标注工具");
  const stage3 = plan.tasks.find((task) => task.parameters?.pipelineStage === 3);
  assert.deepEqual(stage3?.parameters?.outputContract?.requiredSections, [
    "## 风格方案一",
    "## 风格方案二",
    "## 风格方案三",
    "## 选择提示",
    "## 设计 Token",
    "## 截图基线",
  ]);
  assert.equal(stage3?.parameters?.styleDefault, "1");
  const missing = missingRebuildSections(
    "## 风格方案一\n## 风格方案二\n## 设计 Token",
    stage3?.parameters?.outputContract,
  );
  assert.deepEqual(missing, ["## 风格方案三", "## 选择提示", "## 截图基线"]);
});
