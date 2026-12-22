/**
 * 工具级 unknown-outcome 修复（P1-1，对齐 Codex / DSH 的 tool lifecycle 账本）。
 *
 * 目标：崩溃或中断后能区分两种欠账，而不是把所有“没看到结果”的工具都当失败重跑：
 *  - TOOL_NOT_STARTED    只记了 planned，从未 started → 没有副作用，自动重试安全；
 *  - TOOL_OUTCOME_UNKNOWN 已经 started 但没有 completed 终态 → 副作用可能已发生；
 *      只读工具自动重试安全，写/执行/外部工具需要先查证或让老板确认，不能盲目重放。
 *
 * 纯函数模块：输入 ThreadEvent[]，输出可展示/可落库的恢复计划，不依赖存储与运行时。
 */
import type { ThreadEvent } from "./event-log";

export type ToolSideEffect = "read" | "write" | "exec" | "external";

export type ToolLifecyclePhase = "planned" | "started" | "completed" | "failed" | "blocked";

export interface ToolLifecycleEvent {
  toolCallId: string;
  tool: string;
  phase: ToolLifecyclePhase;
  sideEffect?: ToolSideEffect;
  turnId?: number;
  step?: number;
  batchId?: string;
}

export type ToolRecoveryCode = "TOOL_NOT_STARTED" | "TOOL_OUTCOME_UNKNOWN";

export type ToolRecoveryDisposition = "retry_safe" | "needs_confirmation";

export interface ToolRecoveryItem {
  toolCallId: string;
  tool: string;
  code: ToolRecoveryCode;
  sideEffect: ToolSideEffect;
  disposition: ToolRecoveryDisposition;
  started: boolean;
  attempts: number;
  lastBatchId?: string;
  message: string;
}

export interface ToolRecoverySummary {
  total: number;
  notStarted: number;
  unknown: number;
  retrySafe: number;
  needsConfirmation: number;
}

const READONLY_TOOLS = new Set([
  "read_file",
  "list_dir",
  "grep_files",
  "find_files",
  "fuzzy_find_files",
  "repo_map",
  "read_current_program",
  "read_browser_dom",
  "inspect_screen",
  "render_screenshot",
  "verify_preview",
  "desktop_screenshot",
  "desktop_inspect",
  "service_status",
  "list_sessions",
  "list_mcp_resources",
  "read_mcp_resource",
  "web_dom",
  "web_screenshot",
  "web_search",
  "review_code",
  "query_ledger",
  "load_skill",
]);

const WRITE_TOOLS = new Set([
  "write_file",
  "move_file",
  "delete_file",
  "write_code",
  "preview_code",
  "publish_plugin",
  "install_plugin",
  "add_memory",
  "save_skill",
  "todo_write",
  "ask_user",
  "generate_media",
  "edit_file",
]);

const EXEC_TOOLS = new Set([
  "run_command",
  "run_code",
  "code_mode",
  "write_stdin",
  "start_service",
  "stop_service",
  "setup_service",
  "git",
  "dispatch_subagent",
  "collab_board",
  "ssh_exec",
  "desktop_operate",
  "operate_ui",
  "web_operate",
  "web_navigate",
  "web_eval",
  "web_record",
  "web_replay",
  "navigate_browser",
]);

const LIFECYCLE_PHASES: readonly ToolLifecyclePhase[] = [
  "planned",
  "started",
  "completed",
  "failed",
  "blocked",
];

/** 未知工具按最保守的外部副作用处理：宁可让老板确认，也不自动重放 */
export function toolSideEffectOf(name: string): ToolSideEffect {
  const tool = String(name ?? "").trim();
  if (!tool) return "external";
  if (tool.startsWith("mcp__")) return "external";
  if (READONLY_TOOLS.has(tool)) return "read";
  if (WRITE_TOOLS.has(tool)) return "write";
  if (EXEC_TOOLS.has(tool)) return "exec";
  return "external";
}

export function isToolLifecyclePayload(payload: unknown): payload is ToolLifecycleEvent {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  if (typeof p.toolCallId !== "string" || !p.toolCallId.trim()) return false;
  if (typeof p.tool !== "string" || !p.tool.trim()) return false;
  if (typeof p.phase !== "string" || !(LIFECYCLE_PHASES as readonly string[]).includes(p.phase)) return false;
  return true;
}

interface LifecycleState {
  toolCallId: string;
  tool: string;
  sideEffect: ToolSideEffect;
  started: boolean;
  completed: boolean;
  terminatedWithoutStart: boolean;
  attempts: number;
  lastBatchId?: string;
}

