/**
 * 能力创造：
 *  - Creation Factory 规格由工作区模型真实撰写，严格校验失败整体回退模板（权限始终走确定性基线）；
 *  - 模板本身满足执行指令质量门禁（步骤/验收/边界）；
 *  - DCE 生成 Skill/Agent 先验证再落库，失败回滚，不留半成品污染 Registry。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  applyAuthoredFactorySpec,
  buildFactorySpec,
  buildFactoryManifest,
  FACTORY_KINDS,
  runFactoryTests,
  validateFactoryArtifact,
} from "../app/lib/factory-contract.ts";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

const VALID_AUTHORED = JSON.stringify({
  goal: "自动生成品牌主视觉海报并输出可复用设计规范",
  capabilityTitle: "品牌主视觉工作流",
  instructions: [
    "你是品牌主视觉工作流，负责从 brief 到可交付海报。",
    "执行步骤：",
    "1. 读取 brief，提取品牌调性、受众、尺寸与禁用元素。",
    "2. 生成主视觉构图方案并产出提示词，调用图像能力生成海报。",
    "3. 对照验收标准逐项检查，不合格项调整提示词重做。",
    "验收标准：",
    "1. 海报包含品牌名与核心卖点，尺寸符合 brief。",
    "2. 输出提示词与生成记录，便于复现。",
    "边界与禁止事项：",
    "- 不得使用未授权素材，不得声称已发布到外部平台。",
  ].join("\n"),
  acceptance: ["海报包含品牌名与核心卖点", "输出提示词与生成记录便于复现"],
  workflowSteps: ["解析品牌 brief", "生成主视觉提示词", "生成海报并校验", "交付产物与记录"],
});

test("Creation Factory 模板规格自带步骤/验收/边界，并通过质量测试门禁", () => {
  for (const kind of FACTORY_KINDS) {
    const spec = buildFactorySpec(kind, "为新品做品牌主视觉海报，输出可复用模板");
    assert.ok(spec.instructions.length >= 80, `${kind} 指令长度不足`);
    assert.match(spec.instructions, /步骤/);
    assert.match(spec.instructions, /验收/);
    assert.match(spec.instructions, /边界|不得|禁止/);

    const manifest = buildFactoryManifest(spec);
    const bundle = validateFactoryArtifact({ kind, manifest, spec });
    const tests = runFactoryTests({
      kind,
      spec,
      manifest: bundle.manifest,
      appManifest: bundle.appManifest,
    });
    const quality = tests.find((item) => item.name === "instructions/quality");
    assert.ok(quality, `${kind} 缺少 instructions/quality 门禁`);
    assert.equal(quality.passed, true, `${kind}: ${quality.detail}`);
    assert.equal(tests.some((item) => !item.passed), false, `${kind} 模板测试应全部通过`);
  }
});

test("模型撰写规格：合法输出被采纳，但名称/权限始终沿用确定性基线", () => {
  const base = buildFactorySpec("workflow", "为新品做品牌主视觉海报，输出可复用模板");
  const result = applyAuthoredFactorySpec({
    kind: "workflow",
    base,
    raw: "```json\n" + VALID_AUTHORED + "\n```",
  });
  assert.equal(result.applied, true);
  assert.deepEqual(result.issues, []);
  assert.equal(result.spec.name, base.name, "名称不能由模型改写");
  assert.equal(result.spec.slug, base.slug, "slug 必须稳定，保证回滚按同一 factoryKey 分组");
  assert.deepEqual(result.spec.permissions, base.permissions, "模型不能扩权");
  assert.equal(result.spec.capabilityTitle, "品牌主视觉工作流");
  assert.equal(result.spec.acceptance.length, 2);
  assert.equal(result.spec.workflowSteps.length, 4);
});

test("模型撰写规格：缺步骤/验收/边界、非法 JSON 或流程步数不足都整体回退模板", () => {
  const base = buildFactorySpec("skill", "写周报");
  const cases = [
    "不是 JSON",
    JSON.stringify({ ...JSON.parse(VALID_AUTHORED), instructions: "写一下就好" }),
    JSON.stringify({ ...JSON.parse(VALID_AUTHORED), acceptance: ["只有一条"] }),
  ];
  for (const raw of cases) {
    const result = applyAuthoredFactorySpec({ kind: "skill", base, raw });
    assert.equal(result.applied, false);
    assert.deepEqual(result.spec, base);
    assert.ok(result.issues.length > 0);
  }
  const flowBase = buildFactorySpec("workflow", "抓取→整理→发布");
  const badSteps = applyAuthoredFactorySpec({
    kind: "workflow",
    base: flowBase,
    raw: JSON.stringify({ ...JSON.parse(VALID_AUTHORED), workflowSteps: ["只有一步"] }),
  });
  assert.equal(badSteps.applied, false);
  assert.deepEqual(badSteps.spec, flowBase);
});

test("源码接线：Factory 优先模型撰写并在规格阶段记录来源；DCE 先验证再落库、失败回滚", async () => {
  const [factory, contract, dce] = await Promise.all([
    source("app/lib/factory.ts"),
    source("app/lib/factory-contract.ts"),
    source("app/lib/dce.ts"),
  ]);
  assert.match(factory, /pickWorkspaceTextModel/);
  assert.match(factory, /executeModel/);
  assert.match(factory, /applyAuthoredFactorySpec/);
  assert.match(factory, /authorFactorySpec/);
  assert.match(factory, /run\.authoring = authored\.authoring/);
  assert.match(factory, /模型撰写/);
  assert.match(factory, /模板回退/);
  assert.match(contract, /instructions\/quality/);

  // DCE Skill：自测前置在 db.transaction 之前，并在事务里落库
  const skillStart = dce.indexOf("export async function generateSkill");
  const skillEnd = dce.indexOf("function generatedAgentInstructions");
  const skillBlock = dce.slice(skillStart, skillEnd);
  const precheck = skillBlock.indexOf("const selfTest = dceSelfTest");
  const transaction = skillBlock.indexOf("await db.transaction");
  assert.ok(precheck > 0 && transaction > precheck, "Skill 必须先自测通过再落库");
  assert.match(skillBlock, /await tx\.insert\(packages\)/);
  assert.match(skillBlock, /await tx\.insert\(packageCapabilities\)/);
  assert.match(skillBlock, /await tx\.insert\(packageVersions\)/);
  assert.match(skillBlock, /await tx\.insert\(registryEvents\)/);

  // DCE Agent：失败清理 Package/能力/版本/注册事件，且过短模型指令回退模板
  const agentStart = dce.indexOf("export async function generateAgent");
  const agentEnd = dce.indexOf("export interface TeamDesignRole");
  const agentBlock = dce.slice(agentStart, agentEnd);
  assert.match(agentBlock, /authoredInstructions\.length >= 40 \? authoredInstructions : templateInstructions/);
  assert.match(agentBlock, /失败回滚/);
  assert.match(agentBlock, /db\.delete\(packageCapabilities\)/);
  assert.match(agentBlock, /db\.delete\(packageVersions\)/);
  assert.match(agentBlock, /db\.delete\(packages\)/);
  assert.match(agentBlock, /agent\.registered/);
});