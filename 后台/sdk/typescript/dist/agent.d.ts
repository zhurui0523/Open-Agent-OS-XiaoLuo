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
export declare class AgentSessionError extends Error {
    readonly code: number;
    constructor(code: number, message: string);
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
export declare class AgentSessionClient {
    private readonly opts;
    private readonly base;
    private readonly doFetch;
    private readonly onEvent?;
    private readonly onApproval?;
    private readonly onHostTool?;
    private readonly onStreamError?;
    private requestSeq;
    private readonly waitingTurns;
    constructor(opts?: AgentSessionOptions);
    private headers;
    /** 发送一条 JSON-RPC 请求；失败抛 AgentSessionError（带协议错误码） */
    call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
    threadStart(input: ThreadStartInput): Promise<Record<string, unknown>>;
    threadResume(input: ThreadStartInput & {
        snapshot: Record<string, unknown>;
    }): Promise<Record<string, unknown>>;
    threadRead(conversationId: string): Promise<Record<string, unknown>>;
    turnStart(conversationId: string, text: string, extra?: Record<string, unknown>): Promise<Record<string, unknown>>;
    turnSteer(conversationId: string, text: string): Promise<Record<string, unknown>>;
    turnInterrupt(conversationId: string): Promise<Record<string, unknown>>;
    /** 订阅一条线程的 SSE 事件流；返回取消函数 */
    subscribe(conversationId: string, since?: number): () => void;
    private dispatch;
    private answerApproval;
    private answerHostTool;
    /** 起一轮并等待结束（若已有回合在跑则自动改为 steer） */
    runTurn(conversationId: string, text: string, extra?: Record<string, unknown>): Promise<AgentTurnOutcome | null>;
}
