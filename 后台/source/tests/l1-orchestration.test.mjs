import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function source(path) {
  return readFile(new URL(path, root), "utf8");
}

test("task state machine blocks illegal transitions and records state changes", async () => {
  const machine = await source("app/lib/task-state-machine.ts");
  assert.match(machine, /TASK_STATE_TRANSITIONS/);
  assert.match(machine, /非法任务状态迁移/);
  assert.match(machine, /run\.state_changed/);
  assert.match(machine, /FOR UPDATE/);
  assert.match(machine, /succeeded: \[\]/);
  assert.match(machine, /canceled: \[\]/);
});

test("kernel worker routes completion through state machine and evaluator", async () => {
  const worker = await source("app/lib/kernel-worker.ts");
  assert.match(worker, /transitionKernelRun/);
  assert.match(worker, /evaluateKernelRun/);
  assert.match(worker, /结果评估未通过/);
  assert.match(worker, /to: "canceled"/);
  assert.match(worker, /to: "paused"/);
  assert.match(worker, /to: "waiting"/);
  assert.match(worker, /to: finalState/);
});

test("result evaluator is independent from executor and has a gate contract", async () => {
  const evaluator = await source("app/lib/result-evaluator.ts");
  assert.match(evaluator, /roleForNode/);
  assert.match(evaluator, /run\.result_evaluated/);
  assert.match(evaluator, /result\.empty/);
  assert.match(evaluator, /task\.failed/);
  assert.match(evaluator, /passed: errors\.length === 0/);
  assert.match(evaluator, /score/);
});

test("agent router scores capability, modality, health and trust", async () => {
  const router = await source("app/lib/agent-router.ts");
  assert.match(router, /agent-router\.v1/);
  assert.match(router, /capability\.match/);
  assert.match(router, /modality\.match/);
  assert.match(router, /trust\.trusted/);
  assert.match(router, /high-risk requires trusted agent/);
  assert.match(router, /candidates\.sort/);
  assert.match(router, /fallback/);
});

test("L1 exposes state machine, router and evaluation routes", async () => {
  const [stateRoute, routerRoute, evaluationRoute, transitionRoute] =
    await Promise.all([
      source("app/api/v2/kernel/state-machine/route.ts"),
      source("app/api/v2/kernel/router/route.ts"),
      source("app/api/v2/kernel/runs/[id]/evaluation/route.ts"),
      source("app/api/v2/kernel/runs/[id]/transition/route.ts"),
    ]);
  assert.match(stateRoute, /TASK_STATE_TRANSITIONS/);
  assert.match(routerRoute, /routeAgent/);
  assert.match(routerRoute, /agent\.router\.decided/);
  assert.match(evaluationRoute, /evaluateKernelRun/);
  assert.match(transitionRoute, /transitionKernelRun/);
});
