import assert from "node:assert/strict";
import test from "node:test";

import {
  orderMessagesByTurn,
  renumberTurnsFromUsers,
} from "../app/xiaoluo-brain/hooks/use-chat-agent.ts";

const msg = (id, kind, turnId) => ({ id, kind, turnId, content: id, createdAt: 0 });

test("迟到的旧回合结果插回原回合，不落到新提问后面", () => {
  const list = [
    msg("u1", "user", 1),
    msg("a1", "assistant", 1),
    msg("u2", "user", 2),
    msg("late-media", "media-card", 1),
  ];
  const ordered = orderMessagesByTurn(list);
  assert.deepEqual(ordered.map((m) => m.id), ["u1", "a1", "late-media", "u2"]);
});

test("同回合内保持到达顺序", () => {
  const list = [
    msg("u1", "user", 1),
    msg("s1", "status", 1),
    msg("a1", "assistant", 1),
  ];
  assert.deepEqual(orderMessagesByTurn(list).map((m) => m.id), ["u1", "s1", "a1"]);
});

test("缺 turnId 的消息归到前一个回合，不落到对话末尾", () => {
  const list = [
    msg("u1", "user", 1),
    msg("a1", "assistant", 1),
    { id: "late-status", kind: "status", content: "late-status", createdAt: 0 },
    msg("u2", "user", 2),
  ];
  const ordered = orderMessagesByTurn(list);
  assert.deepEqual(ordered.map((m) => m.id), ["u1", "a1", "late-status", "u2"]);
});

test("开场缺 turnId 的欢迎语归到第一回合，不会被甩到末尾", () => {
  const list = [
    { id: "welcome", kind: "assistant", content: "welcome", createdAt: 0 },
    msg("u1", "user", 1),
    msg("a1", "assistant", 1),
  ];
  assert.deepEqual(orderMessagesByTurn(list).map((m) => m.id), ["welcome", "u1", "a1"]);
});

test("旧存档回合号全是 1 时按用户提问重新编号", () => {
  const list = [
    msg("u1", "user", 1),
    msg("a1", "assistant", 1),
    msg("u2", "user", 1),
    msg("a2", "assistant", 1),
  ];
  const turned = renumberTurnsFromUsers(list);
  assert.deepEqual(turned.map((m) => m.turnId), [1, 1, 2, 2]);
});
