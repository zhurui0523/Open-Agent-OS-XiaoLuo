// ACP 全能力回归：内置 MCP 客户端（stdio/HTTP/SSE）、音频贯通、WebSocket 与 Unix socket 传输
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createMcpClientSet } from "../shared/mcp-client.mjs";
import { toWireMessages } from "../app/xiaoluo-brain/lib/brain/llm-wire.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const bridgeScript = path.resolve(here, "../scripts/agent-server-stdio.mjs");
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "xiaoluo-acp-full-"));
const sessionDir = path.join(tempRoot, "sessions");

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function waitFor(predicate, timeoutMs = 6000, label = "条件") {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let value;
      try {
        value = predicate();
      } catch (error) {
        reject(error);
        return;
      }
      if (value) {
        resolve(value);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`等待${label}超时`));
        return;
      }
      setTimeout(tick, 15);
    };
    tick();
  });
}

// ---------- 1) 音频贯通到模型线格式 ----------

test("ACP 音频：user 消息的 audio 映射为 OpenAI input_audio", () => {
  const wire = toWireMessages([
    {
      role: "user",
      content: "听这段",
      audio: [{ mimeType: "audio/wav", dataUrl: "data:audio/wav;base64,UklGRg==" }],
    },
    {
      role: "user",
      content: "mp3",
      audio: [{ mimeType: "audio/mpeg", dataUrl: "data:audio/mpeg;base64,SUQz" }],
    },
  ]);
  assert.equal(Array.isArray(wire[0].content), true);
  const firstParts = wire[0].content;
  assert.equal(firstParts[0].type, "text");
  assert.deepEqual(firstParts[1], { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } });
  const secondParts = wire[1].content;
  assert.deepEqual(secondParts[1], { type: "input_audio", input_audio: { data: "SUQz", format: "mp3" } });
});

// ---------- 2) 内置 MCP 客户端：HTTP 与旧版 SSE 传输 ----------

