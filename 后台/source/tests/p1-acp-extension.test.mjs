// P1-4 回归：ACP 扩展（session/load 持久化、图片/embeddedContext、反向 request_permission、并发 prompt 队列）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../scripts/agent-server-stdio.mjs");
const sessionDir = await mkdtemp(path.join(os.tmpdir(), "xiaoluo-acp-sessions-"));

const calls = { threadStart: [], turnStart: [], approvals: [] };
const sseClients = new Map();
const pendingApproval = new Map();
let turnCounter = 0;

function emitSse(conversationId, event) {
  const res = sseClients.get(conversationId);
  if (!res) return;
  const params = { conversationId, seq: Date.now(), ...event };
  res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: event.method, params })}\n\n`);
}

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

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/api/v2/brain/agent") {
    const conversationId = url.searchParams.get("conversationId") ?? "";
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write(": connected\n\n");
    sseClients.set(conversationId, res);
    req.on("close", () => {
      if (sseClients.get(conversationId) === res) sseClients.delete(conversationId);
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/v2/brain/agent") {
    const raw = await readBody(req);
    let message;
    try {
      message = JSON.parse(raw);
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: String(error) }));
      return;
    }
    const { id, method, params = {} } = message;
    let result = {};
    if (method === "thread/start") {
      calls.threadStart.push(params);
      result = { conversationId: params.conversationId, existed: false, seq: 0 };
    } else if (method === "turn/start") {
      turnCounter += 1;
      const turnId = turnCounter;
      calls.turnStart.push({ params, turnId, at: Date.now() });
      result = { turnId };
      const conversationId = params.conversationId;
      setTimeout(() => emitSse(conversationId, { method: "event/turn", phase: "started", turnId }), 10);
      if (String(params.text).includes("需要审批")) {
        const approvalId = `ap-${turnId}`;
        pendingApproval.set(approvalId, { conversationId, turnId });
        setTimeout(() => {
          emitSse(conversationId, {
            method: "event/approval",
            approvalId,
            turnId,
            scope: "command",
            subject: "echo hi",
            action: "执行命令",
            reasons: ["测试审批"],
            expiresAt: Date.now() + 5000,
          });
        }, 20);
      } else {
        setTimeout(() => emitSse(conversationId, { method: "event/turn", phase: "ended", turnId, outcome: {} }), 30);
      }
    } else if (method === "approval/decide") {
      calls.approvals.push(params);
      const pending = pendingApproval.get(params.approvalId);
      if (pending) {
        pendingApproval.delete(params.approvalId);
        emitSse(pending.conversationId, {
          method: "event/turn",
          phase: "ended",
          turnId: pending.turnId,
          outcome: params.approved ? {} : { interrupted: true },
        });
      }
      result = { decided: true };
    } else if (method === "turn/interrupt") {
      result = { interrupted: true };
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    return;
  }
  res.writeHead(404).end();
});

before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});

after(async () => {
  for (const res of sseClients.values()) res.end();
  sseClients.clear();
  await new Promise((resolve) => server.close(resolve));
  await rm(sessionDir, { recursive: true, force: true, maxRetries: 3 });
});

function startBridge(baseUrl) {
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      XIAOLUO_BASE_URL: baseUrl,
      XIAOLUO_ACP_SESSION_DIR: sessionDir,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  const pending = new Map();
  const serverRequests = [];
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const nl = buffer.indexOf("\n");
      if (nl < 0) break;
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id !== undefined && typeof message.method !== "string") {
        const entry = pending.get(message.id);
        if (entry) {
          pending.delete(message.id);
          clearTimeout(entry.timer);
          entry.resolve(message);
        }
      } else if (typeof message.method === "string") {
        serverRequests.push(message);
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  function send(message) {
    child.stdin.write(JSON.stringify(message) + "\n");
  }
  function request(id, method, params, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC 超时：${method}；stderr=${stderr}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ jsonrpc: "2.0", id, method, params });
    });
  }
  async function waitUntil(predicate, timeoutMs = 5000, label = "条件") {
    const started = Date.now();
    for (;;) {
      const value = predicate();
      if (value) return value;
      if (Date.now() - started > timeoutMs) throw new Error(`等待${label}超时；stderr=${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return {
    child,
    send,
    request,
    waitUntil,
    serverRequests,
    getStderr: () => stderr,
    close: () => child.kill(),
  };
}

