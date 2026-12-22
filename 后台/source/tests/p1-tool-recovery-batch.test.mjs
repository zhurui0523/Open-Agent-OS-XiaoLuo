// P1-1/P1-2 回归：工具生命周期 unknown-outcome 分类 + 混合批次调度（连续只读并行、副作用串行栅栏）
import assert from "node:assert/strict";
import test from "node:test";

import { createChatAgent } from "../app/xiaoluo-brain/lib/brain/agent-host.ts";
import {
  buildToolRecoveryPlan,
  hasToolRecoveryMeta,
  summarizeToolRecovery,
  toolRecoveryMeta,
  toolSideEffectOf,
} from "../app/xiaoluo-brain/lib/brain/tool-recovery.ts";
import { buildRecoveryDrafts, projectRecoveryState } from "../app/xiaoluo-brain/lib/brain/recovery.ts";

const usage = { promptTokens: 10, completionTokens: 5 };

function ev(seq, payload) {
  return { seq, ts: seq, type: "tool", payload };
}

test("工具恢复分类：未开始可重试；只读结果未知可重试；写/执行结果未知必须确认", () => {
  const events = [
    ev(1, { toolCallId: "plan-only", tool: "write_file", phase: "planned", sideEffect: "write" }),
    ev(2, { toolCallId: "read-unknown", tool: "read_file", phase: "planned", sideEffect: "read" }),
    ev(3, { toolCallId: "read-unknown", tool: "read_file", phase: "started", sideEffect: "read" }),
    ev(4, { toolCallId: "write-unknown", tool: "write_file", phase: "planned", sideEffect: "write", batchId: "b1" }),
    ev(5, { toolCallId: "write-unknown", tool: "write_file", phase: "started", sideEffect: "write", batchId: "b1" }),
    ev(6, { toolCallId: "write-unknown", tool: "write_file", phase: "failed", sideEffect: "write", batchId: "b1" }),
    ev(7, { toolCallId: "done", tool: "write_file", phase: "planned", sideEffect: "write" }),
    ev(8, { toolCallId: "done", tool: "write_file", phase: "started", sideEffect: "write" }),
    ev(9, { toolCallId: "done", tool: "write_file", phase: "completed", sideEffect: "write" }),
    ev(10, { toolCallId: "blocked", tool: "run_command", phase: "planned", sideEffect: "exec" }),
    ev(11, { toolCallId: "blocked", tool: "run_command", phase: "blocked", sideEffect: "exec" }),
  ];
  const plan = buildToolRecoveryPlan(events);
  const byId = new Map(plan.map((item) => [item.toolCallId, item]));
  assert.equal(plan.length, 3);
  assert.equal(byId.get("plan-only").code, "TOOL_NOT_STARTED");
  assert.equal(byId.get("plan-only").disposition, "retry_safe");
  assert.equal(byId.get("read-unknown").code, "TOOL_OUTCOME_UNKNOWN");
  assert.equal(byId.get("read-unknown").disposition, "retry_safe");
  assert.equal(byId.get("write-unknown").code, "TOOL_OUTCOME_UNKNOWN");
  assert.equal(byId.get("write-unknown").disposition, "needs_confirmation");
  assert.equal(byId.get("write-unknown").lastBatchId, "b1");
  assert.equal(byId.get("done"), undefined);
  assert.equal(byId.get("blocked"), undefined);

  assert.deepEqual(summarizeToolRecovery(plan), {
    total: 3,
    notStarted: 1,
    unknown: 2,
    retrySafe: 2,
    needsConfirmation: 1,
  });
  assert.equal(toolSideEffectOf("read_file"), "read");
  assert.equal(toolSideEffectOf("write_file"), "write");
  assert.equal(toolSideEffectOf("run_command"), "exec");
  assert.equal(toolSideEffectOf("mcp__db__query"), "external");
});

test("工具恢复 meta：同一批欠账只补写一次，状态投影直接带 pendingTools", () => {
  const events = [
    ev(1, { toolCallId: "t1", tool: "write_file", phase: "planned", sideEffect: "write" }),
    ev(2, { toolCallId: "t1", tool: "write_file", phase: "started", sideEffect: "write" }),
  ];
  const snapshot = { interrupted: true, lastTurnId: 2 };
  const state = projectRecoveryState(events, snapshot);
  assert.equal(state.toolRecovery.total, 1);
  assert.equal(state.pendingTools[0].toolCallId, "t1");

  const drafts = buildRecoveryDrafts(events, snapshot, { now: 100 });
  const toolDraft = drafts.find((draft) => draft.type === "meta" && draft.payload.toolRecoveryKey === "t1");
  assert.ok(toolDraft, "应补写一条工具恢复 meta");
  assert.equal(toolDraft.payload.recoveryReason, "tool_outcome_unknown");
  assert.equal(toolDraft.payload.toolRecovery.needsConfirmation, 1);
  const key = String(toolDraft.payload.toolRecoveryKey);

  const withMeta = [
    ...events,
    ...drafts.map((draft, index) => ({ seq: 3 + index, ts: 100 + index, type: draft.type, payload: draft.payload })),
  ];
  assert.equal(hasToolRecoveryMeta(withMeta, key), true);
  assert.equal(buildRecoveryDrafts(withMeta, snapshot, { now: 102 }).length, 0, "同一批欠账不重复补写");
  assert.equal(toolRecoveryMeta([], 1), null);
});

