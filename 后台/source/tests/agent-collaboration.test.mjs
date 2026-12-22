/**
 * 智能协作：
 *  - 协作板支持定向留言/产物交接/升级老板、收件箱已读回执，并兼容旧存档；
 *  - 宿主提供 collabStore 时协作图落盘，进程重启/新实例可恢复；
 *  - 角色是硬权限边界：非 coder 角色即使传 canWrite 也降级只读；
 *  - 团队运行把分工/上下游交接写进运行元数据，运行历史可复盘。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { AgentBoard } from "../app/xiaoluo-brain/lib/brain/agent-organization.ts";
import { createChatAgent } from "../app/xiaoluo-brain/lib/brain/agent-host.ts";
import { buildChatToolSchemas } from "../app/xiaoluo-brain/lib/brain/chat-tools.ts";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("协作板：定向交接/留言/升级、收件箱未读与已读回执、旧存档兼容", () => {
  const board = new AgentBoard();
  const node = board.assign("researcher", "调研竞品");
  board.complete(node, "完成竞品对比");
  const handoffId = board.post({
    from: "researcher",
    to: "coder",
    kind: "handoff",
    text: "竞品结论已整理，交给实现者接入",
    artifactRef: "reports/competitor.md",
  });
  const noteId = board.post({
    from: "coder",
    to: "reviewer",
    kind: "note",
    text: "改完请重点看鉴权分支",
  });
  const escId = board.post({
    from: "coder",
    to: "boss",
    kind: "escalation",
    text: "发布权限缺失，需要老板确认",
  });
  assert.ok(handoffId && noteId && escId);

  const coderInbox = board.inbox("coder");
  assert.equal(coderInbox.length, 1);
  assert.equal(coderInbox[0].kind, "handoff");
  assert.equal(coderInbox[0].artifactRef, "reports/competitor.md");
  assert.equal(coderInbox[0].readBy, undefined, "只读查看不应改状态");

  const acked = board.inbox("coder", { ack: true });
  assert.deepEqual(acked[0].readBy, ["coder"]);
  assert.equal(board.inbox("coder").length, 0, "ack 后未读清空");
  assert.equal(board.inbox("coder", { unreadOnly: false }).length, 1, "仍可查看全部");
  assert.equal(board.inbox("researcher").length, 0, "不相关角色收不到");

  assert.equal(board.inbox("boss").length, 1);
  assert.equal(board.escalations().length, 1);
  assert.match(board.view(10), /交接→实现者/);
  assert.match(board.view(10), /升级→老板/);
  assert.match(board.view(10), /产物：reports\/competitor\.md/);

  // 兼容旧存档：旧消息没有 to/readBy/artifactRef 字段也能 restore 并 view
  const restored = new AgentBoard();
  restored.restore({
    root: { id: "root", role: "coordinator", label: "协调者", createdAt: 1 },
    identities: [],
    nodes: [],
    edges: [],
    messages: [{ id: "m1", at: 1, from: "researcher", kind: "result", text: "旧消息" }],
  });
  assert.match(restored.view(), /研究员 回结果：旧消息/);
});

test("协作持久化：collab_board 写操作落盘，新实例可从 collabStore 恢复协作图", async () => {
  let saved = null;
  const store = {
    load: () => saved,
    save: (snapshot) => {
      saved = JSON.parse(JSON.stringify(snapshot));
    },
  };

  let step = 0;
  const ports = {
    postUI: () => {},
    collabStore: store,
    callLLM: async () => {
      step += 1;
      if (step === 1) {
        return {
          content: "",
          toolCalls: [
            {
              id: "b1",
              name: "collab_board",
              arguments: {
                action: "post",
                from: "researcher",
                to: "coder",
                kind: "handoff",
                text: "接口契约在 docs/api.md",
                artifactRef: "docs/api.md",
              },
            },
          ],
          usage: { promptTokens: 10, completionTokens: 4 },
        };
      }
      return { content: "已写入协作板。", usage: { promptTokens: 10, completionTokens: 3 } };
    },
  };
  const agent = createChatAgent({ ports, model: "stub", conversationId: "collab-persist" });
  await agent.reply("把接口契约交接给实现者");
  assert.ok(saved, "协作板变更必须触发 collabStore.save");
  assert.equal(saved.messages.length, 1);
  assert.equal(saved.messages[0].kind, "handoff");
  assert.equal(saved.messages[0].to, "coder");
  assert.equal(saved.messages[0].artifactRef, "docs/api.md");

  // 模拟进程重启：新实例只靠 collabStore 恢复，不依赖旧线程快照
  const restarted = createChatAgent({
    ports: { postUI: () => {}, collabStore: store },
    model: "stub",
    conversationId: "collab-persist",
  });
  const graph = restarted.getAgentGraph();
  assert.equal(graph.messages.length, 1);
  assert.equal(graph.messages[0].text, "接口契约在 docs/api.md");

  // 读取收件箱：先看不标记，再 ack 已读并落盘
  const inbox = restarted.getAgentMessages(10);
  assert.equal(inbox.length, 1);
  const ackCall = { id: "b2", name: "collab_board", arguments: { action: "read", to: "coder", ack: true } };
  const ackResult = restarted["execCollabBoard"](ackCall);
  assert.match(String(ackResult), /已标记已读/);
  assert.deepEqual(saved.messages[0].readBy, ["coder"]);
});

test("角色硬边界：研究员即使 canWrite=true 也降级只读，并在状态与日志留痕", async () => {
  const statuses = [];
  const childSystems = [];
  let parentStep = 0;
  const ports = {
    postUI: (kind, content) => {
      if (kind === "status") statuses.push(content);
    },
    subagent: { maxDepth: 1, write: true },
    callLLM: async (req) => {
      const sys = String(req.messages.find((m) => m.role === "system")?.content ?? "");
      if (sys.includes("父线程派出的子 Agent")) {
        childSystems.push(sys);
        return { content: "结论：只读调研完成", usage: { promptTokens: 8, completionTokens: 4 } };
      }
      parentStep += 1;
      if (parentStep === 1) {
        return {
          content: "",
          toolCalls: [
            {
              id: "d1",
              name: "dispatch_subagent",
              arguments: { task: "调查入口文件在哪", role: "researcher", canWrite: true },
            },
          ],
          usage: { promptTokens: 12, completionTokens: 4 },
        };
      }
      return { content: "已处理。", usage: { promptTokens: 10, completionTokens: 3 } };
    },
  };
  const agent = createChatAgent({ ports, model: "stub", conversationId: "role-boundary" });
  await agent.reply("查一下入口");
  assert.equal(childSystems.length, 1);
  assert.match(childSystems[0], /你是只读角色/, "研究员必须按只读角色运行");
  assert.equal(childSystems[0].includes("你可以小范围改文件"), false);
  assert.ok(statuses.some((s) => /研究员.*禁止写文件/.test(s)));
  assert.ok(agent.journal.all().some((e) => /只读，已拒绝写入权限/.test(e.note)));
});

test("团队协作看板与工具/持久化接线", async () => {
  const [agent, tools, serverPorts, runtime, collabStoreSource] = await Promise.all([
    source("app/xiaoluo-brain/lib/brain/chat-agent.ts"),
    source("app/xiaoluo-brain/lib/brain/chat-tools.ts"),
    source("app/xiaoluo-brain/lib/brain/server-ports.ts"),
    source("app/lib/agent-runtime.ts"),
    source("app/lib/brain-collab-store.ts"),
  ]);
  assert.match(tools, /name: "collab_board"/);
  assert.match(tools, /COLLAB_BOARD_SCHEMA/);
  assert.match(agent, /case "collab_board":/);
  assert.match(agent, /execCollabBoard/);
  assert.match(agent, /private persistBoard\(\)/);
  assert.match(agent, /collabStore\?\.load\?\.\(\)/);
  assert.match(serverPorts, /new FileCollabStore/);
  assert.match(collabStoreSource, /export class FileCollabStore/);
  assert.match(collabStoreSource, /\.data", "brain-collab"/);
  assert.match(collabStoreSource, /renameSync/);
  assert.match(runtime, /const teamRoles = members\.map/);
  assert.match(runtime, /const teamBoard = \[/);
  assert.match(runtime, /teamMode,/);
  assert.match(runtime, /teamBoard,/);
  assert.match(runtime, /handoffFrom/);

  const schemas = buildChatToolSchemas({}).map((s) => s.function?.name);
  assert.ok(schemas.includes("collab_board"), "默认注册 collab_board");
});