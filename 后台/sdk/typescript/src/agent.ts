/**
 * Agent Session SDK（P2-12）：面向第三方 / 新服务器的 App Server 客户端。
 *
 * 与后台 `agent-server` 的 JSON-RPC 协议（/api/v2/brain/agent）对话：
 *   - POST JSON-RPC：thread/start、turn/start 等方法
 *   - GET SSE：event/ui、event/stream、event/turn、event/approval、event/tool-request
 *
 * 只依赖标准 fetch / AbortController，Node 20+ 与浏览器通用；不引入服务端内核代码。
 * 鉴权通过 headers 传入（Cookie / Authorization / 反向代理令牌均可）。
 */

export interface AgentSessionOptions {
  /** 服务基址，例如 http://127.0.0.1:3000；留空走同源 */
  baseUrl?: string;
  /** 请求头（静态或每次请求动态生成） */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  fetchImpl?: typeof fetch;
  /** 全量事件回调（UI 卡片、逐字流、回合边界都从这里来） */
  onEvent?: (event: AgentRpcEvent) => void;
  /** 审批回调：不接则一律拒绝（安全默认） */
  onApproval?: (event: AgentApprovalEvent) => boolean | Promise<boolean>;
  /** 宿主代跑反向工具（不接则回执不支持） */
  onHostTool?: (event: AgentHostToolEvent) => unknown | Promise<unknown>;
  /** 流断开时的通知 */
  onStreamError?: (error: Error) => void;
}

export interface AgentRpcEvent {
  method: string;
  conversationId: string;
  seq: number;
  phase?: string;
  outcome?: AgentTurnOutcome | null;
  [key: string]: unknown;
}

export interface AgentApprovalEvent extends AgentRpcEvent {
  method: "event/approval";
  approvalId: string;
  scope: string;
  subject: string;
  action: string;
  reasons: string[];
}

export interface AgentHostToolEvent extends AgentRpcEvent {
  method: "event/tool-request";
  requestId: string;
  port: string;
  call: string;
  args: unknown[];
}

export interface AgentTurnOutcome {
  usedTokens: number;
  steps: number;
  interrupted?: boolean;
  stopped?: boolean;
  budgetExhausted?: boolean;
  closedBy?: string;
  progressed?: boolean;
}

export class AgentSessionError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "AgentSessionError";
    this.code = code;
  }
}

export interface ThreadStartInput {
  conversationId: string;
  model: string;
  canvasId: string;
  capabilityCatalog?: string;
  localExecution?: boolean;
  systemPrompt?: string;
  hostTools?: string[];
  hostModelVision?: boolean;
  mcpTools?: Array<Record<string, unknown>>;
  permissionMode?: "default" | "auto" | "full";
}

export class AgentSessionClient {
  private readonly base: string;
  private readonly doFetch: typeof fetch;
  private readonly onEvent?: (event: AgentRpcEvent) => void;
  private readonly onApproval?: (event: AgentApprovalEvent) => boolean | Promise<boolean>;
  private readonly onHostTool?: (event: AgentHostToolEvent) => unknown | Promise<unknown>;
  private readonly onStreamError?: (error: Error) => void;
  private requestSeq = 0;
  private readonly waitingTurns = new Map<string, (outcome: AgentTurnOutcome | null) => void>();

  constructor(private readonly opts: AgentSessionOptions = {}) {
    this.base = (opts.baseUrl ?? "").replace(/\/+$/, "");
    this.doFetch = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.onEvent = opts.onEvent;
    this.onApproval = opts.onApproval;
    this.onHostTool = opts.onHostTool;
    this.onStreamError = opts.onStreamError;
  }

  private async headers(): Promise<Record<string, string>> {
    const raw = this.opts.headers;
    const extra = typeof raw === "function" ? await raw() : raw ?? {};
    return { "content-type": "application/json", ...extra };
  }

