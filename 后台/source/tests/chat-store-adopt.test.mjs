/**
 * 同一工作任务只能有一条对话：
 *  - 早期 AI Brain 页签按 canvasId 起过线程，现在统一按 taskId；
 *  - HttpChatStore.load 会把旧 canvas 线程快照并到 task 线程一次，之后不再分叉。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { HttpChatStore } from "../app/xiaoluo-brain/lib/brain/api.ts";

function installStorage() {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  };
  return map;
}

test("HttpChatStore 用 adoptFrom 把画布旧线程并入任务线程", async () => {
  const storage = installStorage();
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("adoptFrom=")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          version: 1,
          conversationId: "brain-canvas-1",
          messages: [{ role: "user", content: "旧对话" }],
          usedTokens: 10,
          savedAt: 1,
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const store = new HttpChatStore({
    base: "http://local",
    legacyConversationId: "brain-canvas-1",
  });
  const snap = await store.load("brain-task-1");

  assert.match(calls[0], /\/api\/v2\/chat\/brain-task-1\?adoptFrom=brain-canvas-1/);
  assert.equal(snap?.conversationId, "brain-task-1");
  assert.equal(snap?.messages[0].content, "旧对话");
  assert.ok(storage.get("xiaoluo-chat:brain-task-1"), "adopt 后要写本地缓存");
});

test("服务端不可用时，旧画布线程的 localStorage 也并到任务线程", async () => {
  const storage = installStorage();
  storage.set(
    "xiaoluo-chat:brain-canvas-2",
    JSON.stringify({
      version: 1,
      conversationId: "brain-canvas-2",
      messages: [{ role: "user", content: "离线旧对话" }],
      usedTokens: 0,
      savedAt: 1,
    }),
  );
  globalThis.fetch = async () => {
    throw new Error("offline");
  };

  const store = new HttpChatStore({
    base: "http://local",
    legacyConversationId: "brain-canvas-2",
  });
  const snap = await store.load("brain-task-2");

  assert.equal(snap?.conversationId, "brain-task-2");
  assert.equal(snap?.messages[0].content, "离线旧对话");
  assert.ok(storage.get("xiaoluo-chat:brain-task-2"), "离线迁移也要落到新 key");
});

test("接线：所有任务视图都给大脑面板传同一个任务 id", () => {
  const consoleSrc = readFileSync(
    new URL("../app/components/intent-console.tsx", import.meta.url),
    "utf8",
  );
  assert.match(consoleSrc, /key=\{\(conversationId \|\| activeConversationId \|\| canvasId\)\}/);
  assert.match(consoleSrc, /taskId=\{conversationId \|\| activeConversationId\}/);

  const brainSrc = readFileSync(
    new URL("../app/components/brain-workspace-view.tsx", import.meta.url),
    "utf8",
  );
  assert.match(brainSrc, /canvasId=\{os\.activeCanvasId\}\s+conversationId=\{os\.conversationId\}/);

  const panelSrc = readFileSync(
    new URL("../app/components/xiaoluo-brain-panel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(panelSrc, /legacyConversationId:/);
  assert.match(panelSrc, /taskId && canvasId && taskId !== canvasId/);
});