test("ACP 扩展：session/load、图片+嵌入上下文、request_permission、并发 prompt 排队", async () => {
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const bridge = startBridge(baseUrl);
  try {
    const init = await bridge.request(1, "initialize", { protocolVersion: 1 });
    assert.equal(init.result.agentCapabilities.loadSession, true);
    assert.equal(init.result.agentCapabilities.promptCapabilities.image, true);
    assert.equal(init.result.agentCapabilities.promptCapabilities.embeddedContext, true);

    const sessionId = "acp-p1-session";
    const created = await bridge.request(2, "session/new", {
      sessionId,
      cwd: process.cwd(),
      model: "stub-model",
    });
    assert.equal(created.result.sessionId, sessionId);
    assert.equal(calls.threadStart.length, 1);
    assert.equal(calls.threadStart[0].conversationId, sessionId);

    // 新进程/新 stdio 连接也能 session/load（元数据落盘在 XIAOLUO_ACP_SESSION_DIR）
    const loaded = await bridge.request(3, "session/load", { sessionId });
    assert.equal(loaded.result.loaded, true);
    assert.equal(loaded.result.sessionId, sessionId);
    assert.equal(loaded.result.model, "stub-model");
    assert.equal(calls.threadStart.length, 2, "session/load 应重新登记线程");

    // 等 SSE 连接就绪再发 prompt
    await bridge.waitUntil(() => sseClients.has(sessionId), 3000, "SSE 订阅");

    // 1) 带图片 + embeddedContext 的 prompt，并触发反向审批
    const promptPromise = bridge.request(4, "session/prompt", {
      sessionId,
      prompt: [
        { type: "text", text: "需要审批的任务" },
        { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
        { type: "resource", resource: { uri: "file:///spec.md", text: "嵌入规格内容" } },
      ],
    });
    const permission = await bridge.waitUntil(
      () => bridge.serverRequests.find((item) => item.method === "session/request_permission"),
      5000,
      "session/request_permission",
    );
    assert.equal(permission.params.sessionId, sessionId);
    assert.equal(permission.params.toolCall.toolCallId, "ap-1");
    assert.equal(permission.params.options[0].optionId, "allow_once");

    // 客户端批准
    bridge.send({
      jsonrpc: "2.0",
      id: permission.id,
      result: { outcome: { outcome: "selected", optionId: "allow_once" } },
    });
    const promptResult = await promptPromise;
    assert.equal(promptResult.result.stopReason, "end_turn");
    assert.equal(calls.approvals.length, 1);
    assert.equal(calls.approvals[0].conversationId, sessionId);
    assert.equal(calls.approvals[0].approvalId, "ap-1");
    assert.equal(calls.approvals[0].approved, true);

    const firstTurn = calls.turnStart[0].params;
    assert.match(firstTurn.text, /需要审批的任务/);
    assert.match(firstTurn.text, /嵌入规格内容/);
    assert.deepEqual(firstTurn.images, [{ mimeType: "image/png", dataUrl: "data:image/png;base64,aGVsbG8=" }]);

    // 2) 并发两个普通 prompt：第二个排队，等第一个 turn 结束后才开始，但两个请求都能收到结果
    const turnCountBefore = calls.turnStart.length;
    const [p2, p3] = await Promise.all([
      bridge.request(5, "session/prompt", { sessionId, prompt: [{ type: "text", text: "排队任务一" }] }),
      bridge.request(6, "session/prompt", { sessionId, prompt: [{ type: "text", text: "排队任务二" }] }),
    ]);
    assert.equal(p2.result.stopReason, "end_turn");
    assert.equal(p3.result.stopReason, "end_turn");
    assert.equal(calls.turnStart.length, turnCountBefore + 2);
    const [second, third] = calls.turnStart.slice(turnCountBefore);
    assert.equal(second.params.text, "排队任务一");
    assert.equal(third.params.text, "排队任务二");
    assert.ok(third.at >= second.at, "第二个 prompt 应按队列顺序发起");

    // 3) 会话元数据文件确实落在隔离目录
    const metaRaw = await (await import("node:fs/promises")).readFile(path.join(sessionDir, `${sessionId}.json`), "utf8");
    const meta = JSON.parse(metaRaw);
    assert.equal(meta.sessionId, sessionId);
    assert.equal(meta.model, "stub-model");
  } finally {
    bridge.close();
  }
});