  /** 发送一条 JSON-RPC 请求；失败抛 AgentSessionError（带协议错误码） */
  async call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    this.requestSeq += 1;
    const body = {
      jsonrpc: "2.0",
      id: "sdk-" + this.requestSeq + "-" + Date.now().toString(36),
      method,
      ...(params === undefined ? {} : { params }),
    };
    const resp = await this.doFetch(this.base + "/api/v2/brain/agent", {
      method: "POST",
      headers: await this.headers(),
      body: JSON.stringify(body),
      credentials: "include",
    });
    const text = await resp.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new AgentSessionError(resp.status || -1, `服务返回非 JSON（HTTP ${resp.status}）：${text.slice(0, 200)}`);
    }
    const error = parsed.error as { code?: number; message?: string } | undefined;
    if (error) throw new AgentSessionError(Number(error.code ?? resp.status ?? -1), String(error.message ?? "RPC 失败"));
    return parsed.result as T;
  }

  threadStart(input: ThreadStartInput): Promise<Record<string, unknown>> {
    return this.call("thread/start", { ...input });
  }

  threadResume(input: ThreadStartInput & { snapshot: Record<string, unknown> }): Promise<Record<string, unknown>> {
    return this.call("thread/resume", { ...input });
  }

  threadRead(conversationId: string): Promise<Record<string, unknown>> {
    return this.call("thread/read", { conversationId });
  }

  turnStart(conversationId: string, text: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.call("turn/start", { conversationId, text, ...extra });
  }

  turnSteer(conversationId: string, text: string): Promise<Record<string, unknown>> {
    return this.call("turn/steer", { conversationId, text });
  }

  turnInterrupt(conversationId: string): Promise<Record<string, unknown>> {
    return this.call("turn/interrupt", { conversationId });
  }

  /** 订阅一条线程的 SSE 事件流；返回取消函数 */
  subscribe(conversationId: string, since = 0): () => void {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const headers = await this.headers();
        const resp = await this.doFetch(
          this.base +
            "/api/v2/brain/agent?conversationId=" +
            encodeURIComponent(conversationId) +
            "&since=" +
            encodeURIComponent(String(since)),
          { method: "GET", headers: { ...headers, accept: "text/event-stream" }, credentials: "include", signal: ctrl.signal },
        );
        if (!resp.ok || !resp.body) throw new Error("事件流连不上（HTTP " + resp.status + "）");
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
              const note = JSON.parse(data) as { params?: AgentRpcEvent };
              if (note.params && typeof note.params.seq === "number") this.dispatch(note.params);
            } catch {
              /* 忽略坏帧，连接继续 */
            }
          }
        }
      } catch (error) {
        if (!ctrl.signal.aborted) {
          this.onStreamError?.(error instanceof Error ? error : new Error(String(error)));
        }
      }
    })();
    return () => ctrl.abort();
  }

  private dispatch(event: AgentRpcEvent): void {
    if (event.method === "event/turn" && event.phase === "ended") {
      this.waitingTurns.get(event.conversationId)?.(event.outcome ?? null);
      this.waitingTurns.delete(event.conversationId);
    }
    if (event.method === "event/error") {
      this.waitingTurns.get(event.conversationId)?.(null);
      this.waitingTurns.delete(event.conversationId);
    }
    this.onEvent?.(event);
    if (event.method === "event/approval") void this.answerApproval(event as AgentApprovalEvent);
    if (event.method === "event/tool-request") void this.answerHostTool(event as AgentHostToolEvent);
  }

  private async answerApproval(event: AgentApprovalEvent): Promise<void> {
    let approved = false;
    if (this.onApproval) {
      try {
        approved = await this.onApproval(event);
      } catch {
        approved = false;
      }
    }
    await this.call("approval/decide", { conversationId: event.conversationId, approvalId: event.approvalId, approved }).catch(() => undefined);
  }

  private async answerHostTool(event: AgentHostToolEvent): Promise<void> {
    let reply: { ok: boolean; result?: unknown; error?: string };
    if (!this.onHostTool) {
      reply = { ok: false, error: "SDK 宿主未实现 onHostTool" };
    } else {
      try {
        reply = { ok: true, result: await this.onHostTool(event) };
      } catch (error) {
        reply = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    await this.call("tool/decide", { conversationId: event.conversationId, requestId: event.requestId, ...reply }).catch(() => undefined);
  }

  /** 起一轮并等待结束（若已有回合在跑则自动改为 steer） */
  async runTurn(conversationId: string, text: string, extra: Record<string, unknown> = {}): Promise<AgentTurnOutcome | null> {
    const unsubscribe = this.subscribe(conversationId);
    const settled = new Promise<AgentTurnOutcome | null>((resolve) => {
      this.waitingTurns.set(conversationId, resolve);
    });
    try {
      try {
        await this.turnStart(conversationId, text, extra);
      } catch (error) {
        if (error instanceof AgentSessionError && error.code === -32011) {
          await this.turnSteer(conversationId, text);
        } else {
          throw error;
        }
      }
      return await settled;
    } finally {
      this.waitingTurns.delete(conversationId);
      unsubscribe();
    }
  }
}