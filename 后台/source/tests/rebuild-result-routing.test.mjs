import assert from "node:assert/strict";
import test from "node:test";

const lib = "../app/lib/rebuild-result-routing.ts";

const unboundPolicy = `hostPolicy:
  binding: results.resolveDestination
  requiredForFileCommit: true
  status: unbound
  onUnavailable:
    status: blocked
    allowStaging: true
    allowFileCommit: false
intent:
  acceptedModes: [host_default, overwrite, save_as]
  defaultMode: host_default
outputs:
  project:
    format: adapter_declared
  png:
    format: image/png
  clipboard:
    target: system_clipboard
proposedPolicy:
  overwrite:
    requireExistingTarget: true
`;

test("宿主未绑定结果去向时：允许暂存、禁止提交文件", async () => {
  const { resolveRebuildResultDestination } = await import(lib);
  const plan = resolveRebuildResultDestination({
    policyYaml: unboundPolicy,
    inputs: [
      {
        nodeId: "invoke",
        output: { text: '{"destination":{"mode":"overwrite"}}' },
      },
    ],
  });
  assert.equal(plan.mode, "overwrite");
  assert.equal(plan.status, "blocked");
  assert.equal(plan.allowStaging, true);
  assert.equal(plan.allowFileCommit, false);
  assert.match(plan.blockers.join(""), /结果去向规则/);
});

test("不在 acceptedModes 里的保存方式返回 needs_input", async () => {
  const { resolveRebuildResultDestination } = await import(lib);
  const plan = resolveRebuildResultDestination({
    policyYaml: unboundPolicy.replace(
      "[host_default, overwrite, save_as]",
      "[host_default]",
    ),
    inputs: [
      { nodeId: "invoke", output: { text: "把结果另存为 PNG" } },
    ],
  });
  assert.equal(plan.mode, "save_as");
  assert.equal(plan.status, "needs_input");
  assert.equal(plan.allowFileCommit, false);
});

test("宿主已绑定且给出目标引用时可返回 ready", async () => {
  const { resolveRebuildResultDestination } = await import(lib);
  const policy = unboundPolicy
    .replace("status: unbound", "status: bound")
    .replace("allowFileCommit: false", "allowFileCommit: true");
  const plan = resolveRebuildResultDestination({
    policyYaml: policy,
    inputs: [{ nodeId: "invoke", output: { text: "覆盖当前工程" } }],
  });
  assert.equal(plan.mode, "overwrite");
  assert.equal(plan.status, "ready");
  assert.equal(plan.allowFileCommit, true);
});