/**
 * 从事件流里的 tool 事件重建每个 toolCallId 的最新生命周期。
 * 同一 toolCallId 可能有多次 started（瞬态重试）；只要出现过 started 且没有 completed，
 * 就按 outcome unknown 处理——重试过一次不代表第一次没产生副作用。
 */
export function buildToolRecoveryPlan(events: ThreadEvent[]): ToolRecoveryItem[] {
  const states = new Map<string, LifecycleState>();
  for (const event of events) {
    if (event.type !== "tool") continue;
    if (!isToolLifecyclePayload(event.payload)) continue;
    const payload = event.payload;
    const id = payload.toolCallId.trim();
    if (!id) continue;
    let state = states.get(id);
    if (!state) {
      state = {
        toolCallId: id,
        tool: payload.tool,
        sideEffect: payload.sideEffect ?? toolSideEffectOf(payload.tool),
        started: false,
        completed: false,
        terminatedWithoutStart: false,
        attempts: 0,
      };
      states.set(id, state);
    }
    if (payload.tool) state.tool = payload.tool;
    if (payload.sideEffect) state.sideEffect = payload.sideEffect;
    if (payload.batchId) state.lastBatchId = payload.batchId;
    switch (payload.phase) {
      case "planned":
        break;
      case "started":
        state.started = true;
        state.attempts += 1;
        state.terminatedWithoutStart = false;
        break;
      case "completed":
        state.completed = true;
        break;
      case "failed":
        // 已 started 的失败不当作终态：可能执行到一半，按 outcome unknown 保守处理。
        if (!state.started) state.terminatedWithoutStart = true;
        break;
      case "blocked":
        if (!state.started) state.terminatedWithoutStart = true;
        break;
    }
  }

  const plan: ToolRecoveryItem[] = [];
  for (const state of states.values()) {
    if (state.completed || state.terminatedWithoutStart) continue;
    if (state.started) {
      const disposition: ToolRecoveryDisposition =
        state.sideEffect === "read" ? "retry_safe" : "needs_confirmation";
      plan.push({
        toolCallId: state.toolCallId,
        tool: state.tool,
        code: "TOOL_OUTCOME_UNKNOWN",
        sideEffect: state.sideEffect,
        disposition,
        started: true,
        attempts: state.attempts,
        ...(state.lastBatchId ? { lastBatchId: state.lastBatchId } : {}),
        message:
          disposition === "retry_safe"
            ? `只读工具 ${state.tool} 已开始但未收到结果，可安全重试。`
            : `工具 ${state.tool} 已开始但未收到结果，副作用可能已发生；请先查证结果或让老板确认后再决定是否重放。`,
      });
      continue;
    }
    plan.push({
      toolCallId: state.toolCallId,
      tool: state.tool,
      code: "TOOL_NOT_STARTED",
      sideEffect: state.sideEffect,
      disposition: "retry_safe",
      started: false,
      attempts: 0,
      ...(state.lastBatchId ? { lastBatchId: state.lastBatchId } : {}),
      message: `工具 ${state.tool} 仅登记未开始执行，可直接重试。`,
    });
  }
  return plan;
}

export function summarizeToolRecovery(plan: ToolRecoveryItem[]): ToolRecoverySummary {
  let notStarted = 0;
  let unknown = 0;
  let retrySafe = 0;
  let needsConfirmation = 0;
  for (const item of plan) {
    if (item.code === "TOOL_NOT_STARTED") notStarted += 1;
    else unknown += 1;
    if (item.disposition === "retry_safe") retrySafe += 1;
    else needsConfirmation += 1;
  }
  return { total: plan.length, notStarted, unknown, retrySafe, needsConfirmation };
}

/**
 * 恢复计划转一条可写入事件流的 meta 摘要（幂等键由尚未解决的 toolCallId 排序拼出）。
 * 调用方可用它避免同一批欠账反复补写恢复 meta。
 */
export function toolRecoveryMeta(plan: ToolRecoveryItem[], now = Date.now()): {
  type: "meta";
  payload: Record<string, unknown>;
} | null {
  if (!plan.length) return null;
  const ids = plan.map((item) => item.toolCallId).sort();
  return {
    type: "meta",
    payload: {
      toolRecovery: summarizeToolRecovery(plan),
      toolRecoveryKey: ids.join("|"),
      pendingTools: plan,
      recoveredAt: now,
      recoveryReason: "tool_outcome_unknown",
    },
  };
}

/** 同一批未解决工具是否已经写过恢复 meta */
export function hasToolRecoveryMeta(events: ThreadEvent[], recoveryKey: string): boolean {
  if (!recoveryKey) return false;
  return events.some(
    (event) => event.type === "meta" && event.payload.toolRecoveryKey === recoveryKey,
  );
}