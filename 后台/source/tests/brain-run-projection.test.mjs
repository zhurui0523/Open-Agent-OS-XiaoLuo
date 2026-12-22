// AI Brain 运行投影回归：续跑沿用原任务、最终答复不被旁路状态抹掉。
import assert from "node:assert/strict";
import test from "node:test";

async function projection() {
  return await import("../app/lib/brain-run-projection.ts");
}

const originalTodos = [
  { id: "build", content: "制作精致单页贪吃蛇及完整控制与状态", status: "complete" },
  { id: "check", content: "打开预览，运行逻辑验证并审查代码", status: "in_progress" },
  { id: "deliver", content: "说明玩法并如实汇报验证结果", status: "pending" },
];

function originalTurn() {
  return [
    { id: "u1", kind: "user", content: "从零做一个完整可玩的贪吃蛇。", createdAt: 1000, turnId: 1 },
    {
      id: "p1",
      kind: "plan-card",
      content: "计划：1/3 完成",
      createdAt: 1100,
      turnId: 1,
      meta: { tool: "todo_write", todos: originalTodos.map((todo) => ({ ...todo })) },
    },
    {
      id: "c1",
      kind: "code-card",
      content: "写入 index.html",
      createdAt: 1200,
      turnId: 1,
      artifact: { entryFile: "index.html", files: [{ path: "index.html", content: "<html/>" }] },
    },
    {
      id: "v1",
      kind: "preview-card",
      content: "预览 index.html",
      createdAt: 1300,
      turnId: 1,
      preview: { title: "index.html", srcDoc: "<html/>" },
    },
    {
      id: "d1",
      kind: "delivery-card",
      content: "组包交付 deliveries/mint-snake",
      createdAt: 1400,
      turnId: 1,
      meta: { delivery: { mode: "package", dir: "deliveries/mint-snake", fileCount: 1 } },
    },
    {
      id: "b1",
      kind: "status",
      content: "本轮预算已到上限，已保留断点。",
      createdAt: 1500,
      turnId: 1,
      meta: { tool: "turn_budget_close", ok: true },
    },
  ];
}

test("续跑时沿用原 3 步计划与原产物，不被新回合的 2 步计划覆盖", async () => {
  const { projectBrainRun } = await projection();
  const messages = [
    ...originalTurn(),
    { id: "u2", kind: "user", content: "继续这个任务：补上最终说明。", createdAt: 2000, turnId: 2 },
    {
      id: "p2",
      kind: "plan-card",
      content: "计划：接收与执行",
      createdAt: 2100,
      turnId: 2,
      meta: {
        tool: "todo_write",
        todos: [
          { id: "task", content: "接收任务", status: "complete" },
          { id: "exec", content: "执行与交付", status: "complete" },
        ],
      },
    },
    {
      id: "a2",
      kind: "assistant",
      content: "已交付：薄荷贪吃蛇。玩法说明与未验证项如下。",
      createdAt: 2200,
      turnId: 2,
      meta: { streaming: false, closing: "model" },
    },
  ];
  const run = projectBrainRun(messages, "idle", null);
  assert.equal(run.status, "completed");
  assert.equal(run.total, 3, "应沿用原计划，而不是被新回合压成 2 步");
  assert.equal(run.done, 3, "最终答复已给出，说明玩法步骤应完成");
  assert.equal(run.artifacts.length, 3, "代码 / 预览 / 交付包都应保留");
  assert.match(run.summary || "", /已交付：薄荷贪吃蛇/);
});

test("回合已收口但最终气泡仍带 streaming 时，仍算最终答复", async () => {
  const { projectBrainRun } = await projection();
  const messages = [
    ...originalTurn(),
    { id: "u2", kind: "user", content: "继续这个任务：补上最终说明。", createdAt: 2000, turnId: 2 },
    {
      id: "a2",
      kind: "assistant",
      content: "已交付：薄荷贪吃蛇。",
      createdAt: 2200,
      turnId: 2,
      meta: { streaming: true },
    },
  ];
  const run = projectBrainRun(messages, "idle", null);
  assert.equal(run.status, "completed");
  assert.match(run.summary || "", /已交付：薄荷贪吃蛇/);
});

test("最终答复之后的 add_memory 旁路状态不会把完成态翻回未完成", async () => {
  const { projectBrainRun } = await projection();
  const messages = [
    ...originalTurn(),
    { id: "u2", kind: "user", content: "继续这个任务：补上最终说明。", createdAt: 2000, turnId: 2 },
    {
      id: "a2",
      kind: "assistant",
      content: "已交付：薄荷贪吃蛇。",
      createdAt: 2200,
      turnId: 2,
      meta: { streaming: false, closing: "model" },
    },
    {
      id: "m2",
      kind: "status",
      content: "📝 自动记住了：交付时要区分静态审查与实测。",
      createdAt: 2210,
      turnId: 2,
      meta: { tool: "add_memory", ok: true },
    },
  ];
  const run = projectBrainRun(messages, "idle", null);
  assert.equal(run.status, "completed");
  assert.equal(run.done, run.total);
  assert.match(run.summary || "", /已交付：薄荷贪吃蛇/);
});