test("MCP 内置客户端：streamable HTTP 与旧版 SSE 传输", async () => {
  const httpRequests = [];
  const httpServer = createServer(async (req, res) => {
    const raw = await readBody(req);
    const msg = JSON.parse(raw);
    httpRequests.push(msg);
    if (msg.method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    if (msg.method === "initialize") {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "http-session-1" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { protocolVersion: "2024-11-05", capabilities: { tools: {}, resources: {} } },
        }),
      );
      return;
    }
    if (msg.method === "tools/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { tools: [{ name: "ping", description: "HTTP ping", inputSchema: { type: "object" } }] },
        }),
      );
      return;
    }
    if (msg.method === "tools/call") {
      // 用 SSE 响应验证 Streamable HTTP 的事件流解析分支
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `event: message\ndata: ${JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { content: [{ type: "text", text: `http:${msg.params?.arguments?.q ?? ""}` }] },
        })}\n\n`,
      );
      return;
    }
    if (msg.method === "resources/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { resources: [{ uri: "http://memo/1", name: "memo1", mimeType: "text/plain" }] },
        }),
      );
      return;
    }
    if (msg.method === "resources/read") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { contents: [{ uri: msg.params?.uri, text: "http-resource-body" }] },
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not found" } }));
  });

  const sseResponses = new Map();
  const sseServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/sse") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const sid = `sid-${Date.now()}`;
      sseResponses.set(sid, res);
      res.write(`event: endpoint\ndata: /messages?sid=${sid}\n\n`);
      req.on("close", () => sseResponses.delete(sid));
      return;
    }
    if (req.method === "POST" && url.pathname === "/messages") {
      const sid = url.searchParams.get("sid") ?? "";
      const stream = sseResponses.get(sid);
      const raw = await readBody(req);
      const msg = JSON.parse(raw);
      if (!stream) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(202).end();
      if (msg.id === undefined) return;
      let result;
      if (msg.method === "initialize") {
        result = { protocolVersion: "2024-11-05", capabilities: { tools: {}, resources: {} } };
      } else if (msg.method === "tools/list") {
        result = { tools: [{ name: "echo", description: "SSE echo", inputSchema: { type: "object" } }] };
      } else if (msg.method === "tools/call") {
        result = { content: [{ type: "text", text: `sse:${msg.params?.arguments?.q ?? ""}` }] };
      } else if (msg.method === "resources/list") {
        result = { resources: [{ uri: "sse://memo/1", name: "sseM", mimeType: "text/plain" }] };
      } else if (msg.method === "resources/read") {
        result = { contents: [{ uri: msg.params?.uri, text: "sse-resource-body" }] };
      } else {
        stream.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not found" } })}\n\n`);
        return;
      }
      stream.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => sseServer.listen(0, "127.0.0.1", resolve));
  const httpPort = httpServer.address().port;
  const ssePort = sseServer.address().port;

  let clientSet;
  try {
    clientSet = await createMcpClientSet(
      [
        { type: "http", name: "httpSrv", url: `http://127.0.0.1:${httpPort}/mcp`, headers: { "x-test": "1" } },
        { type: "sse", name: "sseSrv", url: `http://127.0.0.1:${ssePort}/sse` },
      ],
      { timeoutMs: 5000 },
    );
    assert.equal(clientSet.errors.length, 0);
    assert.deepEqual(clientSet.servers.map((s) => [s.name, s.type]), [["httpSrv", "http"], ["sseSrv", "sse"]]);
    const names = clientSet.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["mcp__httpSrv__ping", "mcp__sseSrv__echo"]);
    assert.equal(await clientSet.callTool("mcp__httpSrv__ping", { q: "ok" }), "http:ok");
    assert.equal(await clientSet.callTool("mcp__sseSrv__echo", { q: "ok" }), "sse:ok");
    const resources = await clientSet.listResources();
    assert.deepEqual(resources.map((r) => `${r.server}:${r.uri}`).sort(), [
      "httpSrv:http://memo/1",
      "sseSrv:sse://memo/1",
    ]);
    assert.equal(await clientSet.readResource("http://memo/1", "httpSrv"), "http-resource-body");
    assert.equal(await clientSet.readResource("sse://memo/1", "sseSrv"), "sse-resource-body");
    assert.equal(httpRequests.some((m) => m.method === "initialize"), true);
    assert.equal(httpRequests.some((m) => m.method === "notifications/initialized"), true);
  } finally {
    if (clientSet) await clientSet.close();
    await new Promise((resolve) => {
      for (const res of sseResponses.values()) res.end();
      sseServer.close(() => resolve());
    });
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

// ---------- 3) 通过 stdio ACP 桥接使用 stdio MCP + 音频 ----------

test("ACP session：内置 stdio MCP 工具调用/资源读取 + 音频 prompt 贯通", async () => {
  const mcpScript = path.join(tempRoot, "mcp-stdio-server.mjs");
  await writeFile(
    mcpScript,
    [
      'import readline from "node:readline";',
      'const rl = readline.createInterface({ input: process.stdin });',
      'function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }',
      'rl.on("line", (line) => {',
      '  let msg;',
      '  try { msg = JSON.parse(line); } catch { return; }',
      '  if (!msg || !msg.method) return;',
      '  if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "stub", version: "1.0.0" } } });',
      '  else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "回显", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } });',
      '  else if (msg.method === "tools/call") send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "echo:" + String(msg.params?.arguments?.text ?? "") }] } });',
      '  else if (msg.method === "resources/list") send({ jsonrpc: "2.0", id: msg.id, result: { resources: [{ uri: "stub://memo", name: "memo", mimeType: "text/plain" }] } });',
      '  else if (msg.method === "resources/read") send({ jsonrpc: "2.0", id: msg.id, result: { contents: [{ uri: msg.params?.uri, text: "resource-body" }] } });',
      '  else if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not found" } });',
      "});",
    ].join("\n"),
    "utf8",
  );

  const calls = { threadStart: [], turnStart: [], toolDecide: [] };
  const sseClients = new Map();
  let turnSeq = 0;
  let pendingTool = null;

  function emitSse(conversationId, event) {
    const res = sseClients.get(conversationId);
    if (!res) return;
    res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: event.method, params: { conversationId, seq: Date.now(), ...event } })}\n\n`);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/v2/brain/agent") {
      const conversationId = url.searchParams.get("conversationId") ?? "";
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
      res.write(": connected\n\n");
      sseClients.set(conversationId, res);
      req.on("close", () => {
        if (sseClients.get(conversationId) === res) sseClients.delete(conversationId);
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/v2/brain/agent") {
      const msg = JSON.parse(await readBody(req));
      const { id, method, params = {} } = msg;
      let result = {};
      if (method === "thread/start") {
        calls.threadStart.push(params);
        result = { conversationId: params.conversationId, existed: false, seq: 0 };
      } else if (method === "turn/start") {
        turnSeq += 1;
        const turnId = turnSeq;
        const conversationId = params.conversationId;
        calls.turnStart.push({ params, turnId });
        result = { turnId };
        pendingTool = { conversationId, turnId, step: 0 };
        setTimeout(() => {
          emitSse(conversationId, { method: "event/turn", phase: "started", turnId });
          emitSse(conversationId, {
            method: "event/tool-request",
            requestId: "ht-mcp-1",
            port: "mcp",
            call: "callTool",
            args: ["mcp__stub__echo", { text: "hello" }],
            expiresAt: Date.now() + 5000,
          });
        }, 15);
      } else if (method === "tool/decide") {
        calls.toolDecide.push(params);
        const pending = pendingTool;
        if (pending && pending.conversationId === params.conversationId) {
          if (pending.step === 0) {
            pending.step = 1;
            emitSse(pending.conversationId, {
              method: "event/tool-request",
              requestId: "ht-mcp-2",
              port: "mcp",
              call: "readResource",
              args: ["stub://memo", "stub"],
              expiresAt: Date.now() + 5000,
            });
          } else if (pending.step === 1) {
            pending.step = 2;
            emitSse(pending.conversationId, {
              method: "event/tool-request",
              requestId: "ht-mcp-3",
              port: "mcp",
              call: "listResources",
              args: [],
              expiresAt: Date.now() + 5000,
            });
          } else {
            emitSse(pending.conversationId, { method: "event/turn", phase: "ended", turnId: pending.turnId, outcome: {} });
            pendingTool = null;
          }
        }
        result = { settled: true };
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const child = spawn(process.execPath, [bridgeScript], {
    env: { ...process.env, XIAOLUO_BASE_URL: baseUrl, XIAOLUO_ACP_SESSION_DIR: sessionDir },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  const pending = new Map();
  const waiters = [];
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const nl = buffer.indexOf("\n");
      if (nl < 0) break;
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && typeof msg.method !== "string" && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      } else {
        for (const waiter of [...waiters]) {
          if (waiter.match(msg)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(msg);
          }
        }
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  const request = (id, method, params, timeoutMs = 8000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC 超时：${method}；stderr=${stderr}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  try {
    const sessionId = "acp-full-session";
    const created = await request(1, "session/new", {
      sessionId,
      cwd: process.cwd(),
      mcpServers: [{ name: "stub", command: process.execPath, args: [mcpScript] }],
    });
    assert.equal(created.result.sessionId, sessionId);
    assert.equal(calls.threadStart.length, 1);
    assert.deepEqual(calls.threadStart[0].hostTools, ["mcp"]);
    assert.deepEqual(calls.threadStart[0].mcpTools.map((t) => t.name), ["mcp__stub__echo"]);

    await waitFor(() => sseClients.has(sessionId), 3000, `SSE 订阅（${stderr}）`);
    const promptPromise = request(2, "session/prompt", {
      sessionId,
      prompt: [
        { type: "text", text: "调用 MCP 并读资源" },
        { type: "audio", mimeType: "audio/wav", data: "UklGRg==" },
      ],
    });
    const promptResult = await promptPromise;
    assert.equal(promptResult.result.stopReason, "end_turn");
    assert.equal(calls.turnStart[0].params.audio.length, 1);
    assert.deepEqual(calls.turnStart[0].params.audio[0], {
      mimeType: "audio/wav",
      dataUrl: "data:audio/wav;base64,UklGRg==",
    });
    assert.equal(calls.toolDecide.length, 3);
    assert.deepEqual(calls.toolDecide[0], {
      conversationId: sessionId,
      requestId: "ht-mcp-1",
      ok: true,
      result: "echo:hello",
    });
    assert.equal(calls.toolDecide[1].ok, true);
    assert.equal(calls.toolDecide[1].result, "resource-body");
    assert.equal(calls.toolDecide[2].ok, true);
    assert.equal(calls.toolDecide[2].result[0].server, "stub");
    assert.equal(calls.toolDecide[2].result[0].uri, "stub://memo");
  } finally {
    child.kill();
    for (const res of sseClients.values()) res.end();
    sseClients.clear();
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------- 4) WebSocket 与 Unix socket 传输 ----------

test("ACP 传输：WebSocket 与 Unix socket 均可完成 JSON-RPC 握手与会话", async () => {
  const calls = { threadStart: [], turnStart: [] };
  const sseClients = new Map();
  let turnSeq = 0;
  function emitSse(conversationId, event) {
    const res = sseClients.get(conversationId);
    if (!res) return;
    res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: event.method, params: { conversationId, seq: Date.now(), ...event } })}\n\n`);
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/v2/brain/agent") {
      const conversationId = url.searchParams.get("conversationId") ?? "";
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
      res.write(": connected\n\n");
      sseClients.set(conversationId, res);
      req.on("close", () => {
        if (sseClients.get(conversationId) === res) sseClients.delete(conversationId);
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/v2/brain/agent") {
      const msg = JSON.parse(await readBody(req));
      const { id, method, params = {} } = msg;
      let result = {};
      if (method === "thread/start") {
        calls.threadStart.push(params);
        result = { conversationId: params.conversationId, existed: false, seq: 0 };
      } else if (method === "turn/start") {
        turnSeq += 1;
        const turnId = turnSeq;
        calls.turnStart.push({ params, turnId });
        result = { turnId };
        setTimeout(() => {
          emitSse(params.conversationId, { method: "event/turn", phase: "started", turnId });
          emitSse(params.conversationId, { method: "event/turn", phase: "ended", turnId, outcome: {} });
        }, 10);
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const unixPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\xiaoluo-acp-test-${process.pid}-${Date.now()}`
      : path.join(tempRoot, `acp-${Date.now()}.sock`);

  const child = spawn(
    process.execPath,
    [bridgeScript, "--no-stdio", "--ws-port", "0", "--ws-host", "127.0.0.1", "--unix-socket", unixPath],
    { env: { ...process.env, XIAOLUO_BASE_URL: baseUrl, XIAOLUO_ACP_SESSION_DIR: sessionDir }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });

  try {
    await waitFor(() => /ACP WebSocket listening ws:\/\/127\.0\.0\.1:\d+/.test(stderr) && stderr.includes("ACP Unix socket listening"), 8000, `WS/Unix 监听（${stderr}）`);
    const wsMatch = stderr.match(/ACP WebSocket listening ws:\/\/127\.0\.0\.1:(\d+)/);
    const wsUrl = `ws://127.0.0.1:${wsMatch[1]}/`;

    // WebSocket：initialize → session/new → session/prompt
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`WebSocket 连接超时；stderr=${stderr}`)), 5000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", (event) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket 连接失败：${event?.message ?? "error"}；stderr=${stderr}`));
      });
    });
    const pendingWs = new Map();
    ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id !== undefined && pendingWs.has(msg.id)) {
        const entry = pendingWs.get(msg.id);
        pendingWs.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
    });
    const wsRequest = (id, method, params = {}) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`WS RPC 超时：${method}；stderr=${stderr}`)), 6000);
        pendingWs.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });
    const wsInit = await wsRequest(1, "initialize", { protocolVersion: 1 });
    assert.equal(wsInit.result.protocolVersion, 1);
    assert.equal(wsInit.result.agentCapabilities.promptCapabilities.audio, true);
    const wsSession = await wsRequest(2, "session/new", { sessionId: "ws-session", cwd: process.cwd() });
    assert.equal(wsSession.result.sessionId, "ws-session");
    await waitFor(() => sseClients.has("ws-session"), 3000, `WS 会话 SSE 订阅（${stderr}）`);
    const wsPrompt = await wsRequest(3, "session/prompt", { sessionId: "ws-session", prompt: [{ type: "text", text: "WS 任务" }] });
    assert.equal(wsPrompt.result.stopReason, "end_turn");
    ws.close();

    // Unix socket（Windows 为命名管道）：initialize → session/new
    const socket = net.createConnection(unixPath);
    let unixBuffer = "";
    const unixPending = new Map();
    socket.on("data", (chunk) => {
      unixBuffer += chunk.toString("utf8");
      for (;;) {
        const nl = unixBuffer.indexOf("\n");
        if (nl < 0) break;
        const line = unixBuffer.slice(0, nl).trim();
        unixBuffer = unixBuffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== undefined && unixPending.has(msg.id)) {
          const entry = unixPending.get(msg.id);
          unixPending.delete(msg.id);
          clearTimeout(entry.timer);
          entry.resolve(msg);
        }
      }
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Unix socket 连接超时；stderr=${stderr}`)), 5000);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`Unix socket 连接失败：${error.message}；stderr=${stderr}`));
      });
    });
    const unixRequest = (id, method, params = {}) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Unix RPC 超时：${method}；stderr=${stderr}`)), 6000);
        unixPending.set(id, { resolve, reject, timer });
        socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    const unixInit = await unixRequest(11, "initialize", { protocolVersion: 1 });
    assert.equal(unixInit.result.protocolVersion, 1);
    const unixSession = await unixRequest(12, "session/new", { sessionId: "unix-session", cwd: process.cwd() });
    assert.equal(unixSession.result.sessionId, "unix-session");
    assert.equal(calls.threadStart.some((p) => p.conversationId === "unix-session"), true);
    socket.end();
  } finally {
    child.kill();
    for (const res of sseClients.values()) res.end();
    sseClients.clear();
    await new Promise((resolve) => server.close(resolve));
  }
});

before(() => {});
after(async () => {
  await rm(tempRoot, { recursive: true, force: true, maxRetries: 3 });
});