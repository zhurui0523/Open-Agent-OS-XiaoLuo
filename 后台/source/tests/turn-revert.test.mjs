// 8.3 回合回滚：边界定位、消息/UI 截断、压缩后拒绝、路由接线
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { planTurnRevert } = await import("../app/xiaoluo-brain/lib/brain/turn-revert.ts");

const USER = { role: "user", content: "A" };
const ASSISTANT = { role: "assistant", content: "A-reply" };
const USER2 = { role: "user", content: "B" };
const ASSISTANT2 = { role: "assistant", content: "B-reply" };

function eventsFixture() {
  return [
    { seq: 1, ts: 1, type: "turn", payload: { turnId: 1, messageStart: 0, uiStart: 0 } },
    { seq: 2, ts: 2, type: "messages_append", payload: { items: [USER, ASSISTANT] } },
    {
      seq: 3,
      ts: 3,
      type: "ui_replace",
      payload: { items: [{ id: "u1", kind: "user", content: "A", turnId: 1 }, { id: "a1", kind: "assistant", content: "A-reply", turnId: 1 }] },
    },
    { seq: 4, ts: 4, type: "turn", payload: { turnId: 2, messageStart: 2, uiStart: 2 } },
    { seq: 5, ts: 5, type: "messages_append", payload: { items: [USER2, ASSISTANT2] } },
    {
      seq: 6,
      ts: 6,
      type: "ui_upsert",
      payload: { items: [{ id: "u2", kind: "user", content: "B", turnId: 2 }, { id: "a2", kind: "assistant", content: "B-reply", turnId: 2 }] },
    },
  ];
}

test("回滚到第 2 轮之前：消息截到第 2 轮起点，UI 按 turnId 过滤", () => {
  const plan = planTurnRevert(eventsFixture(), 2);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.messages.map((m) => m.content), ["A", "A-reply"]);
  assert.deepEqual(plan.uiMessages.map((m) => m.id), ["u1", "a1"], "第 2 轮及之后的卡片全部丢掉");
  assert.equal(plan.lastTurnId, 1);
  assert.equal(plan.usedTokens, 0);
});

test("回滚到第 1 轮之前：清空业务消息，保留无 turnId 的欢迎语", () => {
  const events = eventsFixture();
  events[2].payload.items.push({ id: "welcome", kind: "status", content: "欢迎" });
  const plan = planTurnRevert(events, 1);
  assert.equal(plan.ok, true);
  assert.equal(plan.messages.length, 0);
  assert.deepEqual(plan.uiMessages.map((m) => m.id), ["welcome"]);
  assert.equal(plan.lastTurnId, 0);
});

test("边界缺失、越界、非法回合号都明确拒绝", () => {
  const noBoundary = planTurnRevert(eventsFixture().filter((e) => e.type !== "turn"), 2);
  assert.equal(noBoundary.ok, false);
  assert.match(noBoundary.error, /没有回合边界/);

  const beyond = planTurnRevert(eventsFixture(), 9);
  assert.equal(beyond.ok, false);
  assert.match(beyond.error, /只到第 2 轮/);

  const invalid = planTurnRevert(eventsFixture(), 0);
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /正整数/);
});

test("发生过消息压缩后拒绝回滚：边界下标已不可信", () => {
  const events = eventsFixture();
  events.push({
    seq: 7,
    ts: 7,
    type: "messages_replace",
    payload: { items: [{ role: "system", content: "摘要" }], reason: "compaction" },
  });
  const plan = planTurnRevert(events, 2);
  assert.equal(plan.ok, false);
  assert.match(plan.error, /已压缩/);
});

test("路由接线：回滚只追加 replace 事件，并同步截断快照的 messages 与 lastTurnId", () => {
  const route = readFileSync(
    new URL("../app/api/v2/chat/[conversationId]/revert/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(route, /planTurnRevert\(events, toTurnId\)/);
  assert.match(route, /type: "messages_replace"/);
  assert.match(route, /type: "ui_replace"/);
  assert.match(route, /lastTurnId: plan\.lastTurnId/);
  assert.match(route, /uiMessages: undefined/);
});
