// 8.4 回合队列：顺序交换、越界不动、宿主接线（上移/下移 + 持久化）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { moveQueuedItem } = await import("../app/xiaoluo-brain/lib/brain/turn-queue.ts");

const items = () => [
  { id: 1, text: "第一条" },
  { id: 2, text: "第二条" },
  { id: 3, text: "第三条" },
];

test("上移/下移只交换相邻位置，其余顺序不变", () => {
  assert.deepEqual(moveQueuedItem(items(), 2, -1).map((x) => x.id), [2, 1, 3]);
  assert.deepEqual(moveQueuedItem(items(), 2, 1).map((x) => x.id), [1, 3, 2]);
});

test("队首上移、队尾下移、未知 id 都原样返回（不越界）", () => {
  const base = items();
  assert.equal(moveQueuedItem(base, 1, -1), base);
  assert.equal(moveQueuedItem(base, 3, 1), base);
  assert.equal(moveQueuedItem(base, 999, 1), base);
  assert.deepEqual(base.map((x) => x.id), [1, 2, 3]);
});

test("宿主接线：输入条有上移/下移按钮，面板把队列持久化到会话自己的 key", () => {
  const panel = readFileSync(new URL("../app/components/xiaoluo-brain-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /moveQueuedItem\(prev, id, delta\)/);
  assert.match(panel, /QUEUE_STORE_PREFIX = "xiaoluo-brain-queue:"/);
  assert.match(panel, /readQueuedTurns\(queueKey\)/);
  assert.match(panel, /writeQueuedTurns\(queueKey, queuedTurns\)/);

  const console = readFileSync(new URL("../app/components/intent-console.tsx", import.meta.url), "utf8");
  assert.match(console, /moveQueued\?\.\(q\.id, -1\)/);
  assert.match(console, /moveQueued\?\.\(q\.id, 1\)/);
  assert.match(console, /aria-label="提前一位"/);
  assert.match(console, /aria-label="推后一位"/);
});
