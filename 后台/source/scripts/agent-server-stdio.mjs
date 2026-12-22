#!/usr/bin/env node
/**
 * 小逻 App Server 入口（P0-4 / P1-4 / ACP 全能力）。
 *
 * 支持两套协议共用同一条流：
 *  1. 小逻原生 JSON-RPC（thread/start、turn/start、approval/decide、tool/decide…）
 *     —— 与 HTTP `/api/v2/brain/agent` 完全同协议，只负责转发请求 + 订阅 SSE 事件流；
 *  2. ACP（Agent Client Protocol）：initialize / session/new / session/load / session/prompt /
 *     session/cancel，支持文本 + 图片 + 音频 + embeddedContext、反向 session/request_permission、
 *     会话元数据持久化、并发 prompt 排队、内置 MCP 客户端（stdio / HTTP / SSE）。
 *
 * 传输：
 *  - 默认 stdio NDJSON（也兼容 Content-Length 帧，ACP 标准用法）；
 *  - `--ws-port <port>` / `XIAOLUO_ACP_WS_PORT`：额外开 WebSocket 服务端（每帧一条 JSON-RPC）；
 *  - `--unix-socket <path>` / `XIAOLUO_ACP_UNIX_SOCKET`：额外开 Unix domain socket / Windows 命名管道（NDJSON）；
 *  - `--no-stdio`：只跑 WS / Unix socket 守护模式（配合前两项）。
 *
 * 鉴权：环境变量 XIAOLUO_BASE_URL、XIAOLUO_COOKIE / XIAOLUO_TOKEN / XIAOLUO_API_KEY，
 *       或 XIAOLUO_HEADERS（JSON 字符串，任意请求头）。
 */
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import {
  acpError,
  acpInitializeResult,
  acpPermissionDecision,
  acpPermissionRequest,
  acpPromptToTurnStart,
  acpSessionNewToThreadStart,
  acpStopReason,
  agentEventToAcpUpdates,
  createStdioJsonRpcParser,
  isAcpMethod,
} from "../shared/acp-bridge.mjs";
import { createMcpClientSet } from "../shared/mcp-client.mjs";
import { createWebSocketServer } from "../shared/ws-server.mjs";

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith("--") ? "" : value;
}

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  process.stderr.write(
    "用法：node scripts/agent-server-stdio.mjs [选项]\n" +
      "  --ws-port <port>        额外监听 WebSocket（0 表示随机端口）\n" +
      "  --ws-host <host>        WebSocket 绑定地址（默认 127.0.0.1）\n" +
      "  --unix-socket <path>    额外监听 Unix socket（Windows 用 \\\\.\\pipe\\名称）\n" +
      "  --no-stdio              不读 stdin，仅作为 WS / Unix socket 守护进程运行\n" +
      "环境变量：XIAOLUO_BASE_URL（默认 http://127.0.0.1:3000）、XIAOLUO_COOKIE、XIAOLUO_TOKEN、XIAOLUO_API_KEY、XIAOLUO_HEADERS、XIAOLUO_ACP_SESSION_DIR、XIAOLUO_ACP_WS_PORT、XIAOLUO_ACP_WS_HOST、XIAOLUO_ACP_UNIX_SOCKET、XIAOLUO_ACP_MODEL\n",
  );
  process.exit(0);
}

