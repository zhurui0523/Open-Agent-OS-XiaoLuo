// P1 能力补齐回归：服务 seam / 结构化压缩 / 多 Agent 生命周期 / Manifest Hook / 事件日志压缩归档
import assert from "node:assert/strict";
import test from "node:test";

import {
  ServiceRegistry,
  applyServiceOverrides,
  createAgentServiceRegistry,
} from "../app/xiaoluo-brain/lib/brain/service-registry.ts";
import {
  applyCompactionAnchors,
  extractCompactionAnchors,
} from "../app/xiaoluo-brain/lib/brain/context-compaction.ts";
import { AgentBoard } from "../app/xiaoluo-brain/lib/brain/agent-organization.ts";
import { normalizeManifestHooks } from "../app/xiaoluo-brain/lib/brain/hooks.ts";
import { parsePackagePayload } from "../app/lib/package-contract.ts";
import { rebuildThread } from "../app/xiaoluo-brain/lib/brain/event-log.ts";

test("P1-6 服务 seam：默认 provider 可解析，profile 覆盖不改调用方", () => {
  const basePorts = {
    callLLM: async () => ({ content: "base", usage: { promptTokens: 1, completionTokens: 1 } }),
    postUI: () => {},
    fs: { listDir: async () => [], readFile: async () => ({ content: "", truncated: false }) },
  };
  const overrideLLM = async () => ({ content: "override", usage: { promptTokens: 2, completionTokens: 2 } });
  const registry = createAgentServiceRegistry(basePorts, { llm: overrideLLM });
  assert.equal(registry.activeProfileName(), "profile");
  assert.equal(registry.resolve("llm"), overrideLLM);
  assert.equal(registry.resolve("fs"), basePorts.fs);
  registry.useProfile("default");
  assert.equal(registry.resolve("llm"), basePorts.callLLM);
  const merged = applyServiceOverrides(basePorts, { ui: () => "custom" });
  assert.equal(merged.postUI(), "custom");
  assert.equal(merged.fs, basePorts.fs);
});

test("P1-6 服务注册表：注销/热替换与未注册返回 undefined", () => {
  const reg = new ServiceRegistry();
  const off = reg.register("shell", { name: "a", value: "v1" }, "a");
  assert.equal(reg.resolve("shell"), "v1");
  reg.register("shell", { name: "b", value: "v2" }, "b");
  assert.equal(reg.resolve("shell"), "v2"); // 没有 default 时取最后注册的 provider
  reg.unregister("shell", "b");
  assert.equal(reg.resolve("shell"), "v1");
  off();
  assert.equal(reg.resolve("shell"), undefined);
});

test("P1-7 结构化压缩锚点：抽取目标/验收/愿望/文件/未完成项并补齐摘要漏项", () => {
  const messages = [
    { role: "system", content: "[当前目标] 做完登录页并确保可验收" },
    { role: "user", content: "验收标准：登录成功跳转首页\n愿望单：按钮要支持键盘操作\n- [ ] 补单元测试\n改了 app/login.tsx 和 app/api/login/route.ts" },
    { role: "assistant", content: "已读上下文" },
  ];
  const anchors = extractCompactionAnchors(messages, [{ content: "跑构建", status: "pending" }, { content: "已做完", status: "complete" }]);
  assert.equal(anchors.goal, "做完登录页并确保可验收");
  assert.ok(anchors.acceptanceCriteria.some((v) => v.includes("登录成功跳转首页")));
  assert.ok(anchors.wishes.some((v) => v.includes("键盘操作")));
  assert.ok(anchors.pendingItems.some((v) => v.includes("补单元测试")));
  assert.ok(anchors.pendingItems.some((v) => v.includes("跑构建")));
  assert.ok(!anchors.pendingItems.some((v) => v.includes("已做完")));
  assert.ok(anchors.criticalFiles.includes("app/login.tsx"));
  const digest = applyCompactionAnchors("只写了过程摘要。", anchors);
  assert.match(digest, /登录成功跳转首页/);
  assert.match(digest, /补单元测试/);
  assert.match(digest, /【压缩锚点·必须保留】/);
});

