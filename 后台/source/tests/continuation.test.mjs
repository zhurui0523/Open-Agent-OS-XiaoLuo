import assert from "node:assert/strict";
import test from "node:test";
import { projectBrainRun, shouldAutoResumeRun } from "../app/lib/brain-run-projection.ts";

const base = { sameConversation: true, max: 40 };

test("软收尾且空手：给两次空手续跑机会，第三次停下", () => {
  const turn = { closedBy: "soft", progressed: false };
  const run = { hasTask: true, status: "incomplete" };
  assert.equal(shouldAutoResumeRun(run, turn, { ...base, count: 0, emptyCount: 0 }), true);
  assert.equal(shouldAutoResumeRun(run, turn, { ...base, count: 1, emptyCount: 1 }), true);
  assert.equal(shouldAutoResumeRun(run, turn, { ...base, count: 2, emptyCount: 2 }), false);
});

test("空手但正常收口（不是软收尾）：不续跑", () => {
  const turn = { progressed: false };
  const run = { hasTask: true, status: "completed" };
  assert.equal(shouldAutoResumeRun(run, turn, { ...base, count: 0, emptyCount: 0 }), false);
});

test("清单没做完：继续自动续跑", () => {
  const turn = { closedBy: "soft", progressed: true };
  const run = { hasTask: true, status: "incomplete" };
  assert.equal(shouldAutoResumeRun(run, turn, { ...base, count: 5 }), true);
});

test("已完成：不再续跑", () => {
  const turn = { closedBy: "soft", progressed: true };
  const run = { hasTask: true, status: "completed" };
  assert.equal(shouldAutoResumeRun(run, turn, { ...base, count: 0 }), false);
});

test("手动中断 / 被叫停：不续跑", () => {
  const run = { hasTask: true, status: "interrupted" };
  assert.equal(shouldAutoResumeRun(run, { interrupted: true, progressed: true }, { ...base, count: 0 }), false);
  assert.equal(shouldAutoResumeRun(run, { stopped: true, progressed: true }, { ...base, count: 0 }), false);
});

test("续跑次数到顶：停下等老板", () => {
  const turn = { closedBy: "soft", progressed: true };
  const run = { hasTask: true, status: "incomplete" };
  assert.equal(shouldAutoResumeRun(run, turn, { ...base, count: 40 }), false);
});

test("系统强停但模型给了答复、又没建清单：判未完成而不是完成", () => {
  const messages = [
    { id: "u1", kind: "user", content: "把详情页做出来", createdAt: 10 },
    { id: "a1", kind: "assistant", content: "我已经做完了", createdAt: 20 },
  ];
  const soft = projectBrainRun(messages, "idle", { closedBy: "soft", progressed: true });
  assert.equal(soft.status, "budget");

  const natural = projectBrainRun(messages, "idle", { progressed: true });
  assert.equal(natural.status, "completed");
});
