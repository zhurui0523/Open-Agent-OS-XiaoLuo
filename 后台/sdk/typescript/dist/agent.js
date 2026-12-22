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
export class AgentSessionError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = "AgentSessionError";
        this.code = code;
    }
}
export class AgentSessionClient {
    opts;
    base;
    doFetch;
    onEvent;
    onApproval;
    onHostTool;
    onStreamError;
    requestSeq = 0;
    waitingTurns = new Map();
    constructor(opts = {}) {
        this.opts = opts;
        this.base = (opts.baseUrl ?? "").replace(/\/+$/, "");
        this.doFetch = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
        this.onEvent = opts.onEvent;
        this.onApproval = opts.onApproval;
        this.onHostTool = opts.onHostTool;
        this.onStreamError = opts.onStreamError;
    }
    async headers() {
        const raw = this.opts.headers;
        const extra = typeof raw === "function" ? await raw() : raw ?? {};
        return { "content-type": "application/json", ...extra };
    }
    /** 发送一条 JSON-RPC 请求；失败抛 AgentSessionError（带协议错误码） */
    async call(method, params) {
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
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            throw new AgentSessionError(resp.status || -1, `服务返回非 JSON（HTTP ${resp.status}）：${text.slice(0, 200)}`);
        }
        const error = parsed.error;
        if (error)
            throw new AgentSessionError(Number(error.code ?? resp.status ?? -1), String(error.message ?? "RPC 失败"));
        return parsed.result;
    }
    threadStart(input) {
        return this.call("thread/start", { ...input });
    }
    threadResume(input) {
        return this.call("thread/resume", { ...input });
    }
    threadRead(conversationId) {
        return this.call("thread/read", { conversationId });
    }
    turnStart(conversationId, text, extra = {}) {
        return this.call("turn/start", { conversationId, text, ...extra });
    }
    turnSteer(conversationId, text) {
        return this.call("turn/steer", { conversationId, text });
    }
    turnInterrupt(conversationId) {
        return this.call("turn/interrupt", { conversationId });
    }
    /** 订阅一条线程的 SSE 事件流；返回取消函数 */
    subscribe(conversationId, since = 0) {
        const ctrl = new AbortController();
        void (async () => {
            try {
                const headers = await this.headers();
                const resp = await this.doFetch(this.base +
                    "/api/v2/brain/agent?conversationId=" +
                    encodeURIComponent(conversationId) +
                    "&since=" +
                    encodeURIComponent(String(since)), { method: "GET", headers: { ...headers, accept: "text/event-stream" }, credentials: "include", signal: ctrl.signal });
                if (!resp.ok || !resp.body)
                    throw new Error("事件流连不上（HTTP " + resp.status + "）");
                const reader = resp.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done)
                        break;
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
                        if (!data)
                            continue;
                        try {
                            const note = JSON.parse(data);
                            if (note.params && typeof note.params.seq === "number")
                                this.dispatch(note.params);
                        }
                        catch {
                            /* 忽略坏帧，连接继续 */
                        }
                    }
                }
            }
            catch (error) {
                if (!ctrl.signal.aborted) {
                    this.onStreamError?.(error instanceof Error ? error : new Error(String(error)));
                }
            }
        })();
        return () => ctrl.abort();
    }
    dispatch(event) {
        if (event.method === "event/turn" && event.phase === "ended") {
            this.waitingTurns.get(event.conversationId)?.(event.outcome ?? null);
            this.waitingTurns.delete(event.conversationId);
        }
        if (event.method === "event/error") {
            this.waitingTurns.get(event.conversationId)?.(null);
            this.waitingTurns.delete(event.conversationId);
        }
        this.onEvent?.(event);
        if (event.method === "event/approval")
            void this.answerApproval(event);
        if (event.method === "event/tool-request")
            void this.answerHostTool(event);
    }
    async answerApproval(event) {
        let approved = false;
        if (this.onApproval) {
            try {
                approved = await this.onApproval(event);
            }
            catch {
                approved = false;
            }
        }
        await this.call("approval/decide", { conversationId: event.conversationId, approvalId: event.approvalId, approved }).catch(() => undefined);
    }
    async answerHostTool(event) {
        let reply;
        if (!this.onHostTool) {
            reply = { ok: false, error: "SDK 宿主未实现 onHostTool" };
        }
        else {
            try {
                reply = { ok: true, result: await this.onHostTool(event) };
            }
            catch (error) {
                reply = { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
        }
        await this.call("tool/decide", { conversationId: event.conversationId, requestId: event.requestId, ...reply }).catch(() => undefined);
    }
    /** 起一轮并等待结束（若已有回合在跑则自动改为 steer） */
    async runTurn(conversationId, text, extra = {}) {
        const unsubscribe = this.subscribe(conversationId);
        const settled = new Promise((resolve) => {
            this.waitingTurns.set(conversationId, resolve);
        });
        try {
            try {
                await this.turnStart(conversationId, text, extra);
            }
            catch (error) {
                if (error instanceof AgentSessionError && error.code === -32011) {
                    await this.turnSteer(conversationId, text);
                }
                else {
                    throw error;
                }
            }
            return await settled;
        }
        finally {
            this.waitingTurns.delete(conversationId);
            unsubscribe();
        }
    }
}