test("P1-7 压缩事件保留旧消息归档，可回放", () => {
  const prev = { messages: [{ role: "user", content: "旧问题1" }, { role: "assistant", content: "旧回答" }, { role: "user", content: "旧问题2" }] };
  const next = { messages: [{ role: "system", content: "[早前对话摘要]\n旧摘要\n【压缩锚点·必须保留】\n- 验收标准：不丢" }, { role: "user", content: "旧问题2" }] };
  const drafts = [
    {
      seq: 1,
      ts: 1,
      type: "messages_append",
      payload: { items: prev.messages },
    },
    {
      seq: 2,
      ts: 2,
      type: "messages_replace",
      payload: {
        items: next.messages,
        reason: "compaction",
        archived: prev.messages,
        summary: "旧摘要",
        beforeMessages: 3,
        afterMessages: 2,
      },
    },
  ];
  const rebuilt = rebuildThread(drafts);
  assert.equal(rebuilt.compactionHistory.length, 1);
  assert.equal(rebuilt.compactionHistory[0].archived.length, 3);
  assert.match(rebuilt.compactionHistory[0].summary, /旧摘要/);
  assert.equal(rebuilt.messages.length, 2);
});

test("P1-8 多 Agent 生命周期：父子关系、深度/并发上限、取消级联", () => {
  const board = new AgentBoard();
  const a = board.assign("researcher", "查 A");
  const b = board.assign("coder", "写 B");
  assert.equal(board.activeNodes().length, 2);
  let threw = false;
  try {
    board.assign("researcher", "查 C", { depth: 5, maxDepth: 2 });
  } catch {
    threw = true;
  }
  assert.ok(threw);
  const child = board.assign("reviewer", "审 A", { parentId: a, maxDepth: 3 });
  const snap = board.getGraph();
  const childNode = snap.nodes.find((n) => n.id === child);
  assert.equal(childNode.parentId, a);
  assert.equal(childNode.depth, 2);
  const cancelled = board.cancelCascade(a, "父任务停止");
  assert.ok(cancelled.includes(a));
  assert.ok(cancelled.includes(child));
  assert.ok(!cancelled.includes(b));
  board.complete(child, "不应改回 done");
  assert.equal(board.getGraph().nodes.find((n) => n.id === child).status, "cancelled");
  const done = board.assign("researcher", "新任务", { parentId: b });
  assert.equal(board.getGraph().nodes.find((n) => n.id === done).status, "running");
});

test("P1-9 Manifest hooks：旧包缺省为空，新声明归一化且拒绝无效事件", () => {
  const base = {
    schemaVersion: "2.0",
    id: "com.example.plugin",
    name: "Hook plugin",
    version: "1.0.0",
    type: "plugin",
    runtime: { type: "declarative" },
  };
  const plain = parsePackagePayload(base);
  assert.equal(plain.hooks, undefined);
  const withHooks = parsePackagePayload({
    ...base,
    hooks: [
      { event: "pre_tool_use", tool: "write_file", match: "secret", command: "node check.mjs", message: "禁止写敏感文件" },
      { event: "permission_request", command: "node approve.mjs" },
    ],
  });
  assert.equal(withHooks.hooks.length, 2);
  assert.equal(withHooks.hooks[0].event, "pre");
  const normalized = normalizeManifestHooks(withHooks.hooks);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].when, "pre");
  assert.equal(normalized[0].tool, "write_file");
  assert.throws(() => parsePackagePayload({ ...base, hooks: [{ event: "bad_event", command: "x" }] }), /hooks\[0\]\.event/);
  assert.throws(() => parsePackagePayload({ ...base, hooks: [{ event: "pre", command: "" }] }), /command/);
  assert.deepEqual(normalizeManifestHooks([{ event: "unknown", command: "x" }, { event: "pre" }]), []);
});