// P2-12 回归：SDK 的 AgentSessionClient（JSON-RPC + SSE）可真实走协议调用。
import assert from "node:assert/strict";
import test from "node:test";

import { AgentSessionClient, AgentSessionError } from "../../sdk/typescript/dist/index.js";

function sseResponse(events) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(
          encoder.encode(
            `id: ${event.seq}\nevent: ${event.method}\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              method: event.method,
              params: event,
            })}\n\n`,
          ),
        );
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

test("P2-12 AgentSessionClient：JSON-RPC 调用、动态 headers、错误码", async () => {
  const seen = [];
  const client = new AgentSessionClient({
    baseUrl: "http://example.test",
    headers: () => ({ cookie: "sid=abc" }),
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      const body = JSON.parse(init.body);
      if (body.method === "thread/read") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32010, message: "线程不存在" } }));
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { ok: true, method: body.method } }));
    },
  });
  const result = await client.threadStart({ conversationId: "c1", model: "m1", canvasId: "k1" });
  assert.deepEqual(result, { ok: true, method: "thread/start" });
  assert.equal(seen[0].url, "http://example.test/api/v2/brain/agent");
  assert.equal(seen[0].init.headers.cookie, "sid=abc");
  await assert.rejects(
    () => client.threadRead("c1"),
    (error) => error instanceof AgentSessionError && error.code === -32010,
  );
});

test("P2-12 AgentSessionClient：SSE 事件流、回合结束与审批自动应答", async () => {
  const calls = [];
  const events = [];
  const client = new AgentSessionClient({
    baseUrl: "http://example.test",
    onEvent: (event) => events.push(event.method + ":" + (event.phase ?? "")),
    onApproval: () => true,
    fetchImpl: async (url, init) => {
      if (init.method === "GET") {
        return sseResponse([
          {
            method: "event/approval",
            conversationId: "c2",
            seq: 1,
            approvalId: "ap-1",
            scope: "shell",
            subject: "rm -rf tmp",
            action: "exec",
            reasons: ["危险命令"],
          },
          {"method":"event/stream","conversationId":"c2","seq":2,"phase":"delta","text":"好"},
          { method: "event/turn", conversationId: "c2", seq: 3, phase: "ended", outcome: { usedTokens: 12, steps: 2 } },
        ]);
      }
      const body = JSON.parse(init.body);
      calls.push({ method: body.method, params: body.params });
      if (body.method === "turn/start") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { started: true } }));
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { ok: true } }));
    },
  });
  const outcome = await client.runTurn("c2", "执行一下");
  assert.deepEqual(outcome, { usedTokens: 12, steps: 2 });
  assert.equal(calls[0].method, "turn/start");
  const approval = calls.find((call) => call.method === "approval/decide");
  assert.ok(approval, "应自动回执审批");
  assert.equal(approval.params.approved, true);
  assert.equal(approval.params.approvalId, "ap-1");
  assert.ok(events.includes("event/stream:delta"));
});

test("P2-12 AgentSessionClient：回合冲突（TURN_RUNNING）自动降级为 steer", async () => {
  const calls = [];
  const client = new AgentSessionClient({
    baseUrl: "http://example.test",
    fetchImpl: async (url, init) => {
      if (init.method === "GET") {
        return sseResponse([
          { method: "event/turn", conversationId: "c3", seq: 1, phase: "ended", outcome: { usedTokens: 1, steps: 1 } },
        ]);
      }
      const body = JSON.parse(init.body);
      calls.push(body.method);
      if (body.method === "turn/start") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32011, message: "回合已在跑" } }));
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { steered: true } }));
    },
  });
  const outcome = await client.runTurn("c3", "追加一句");
  assert.deepEqual(outcome, { usedTokens: 1, steps: 1 });
  assert.deepEqual(calls, ["turn/start", "turn/steer"]);
});