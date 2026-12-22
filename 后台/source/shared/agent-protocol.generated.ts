/* eslint-disable */
// 自动生成文件：请勿手工修改。
// 生成命令：node scripts/gen-agent-protocol.mjs
// 唯一事实源：app/xiaoluo-brain/lib/brain/agent-wire.ts

import type { ChatUIEventMeta, ChatUIKind, WorkTaskEvaluationOutcome } from "../app/xiaoluo-brain/lib/brain/agent-ports";
import type { WorkGoalContract } from "../app/lib/work-goal-contract";
import type { AskUserAnswer, ChatMessage, CodeArtifact, CodingSession, McpToolInfo } from "../app/xiaoluo-brain/lib/brain/types";
import type { AgentGraphSnapshot } from "../app/xiaoluo-brain/lib/brain/agent-organization";
import type { RuntimeToolCaps } from "../app/xiaoluo-brain/lib/brain/prompts";

export const AGENT_RPC_METHODS = [
  "thread/start",
  "thread/resume",
  "thread/revert",
  "thread/fork",
  "thread/read",
  "thread/capabilities",
  "thread/model/update",
  "thread/artifact/edit",
  "thread/journal",
  "turn/start",
  "turn/steer",
  "turn/answer",
  "turn/interrupt",
  "approval/decide",
  "tool/decide",
  "skills/list",
  "hooks/list",
  "plugins/list",
  "fs/watch",
  "thread/items/list",
  "thread/goal/get",
  "thread/goal/set",
  "thread/goal/clear",
  "agent/graph",
  "agent/messages"
] as const;
export type AgentRpcMethodGenerated = (typeof AGENT_RPC_METHODS)[number];

export const AGENT_EVENT_METHODS = [
  "event/ui",
  "event/stream",
  "event/turn",
  "event/approval",
  "event/tool-request",
  "event/error"
] as const;
export type AgentEventMethodGenerated = (typeof AGENT_EVENT_METHODS)[number];

export const HOST_TOOL_PORT_VALUES = [
  "generateMedia",
  "vision",
  "desktop",
  "webdriver",
  "uia",
  "ssh",
  "deploy",
  "publishPlugin",
  "mcp"
] as const;
export const AGENT_RPC_ERROR_CODES = {
  "PARSE_ERROR": -32700,
  "INVALID_REQUEST": -32600,
  "METHOD_NOT_FOUND": -32601,
  "INVALID_PARAMS": -32602,
  "INTERNAL_ERROR": -32603,
  "THREAD_NOT_FOUND": -32010,
  "TURN_RUNNING": -32011,
  "NO_PENDING_ASK": -32012,
  "MODEL_UNAVAILABLE": -32013,
  "PROTOCOL_MISMATCH": -32014,
  "APPROVAL_STALE": -32015,
  "TOOL_REQUEST_STALE": -32016
} as const;

export type AgentThreadMethod = "thread/start" | "thread/resume" | "thread/revert" | "thread/fork" | "thread/read" | "thread/capabilities" | "thread/model/update" | "thread/artifact/edit" | "thread/journal";

export type AgentTurnMethod = "turn/start" | "turn/steer" | "turn/answer" | "turn/interrupt";

export type AgentEcosystemMethod = "skills/list" | "hooks/list" | "plugins/list" | "fs/watch" | "thread/items/list" | "thread/goal/get" | "thread/goal/set" | "thread/goal/clear" | "agent/graph" | "agent/messages";

export type AgentApprovalMethod = "approval/decide";

export type AgentHostToolMethod = "tool/decide";

export type AgentRpcMethod = AgentThreadMethod | AgentTurnMethod | AgentApprovalMethod | AgentHostToolMethod | AgentEcosystemMethod;

export type AgentEventMethod = "event/ui" | "event/stream" | "event/turn" | "event/approval" | "event/tool-request" | "event/error";

export interface AgentThreadSnapshot {
  messages: Array<ChatMessage>;
  usedTokens: number;
  lastCode: CodeArtifact | null;
  goal: { goal: string; criteria: string; setAt: number; } | null;
  dirtyCodeFiles: Array<string>;
  readPaths: Array<string>;
  codingSession?: CodingSession | null;
  agentGraph?: AgentGraphSnapshot | null;
}

export type PermissionMode = "default" | "auto" | "full";

export interface ThreadHandleParams {
  conversationId: string;
  model: string;
  canvasId: string;
}

export interface ThreadStartParams extends ThreadHandleParams {
  capabilityCatalog?: string;
  localExecution?: boolean;
  systemPrompt?: string;
  hostTools?: Array<HostToolPort>;
  hostModelVision?: boolean;
  mcpTools?: Array<McpToolInfo>;
  permissionMode?: PermissionMode;
}

export interface ThreadResumeParams extends ThreadStartParams {
  snapshot: AgentThreadSnapshot;
}

export interface ThreadRevertParams extends ThreadResumeParams {
  toTurnId: number;
}

export interface ThreadForkParams {
  model: string;
  canvasId: string;
  fromConversationId: string;
  sourceSnapshot?: AgentThreadSnapshot;
  hostTools?: Array<HostToolPort>;
  hostModelVision?: boolean;
  mcpTools?: Array<McpToolInfo>;
  permissionMode?: PermissionMode;
}

export interface ThreadReadParams {
  conversationId: string;
}

export interface ThreadCapabilitiesParams {
  conversationId: string;
}

export interface ThreadModelUpdateParams {
  conversationId: string;
  model: string;
}

export interface ThreadArtifactEditParams {
  conversationId: string;
  edits: Array<{ path: string; content: string; }>;
}

