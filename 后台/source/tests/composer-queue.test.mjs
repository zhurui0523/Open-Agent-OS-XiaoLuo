import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("执行中排队条提供立即插话、移除与直接编辑", async () => {
  const [consoleSource, styles] = await Promise.all([
    source("app/components/intent-console.tsx"),
    source("app/globals.css"),
  ]);

  assert.match(consoleSource, /className="composer-queue"/);
  assert.match(consoleSource, /className="composer-queue-item"/);
  assert.match(consoleSource, /aria-label="立即插话"/);
  assert.match(consoleSource, /aria-label="移除排队任务"/);
  assert.match(consoleSource, /aria-label="编辑排队任务"/);
  assert.match(consoleSource, />\s*编辑\s*</);
  assert.match(consoleSource, /composer-queue-action composer-queue-edit/);
  assert.match(consoleSource, /brainSendRef\.current\?\.steer\?\.\(q\.text\)/);
  assert.match(consoleSource, /brainSendRef\.current\?\.removeQueued\?\.\(q\.id\)/);

  assert.match(styles, /\.composer-queue \{/);
  assert.match(styles, /\.composer-queue-item \{/);
  assert.match(styles, /\.composer-queue-edit \{/);

  // 三点菜单与「切换到引导模式」已去掉，编辑直接出现在排队行
  assert.doesNotMatch(consoleSource, /aria-label="更多排队操作"/);
  assert.doesNotMatch(consoleSource, /切换到引导模式/);
  assert.doesNotMatch(consoleSource, /composer-queue-menu/);
  assert.doesNotMatch(styles, /\.composer-queue-menu \{/);

  // 有草稿排队时只留「提交任务」，引导和停止不再并列
  assert.doesNotMatch(consoleSource, /aria-label="引导"/);
  assert.match(consoleSource, /\{brainBusy && !draft\.trim\(\) && attachments\.length === 0 \? \(/);
});
