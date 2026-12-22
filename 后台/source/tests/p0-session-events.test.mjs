// P0-1 验收：会话事件 MySQL 投影适配（双写幂等、DB 优先读、故障回退 JSONL、上下文重建一致）
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "xiaoluo-session-events-"));
process.env.XIAOLUO_THREAD_EVENTS_ROOT = TMP;

const { MemorySessionEventSink, setSessionEventSink, sessionEventId } = await import(
  "../app/xiaoluo-brain/lib/brain/session-events.ts"
);
const {
  appendThreadEvents,
  readThreadEvents,
  readThreadEventsFromFile,
  rebuildThread,
  diffSnapshotEvents,
  threadEventPath,
} = await import("../app/xiaoluo-brain/lib/brain/event-log.ts");

const USER = "u-db";
const CONV = "conv-db";

test.afterEach(() => {
  setSessionEventSink(undefined);
  rmSync(TMP, { recursive: true, force: true });
});

test("P0-1 双写：JSONL 与 MySQL 投影同时写入，重复写幂等", async () => {
  const sink = new MemorySessionEventSink();
  setSessionEventSink(sink);
  await appendThreadEvents(USER, CONV, [
    { type: "messages_append", payload: { items: [{ role: "user", content: "目标：上线" }] } },
  ]);
  await appendThreadEvents(USER, CONV, [
    { type: "messages_append", payload: { items: [{ role: "assistant", content: "收到" }] } },
    { type: "meta", payload: { usedTokens: 88 } },
    { type: "turn", payload: { turnId: 1 } },
  ]);
  // 幂等重放同一批事件
  await sink.append([
    { userId: USER, conversationId: CONV, seq: 1, ts: Date.now(), type: "messages_append", payload: {} },
  ]);
  const projected = await sink.list(USER, CONV);
  assert.equal(projected.length, 4, "同一 (user, conv, seq) 不能出现重复行");
  assert.deepEqual(projected.map((e) => e.seq), [1, 2, 3, 4]);
  // JSONL 仍保留完整本地事件
  const file = readFileSync(threadEventPath(USER, CONV), "utf8").trim().split("\n");
  assert.equal(file.length, 4);
  assert.equal(sessionEventId(USER, CONV, 1).length <= 160, true);
  assert.notEqual(sessionEventId(USER, CONV, 1), sessionEventId(USER, CONV, 2));
});

test("P0-1 读路径：优先 DB 投影，JSONL 损坏时仍能完整回放并重建上下文", async () => {
  const sink = new MemorySessionEventSink();
  setSessionEventSink(sink);
  await appendThreadEvents(USER, CONV, [
    { type: "messages_append", payload: { items: [{ role: "user", content: "愿望单：A、B" }] } },
  ]);
  await appendThreadEvents(USER, CONV, [
    { type: "messages_append", payload: { items: [{ role: "assistant", content: "已记录愿望单" }] } },
    { type: "meta", payload: { usedTokens: 120, interrupted: false } },
  ]);
  // 模拟本地缓存损坏，DB 投影应兜底
  writeFileSync(threadEventPath(USER, CONV), "{broken\n", "utf8");
  const { events, recovered } = await readThreadEvents(USER, CONV);
  assert.equal(events.length, 3);
  assert.equal(recovered, false);
  const rebuilt = rebuildThread(events);
  assert.equal(rebuilt.messages.length, 2);
  assert.equal(rebuilt.usedTokens, 120);
  assert.equal(rebuilt.eventCount, 3);
  // 模型请求所需上下文可从事件日志重建
  assert.equal(events[0].payload.items[0].content, "愿望单：A、B");
});

test("P0-1 降级：DB 写入/读取失败不阻断事件追加，自动回退 JSONL", async () => {
  const brokenSink = {
    async append() {
      throw new Error("db down");
    },
    async list() {
      throw new Error("db down");
    },
  };
  setSessionEventSink(brokenSink);
  const before = console.warn;
  console.warn = () => {};
  try {
    const seq = await appendThreadEvents(USER, CONV, [
      { type: "messages_append", payload: { items: [{ role: "user", content: "离线也能记" }] } },
    ]);
    assert.equal(seq, 1);
    const fromDbFailed = await readThreadEvents(USER, CONV);
    assert.equal(fromDbFailed.events.length, 1, "DB 不可用时应回退 JSONL");
    const local = await readThreadEventsFromFile(USER, CONV);
    assert.equal(local.events[0].payload.items[0].content, "离线也能记");
  } finally {
    console.warn = before;
  }
});

test("P0-1 快照差异写入事件流后可由投影完整重建（含压缩归档）", async () => {
  const sink = new MemorySessionEventSink();
  setSessionEventSink(sink);
  const first = {
    messages: [
      { role: "user", content: "做海报" },
      { role: "assistant", content: "正在生成" },
    ],
    usedTokens: 10,
  };
  const second = {
    messages: [{ role: "assistant", content: "初稿完成" }],
    usedTokens: 30,
    uiMessages: [{ id: "m1", role: "assistant", content: "初稿完成" }],
  };
  const drafts = diffSnapshotEvents(first, second);
  await appendThreadEvents(USER, CONV, drafts);
  const { events } = await readThreadEvents(USER, CONV);
  const rebuilt = rebuildThread(events);
  assert.deepEqual(rebuilt.messages, second.messages);
  assert.equal(rebuilt.usedTokens, 30);
  assert.equal(rebuilt.uiMessages.length, 1);
  assert.equal(rebuilt.compactionHistory.length, 1);
  assert.equal(rebuilt.compactionHistory[0].archived.length, 2);
  assert.equal(rebuilt.lastCompactionAt, 1);
});