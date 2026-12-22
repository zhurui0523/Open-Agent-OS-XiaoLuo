import test from "node:test";
import assert from "node:assert/strict";
import { computeRollbackNodeIds } from "../app/lib/kernel-rollback.ts";

test("运行回滚：只重置目标节点及其下游，保留上游结果", () => {
  const tasks = [
    { nodeId: "brief", dependenciesJson: "[]" },
    { nodeId: "script", dependenciesJson: '["brief"]' },
    { nodeId: "visual", dependenciesJson: '["brief"]' },
    { nodeId: "video", dependenciesJson: '["script","visual"]' },
    { nodeId: "other", dependenciesJson: "[]" },
  ];
  const fromScript = computeRollbackNodeIds(tasks, "script");
  assert.deepEqual([...fromScript].sort(), ["script", "video"]);
  const fromBrief = computeRollbackNodeIds(tasks, "brief");
  assert.deepEqual([...fromBrief].sort(), ["brief", "script", "video", "visual"]);
  assert.deepEqual(computeRollbackNodeIds(tasks, "missing"), []);
  assert.deepEqual(computeRollbackNodeIds(tasks, "video"), ["video"]);
});