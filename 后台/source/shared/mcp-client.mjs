/**
 * ACP 内置 MCP 客户端（stdio / Streamable HTTP / 旧版 SSE 三种传输）。
 *
 * ACP 客户端在 session/new 或 session/load 里把 mcpServers 交给小逻，小逻不再依赖外部宿主
 * 单独维护 MCP 连接：本模块直接完成 initialize、tools/list、tools/call、resources/list、
 * resources/read，并把发现的工具按 `mcp__<server>__<tool>` 公开名交回 Agent 内核。
 */

import { spawn } from "node:child_process";

const MCP_PROTOCOL_VERSION = "2024-11-05";
const DEFAULT_TIMEOUT_MS = 30_000;

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function normalizeType(raw) {
  if (!raw || typeof raw !== "object") return null;
  const declared = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : "mcp";
  if (declared === "stdio" || (!declared && typeof raw.command === "string")) {
    if (typeof raw.command !== "string" || !raw.command.trim()) return null;
    return {
      type: "stdio",
      name,
      command: raw.command.trim(),
      args: Array.isArray(raw.args) ? raw.args.map((item) => String(item)) : [],
      env: raw.env && typeof raw.env === "object" ? raw.env : {},
      cwd: typeof raw.cwd === "string" && raw.cwd.trim() ? raw.cwd.trim() : undefined,
    };
  }
  if (declared === "http" || declared === "streamable-http" || !declared) {
    if (typeof raw.url !== "string" || !/^https?:\/\//i.test(raw.url.trim())) return null;
    return {
      type: "http",
      name,
      url: raw.url.trim(),
      headers: raw.headers && typeof raw.headers === "object" ? raw.headers : {},
    };
  }
  if (declared === "sse") {
    if (typeof raw.url !== "string" || !/^https?:\/\//i.test(raw.url.trim())) return null;
    return {
      type: "sse",
      name,
      url: raw.url.trim(),
      headers: raw.headers && typeof raw.headers === "object" ? raw.headers : {},
    };
  }
  return null;
}

function sanitizePart(value) {
  const cleaned = String(value ?? "")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "tool";
}

function makePublicToolName(serverName, toolName, taken) {
  const base = `mcp__${sanitizePart(serverName)}__${sanitizePart(toolName)}`;
  if (!taken.has(base)) return base;
  for (let i = 2; i < 10_000; i += 1) {
    const candidate = `${base.slice(0, 60)}_${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 56)}_${Date.now().toString(36)}`;
}

function parseSseBlock(block) {
  let event = "message";
  const data = [];
  for (const rawLine of block.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(":")) continue;
    const idx = line.indexOf(":");
    const field = idx < 0 ? line : line.slice(0, idx);
    let value = idx < 0 ? "" : line.slice(idx + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return { event, data: data.join("\n") };
}

function parseSseText(text) {
  const normalized = String(text ?? "").replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const out = [];
  for (const block of blocks) {
    if (!block.trim()) continue;
    const parsed = parseSseBlock(block);
    if (parsed.data || parsed.event !== "message") out.push(parsed);
  }
  return out;
}

function parseHttpJsonRpc(text, targetId) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return null;
  let payload;
  try {
    payload = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(`MCP 返回不是合法 JSON：${errorMessage(error)}`);
  }
  const list = Array.isArray(payload) ? payload : [payload];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    if (item.id === targetId) return item;
  }
  return list.find((item) => item && typeof item === "object") ?? null;
}

function formatMcpToolResult(result) {
  if (!result || typeof result !== "object") return String(result ?? "");
  const chunks = [];
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "text" && typeof item.text === "string") {
        chunks.push(item.text);
      } else if (item.type === "image") {
        const bytes = typeof item.data === "string" ? item.data.length : 0;
        chunks.push(`[图片 ${item.mimeType ?? "image/png"}，base64 ${bytes} 字节]`);
      } else if (item.type === "audio") {
        const bytes = typeof item.data === "string" ? item.data.length : 0;
        chunks.push(`[音频 ${item.mimeType ?? "audio/wav"}，base64 ${bytes} 字节]`);
      } else if (item.type === "resource_link") {
        chunks.push(`[资源 ${item.name ?? item.uri ?? ""}]${item.uri ? " " + item.uri : ""}`);
      } else if (item.type === "resource" && item.resource) {
        const res = item.resource;
        if (typeof res.text === "string") chunks.push(res.text);
        else chunks.push(`[资源 ${res.uri ?? ""}${res.mimeType ? " " + res.mimeType : ""}]`);
      }
    }
  }
  if (!chunks.length && result.structuredContent !== undefined) {
    chunks.push(JSON.stringify(result.structuredContent));
  }
  if (!chunks.length) chunks.push(JSON.stringify(result));
  const text = chunks.join("\n");
  if (result.isError === true) throw new Error(text || "MCP 工具返回错误");
  return text;
}

