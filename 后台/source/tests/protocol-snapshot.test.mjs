// P2-13 协议级快照回归：Agent JSON-RPC / SSE 协议面冻结，改动必须显式更新快照。
// 目的：防止后续 P2/P3 迭代无意改动协议版本、错误码、宿主工具端口或 SSE 帧格式。
import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_PROTOCOL_VERSION,
  JSONRPC_VERSION,
  HOST_TOOL_PORTS,
  RPC,
  encodeSseFrame,
  encodeSseComment,
  createSseParser,
  parseJsonRpcRequest,
  jsonRpcResult,
  jsonRpcError,
  toNotification,
} from "../app/xiaoluo-brain/lib/brain/agent-wire.ts";

test("P2-13 协议常量快照", () => {
  assert.deepEqual(
    {
      protocolVersion: AGENT_PROTOCOL_VERSION,
      jsonrpc: JSONRPC_VERSION,
    },
    { protocolVersion: 1, jsonrpc: "2.0" },
  );
});

test("P2-13 RPC 错误码快照（冻结）", () => {
  assert.deepEqual(RPC, {
    PARSE_ERROR: -32700,
    INVALID_REQUEST: -32600,
    METHOD_NOT_FOUND: -32601,
    INVALID_PARAMS: -32602,
    INTERNAL_ERROR: -32603,
    THREAD_NOT_FOUND: -32010,
    TURN_RUNNING: -32011,
    NO_PENDING_ASK: -32012,
    MODEL_UNAVAILABLE: -32013,
    PROTOCOL_MISMATCH: -32014,
    APPROVAL_STALE: -32015,
    TOOL_REQUEST_STALE: -32016,
  });
});

test("P2-13 宿主反向工具端口快照", () => {
  assert.deepEqual(HOST_TOOL_PORTS, [
    "generateMedia",
    "vision",
    "desktop",
    "webdriver",
    "uia",
    "ssh",
    "deploy",
    "publishPlugin",
    "mcp",
  ]);
});

test("P2-13 请求信封校验：合法 / 非对象 / 版本错 / 缺 id / 缺 method", () => {
  const ok = parseJsonRpcRequest({ jsonrpc: "2.0", id: "1", method: "thread/start", params: {} });
  assert.equal(ok.ok, true);
  const bad = [
    parseJsonRpcRequest(null),
    parseJsonRpcRequest([]),
    parseJsonRpcRequest({ jsonrpc: "1.0", id: "1", method: "x" }),
    parseJsonRpcRequest({ jsonrpc: "2.0", id: "", method: "x" }),
    parseJsonRpcRequest({ jsonrpc: "2.0", id: "1" }),
  ];
  assert.deepEqual(
    bad.map((item) => (item.ok ? "ok" : item.code)),
    [-32600, -32600, -32600, -32600, -32600],
  );
});

test("P2-13 JSON-RPC 结果 / 错误信封快照", () => {
  assert.deepEqual(jsonRpcResult("r1", { ok: true }), {
    jsonrpc: "2.0",
    id: "r1",
    result: { ok: true },
  });
  assert.deepEqual(jsonRpcError("r2", -32010, "线程不存在"), {
    jsonrpc: "2.0",
    id: "r2",
    error: { code: -32010, message: "线程不存在" },
  });
});

test("P2-13 SSE 帧编码快照与分段解析往返", () => {
  const event = {
    method: "event/stream",
    conversationId: "conv-snap",
    seq: 7,
    phase: "delta",
    text: "你好",
  };
  const frame = encodeSseFrame(event);
  assert.equal(
    frame,
    'id: 7\nevent: event/stream\ndata: {"jsonrpc":"2.0","method":"event/stream","params":{"method":"event/stream","conversationId":"conv-snap","seq":7,"phase":"delta","text":"你好"}}\n\n',
  );
  // 任意切分都能解析回同一个通知
  const parser = createSseParser();
  const chunks = [frame.slice(0, 12), frame.slice(12, 55), frame.slice(55)];
  const received = chunks.flatMap((chunk) => parser(chunk));
  assert.deepEqual(received, [
    {
      jsonrpc: "2.0",
      method: "event/stream",
      params: event,
    },
  ]);
  // 注释心跳帧被忽略
  assert.deepEqual(parser(encodeSseComment("ping")), []);
  assert.deepEqual(toNotification(event), {
    jsonrpc: "2.0",
    method: "event/stream",
    params: event,
  });
});