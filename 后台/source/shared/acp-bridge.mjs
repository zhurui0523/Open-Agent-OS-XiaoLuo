// acp-bridge —— 小逻 App Server 的 ACP（Agent Client Protocol）映射与 stdio 帧解析
// 纯函数模块，可单测；scripts/agent-server-stdio.mjs 负责真正的 stdin/stdout 与 HTTP/SSE 桥接。

export const ACP_PROTOCOL_VERSION = 1;

export const ACP_METHODS = new Set([
  "initialize",
  "session/new",
  "session/load",
  "session/prompt",
  "session/cancel",
]);

export function isAcpMethod(method) {
  return ACP_METHODS.has(String(method ?? ""));
}

/** ACP initialize 返回能力声明 */
export function acpInitializeResult(input = {}) {
  return {
    protocolVersion:
      typeof input.protocolVersion === "number" ? input.protocolVersion : ACP_PROTOCOL_VERSION,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true, audio: true, embeddedContext: true },
      // ACP 内置 MCP 客户端支持 stdio（基线）以及 HTTP / 旧版 SSE 两种远程传输
      mcpCapabilities: { http: true, sse: true },
    },
    agentInfo: { name: "xiaoluo-agent-os", title: "小逻 AI Agent OS", version: "0.1.0" },
    authMethods: [],
  };
}

/** 把 ACP prompt 内容数组转为小逻 turn/start 的文本 */
export function acpPromptToText(prompt) {
  const parts = Array.isArray(prompt) ? prompt : [];
  const lines = [];
  for (const item of parts) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
      lines.push(item.text);
    } else if (item.type === "resource_link") {
      const label = item.title || item.uri || item.url || "";
      if (label) lines.push(`[资源] ${label}${item.uri ? " " + item.uri : ""}`);
    } else if (item.type === "resource" && item.resource?.text) {
      lines.push(String(item.resource.text));
    }
  }
  return lines.join("\n");
}

/** 把 ACP prompt 里的图片块提取成小逻 turn/start 的 images（data URL） */
export function acpPromptImages(prompt) {
  const parts = Array.isArray(prompt) ? prompt : [];
  const images = [];
  for (const item of parts) {
    if (!item || typeof item !== "object" || item.type !== "image") continue;
    const mimeType = typeof item.mimeType === "string" ? item.mimeType.trim() : "";
    const data = typeof item.data === "string" ? item.data.trim() : "";
    if (!mimeType || !data) continue;
    images.push({
      mimeType,
      dataUrl: data.startsWith("data:") ? data : `data:${mimeType};base64,${data}`,
    });
  }
  return images;
}

/** 把 ACP prompt 里的音频块提取成小逻 turn/start 的 audio（data URL） */
export function acpPromptAudio(prompt) {
  const parts = Array.isArray(prompt) ? prompt : [];
  const audio = [];
  for (const item of parts) {
    if (!item || typeof item !== "object" || item.type !== "audio") continue;
    const mimeType = typeof item.mimeType === "string" ? item.mimeType.trim() : "";
    const data = typeof item.data === "string" ? item.data.trim() : "";
    if (!mimeType || !data) continue;
    audio.push({
      mimeType,
      dataUrl: data.startsWith("data:") ? data : `data:${mimeType};base64,${data}`,
    });
  }
  return audio;
}

/** ACP session/new 参数 → 小逻 thread/start 参数 */
export function acpSessionNewToThreadStart(params = {}, context = {}) {
  const sessionId =
    typeof params.sessionId === "string" && params.sessionId.trim()
      ? params.sessionId.trim()
      : context.sessionId || "acp-" + (context.randomId?.() ?? Date.now().toString(36));
  const model =
    typeof params.model === "string" && params.model.trim()
      ? params.model.trim()
      : context.defaultModel || "default";
  const canvasId =
    typeof params.canvasId === "string" && params.canvasId.trim()
      ? params.canvasId.trim()
      : "acp-canvas-" + sessionId;
  return {
    sessionId,
    rpc: {
      method: "thread/start",
      params: {
        conversationId: sessionId,
        model,
        canvasId,
        ...(typeof params.cwd === "string" && params.cwd ? { cwd: params.cwd } : {}),
      },
    },
  };
}

/** ACP session/prompt 参数 → 小逻 turn/start 参数（文本 + 图片 + 音频） */
export function acpPromptToTurnStart(params = {}) {
  const conversationId =
    typeof params.sessionId === "string" && params.sessionId.trim() ? params.sessionId.trim() : "";
  const text = acpPromptToText(params.prompt);
  const images = acpPromptImages(params.prompt);
  const audio = acpPromptAudio(params.prompt);
  return {
    conversationId,
    text,
    ...(images.length ? { images } : {}),
    ...(audio.length ? { audio } : {}),
  };
}

function toolStatusOf(kind) {
  const k = String(kind ?? "").toLowerCase();
  if (k.includes("result") || k.includes("success") || k.includes("done")) return "completed";
  if (k.includes("error") || k.includes("fail")) return "failed";
  return "in_progress";
}

