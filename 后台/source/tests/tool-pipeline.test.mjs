// 统一工具执行管线：前置拦截 / 核心执行 / 后置验收 / 中止短路
import assert from "node:assert/strict";
import test from "node:test";

import { runToolPipeline } from "../app/xiaoluo-brain/lib/brain/tool-pipeline.ts";

test("管线顺序固定：before → execute → after", async () => {
  const order = [];
  const result = await runToolPipeline({
    name: "demo",
    abortedResult: () => "aborted",
    before: async () => {
      order.push("before");
      return { blocked: false };
    },
    execute: async () => {
      order.push("execute");
      return "ok";
    },
    after: async (value) => {
      order.push("after");
      return value + "+post";
    },
  });
  assert.equal(result, "ok+post");
  assert.deepEqual(order, ["before", "execute", "after"]);
});

test("前置拦截后不执行核心逻辑也不跑后置处理", async () => {
  const order = [];
  const result = await runToolPipeline({
    name: "demo",
    abortedResult: () => "aborted",
    before: async () => ({ blocked: true, result: "blocked-by-hook" }),
    execute: async () => {
      order.push("execute");
      return "ok";
    },
    after: async () => {
      order.push("after");
      return "ok";
    },
  });
  assert.equal(result, "blocked-by-hook");
  assert.deepEqual(order, []);
});

test("中止信号在 before / execute 后短路返回占位结果", async () => {
  let aborted = false;
  const result = await runToolPipeline({
    name: "demo",
    isAborted: () => aborted,
    abortedResult: () => "[已中止]",
    before: async () => {
      aborted = true;
      return { blocked: false };
    },
    execute: async () => {
      throw new Error("不该执行");
    },
  });
  assert.equal(result, "[已中止]");
});

test("after 不吞掉核心执行抛出的异常", async () => {
  await assert.rejects(
    runToolPipeline({
      name: "demo",
      abortedResult: () => "aborted",
      execute: async () => {
        throw new Error("boom");
      },
      after: async () => "never",
    }),
    /boom/,
  );
});