function formatMcpResourceContents(result) {
  const contents = Array.isArray(result?.contents) ? result.contents : [];
  const chunks = [];
  for (const item of contents) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.text === "string") chunks.push(item.text);
    else if (typeof item.blob === "string") {
      chunks.push(`[二进制资源 ${item.uri ?? ""} ${item.mimeType ?? ""}，base64 ${item.blob.length} 字节]`);
    }
  }
  return chunks.join("\n");
}

class StdioMcpConnection {
  constructor(desc, opts) {
    this.desc = desc;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.log = opts.log ?? (() => {});
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.stderr = "";
    this.parser = null;
    this.child = null;
  }

  async start() {
    const env = { ...process.env };
    for (const [key, value] of Object.entries(this.desc.env ?? {})) {
      if (value !== undefined && value !== null) env[key] = String(value);
    }
    this.child = spawn(this.desc.command, this.desc.args ?? [], {
      cwd: this.desc.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child.on("error", (error) => this.failAll(new Error(`MCP stdio 启动失败：${errorMessage(error)}`)));
    this.child.on("exit", (code, signal) => {
      if (!this.closed) this.failAll(new Error(`MCP stdio 已退出（code=${code ?? "null"}, signal=${signal ?? "null"}）${this.stderr ? "：" + this.stderr.slice(-300) : ""}`));
    });
    this.child.stdin.on("error", (error) => this.log(`MCP stdio stdin 错误：${errorMessage(error)}`));
    const { createStdioJsonRpcParser } = await import("./acp-bridge.mjs");
    this.parser = createStdioJsonRpcParser(
      (message) => this.handleMessage(message),
      (error, raw) => this.log(`MCP stdio 解析失败：${errorMessage(error)} ${String(raw).slice(0, 120)}`),
    );
    this.child.stdout.on("data", (chunk) => this.parser.feed(chunk.toString("utf8")));
    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-4000);
    });
    await this.initialize();
  }

  handleMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(`MCP 错误 ${message.error.code ?? ""}: ${message.error.message ?? "unknown"}`));
      else pending.resolve(message.result);
      return;
    }
    if (typeof message.method === "string" && message.id !== undefined) {
      if (message.method === "ping") {
        this.write({ jsonrpc: "2.0", id: message.id, result: {} });
      } else {
        this.write({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: `MCP 客户端不支持服务端请求：${message.method}` },
        });
      }
    }
  }

  write(message) {
    if (this.closed || !this.child?.stdin?.writable) return;
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  request(method, params) {
    if (this.closed) return Promise.reject(new Error("MCP stdio 连接已关闭"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时：${method}（${this.timeoutMs}ms）`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  async initialize() {
    await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "xiaoluo-acp", version: "0.1.0" },
    });
    this.notify("notifications/initialized");
  }

  failAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("MCP stdio 连接已关闭"));
    if (this.child) {
      try {
        this.child.stdin.end();
      } catch (error) {
        this.log(`MCP stdio 关闭 stdin 失败：${errorMessage(error)}`);
      }
      try {
        this.child.kill();
      } catch (error) {
        this.log(`MCP stdio 终止子进程失败：${errorMessage(error)}`);
      }
    }
  }
}

class HttpMcpConnection {
  constructor(desc, opts) {
    this.desc = desc;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.log = opts.log ?? (() => {});
    this.nextId = 1;
    this.sessionId = null;
  }

  async start() {
    await this.initialize();
  }

  async post(message, expectResponse) {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.desc.headers ?? {}),
    };
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    const resp = await fetch(this.desc.url, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const sid = resp.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;
    if (!expectResponse) {
      const text = await resp.text();
      if (!resp.ok && resp.status !== 202) {
        throw new Error(`MCP HTTP ${resp.status}：${text.slice(0, 300)}`);
      }
      return null;
    }
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`MCP HTTP ${resp.status}：${text.slice(0, 300)}`);
    }
    const contentType = resp.headers.get("content-type") ?? "";
    const text = await resp.text();
    let payload = null;
    if (contentType.includes("text/event-stream")) {
      const messages = parseSseText(text);
      for (const item of messages) {
        if (!item.data) continue;
        let parsed;
        try {
          parsed = JSON.parse(item.data);
        } catch (error) {
          this.log(`MCP HTTP SSE 坏帧：${errorMessage(error)}`);
          continue;
        }
        const list = Array.isArray(parsed) ? parsed : [parsed];
        const hit = list.find((entry) => entry && entry.id === message.id);
        if (hit) {
          payload = hit;
          break;
        }
      }
    } else {
      payload = parseHttpJsonRpc(text, message.id);
    }
    if (!payload) throw new Error(`MCP HTTP 没有返回对应请求的响应（id=${message.id}）`);
    if (payload.error) {
      throw new Error(`MCP 错误 ${payload.error.code ?? ""}: ${payload.error.message ?? "unknown"}`);
    }
    return payload.result;
  }

  request(method, params) {
    const id = this.nextId++;
    return this.post({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }, true);
  }

  notify(method, params) {
    return this.post({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }, false);
  }

  async initialize() {
    await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "xiaoluo-acp", version: "0.1.0" },
    });
    await this.notify("notifications/initialized");
  }

  async close() {
    this.log("MCP HTTP 客户端已关闭（无持久连接）");
  }
}

class SseMcpConnection {
  constructor(desc, opts) {
    this.desc = desc;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.log = opts.log ?? (() => {});
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.endpointUrl = null;
    this.ctrl = new AbortController();
    this.endpointWaiters = [];
    this.streamPromise = null;
  }

  async start() {
    this.streamPromise = this.connectStream();
    await this.waitEndpoint();
    await this.initialize();
  }

  waitEndpoint() {
    if (this.endpointUrl) return Promise.resolve(this.endpointUrl);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP SSE 等待 endpoint 超时（${this.timeoutMs}ms）`)), this.timeoutMs);
      this.endpointWaiters.push({ resolve, reject, timer });
    });
  }

  settleEndpoint(error, url) {
    for (const waiter of this.endpointWaiters) {
      clearTimeout(waiter.timer);
      if (error) waiter.reject(error);
      else waiter.resolve(url);
    }
    this.endpointWaiters = [];
  }

  async connectStream() {
    try {
      const resp = await fetch(this.desc.url, {
        method: "GET",
        headers: { accept: "text/event-stream", ...(this.desc.headers ?? {}) },
        signal: this.ctrl.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`MCP SSE 连接失败：HTTP ${resp.status}`);
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
        let cut = buffer.indexOf("\n\n");
        while (cut >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          cut = buffer.indexOf("\n\n");
          const parsed = parseSseBlock(block);
          if (!parsed.data) continue;
          if (parsed.event === "endpoint") {
            this.endpointUrl = new URL(parsed.data.trim(), this.desc.url).toString();
            this.settleEndpoint(null, this.endpointUrl);
          } else {
            this.handleServerMessage(parsed.data);
          }
        }
      }
      if (!this.closed) this.failAll(new Error("MCP SSE 连接已关闭"));
    } catch (error) {
      if (this.closed) return;
      const err = new Error(`MCP SSE 连接异常：${errorMessage(error)}`);
      this.settleEndpoint(err);
      this.failAll(err);
    }
  }

  handleServerMessage(data) {
    let payload;
    try {
      payload = JSON.parse(data);
    } catch (error) {
      this.log(`MCP SSE 忽略坏消息：${errorMessage(error)}`);
      return;
    }
    const list = Array.isArray(payload) ? payload : [payload];
    for (const message of list) {
      if (!message || typeof message !== "object") continue;
      if (message.id !== undefined && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(`MCP 错误 ${message.error.code ?? ""}: ${message.error.message ?? "unknown"}`));
        else pending.resolve(message.result);
      } else if (typeof message.method === "string" && message.id !== undefined) {
        void this.post({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `MCP 客户端不支持服务端请求：${message.method}` } }).catch((error) => {
          this.log(`MCP SSE 回复服务端请求失败：${errorMessage(error)}`);
        });
      }
    }
  }

  async post(message) {
    if (this.closed) throw new Error("MCP SSE 连接已关闭");
    const endpoint = this.endpointUrl ?? (await this.waitEndpoint());
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.desc.headers ?? {}) },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`MCP SSE POST ${resp.status}：${text.slice(0, 300)}`);
    return text;
  }

  request(method, params) {
    if (this.closed) return Promise.reject(new Error("MCP SSE 连接已关闭"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时：${method}（${this.timeoutMs}ms）`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      void this.post({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }).catch((error) => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        clearTimeout(pending.timer);
        pending.reject(error);
      });
    });
  }

  notify(method, params) {
    return this.post({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  async initialize() {
    await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "xiaoluo-acp", version: "0.1.0" },
    });
    await this.notify("notifications/initialized");
  }

  failAll(error) {
    this.settleEndpoint(error);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("MCP SSE 连接已关闭"));
    this.ctrl.abort();
    if (this.streamPromise) {
      try {
        await this.streamPromise;
      } catch (error) {
        this.log(`MCP SSE 关闭流失败：${errorMessage(error)}`);
      }
    }
  }
}

function createConnection(desc, opts) {
  if (desc.type === "stdio") return new StdioMcpConnection(desc, opts);
  if (desc.type === "http") return new HttpMcpConnection(desc, opts);
  if (desc.type === "sse") return new SseMcpConnection(desc, opts);
  throw new Error(`不支持的 MCP 传输类型：${desc.type}`);
}

async function listAllTools(conn) {
  const tools = [];
  let cursor;
  for (let page = 0; page < 50; page += 1) {
    const result = cursor ? await conn.request("tools/list", { cursor }) : await conn.request("tools/list", {});
    if (Array.isArray(result?.tools)) {
      for (const tool of result.tools) {
        if (tool && typeof tool === "object") tools.push(tool);
      }
    }
    cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
    if (!cursor) break;
  }
  return tools;
}

export function qualifyMcpToolName(serverName, toolName) {
  return `mcp__${sanitizePart(serverName)}__${sanitizePart(toolName)}`;
}

/**
 * 连接一组 ACP mcpServers 描述符。
 * @param {Array<Record<string, unknown>>} servers
 * @param {{ timeoutMs?: number, log?: (message: string) => void }} [opts]
 */
export async function createMcpClientSet(servers = [], opts = {}) {
  const log = opts.log ?? (() => {});
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const connections = [];
  const toolMap = new Map();
  const tools = [];
  const errors = [];
  const normalized = Array.isArray(servers) ? servers : [];

  for (const raw of normalized) {
    const desc = normalizeType(raw);
    if (!desc) {
      const label = raw && typeof raw === "object" && raw.name ? String(raw.name) : "未命名服务器";
      errors.push({ server: label, error: "MCP 服务器描述不合法（缺少 command 或合法的 url/type）" });
      log(`跳过不合法的 MCP 服务器：${label}`);
      continue;
    }
    let conn = null;
    try {
      conn = createConnection(desc, { timeoutMs, log });
      await conn.start();
      const listed = await listAllTools(conn);
      conn.tools = listed;
      for (const tool of listed) {
        if (typeof tool?.name !== "string" || !tool.name.trim()) continue;
        const publicName = makePublicToolName(desc.name, tool.name.trim(), toolMap);
        toolMap.set(publicName, { conn, rawName: tool.name.trim(), serverName: desc.name });
        tools.push({
          name: publicName,
          description: typeof tool.description === "string" ? tool.description : "",
          ...(tool.inputSchema && typeof tool.inputSchema === "object" ? { inputSchema: tool.inputSchema } : {}),
        });
      }
      connections.push({ desc, conn, toolCount: listed.length });
    } catch (error) {
      const message = errorMessage(error);
      errors.push({ server: desc.name, error: message });
      log(`MCP 服务器连接失败（${desc.name}/${desc.type}）：${message}`);
      if (conn) {
        try {
          await conn.close();
        } catch (closeError) {
          log(`关闭失败的 MCP 连接时出错（${desc.name}）：${errorMessage(closeError)}`);
        }
      }
    }
  }

  async function callTool(qualifiedName, args = {}) {
    const entry = toolMap.get(String(qualifiedName ?? ""));
    if (!entry) throw new Error(`MCP 工具不存在：${qualifiedName}`);
    const result = await entry.conn.request("tools/call", {
      name: entry.rawName,
      arguments: args && typeof args === "object" ? args : {},
    });
    return formatMcpToolResult(result);
  }

  async function listResources() {
    const all = [];
    for (const item of connections) {
      try {
        const result = await item.conn.request("resources/list", {});
        for (const resource of Array.isArray(result?.resources) ? result.resources : []) {
          if (!resource || typeof resource !== "object" || typeof resource.uri !== "string") continue;
          all.push({
            server: item.desc.name,
            uri: resource.uri,
            name: typeof resource.name === "string" ? resource.name : resource.uri,
            ...(typeof resource.description === "string" ? { description: resource.description } : {}),
            ...(typeof resource.mimeType === "string" ? { mimeType: resource.mimeType } : {}),
          });
        }
      } catch (error) {
        log(`MCP resources/list 失败（${item.desc.name}）：${errorMessage(error)}`);
      }
    }
    return all;
  }

  async function readResource(uri, server) {
    const target = String(uri ?? "").trim();
    if (!target) throw new Error("MCP 资源 uri 必填");
    const candidates = connections.filter((item) => !server || item.desc.name === String(server));
    let lastError = null;
    for (const item of candidates) {
      try {
        const result = await item.conn.request("resources/read", { uri: target });
        return formatMcpResourceContents(result);
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(lastError ? errorMessage(lastError) : `没有找到 MCP 资源所属服务器：${server ?? target}`);
  }

  async function close() {
    for (const item of connections) {
      try {
        await item.conn.close();
      } catch (error) {
        log(`关闭 MCP 服务器失败（${item.desc.name}）：${errorMessage(error)}`);
      }
    }
    connections.length = 0;
    toolMap.clear();
    tools.length = 0;
  }

  return {
    tools,
    servers: connections.map((item) => ({ name: item.desc.name, type: item.desc.type, toolCount: item.toolCount })),
    errors,
    callTool,
    listResources,
    readResource,
    close,
  };
}