test("仍在生成时，流式气泡不能提前当作最终答复", async () => {
  const { projectBrainRun } = await projection();
  const messages = [
    ...originalTurn(),
    { id: "u2", kind: "user", content: "继续这个任务：补上最终说明。", createdAt: 2000, turnId: 2 },
    {
      id: "a2",
      kind: "assistant",
      content: "正在补说明",
      createdAt: 2200,
      turnId: 2,
      meta: { streaming: true },
    },
  ];
  const run = projectBrainRun(messages, "thinking", null);
  assert.equal(run.summary, undefined);
});

test("预算收尾但清单没做完时仍是 budget，宿主应自动续跑而不是停在收尾卡", async () => {
  const { projectBrainRun } = await projection();
  const messages = [
    { id: "u1", kind: "user", content: "做一个 Three.js 小村庄。", createdAt: 1000, turnId: 1 },
    {
      id: "p1",
      kind: "plan-card",
      content: "计划：0/3",
      createdAt: 1100,
      turnId: 1,
      meta: {
        tool: "todo_write",
        todos: [
          { id: "scene", content: "完成 Three.js 场景与第一人称控制", status: "in_progress" },
          { id: "main", content: "替换 Canvas 草稿并接入主循环", status: "pending" },
          { id: "verify", content: "启动服务、截图验收并交付", status: "pending" },
        ],
      },
    },
    {
      id: "b1",
      kind: "status",
      content: "本轮预算已到上限，正在收尾并保留断点…",
      createdAt: 1500,
      turnId: 1,
      meta: { tool: "turn_budget_close", ok: true },
    },
    {
      id: "a1",
      kind: "assistant",
      content: "已完成：写了 src/world.js。未完成：main.js 还没接。下一步：补场景模块。",
      createdAt: 1600,
      turnId: 1,
      meta: { streaming: false, closing: "model" },
    },
  ];
  const run = projectBrainRun(messages, "idle", {
    budgetExhausted: true,
    progressed: true,
    closedBy: "soft",
    usedTokens: 300000,
    steps: 3,
  });
  assert.equal(run.status, "budget");
  assert.equal(run.done < run.total, true, "计划没做完时不能被当成 completed");
  assert.match(run.summary || "", /未完成/);
});

test("预算收尾但清单已全部完成时，投影应给出 completed，宿主不再自动续跑", async () => {
  const { projectBrainRun } = await projection();
  const messages = [
    ...originalTurn(),
    {
      id: "a1",
      kind: "assistant",
      content: "已交付：薄荷贪吃蛇，玩法说明与验证结果见上。",
      createdAt: 1600,
      turnId: 1,
      meta: { streaming: false, closing: "model" },
    },
  ];
  const run = projectBrainRun(messages, "idle", {
    budgetExhausted: true,
    progressed: true,
    closedBy: "soft",
    usedTokens: 300000,
    steps: 8,
  });
  assert.equal(run.status, "completed");
  assert.equal(run.done, run.total);
});

test("预算硬顶 + 软收尾时宿主仍应自动续跑（旧代码正是在这里停下）", async () => {
  const { shouldAutoResumeRun } = await projection();
  const run = { hasTask: true, status: "budget" };
  const turn = { budgetExhausted: true, closedBy: "soft", progressed: true };
  assert.equal(
    shouldAutoResumeRun(run, turn, { sameConversation: true, count: 0, max: 12 }),
    true,
  );
});

test("Result Evaluator 通过后追加的验收状态不应把最终答复冲成未完成并触发自动续跑", async () => {
  const { projectBrainRun, shouldAutoResumeRun } = await projection();
  const messages = [
    ...originalTurn(),
    {
      id: "a1",
      kind: "assistant",
      content: "已完成交付，产物已写入 deliverables/new-product-copy.md。",
      createdAt: 1600,
      turnId: 1,
      meta: { streaming: false, closing: "model" },
    },
    {
      id: "ev1",
      kind: "status",
      content: "Result Evaluator 验收通过（4/4）：全部通过",
      createdAt: 1700,
      turnId: 1,
      meta: { tool: "result_evaluator", ok: true, total: 4, passed: 4 },
    },
  ];
  const run = projectBrainRun(messages, "idle", { progressed: true });
  assert.equal(run.status, "completed");
  assert.equal(
    shouldAutoResumeRun(run, { progressed: true }, { sameConversation: true, count: 0, max: 40 }),
    false,
  );
});

test("自动续跑守门：完成 / 中断 / 没推进 / 换会话 / 触达上限都不续", async () => {
  const { shouldAutoResumeRun } = await projection();
  const base = { sameConversation: true, count: 0, max: 12 };
  assert.equal(shouldAutoResumeRun({ hasTask: true, status: "completed" }, { budgetExhausted: true }, base), false);
  assert.equal(shouldAutoResumeRun({ hasTask: true, status: "budget" }, { interrupted: true }, base), false);
  assert.equal(shouldAutoResumeRun({ hasTask: true, status: "budget" }, { stopped: true }, base), false);
  assert.equal(shouldAutoResumeRun({ hasTask: true, status: "budget" }, { progressed: false }, base), false);
  assert.equal(shouldAutoResumeRun({ hasTask: true, status: "budget" }, {}, { ...base, sameConversation: false }), false);
  assert.equal(shouldAutoResumeRun({ hasTask: true, status: "budget" }, { budgetExhausted: true }, { ...base, count: 12 }), false);
  assert.equal(shouldAutoResumeRun({ hasTask: false, status: "idle" }, { budgetExhausted: true }, base), false);
});