test("混合批次：连续只读段并行、写工具作为串行栅栏、后段只读等写完成", async () => {
  const lifecycle = [];
  const readStart = [];
  const readEnd = [];
  const writeStart = [];
  const writeEnd = [];
  let step = 0;
  const script = [
    {
      toolCalls: [
        { id: "r1", name: "read_file", arguments: { path: "a.txt" } },
        { id: "r2", name: "read_file", arguments: { path: "b.txt" } },
        { id: "w1", name: "write_file", arguments: { path: "out.txt", content: "ok" } },
        { id: "r3", name: "read_file", arguments: { path: "c.txt" } },
        { id: "r4", name: "read_file", arguments: { path: "d.txt" } },
      ],
    },
    { content: "处理完成。" },
  ];
  const agent = createChatAgent({
    model: "stub-model",
    conversationId: "p1-mixed-batch",
    ports: {
      callLLM: async () => {
        const current = script[Math.min(step, script.length - 1)];
        step += 1;
        if (current.toolCalls) return { content: "", usage, toolCalls: current.toolCalls, finishReason: "tool_calls" };
        return { content: current.content, usage };
      },
      postUI: () => undefined,
      onToolLifecycle: (event) => lifecycle.push(event),
      fs: {
        listDir: async () => [],
        readFile: async (path) => {
          // 预钩子会先读 hooks.toml：不计入批次时序，只要空配置快速返回
          if (path.endsWith("out.txt")) throw new Error("ENOENT");
          if (!path.endsWith(".txt")) return { path, content: "" };
          readStart.push({ path, at: Date.now() });
          await new Promise((resolve) => setTimeout(resolve, 40));
          readEnd.push({ path, at: Date.now() });
          return { path, content: "content:" + path };
        },
        writeFile: async (path, content) => {
          writeStart.push({ path, at: Date.now() });
          await new Promise((resolve) => setTimeout(resolve, 30));
          writeEnd.push({ path, at: Date.now(), content });
        },
        grep: async () => [],
        find: async () => [],
      },
    },
  });

  const out = await agent.reply("读四个文件并写一个文件");
  assert.equal(out.steps, 2);

  // 第一批 r1/r2 应并行：第二个读在第一个读结束前已开始
  const firstBatchReads = readStart.filter((item) => item.path === "a.txt" || item.path === "b.txt");
  assert.equal(firstBatchReads.length, 2);
  assert.ok(firstBatchReads[1].at < readEnd[0].at, "同段只读工具应并行执行");

  // 写工具必须等前一段只读排干后才开始
  assert.equal(writeStart.length, 1);
  assert.ok(writeStart[0].at >= Math.max(...readEnd.slice(0, 2).map((item) => item.at)), "写工具应作为栅栏等待只读段结束");
  // 后一段只读必须等写工具完成
  const tailReads = readStart.filter((item) => item.path === "c.txt" || item.path === "d.txt");
  assert.equal(tailReads.length, 2);
  assert.ok(Math.min(...tailReads.map((item) => item.at)) >= writeEnd[0].at, "写完成前的只读走后段应等待写栅栏");

  // 生命周期：5 个调用都有 planned/started/completed，且共享同一个 batchId
  const planned = lifecycle.filter((event) => event.phase === "planned");
  const started = lifecycle.filter((event) => event.phase === "started");
  const completed = lifecycle.filter((event) => event.phase === "completed");
  assert.equal(planned.length, 5);
  assert.equal(started.length, 5);
  assert.equal(completed.length, 5);
  const batchIds = new Set(lifecycle.map((event) => event.batchId));
  assert.equal(batchIds.size, 1);
  assert.match([...batchIds][0], /^b\d+-s\d+-\d+$/);

  // 所有事件都收口 → 恢复计划为空
  const events = lifecycle.map((event, index) => ev(index + 1, event));
  assert.deepEqual(buildToolRecoveryPlan(events), []);
});

test("ChatAgent 写工具执行异常：已 started 未 completed → 恢复计划标为需确认", async () => {
  const lifecycle = [];
  let step = 0;
  const agent = createChatAgent({
    model: "stub-model",
    conversationId: "p1-unknown-outcome",
    ports: {
      callLLM: async () => {
        step += 1;
        if (step === 1) {
          return {
            content: "",
            usage,
            toolCalls: [{ id: "w-fail", name: "write_file", arguments: { path: "x.txt", content: "boom" } }],
            finishReason: "tool_calls",
          };
        }
        return { content: "写失败了。", usage };
      },
      postUI: () => undefined,
      onToolLifecycle: (event) => lifecycle.push(event),
      fs: {
        listDir: async () => [],
        readFile: async (path) => {
          if (path.endsWith("x.txt")) throw new Error("ENOENT");
          return { path, content: "" };
        },
        writeFile: async () => {
          throw new Error("disk offline");
        },
        grep: async () => [],
        find: async () => [],
      },
    },
  });

  await agent.reply("写文件");
  const events = lifecycle.map((event, index) => ev(index + 1, event));
  const plan = buildToolRecoveryPlan(events);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].toolCallId, "w-fail");
  assert.equal(plan[0].code, "TOOL_OUTCOME_UNKNOWN");
  assert.equal(plan[0].disposition, "needs_confirmation");
});