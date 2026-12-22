import assert from "node:assert/strict";
import test from "node:test";

const lib = "../app/lib/rebuild-canvas-template.ts";

test("parses the stage 7 canvas template nodes and edges", async () => {
  const { parseRebuildCanvasTemplate } = await import(lib);
  const yaml = [
    "nodes:",
    "  - id: invoke",
    "    capability: skill.parseRequest",
    "    outputs: [intent]",
    "  - id: preflight",
    "    capability: skill.checkBindings",
    "    inputs: [intent]",
    "    outputs: [readyIntent]",
    "edges:",
    "  - { from: invoke.intent, to: preflight.intent }",
  ].join("\n");
  const parsed = parseRebuildCanvasTemplate(yaml);
  assert.equal(parsed.nodes.length, 2);
  assert.equal(parsed.nodes[0].capability, "skill.parseRequest");
  assert.deepEqual(parsed.nodes[1].inputs, ["intent"]);
  assert.deepEqual(parsed.edges[0], {
    source: "invoke",
    sourcePort: "intent",
    target: "preflight",
    targetPort: "intent",
  });
});

test("builds draft canvas nodes: 发布节点走内置结果，其余未绑定保持待绑定", async () => {
  const { buildRebuildTemplateNodes } = await import(lib);
  const nodes = buildRebuildTemplateNodes({
    canvasId: "294762ed-0000-0000-0000-000000000000",
    nodes: [
      { id: "invoke", capability: "skill.parseRequest", inputs: [], outputs: ["intent"] },
      { id: "publish", capability: "canvas.publish", inputs: ["result"], outputs: ["publishedResult"] },
    ],
  });
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].status, "draft");
  assert.equal(nodes[0].capabilityId, "");
  assert.match(nodes[0].title, /待绑定/);
  assert.equal(nodes[1].parameters?.binding, "builtin-result");
  assert.equal(nodes[1].role, "result");
});

test("已安装 Skill 包能力可以把 skill.* 节点绑定，非 skill.* 仍保持 unbound", async () => {
  const { buildRebuildTemplateNodes } = await import(lib);
  const nodes = buildRebuildTemplateNodes({
    canvasId: "294762ed-0000-0000-0000-000000000000",
    skillCapabilityId: "cap-uuid",
    nodes: [
      { id: "invoke", capability: "skill.parseRequest", inputs: [], outputs: ["intent"] },
      { id: "publish", capability: "canvas.publish", inputs: ["result"], outputs: ["publishedResult"] },
    ],
  });
  assert.equal(nodes[0].capabilityId, "cap-uuid");
  assert.equal(nodes[0].parameters?.binding, "skill-package");
  assert.doesNotMatch(nodes[0].title, /待绑定/);
  assert.equal(nodes[1].capabilityId, "");
  assert.equal(nodes[1].parameters?.binding, "builtin-result");
});

test("子步骤能力优先于整包能力：每个 skill.* 节点绑定自己的 step 能力", async () => {
  const { buildRebuildTemplateNodes } = await import(lib);
  const nodes = buildRebuildTemplateNodes({
    canvasId: "294762ed-0000-0000-0000-000000000000",
    skillCapabilityId: "cap-run",
    stepCapabilityIds: {
      invoke: "cap-step-invoke",
      preflight: "cap-step-preflight",
    },
    nodes: [
      { id: "invoke", capability: "skill.parseRequest", inputs: [], outputs: ["intent"] },
      {
        id: "preflight",
        capability: "skill.checkBindings",
        inputs: ["intent"],
        outputs: ["readyIntent"],
      },
      { id: "publish", capability: "canvas.publish", inputs: ["result"], outputs: ["publishedResult"] },
    ],
  });
  assert.equal(nodes[0].capabilityId, "cap-step-invoke");
  assert.equal(nodes[0].parameters?.binding, "skill-step");
  assert.equal(nodes[1].capabilityId, "cap-step-preflight");
  assert.equal(nodes[1].parameters?.binding, "skill-step");
  assert.equal(nodes[2].capabilityId, "");
});

test("步骤能力键按包 id 与模板节点 id 生成，避免 6 个节点共用整包能力", async () => {
  const { rebuildStepCapabilityKey } = await import(
    "../app/lib/rebuild-skill-package.ts"
  );
  assert.equal(
    rebuildStepCapabilityKey("rebuild.skill.294762ed", "invoke"),
    "rebuild.skill.294762ed.step.invoke",
  );
});

test("结果去向节点走内置解析：不占模型、不进入待绑定", async () => {
  const { buildRebuildTemplateNodes } = await import(lib);
  const nodes = buildRebuildTemplateNodes({
    canvasId: "294762ed-0000-0000-0000-000000000000",
    defaultModelId: "model-uuid",
    resultRoutingYaml: "hostPolicy:\n  status: unbound\n",
    nodes: [
      {
        id: "route",
        capability: "results.resolveDestination",
        inputs: ["intent", "stagedBundle"],
        outputs: ["routingPlan"],
      },
    ],
  });
  assert.equal(nodes[0].binding, undefined);
  assert.equal(nodes[0].parameters?.binding, "builtin-routing");
  assert.equal(nodes[0].parameters?.builtin, "rebuild.result-routing");
  assert.equal(nodes[0].modelId, "");
  assert.match(nodes[0].parameters?.routingPolicyYaml, /hostPolicy/);
  assert.doesNotMatch(nodes[0].title, /待绑定/);
});

test("产物暂存节点走内置 staging：不占模型、不进入待绑定", async () => {
  const { buildRebuildTemplateNodes } = await import(lib);
  const nodes = buildRebuildTemplateNodes({
    canvasId: "294762ed-0000-0000-0000-000000000000",
    defaultModelId: "model-uuid",
    nodes: [
      {
        id: "stage",
        capability: "artifacts.stage",
        inputs: ["intent", "snapshotRef"],
        outputs: ["stagedBundle"],
      },
    ],
  });
  assert.equal(nodes[0].parameters?.binding, "builtin-stage");
  assert.equal(nodes[0].parameters?.builtin, "rebuild.artifacts-stage");
  assert.equal(nodes[0].modelId, "");
  assert.doesNotMatch(nodes[0].title, /待绑定/);
});

test("导入模板时为节点预填默认模型，避免运行前逐节点选模型", async () => {
  const { buildRebuildTemplateNodes } = await import(lib);
  const nodes = buildRebuildTemplateNodes({
    canvasId: "294762ed-0000-0000-0000-000000000000",
    skillCapabilityId: "cap-uuid",
    defaultModelId: "model-uuid",
    nodes: [
      { id: "invoke", capability: "skill.parseRequest", inputs: [], outputs: ["intent"] },
      { id: "publish", capability: "canvas.publish", inputs: ["result"], outputs: ["publishedResult"] },
    ],
  });
  assert.equal(nodes[0].modelId, "model-uuid");
  assert.equal(nodes[1].modelId, "");
  assert.equal(nodes[1].parameters?.resultSlot, true);
});
