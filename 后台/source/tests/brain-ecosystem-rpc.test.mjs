// 8.6 生态能力 RPC：技能/钩子/插件/文件轮询/线程条目/goal 都要能隔着协议看见
import assert from "node:assert/strict";
import test from "node:test";

import {
  handleAgentRpc,
  resetAgentThreads,
} from "../app/xiaoluo-brain/lib/brain/agent-server.ts";
import { RPC } from "../app/xiaoluo-brain/lib/brain/agent-wire.ts";
import { AgentBoard } from "../app/xiaoluo-brain/lib/brain/agent-organization.ts";
import { deleteSandboxPath, writeSandboxFile } from "../app/lib/brain-sandbox.ts";

const USER = "test-ecosystem";
const CID = "brain-eco";

async function rpc(method, params) {
  const res = await handleAgentRpc(USER, { jsonrpc: "2.0", id: method, method, params });
  if (res.error) throw new Error(`${method} 失败：${res.error.code} ${res.error.message}`);
  return res.result;
}

test("技能与插件目录：技能按宿主上报的能力清单还原，插件没有就空表", async () => {
  resetAgentThreads();
  await rpc("thread/start", {
    conversationId: CID,
    canvasId: "c-eco",
    model: "m-eco",
    capabilityCatalog: [
      "- bug-triage | skill | 缺陷分级与复现",
      "- release-check | skill | 发布前门禁核对",
      "- some-agent | agent | 不是技能",
    ].join("\n"),
  });

  const skills = await rpc("skills/list", { conversationId: CID });
  assert.equal(skills.skills.length, 2);
  assert.deepEqual(skills.skills.map((s) => s.name), ["bug-triage", "release-check"]);
  assert.match(skills.skills[0].description, /缺陷分级/);

  const plugins = await rpc("plugins/list", { conversationId: CID });
  assert.ok(Array.isArray(plugins.plugins), "插件目录即使为空也必须返回数组");
});

test("钩子、线程条目与 goal：读得到、改得动、清得掉", async () => {
  resetAgentThreads();
  await rpc("thread/start", {
    conversationId: CID,
    canvasId: "c-eco",
    model: "m-eco",
    snapshot: {
      messages: [
        { role: "user", content: "第一条" },
        { role: "assistant", content: "第一条回复" },
        { role: "user", content: "第二条" },
      ],
      usedTokens: 0,
      lastCode: null,
      goal: null,
      dirtyCodeFiles: [],
      readPaths: [],
    },
  });

  const hooks = await rpc("hooks/list", { conversationId: CID });
  assert.ok(Array.isArray(hooks.hooks));

  const items = await rpc("thread/items/list", { conversationId: CID, limit: 2 });
  assert.deepEqual(items.items.map((i) => i.content), ["第一条回复", "第二条"]);
  assert.ok(items.items.every((i) => i.role === "user" || i.role === "assistant"), "系统提示词不能外泄");

  const set = await rpc("thread/goal/set", { conversationId: CID, goal: "把发布门禁补齐", criteria: "测试全绿" });
  assert.equal(set.goal.goal, "把发布门禁补齐");
  assert.equal(set.goal.criteria, "测试全绿");
  assert.ok(set.goal.setAt > 0);

  const got = await rpc("thread/goal/get", { conversationId: CID });
  assert.deepEqual(got.goal, set.goal);

  const cleared = await rpc("thread/goal/clear", { conversationId: CID });
  assert.equal(cleared.goal, null);
  assert.equal((await rpc("thread/goal/get", { conversationId: CID })).goal, null);
});

test("fs/watch 参数纪律与结果形状：缺 paths 直接报参数错误，空轮询返回空变化", async () => {
  resetAgentThreads();
  await rpc("thread/start", { conversationId: CID, canvasId: "c-eco", model: "m-eco" });

  await assert.rejects(
    () => rpc("fs/watch", { conversationId: CID }),
    /params\.paths/,
  );
  await assert.rejects(
    () => rpc("fs/watch", { conversationId: CID, paths: ["a", 1] }),
    /params\.paths/,
  );
  await assert.rejects(
    () => rpc("fs/watch", { conversationId: CID, paths: ["a"], since: [] }),
    /params\.since/,
  );

  const empty = await rpc("fs/watch", { conversationId: CID, paths: [] });
  assert.deepEqual(empty.changes, []);
  assert.deepEqual(empty.digests, {});

  const missingThread = await handleAgentRpc(USER, {
    jsonrpc: "2.0",
    id: "x",
    method: "skills/list",
    params: { conversationId: "brain-missing" },
  });
  assert.equal(missingThread.error.code, RPC.THREAD_NOT_FOUND);
});

test("fs/watch 真比内容：新增 → 修改 → 删除三态都报得出来", async () => {
  resetAgentThreads();
  await rpc("thread/start", { conversationId: CID, canvasId: "c-eco", model: "m-eco" });
  const file = "eco-watch-test.txt";
  try {
    await writeSandboxFile(USER, file, "v1", undefined, "default");
    const added = await rpc("fs/watch", { conversationId: CID, paths: [file] });
    assert.deepEqual(added.changes.map((c) => c.status), ["added"]);
    assert.ok(added.digests[file]);

    await writeSandboxFile(USER, file, "v2", undefined, "default");
    const changed = await rpc("fs/watch", { conversationId: CID, paths: [file], since: added.digests });
    assert.deepEqual(changed.changes.map((c) => c.status), ["changed"]);

    await deleteSandboxPath(USER, file);
    const removed = await rpc("fs/watch", { conversationId: CID, paths: [file], since: changed.digests });
    assert.deepEqual(removed.changes.map((c) => c.status), ["removed"]);
  } finally {
    await deleteSandboxPath(USER, file).catch(() => {});
  }
});

test("8.5 agent/graph 与 agent/messages：图随快照恢复，消息板按上限给", async () => {
  resetAgentThreads();
  const board = new AgentBoard();
  const node = board.assign("researcher", "查接口约定");
  board.complete(node, "约定在 schema.ts");
  const agentGraph = board.snapshot();

  await rpc("thread/start", {
    conversationId: CID,
    canvasId: "c-eco",
    model: "m-eco",
    snapshot: {
      messages: [],
      usedTokens: 0,
      lastCode: null,
      goal: null,
      dirtyCodeFiles: [],
      readPaths: [],
      agentGraph,
    },
  });

  const graph = await rpc("agent/graph", { conversationId: CID });
  assert.equal(graph.graph.root.role, "coordinator");
  assert.equal(graph.graph.nodes[0].role, "researcher");
  assert.deepEqual(graph.graph.edges, [{ from: "root", to: node, kind: "delegate" }]);
  assert.ok(graph.graph.identities.some((i) => i.id === node && i.parentId === "root"));

  const messages = await rpc("agent/messages", { conversationId: CID, limit: 1 });
  assert.equal(messages.messages.length, 1);
  assert.match(messages.messages[0].text, /约定在 schema\.ts/);

  const read = await rpc("thread/read", { conversationId: CID });
  assert.deepEqual(read.snapshot.agentGraph, agentGraph, "图必须跟着快照回给宿主");
});