/** 小逻 event/* 或 ACP 语义 → ACP session/update 通知体（数组，可能为空） */
export function agentEventToAcpUpdates(event) {
  if (!event || typeof event !== "object") return [];
  const method = event.method;
  const sessionId = String(event.conversationId ?? "");
  if (method === "event/stream" && event.phase === "delta" && typeof event.text === "string" && event.text) {
    return [
      {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: event.text },
        },
      },
    ];
  }
  if (method === "event/ui") {
    const kind = String(event.kind ?? "");
    const isTool = /tool|command|plan|step|artifact/i.test(kind) || Boolean(event.meta?.tool);
    if (isTool) {
      const toolCallId = String(event.id ?? event.meta?.toolCallId ?? event.meta?.tool ?? "tool");
      return [
        {
          sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId,
            title: String(event.content ?? "").slice(0, 200),
            kind: String(event.meta?.tool ?? kind ?? "other"),
            status: toolStatusOf(kind),
            rawInput: event.meta ?? undefined,
          },
        },
      ];
    }
    if (kind === "assistant" || kind === "message" || kind === "final") {
      return [
        {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: String(event.content ?? "") },
          },
        },
      ];
    }
    return [];
  }
  if (method === "event/approval") {
    return [
      {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: String(event.approvalId ?? "approval"),
          title: `${event.action ?? "操作"}：${String(event.subject ?? "").slice(0, 160)}`,
          status: "pending",
          rawInput: { reasons: event.reasons ?? [] },
        },
      },
    ];
  }
  if (method === "event/error") {
    return [
      {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "\n[错误] " + String(event.message ?? event.error ?? "Agent 失败") },
        },
      },
    ];
  }
  return [];
}

/**
 * 小逻 event/approval → ACP 反向请求 session/request_permission。
 * stdio 宿主收到这个请求后把它写给客户端；客户端回 outcome 再转成 approval/decide。
 */
export function acpPermissionRequest({ sessionId, approvalId, event = {}, requestId } = {}) {
  const action = String(event.action ?? "执行操作").trim() || "执行操作";
  const subject = String(event.subject ?? "").slice(0, 200);
  const reasons = Array.isArray(event.reasons) ? event.reasons : [];
  return {
    jsonrpc: "2.0",
    id: requestId ?? `perm-${approvalId ?? "approval"}`,
    method: "session/request_permission",
    params: {
      sessionId: String(sessionId ?? ""),
      toolCall: {
        toolCallId: String(approvalId ?? "approval"),
        title: `${action}：${subject}`,
        kind: String(event.scope ?? "command"),
        status: "pending",
        rawInput: { reasons, approvalId: approvalId ?? null },
      },
      options: [
        { optionId: "allow_once", name: "允许一次", kind: "allow_once" },
        { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
      ],
    },
  };
}

/** 客户端对 session/request_permission 的应答 → 是否批准（只认 selected + allow*） */
export function acpPermissionDecision(response) {
  const outcome = response?.result?.outcome;
  if (!outcome || outcome.outcome !== "selected") return false;
  return String(outcome.optionId ?? "").startsWith("allow");
}

/** ACP turn 结束理由映射 */
export function acpStopReason(outcome) {
  if (!outcome) return "end_turn";
  if (outcome.interrupted || outcome.stopped) return "cancelled";
  if (outcome.budgetExhausted) return "max_tokens";
  return "end_turn";
}

/** 构造 ACP JSON-RPC 错误 */
export function acpError(id, code, message, data) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  };
}

/**
 * stdio 帧解析器：默认 NDJSON（每行一条 JSON-RPC），兼容 `Content-Length` LSP 风格帧。
 * 返回 feed(chunk) 与 flush()，解析失败通过 onParseError 报错不崩溃。
 */
export function createStdioJsonRpcParser(onMessage, onParseError) {
  let buffer = "";
  let pendingBytes = null;
  const tryConsume = () => {
    for (;;) {
      if (pendingBytes !== null) {
        if (buffer.length < pendingBytes) return;
        const body = buffer.slice(0, pendingBytes);
        buffer = buffer.slice(pendingBytes);
        pendingBytes = null;
        try {
          onMessage(JSON.parse(body));
        } catch (error) {
          onParseError?.(error, body);
        }
        continue;
      }
      // 去掉帧间空白
      buffer = buffer.replace(/^[\r\n]+/, "");
      if (!buffer) return;
      if (/^Content-Length:/i.test(buffer)) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        const altEnd = buffer.indexOf("\n\n");
        const end = headerEnd >= 0 ? headerEnd + 4 : altEnd >= 0 ? altEnd + 2 : -1;
        if (end < 0) return;
        const header = buffer.slice(0, end);
        const m = header.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          const lineEnd = buffer.indexOf("\n");
          buffer = buffer.slice(lineEnd + 1);
          continue;
        }
        pendingBytes = Number(m[1]);
        buffer = buffer.slice(end);
        continue;
      }
      const nl = buffer.indexOf("\n");
      if (nl < 0) return;
      const line = buffer.slice(0, nl).replace(/\r$/, "").trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line));
      } catch (error) {
        onParseError?.(error, line);
      }
    }
  };
  return {
    feed(chunk) {
      buffer += String(chunk ?? "");
      tryConsume();
    },
    flush() {
      // 最后一行可能没有换行
      const line = buffer.trim();
      buffer = "";
      if (line) {
        try {
          onMessage(JSON.parse(line));
        } catch (error) {
          onParseError?.(error, line);
        }
      }
    },
  };
}