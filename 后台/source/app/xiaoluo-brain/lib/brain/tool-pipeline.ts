/**
 * 统一工具执行管线（学 DSH core/tools/pipeline + Codex tools 边界）
 *
 * 顺序固定：validate → pre → approve → guard → execute → post → settle。
 *  - 所有工具（内置 / MCP / 插件 / 本地 AI）都走同一条管线
 *  - 支持 AbortSignal、超时、结构化错误 ToolPipelineError
 *  - 每个阶段可观测（onStage），失败能定位到阶段与错误码
 *  - 旧调用方只传 before/execute/after 仍完全兼容
 */

export type ToolPipelineStage =
  | "validate"
  | "pre"
  | "approve"
  | "guard"
  | "execute"
  | "post"
  | "settle";

export type ToolErrorCode =
  | "TOOL_INVALID"
  | "TOOL_BLOCKED"
  | "TOOL_ABORTED"
  | "TOOL_TIMEOUT"
  | "TOOL_EXEC_FAILED"
  | "TOOL_POST_FAILED";

export class ToolPipelineError extends Error {
  readonly code: ToolErrorCode;
  readonly stage: ToolPipelineStage;
  readonly retryable: boolean;
  readonly details?: unknown;

  constructor(
    code: ToolErrorCode,
    message: string,
    stage: ToolPipelineStage,
    options?: { retryable?: boolean; details?: unknown; cause?: unknown },
  ) {
    super(message);
    this.name = "ToolPipelineError";
    this.code = code;
    this.stage = stage;
    this.retryable = options?.retryable ?? false;
    this.details = options?.details;
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export type PipelineBeforeResult<T> =
  | { blocked: true; result: T }
  | { blocked: false; result?: T }
  | void;

export type PipelineDecision<T> = PipelineBeforeResult<T>;

export interface ToolPipelineOptions<T> {
  /** 工具名，用于错误定位与日志 */
  name: string;
  /** 外部取消信号（优先于 isAborted） */
  signal?: AbortSignal;
  /** 是否已中止（兼容旧调用） */
  isAborted?: () => boolean;
  /** 中止时的占位结果 */
  abortedResult: () => T;
  /** 1. 入参校验：抛错或返回 blocked */
  validate?: (context: { name: string }) => void | PipelineDecision<T> | Promise<void | PipelineDecision<T>>;
  /** 2. 前置钩子（旧 before 别名，二者任选或同时，先 validate 后 pre→before） */
  pre?: () => Promise<PipelineDecision<T>> | PipelineDecision<T>;
  before?: () => Promise<PipelineDecision<T>> | PipelineDecision<T>;
  /** 3. 审批闸门：拒绝时可返回 blocked；不提供则视为通过 */
  approve?: () => Promise<PipelineDecision<T>> | PipelineDecision<T>;
  /** 4. 守卫（参数/路径/沙箱二次检查） */
  guard?: () => Promise<PipelineDecision<T>> | PipelineDecision<T>;
  /** 5. 核心执行 */
  execute: () => Promise<T>;
  /** 6. 后置处理：可追加验收提示或改写结果 */
  post?: (result: T) => Promise<T> | T;
  /** 旧 after 别名（与 post 同时提供时依次执行） */
  after?: (result: T) => Promise<T> | T;
  /** 7. 结果结算：统一收口（日志/指标/结果整形） */
  settle?: (result: T) => Promise<T> | T;
  /** 单阶段/整条管线超时（毫秒）；0/缺省不限制 */
  timeoutMs?: number;
  /** 阶段观测回调（用于 trace，不影响主流程） */
  onStage?: (stage: ToolPipelineStage, durationMs: number) => void;
}

function isAborted(options: { signal?: AbortSignal; isAborted?: () => boolean }): boolean {
  return Boolean(options.signal?.aborted) || Boolean(options.isAborted?.());
}

function normalizeError(error: unknown, stage: ToolPipelineStage, name: string): ToolPipelineError {
  if (error instanceof ToolPipelineError) return error;
  return new ToolPipelineError(
    stage === "execute" ? "TOOL_EXEC_FAILED" : stage === "post" || stage === "settle" ? "TOOL_POST_FAILED" : "TOOL_INVALID",
    `工具 ${name} 在 ${stage} 阶段失败：${error instanceof Error ? error.message : String(error)}`,
    stage,
    { cause: error, retryable: stage === "execute" },
  );
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number | undefined, onTimeout: () => ToolPipelineError): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function runToolPipeline<T>(options: ToolPipelineOptions<T>): Promise<T> {
  const aborted = () => isAborted(options);
  const observe = async <R>(stage: ToolPipelineStage, task: () => Promise<R>): Promise<R> => {
    const startedAt = Date.now();
    try {
      return await task();
    } finally {
      try {
        options.onStage?.(stage, Date.now() - startedAt);
      } catch {
        /* 观测失败不影响工具执行 */
      }
    }
  };

  const run = async (): Promise<T> => {
    if (aborted()) return options.abortedResult();

    const blockedBy = (decision: PipelineDecision<T> | void): T | null =>
      decision && decision.blocked ? decision.result : null;

    // 1. validate
    if (options.validate) {
      try {
        const decision = await observe("validate", async () => options.validate!({ name: options.name }));
        const blocked = blockedBy(decision);
        if (blocked !== null) return blocked;
      } catch (error) {
        throw normalizeError(error, "validate", options.name);
      }
    }
    if (aborted()) return options.abortedResult();

    // 2. pre / before
    for (const [stage, hook] of [
      ["pre", options.pre],
      ["pre", options.before],
    ] as Array<[ToolPipelineStage, (() => Promise<PipelineDecision<T>> | PipelineDecision<T>) | undefined]>) {
      if (!hook) continue;
      try {
        const decision = await observe(stage, async () => hook());
        const blocked = blockedBy(decision);
        if (blocked !== null) return blocked;
      } catch (error) {
        throw normalizeError(error, "pre", options.name);
      }
      if (aborted()) return options.abortedResult();
    }

    // 3. approve
    if (options.approve) {
      try {
        const decision = await observe("approve", async () => options.approve!());
        const blocked = blockedBy(decision);
        if (blocked !== null) return blocked;
      } catch (error) {
        throw normalizeError(error, "approve", options.name);
      }
      if (aborted()) return options.abortedResult();
    }

    // 4. guard
    if (options.guard) {
      try {
        const decision = await observe("guard", async () => options.guard!());
        const blocked = blockedBy(decision);
        if (blocked !== null) return blocked;
      } catch (error) {
        throw normalizeError(error, "guard", options.name);
      }
      if (aborted()) return options.abortedResult();
    }

    // 5. execute（超时 / 中止 / 异常都转为结构化错误或中止占位）
    let result: T;
    try {
      result = await observe("execute", () =>
        withTimeout(
          Promise.resolve().then(() => options.execute()),
          options.timeoutMs,
          () =>
            new ToolPipelineError(
              "TOOL_TIMEOUT",
              `工具 ${options.name} 在 execute 阶段超时（${options.timeoutMs}ms）`,
              "execute",
              { retryable: true },
            ),
        ),
      );
    } catch (error) {
      if (error instanceof ToolPipelineError && error.code === "TOOL_TIMEOUT") throw error;
      if (aborted()) return options.abortedResult();
      throw normalizeError(error, "execute", options.name);
    }
    if (aborted()) return options.abortedResult();

    // 6. post / after
    for (const [stage, hook] of [
      ["post", options.post],
      ["post", options.after],
    ] as Array<[ToolPipelineStage, ((value: T) => Promise<T> | T) | undefined]>) {
      if (!hook) continue;
      try {
        result = await observe(stage, async () => hook(result));
      } catch (error) {
        throw normalizeError(error, "post", options.name);
      }
    }

    // 7. settle
    if (options.settle) {
      try {
        result = await observe("settle", async () => options.settle!(result));
      } catch (error) {
        throw normalizeError(error, "settle", options.name);
      }
    }
    return result;
  };

  try {
    return await run();
  } catch (error) {
    if (options.signal?.aborted || options.isAborted?.()) return options.abortedResult();
    throw error;
  }
}

/** 给宿主/日志用的结构化错误序列化 */
export function serializeToolPipelineError(error: unknown, tool: string): {
  ok: false;
  tool: string;
  code: string;
  stage?: ToolPipelineStage;
  message: string;
  retryable: boolean;
} {
  if (error instanceof ToolPipelineError) {
    return {
      ok: false,
      tool,
      code: error.code,
      stage: error.stage,
      message: error.message,
      retryable: error.retryable,
    };
  }
  return {
    ok: false,
    tool,
    code: "TOOL_EXEC_FAILED",
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  };
}