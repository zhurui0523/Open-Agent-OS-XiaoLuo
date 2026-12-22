import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWorkGoalContract,
  buildWorkGoalContractPrompt,
  isActionableWorkTask,
} from "../app/lib/work-goal-contract.ts";

test("普通工作任务：识别可执行任务并过滤闲聊", () => {
  assert.equal(isActionableWorkTask("帮我做一个电商运营插件"), true);
  assert.equal(isActionableWorkTask("修复登录页报错"), true);
  assert.equal(isActionableWorkTask("你好"), false);
  assert.equal(isActionableWorkTask("继续"), false);
  assert.equal(isActionableWorkTask("谢谢"), false);
});

test("普通工作任务：生成轻量目标合同（交付物/约束/验收/量化）", () => {
  const contract = buildWorkGoalContract(
    "帮我做一个电商运营插件，要求 3 天内完成，禁用词：最便宜，回复要简洁",
  );
  assert.ok(contract.goal.includes("电商运营插件"));
  assert.ok(contract.deliverables.some((item) => item.includes("电商运营插件")));
  assert.ok(contract.constraints.some((item) => item.includes("禁用词")));
  assert.ok(contract.quantTargets.includes("3 天"));
  assert.ok(contract.acceptance.some((item) => item.includes("交付物")));
  assert.ok(contract.acceptance.some((item) => item.includes("满足约束")));
});

test("普通工作任务：无量化条件时也有可核对验收", () => {
  const contract = buildWorkGoalContract("帮我写一份周报文档");
  assert.ok(contract.deliverables.length >= 1);
  assert.ok(contract.acceptance.length >= 1);
  assert.ok(contract.acceptance.every((item) => item.length > 4));
});

test("普通工作任务：提示词块包含目标合同与自检要求", () => {
  const prompt = buildWorkGoalContractPrompt("做一张 1080x1920 活动海报");
  assert.ok(prompt.includes("【目标合同"));
  assert.ok(prompt.includes("验收标准"));
  assert.ok(prompt.includes("自检"));
  assert.equal(buildWorkGoalContractPrompt("你好"), "");
});

test("目标合同：不把「改完再预览」和半截括号当成交付物/验收项", () => {
  const contract = buildWorkGoalContract(
    "预览里点「记一笔」提示本地保存失败：沙箱 iframe 禁用了 localStorage。改成 localStorage 不可用时降级为内存记账（能正常新增、汇总、删除、清空，只是刷新后丢失），改完再预览自检。",
  );
  assert.ok(!contract.deliverables.some((item) => item.startsWith("完")), "「改完」不能被剥成「完再预览自检」：" + JSON.stringify(contract.deliverables));
  assert.ok(!contract.deliverables.some((item) => item.startsWith("成")), "「改成」的「成」不能残留：" + JSON.stringify(contract.deliverables));
  assert.ok(contract.deliverables.some((item) => item.includes("内存记账")), "应保留真正的交付物：" + JSON.stringify(contract.deliverables));
  for (const item of contract.deliverables) {
    assert.ok(!/[（(]/.test(item) || /[）)]/.test(item), "交付物不应带未闭合括号：" + item);
    assert.ok(!item.includes("能正常"), "截断的半句话不应进交付物：" + item);
  }
  for (const item of contract.acceptance) {
    assert.ok(!item.includes("能正常"), "截断的半句话不应进验收标准：" + item);
  }
  assert.ok(!contract.goal.endsWith("（") && !contract.goal.endsWith("("), "目标不应停在未闭合括号：");
});

test("目标合同：格式词不单列交付物，功能清单变成行为级验收项", () => {
  const contract = buildWorkGoalContract(
    "做一个单文件 index.html 的极简待办清单：支持添加待办、勾选完成、删除、筛选（全部/未完成/已完成）、localStorage 持久化，界面卡片式好看一点。写完后直接用 render_screenshot 截图自检，改完再预览自检。",
  );
  assert.deepEqual(contract.deliverables, ["单文件 index.html 的极简待办清单"]);
  assert.ok(!contract.deliverables.some((item) => /^(?:单文件|html)$/i.test(item)), "格式词不能单独成为交付物：" + JSON.stringify(contract.deliverables));
  const features = contract.acceptance.filter((item) => item.startsWith("功能可用："));
  assert.equal(features.length, 5, "应把用户点名的 5 个功能点转成验收项：" + JSON.stringify(contract.acceptance));
  for (const expected of ["添加待办", "勾选完成", "删除", "筛选（全部/未完成/已完成）", "localStorage 持久化"]) {
    assert.ok(features.some((item) => item.includes(expected)), "缺少功能验收：" + expected + " → " + JSON.stringify(features));
  }
  assert.ok(contract.constraints.some((item) => item.includes("界面")), "界面要求应进约束：" + JSON.stringify(contract.constraints));
  const prompt = buildWorkGoalContractPrompt("做一个单文件 index.html 的极简待办清单：支持添加待办、勾选完成、删除");
  assert.match(prompt, /功能可用：添加待办/);
  assert.match(prompt, /实测证据/);
});