export interface ThreadJournalParams {
  conversationId: string;
  limit?: number;
}

export interface TurnStartParams extends ThreadReadParams {
  text: string;
  attachments?: Array<string>;
  images?: Array<{ mimeType: string; dataUrl: string; }>;
  audio?: Array<{ mimeType: string; dataUrl: string; }>;
  workContract?: WorkGoalContract;
}

export interface TurnSteerParams extends ThreadReadParams {
  text: string;
}

export interface TurnAnswerParams extends ThreadReadParams {
  answer: AskUserAnswer;
}

export type TurnInterruptParams = ThreadReadParams;

export interface AgentApprovalEvent extends AgentEventBase {
  method: "event/approval";
  approvalId: string;
  scope: "command" | "stdin" | "git" | "service" | "service-setup";
  subject: string;
  action: string;
  reasons: Array<string>;
  expiresAt: number;
}

export interface ApprovalDecideParams extends ThreadReadParams {
  approvalId: string;
  approved: boolean;
}

export interface ApprovalDecideResult {
  decided: boolean;
  reason?: string;
}

export type HostToolPort = "generateMedia" | "vision" | "desktop" | "webdriver" | "uia" | "ssh" | "deploy" | "publishPlugin" | "mcp";

export interface AgentHostToolEvent extends AgentEventBase {
  method: "event/tool-request";
  requestId: string;
  port: HostToolPort;
  call: string;
  args: Array<unknown>;
  expiresAt: number;
}

export interface ToolDecideParams extends ThreadReadParams {
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface ToolDecideResult {
  settled: boolean;
  reason?: string;
}

export interface ThreadHandleResult {
  conversationId: string;
  existed: boolean;
  seq: number;
}

export interface ThreadForkResult extends ThreadHandleResult {
  forkedFrom: string;
  snapshot: AgentThreadSnapshot;
}

export interface ThreadReadResult {
  snapshot: AgentThreadSnapshot;
  turnId: number;
  running: boolean;
}

export interface ThreadCapabilitiesResult {
  conversationId: string;
  toolNames: Array<string>;
  caps: RuntimeToolCaps;
}

export interface ThreadJournalEntry {
  ts: number;
  kind: string;
  note: string;
}

export interface EcosystemParams {
  conversationId: string;
}

export interface SkillInfo {
  name: string;
  description: string;
}

export interface SkillsListResult {
  conversationId: string;
  skills: Array<SkillInfo>;
}

export interface HookInfo {
  when: string;
  tool?: string;
  match?: string;
  message?: string;
  command?: string;
}

export interface HooksListResult {
  conversationId: string;
  hooks: Array<HookInfo>;
}

export interface PluginInfo {
  name: string;
  version?: string;
  description?: string;
  skillCount: number;
}

export interface PluginsListResult {
  conversationId: string;
  plugins: Array<PluginInfo>;
}

export interface FsWatchParams extends EcosystemParams {
  paths: Array<string>;
  since?: Record<string, string>;
}

export interface FsWatchChange {
  path: string;
  status: "added" | "changed" | "removed";
  digest?: string;
}

export interface FsWatchResult {
  conversationId: string;
  changes: Array<FsWatchChange>;
  digests: Record<string, string>;
}

export interface ThreadItemsParams extends EcosystemParams {
  limit?: number;
}

export interface ThreadItem {
  index: number;
  role: "user" | "assistant";
  content: string;
}

export interface ThreadItemsResult {
  conversationId: string;
  items: Array<ThreadItem>;
}

export type GoalState = { goal: string; criteria: string; setAt: number; } | null;

export interface ThreadGoalResult {
  conversationId: string;
  goal: GoalState;
}

export interface ThreadGoalSetParams extends EcosystemParams {
  goal: string;
  criteria?: string;
}

export interface AgentGraphResult {
  conversationId: string;
  graph: AgentGraphSnapshot;
}

export interface AgentMessagesParams extends EcosystemParams {
  limit?: number;
}

export interface AgentMessagesResult {
  conversationId: string;
  messages: unknown;
}

export interface TurnStartResult {
  conversationId: string;
  turnId: number;
  started: boolean;
}

export type AgentEventBase = { conversationId: string; turnId: number; seq: number; };

export interface AgentUiEvent extends AgentEventBase {
  method: "event/ui";
  kind: ChatUIKind;
  content: string;
  meta?: ChatUIEventMeta;
}

export interface AgentStreamEvent extends AgentEventBase {
  method: "event/stream";
  phase: "begin" | "delta" | "end";
  text?: string;
}

export interface AgentTurnEvent extends AgentEventBase {
  method: "event/turn";
  phase: "started" | "ended";
  outcome?: { usedTokens: number; steps: number; interrupted?: boolean; stopped?: boolean; budgetExhausted?: boolean; closedBy?: "soft"; progressed?: boolean; workEvaluation?: WorkTaskEvaluationOutcome; };
}

export interface AgentErrorEvent extends AgentEventBase {
  method: "event/error";
  message: string;
}

export type AgentEvent = AgentUiEvent | AgentStreamEvent | AgentTurnEvent | AgentApprovalEvent | AgentHostToolEvent | AgentErrorEvent;

export interface JsonRpcRequest {
  jsonrpc: unknown;
  id: string;
  method: AgentRpcMethod;
  params?: unknown;
}

export interface JsonRpcSuccess {
  jsonrpc: unknown;
  id: string;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: unknown;
  id: string | null;
  error: { code: number; message: string; data?: unknown; };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export interface JsonRpcNotification {
  jsonrpc: unknown;
  method: AgentEventMethod;
  params: AgentEvent;
}