const BASE_URL = (process.env.XIAOLUO_BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const SESSION_DIR = process.env.XIAOLUO_ACP_SESSION_DIR
  ? path.resolve(process.env.XIAOLUO_ACP_SESSION_DIR)
  : path.join(process.cwd(), ".data", "acp-sessions");
const WS_ARG = argValue("--ws-port") ?? process.env.XIAOLUO_ACP_WS_PORT ?? "";
const WS_ENABLED = WS_ARG !== "";
const WS_PORT = WS_ENABLED ? Number(WS_ARG) : 0;
const WS_HOST = argValue("--ws-host") ?? process.env.XIAOLUO_ACP_WS_HOST ?? "127.0.0.1";
const UNIX_SOCKET = argValue("--unix-socket") ?? process.env.XIAOLUO_ACP_UNIX_SOCKET ?? "";
const NO_STDIO = process.argv.includes("--no-stdio");

if (WS_ENABLED && (!Number.isInteger(WS_PORT) || WS_PORT < 0 || WS_PORT > 65535)) {
  process.stderr.write(`[agent-server-stdio] 非法 --ws-port：${WS_ARG}\n`);
  process.exit(1);
}
if (NO_STDIO && !WS_ENABLED && !UNIX_SOCKET) {
  process.stderr.write("[agent-server-stdio] --no-stdio 需要同时指定 --ws-port 或 --unix-socket\n");
  process.exit(1);
}

function logStderr(message) {
  process.stderr.write(`[agent-server-stdio] ${message}\n`);
}

function authHeaders() {
  const headers = { "content-type": "application/json" };
  if (process.env.XIAOLUO_COOKIE) headers.cookie = process.env.XIAOLUO_COOKIE;
  if (process.env.XIAOLUO_TOKEN) headers.authorization = `Bearer ${process.env.XIAOLUO_TOKEN}`;
  if (process.env.XIAOLUO_API_KEY) headers["x-api-key"] = process.env.XIAOLUO_API_KEY;
  if (process.env.XIAOLUO_HEADERS) {
    try {
      const extra = JSON.parse(process.env.XIAOLUO_HEADERS);
      if (extra && typeof extra === "object") Object.assign(headers, extra);
    } catch (error) {
      logStderr(`XIAOLUO_HEADERS 不是合法 JSON，已忽略：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return headers;
}

function writeStdoutMessage(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

async function callRpc(method, params) {
  const resp = await fetch(BASE_URL + "/api/v2/brain/agent", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "stdio-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      method,
      ...(params === undefined ? {} : { params }),
    }),
  });
  let payload;
  try {
    payload = await resp.json();
  } catch (error) {
    throw new Error(`服务返回非 JSON（HTTP ${resp.status}）：${error instanceof Error ? error.message : String(error)}`);
  }
  if (payload?.error) {
    const err = new Error(String(payload.error.message ?? "RPC 失败"));
    err.code = Number(payload.error.code ?? -32603);
    throw err;
  }
  return payload?.result;
}

// ---------- 会话元数据持久化（session/load 的地基） ----------

function sessionFilePath(sessionId) {
  const safe = String(sessionId).replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(SESSION_DIR, safe + ".json");
}

async function readSessionMeta(sessionId) {
  try {
    const raw = await fs.readFile(sessionFilePath(sessionId), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    if (error?.code !== "ENOENT") {
      logStderr(`读取会话元数据失败（${sessionId}）：${error instanceof Error ? error.message : String(error)}`);
    }
    return null;
  }
}

async function writeSessionMeta(meta) {
  try {
    await fs.mkdir(SESSION_DIR, { recursive: true });
    await fs.writeFile(sessionFilePath(meta.sessionId), JSON.stringify(meta, null, 2), "utf8");
  } catch (error) {
    logStderr(`写入会话元数据失败（${meta.sessionId}）：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---------- 会话 / prompt 队列 / 反向审批 / MCP ----------

/**
 * sessionId → {
 *   mode: "acp" | "native",
 *   ctrl: AbortController,
 *   pending: { resolve, turnId? } | null,
 *   queue: Array<{ conversationId, text, images?, audio?, resolve }>,
 *   meta: object | null,
 *   conn: { send, closed },
 *   mcp: Awaited<ReturnType<typeof createMcpClientSet>> | null,
 *   mcpInfo: { hostTools, mcpTools, summary } | null,
 *   closed: boolean,
 * }
 */
const sessions = new Map();
/** requestId → { sessionId, approvalId, timer, conn } */
const pendingPermissions = new Map();
let nextSyntheticId = 1;
let nextPermissionId = 1;

function syntheticSessionId() {
  return "acp-" + Date.now().toString(36) + "-" + nextSyntheticId++;
}

function updateSessionMeta(session, patch) {
  session.meta = { ...(session.meta ?? {}), ...patch, updatedAt: Date.now() };
  void writeSessionMeta({ sessionId: session.meta.sessionId, ...session.meta });
}

function handleIncomingEvent(event) {
  const sessionId = String(event.conversationId ?? "");
  const session = sessions.get(sessionId);
  if (!session || session.closed) return;
  const conn = session.conn;
  if (session.mode === "native") {
    conn?.send({ jsonrpc: "2.0", method: event.method, params: event });
    return;
  }
  for (const item of agentEventToAcpUpdates(event)) {
    conn?.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update: item.update },
    });
  }
  if (event.method === "event/tool-request") {
    void handleAcpHostTool(session, event);
    return;
  }
  if (event.method === "event/approval" && event.approvalId) {
    requestPermission(session, event);
  }
  if (event.method === "event/turn" && event.phase === "started") {
    if (session.pending && event.turnId !== undefined && session.pending.turnId === undefined) {
      session.pending.turnId = event.turnId;
    }
  }
  if (event.method === "event/turn" && event.phase === "ended") {
    const pending = session.pending;
    if (pending) {
      session.pending = null;
      pending.resolve({ stopReason: acpStopReason(event.outcome) });
      pumpPromptQueue(session);
    }
  }
  if (event.method === "event/error") {
    const pending = session.pending;
    if (pending) {
      session.pending = null;
      pending.resolve({ stopReason: "refusal" });
      pumpPromptQueue(session);
    }
  }
}

/** ACP 内置宿主回调：把内核的 event/tool-request 路由到本会话的 MCP 客户端，再回 tool/decide */
async function handleAcpHostTool(session, event) {
  const sessionId = String(event.conversationId ?? "");
  let reply;
  try {
    if (event.port !== "mcp") {
      throw new Error(`ACP 内置宿主只支持 mcp 口，收到 ${event.port}.${event.call}`);
    }
    if (!session.mcp) throw new Error("该会话没有连接 MCP 服务器");
    const args = Array.isArray(event.args) ? event.args : [];
    if (event.call === "callTool") {
      reply = { ok: true, result: await session.mcp.callTool(String(args[0] ?? ""), args[1] && typeof args[1] === "object" ? args[1] : {}) };
    } else if (event.call === "listResources") {
      reply = { ok: true, result: await session.mcp.listResources() };
    } else if (event.call === "readResource") {
      reply = { ok: true, result: await session.mcp.readResource(String(args[0] ?? ""), args[1] ? String(args[1]) : undefined) };
    } else {
      throw new Error(`MCP 宿主口不支持方法：${event.call}`);
    }
  } catch (error) {
    reply = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  try {
    await callRpc("tool/decide", {
      conversationId: sessionId,
      requestId: event.requestId,
      ...reply,
    });
  } catch (error) {
    logStderr(`tool/decide 失败（${event.requestId}）：${error instanceof Error ? error.message : String(error)}`);
  }
}

function requestPermission(session, event) {
  const sessionId = session.meta?.sessionId ?? String(event.conversationId ?? "");
  const requestId = `perm-${event.approvalId}-${nextPermissionId++}`;
  const expiry = Number(event.expiresAt);
  const timeoutMs = Number.isFinite(expiry)
    ? Math.min(5 * 60_000, Math.max(1_000, expiry - Date.now()))
    : 5 * 60_000;
  const conn = session.conn;
  const timer = setTimeout(() => {
    const pending = pendingPermissions.get(requestId);
    if (!pending) return;
    pendingPermissions.delete(requestId);
    void decideApproval(pending.sessionId, pending.approvalId, false, "ACP 客户端超时未应答");
  }, timeoutMs);
  pendingPermissions.set(requestId, { sessionId, approvalId: event.approvalId, timer, conn });
  conn?.send(acpPermissionRequest({ sessionId, approvalId: event.approvalId, event, requestId }));
}

async function decideApproval(sessionId, approvalId, approved, source) {
  try {
    await callRpc("approval/decide", { conversationId: sessionId, approvalId, approved });
  } catch (error) {
    logStderr(
      `approval/decide 失败（${source}，${approvalId}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function handleClientResponse(response, conn) {
  const pending = pendingPermissions.get(response.id);
  if (!pending) return;
  if (pending.conn && pending.conn !== conn) return;
  clearTimeout(pending.timer);
  pendingPermissions.delete(response.id);
  const approved = acpPermissionDecision(response);
  await decideApproval(pending.sessionId, pending.approvalId, approved, approved ? "ACP 允许" : "ACP 拒绝");
}

function denySessionPermissions(sessionId, reason) {
  for (const [requestId, pending] of [...pendingPermissions.entries()]) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingPermissions.delete(requestId);
    void decideApproval(sessionId, pending.approvalId, false, reason);
  }
}

function pumpPromptQueue(session) {
  if (session.pending || session.closed) return;
  const next = session.queue.shift();
  if (!next) return;
  session.pending = { resolve: next.resolve, turnId: undefined };
  const params = {
    conversationId: next.conversationId,
    text: next.text,
    ...(next.images?.length ? { images: next.images } : {}),
    ...(next.audio?.length ? { audio: next.audio } : {}),
  };
  void callRpc("turn/start", params)
    .then((result) => {
      if (session.pending && typeof result?.turnId === "number" && session.pending.turnId === undefined) {
        session.pending.turnId = result.turnId;
      }
    })
    .catch((error) => {
      if (session.pending) {
        const current = session.pending;
        session.pending = null;
        current.resolve({ stopReason: "refusal" });
      }
      logStderr(`turn/start 失败：${error instanceof Error ? error.message : String(error)}`);
      pumpPromptQueue(session);
    });
}

function enqueuePrompt(session, entry) {
  return new Promise((resolve) => {
    session.queue.push({ ...entry, resolve });
    pumpPromptQueue(session);
  });
}

async function pumpSessionEvents(conversationId, session) {
  try {
    const resp = await fetch(
      BASE_URL + "/api/v2/brain/agent?conversationId=" + encodeURIComponent(conversationId) + "&since=0",
      { method: "GET", headers: { ...authHeaders(), accept: "text/event-stream" }, signal: session.ctrl.signal },
    );
    if (!resp.ok || !resp.body) {
      logStderr(`订阅事件流失败（${conversationId}）：HTTP ${resp.status}`);
      return;
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut = buffer.indexOf("\n\n");
      while (cut >= 0) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        cut = buffer.indexOf("\n\n");
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        try {
          const note = JSON.parse(data);
          if (note?.params) handleIncomingEvent(note.params);
        } catch (error) {
          logStderr(`忽略坏事件帧：${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  } catch (error) {
    if (!session.closed && !session.ctrl.signal.aborted) {
      logStderr(`事件流断开（${conversationId}）：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function closeSession(session, reason, options = {}) {
  if (!session || session.closed) return;
  session.closed = true;
  session.ctrl.abort();
  if (sessions.get(session.meta?.sessionId) === session) {
    sessions.delete(session.meta.sessionId);
  }
  const pending = session.pending;
  session.pending = null;
  if (pending) pending.resolve({ stopReason: "cancelled" });
  for (const entry of session.queue.splice(0, session.queue.length)) {
    entry.resolve({ stopReason: "cancelled" });
  }
  if (session.meta?.sessionId) denySessionPermissions(session.meta.sessionId, reason);
  if (session.mcp && options.closeMcp !== false) {
    try {
      await session.mcp.close();
    } catch (error) {
      logStderr(`关闭 MCP 客户端失败（${session.meta?.sessionId}）：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  session.mcp = null;
}

async function replaceSession(conversationId, mode, meta, conn, mcp, mcpInfo, options = {}) {
  const existing = sessions.get(conversationId);
  if (existing) await closeSession(existing, "会话被重新创建", options);
  const session = {
    mode,
    ctrl: new AbortController(),
    pending: null,
    queue: [],
    meta,
    closed: false,
    conn,
    mcp,
    mcpInfo,
  };
  sessions.set(conversationId, session);
  void pumpSessionEvents(conversationId, session);
  return session;
}

async function ensureSession(conversationId, mode, conn, meta = null) {
  const existing = sessions.get(conversationId);
  if (existing) {
    existing.conn = conn;
    if (meta) existing.meta = { ...(existing.meta ?? {}), ...meta };
    return existing;
  }
  const session = {
    mode,
    ctrl: new AbortController(),
    pending: null,
    queue: [],
    meta,
    closed: false,
    conn,
    mcp: null,
    mcpInfo: null,
  };
  sessions.set(conversationId, session);
  void pumpSessionEvents(conversationId, session);
  return session;
}

function makeConn(send) {
  return {
    send,
    closed: false,
  };
}

async function closeConn(conn) {
  if (!conn || conn.closed) return;
  conn.closed = true;
  const jobs = [];
  for (const session of [...sessions.values()]) {
    if (session.conn === conn) {
      jobs.push(closeSession(session, "ACP 连接已关闭"));
    }
  }
  for (const [requestId, pending] of [...pendingPermissions.entries()]) {
    if (pending.conn !== conn) continue;
    clearTimeout(pending.timer);
    pendingPermissions.delete(requestId);
    void decideApproval(pending.sessionId, pending.approvalId, false, "ACP 连接已关闭");
  }
  await Promise.all(jobs);
}

async function connectSessionMcp(sessionId, rawServers) {
  const empty = { mcp: null, hostTools: [], mcpTools: [], summary: [] };
  if (!Array.isArray(rawServers) || rawServers.length === 0) return empty;
  const mcp = await createMcpClientSet(rawServers, {
    log: (message) => logStderr(`[${sessionId}] ${message}`),
  });
  if (mcp.servers.length === 0) {
    await mcp.close();
    return { ...empty, summary: [] };
  }
  return {
    mcp,
    hostTools: ["mcp"],
    mcpTools: mcp.tools,
    summary: mcp.servers,
  };
}

function applyMcpToThreadParams(rpcParams, mcpInfo) {
  if (!mcpInfo || !mcpInfo.mcp) return rpcParams;
  return {
    ...rpcParams,
    hostTools: Array.isArray(rpcParams.hostTools)
      ? [...new Set([...rpcParams.hostTools, ...mcpInfo.hostTools])]
      : mcpInfo.hostTools,
    mcpTools: mcpInfo.mcpTools,
  };
}

function promptFallbackText(mapped) {
  const imageCount = mapped.images?.length ?? 0;
  const audioCount = mapped.audio?.length ?? 0;
  const text = String(mapped.text ?? "").trim();
  if (text) return text;
  if (!imageCount && !audioCount) return "";
  const parts = [];
  if (imageCount) parts.push(`${imageCount} 张图片`);
  if (audioCount) parts.push(`${audioCount} 段音频`);
  return `[用户发送了${parts.join("、")}]`;
}

async function handleAcpRequest(message, conn) {
  const { id, method, params } = message;
  if (method === "initialize") {
    return { jsonrpc: "2.0", id, result: acpInitializeResult(params ?? {}) };
  }
  if (method === "session/new") {
    const sessionId =
      typeof params?.sessionId === "string" && params.sessionId.trim()
        ? params.sessionId.trim()
        : syntheticSessionId();
    const mcpInfo = await connectSessionMcp(sessionId, params?.mcpServers);
    const mapped = acpSessionNewToThreadStart(
      { ...(params ?? {}), sessionId },
      { sessionId, defaultModel: process.env.XIAOLUO_ACP_MODEL || "default" },
    );
    mapped.rpc.params = applyMcpToThreadParams(mapped.rpc.params, mcpInfo);
    try {
      await callRpc(mapped.rpc.method, mapped.rpc.params);
    } catch (error) {
      if (mcpInfo.mcp) await mcpInfo.mcp.close();
      throw error;
    }
    const existingMeta = await readSessionMeta(sessionId);
    const meta = {
      sessionId,
      cwd: typeof params?.cwd === "string" ? params.cwd : null,
      model: mapped.rpc.params.model,
      canvasId: mapped.rpc.params.canvasId,
      mcpServers: mcpInfo.summary.map((item) => ({ name: item.name, type: item.type, toolCount: item.toolCount })),
      createdAt: typeof existingMeta?.createdAt === "number" ? existingMeta.createdAt : Date.now(),
      updatedAt: Date.now(),
    };
    await writeSessionMeta(meta);
    await replaceSession(sessionId, "acp", meta, conn, mcpInfo.mcp, mcpInfo);
    return { jsonrpc: "2.0", id, result: { sessionId } };
  }
  if (method === "session/load") {
    const sessionId = typeof params?.sessionId === "string" ? params.sessionId.trim() : "";
    if (!sessionId) return acpError(id, -32602, "sessionId 必填");
    const existing = sessions.get(sessionId);
    const liveMeta = existing?.meta ?? null;
    const persistedMeta = liveMeta ?? (await readSessionMeta(sessionId));
    if (!persistedMeta) {
      return acpError(id, -32002, `会话不存在或没有持久化记录：${sessionId}`);
    }
    let mcpInfo;
    let reuseMcp = false;
    if (params && Object.prototype.hasOwnProperty.call(params, "mcpServers")) {
      mcpInfo = await connectSessionMcp(sessionId, params.mcpServers);
    } else if (existing?.mcp) {
      mcpInfo = {
        mcp: existing.mcp,
        hostTools: existing.mcpInfo?.hostTools ?? ["mcp"],
        mcpTools: existing.mcpInfo?.mcpTools ?? [],
        summary: existing.mcpInfo?.summary ?? [],
      };
      reuseMcp = true;
    } else {
      mcpInfo = { mcp: null, hostTools: [], mcpTools: [], summary: [] };
    }
    if (reuseMcp && existing) existing.mcp = null;
    const cwd =
      typeof params?.cwd === "string" && params.cwd.trim()
        ? params.cwd.trim()
        : persistedMeta.cwd ?? undefined;
    const mapped = acpSessionNewToThreadStart(
      { sessionId, cwd, model: persistedMeta.model },
      { sessionId, defaultModel: process.env.XIAOLUO_ACP_MODEL || "default" },
    );
    mapped.rpc.params = applyMcpToThreadParams(mapped.rpc.params, mcpInfo);
    try {
      await callRpc(mapped.rpc.method, mapped.rpc.params);
    } catch (error) {
      if (!reuseMcp && mcpInfo.mcp) await mcpInfo.mcp.close();
      if (reuseMcp && existing) existing.mcp = mcpInfo.mcp;
      throw error;
    }
    const meta = {
      ...persistedMeta,
      sessionId,
      cwd: cwd ?? null,
      mcpServers: mcpInfo.summary.map((item) => ({ name: item.name, type: item.type, toolCount: item.toolCount })),
      updatedAt: Date.now(),
    };
    await writeSessionMeta(meta);
    await replaceSession(sessionId, "acp", meta, conn, mcpInfo.mcp, mcpInfo);
    return {
      jsonrpc: "2.0",
      id,
      result: { sessionId, cwd: meta.cwd, model: meta.model, loaded: true },
    };
  }
  if (method === "session/prompt") {
    const mapped = acpPromptToTurnStart(params ?? {});
    if (!mapped.conversationId) return acpError(id, -32602, "sessionId 必填");
    const images = mapped.images ?? [];
    const audio = mapped.audio ?? [];
    const text = promptFallbackText(mapped);
    if (!text) return acpError(id, -32602, "prompt 不能为空");
    const session = await ensureSession(mapped.conversationId, "acp", conn);
    const result = await enqueuePrompt(session, {
      conversationId: mapped.conversationId,
      text,
      images,
      audio,
    });
    return { jsonrpc: "2.0", id, result };
  }
  if (method === "session/cancel") {
    const sessionId = typeof params?.sessionId === "string" ? params.sessionId : params?.conversationId;
    if (sessionId) {
      const session = sessions.get(sessionId);
      if (session) {
        const queued = session.queue.splice(0, session.queue.length);
        for (const entry of queued) entry.resolve({ stopReason: "cancelled" });
      }
      denySessionPermissions(sessionId, "ACP session/cancel");
      try {
        await callRpc("turn/interrupt", { conversationId: sessionId });
      } catch (error) {
        logStderr(`turn/interrupt 失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (id === undefined) return null;
    return { jsonrpc: "2.0", id, result: {} };
  }
  return acpError(id, -32601, `未知 ACP 方法：${method}`);
}

async function handleNativeRequest(message, conn) {
  const { id, method, params } = message;
  if (id === undefined) {
    // 原生通知（例如 initialized）无需应答
    return null;
  }
  try {
    const result = await callRpc(method, params);
    if (
      (method === "thread/start" || method === "thread/resume" || method === "thread/fork") &&
      typeof result?.conversationId === "string"
    ) {
      await ensureSession(result.conversationId, "native", conn);
    }
    return { jsonrpc: "2.0", id, result };
  } catch (error) {
    return acpError(id, Number(error?.code ?? -32603), error instanceof Error ? error.message : String(error));
  }
}

async function handleMessage(message, conn) {
  if (!message || typeof message !== "object") return;
  if (typeof message.method !== "string") {
    // 服务端反向请求（session/request_permission）的客户端应答
    if (message.id !== undefined) await handleClientResponse(message, conn);
    return;
  }
  const { id, method } = message;
  let response = null;
  try {
    response = isAcpMethod(method) ? await handleAcpRequest(message, conn) : await handleNativeRequest(message, conn);
  } catch (error) {
    if (id !== undefined) response = acpError(id, Number(error?.code ?? -32603), error instanceof Error ? error.message : String(error));
  }
  if (response) conn.send(response);
}

// ---------- 传输：stdio / WebSocket / Unix socket ----------

let wsServer = null;
let unixServer = null;
const UNIX_IS_WINDOWS_PIPE = process.platform === "win32" && /^\\\\\.\\pipe\\/i.test(UNIX_SOCKET);
let shuttingDown = false;

async function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logStderr(`关闭 ACP 服务：${reason}`);
  for (const session of [...sessions.values()]) {
    await closeSession(session, reason);
  }
  for (const pending of pendingPermissions.values()) clearTimeout(pending.timer);
  pendingPermissions.clear();
  if (wsServer) {
    try {
      await wsServer.close();
    } catch (error) {
      logStderr(`关闭 WebSocket 服务失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (unixServer) {
    await new Promise((resolve) => {
      unixServer.close(() => resolve());
    });
    if (!UNIX_IS_WINDOWS_PIPE) {
      try {
        await fs.unlink(UNIX_SOCKET);
      } catch (error) {
        if (error?.code !== "ENOENT") {
          logStderr(`清理 Unix socket 失败：${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }
  process.exitCode = exitCode;
  if (exitCode !== 0) setTimeout(() => process.exit(exitCode), 20);
}

if (!NO_STDIO) {
  const stdioConn = makeConn(writeStdoutMessage);
  const parser = createStdioJsonRpcParser(
    (message) => {
      void handleMessage(message, stdioConn);
    },
    (error, raw) => {
      logStderr(`解析失败：${error instanceof Error ? error.message : String(error)} ${raw.slice(0, 120)}`);
    },
  );
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    parser.feed(line + "\n");
  });
  rl.on("close", () => {
    parser.flush();
    void closeConn(stdioConn).finally(() => {
      if (!WS_ENABLED && !UNIX_SOCKET) void shutdown("stdin 关闭");
    });
  });
}

async function main() {
  if (WS_ENABLED) {
    wsServer = await createWebSocketServer({
      host: WS_HOST,
      port: WS_PORT,
      log: (message) => logStderr(message),
      onConnection: (client) => {
        const conn = makeConn((message) => client.send(message));
        const parser = createStdioJsonRpcParser(
          (message) => {
            void handleMessage(message, conn);
          },
          (error, raw) => {
            logStderr(`WebSocket 解析失败：${error instanceof Error ? error.message : String(error)} ${raw.slice(0, 120)}`);
          },
        );
        client.onMessage((text) => {
          parser.feed(text.endsWith("\n") ? text : text + "\n");
        });
        client.onClose(() => {
          parser.flush();
          void closeConn(conn);
        });
      },
    });
    logStderr(`ACP WebSocket listening ws://${WS_HOST}:${wsServer.port}`);
  }

  if (UNIX_SOCKET) {
    if (!UNIX_IS_WINDOWS_PIPE) {
      try {
        await fs.unlink(UNIX_SOCKET);
      } catch (error) {
        if (error?.code !== "ENOENT") logStderr(`清理旧 Unix socket 失败（继续尝试监听）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    unixServer = net.createServer((socket) => {
      const conn = makeConn((message) => {
        if (!socket.destroyed) socket.write(JSON.stringify(message) + "\n");
      });
      const parser = createStdioJsonRpcParser(
        (message) => {
          void handleMessage(message, conn);
        },
        (error, raw) => {
          logStderr(`Unix socket 解析失败：${error instanceof Error ? error.message : String(error)} ${raw.slice(0, 120)}`);
        },
      );
      socket.on("data", (chunk) => parser.feed(chunk.toString("utf8")));
      socket.on("close", () => {
        parser.flush();
        void closeConn(conn);
      });
      socket.on("error", (error) => {
        logStderr(`Unix socket 连接错误：${error instanceof Error ? error.message : String(error)}`);
      });
    });
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      unixServer.once("error", onError);
      unixServer.listen(UNIX_SOCKET, () => {
        unixServer.off("error", onError);
        resolve();
      });
    });
    logStderr(`ACP Unix socket listening ${UNIX_SOCKET}`);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void main().catch((error) => {
  logStderr(`启动失败：${error instanceof Error ? error.message : String(error)}`);
  void shutdown("启动失败", 1);
});