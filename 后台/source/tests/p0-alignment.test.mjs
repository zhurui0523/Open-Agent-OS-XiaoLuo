// P0 对齐补齐回归：七阶段工具管线 / 声明式 ExecPolicy / 恢复与幂等 / ACP stdio 协议层
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ToolPipelineError,
  runToolPipeline,
  serializeToolPipelineError,
} from "../app/xiaoluo-brain/lib/brain/tool-pipeline.ts";
import {
  buildAlwaysAllowRule,
  evaluateCommandWithPolicy,
  evaluateExecPolicy,
  normalizeExecPolicyRules,
} from "../shared/exec-policy.mjs";
import {
  buildRecoveryDrafts,
  dedupeThreadDrafts,
  hasIdempotencyKey,
  projectRecoveryState,
} from "../app/xiaoluo-brain/lib/brain/recovery.ts";
import {
  acpInitializeResult,
  acpPermissionDecision,
  acpPermissionRequest,
  acpPromptAudio,
  acpPromptImages,
  acpPromptToText,
  acpPromptToTurnStart,
  acpStopReason,
  agentEventToAcpUpdates,
  createStdioJsonRpcParser,
  isAcpMethod,
} from "../shared/acp-bridge.mjs";

test("工具管线七阶段顺序固定且可观测", async () => {
  const order = [];
  const result = await runToolPipeline({
    name: "demo",
    abortedResult: () => "aborted",
    validate: () => { order.push("validate"); },
    pre: async () => { order.push("pre"); return { blocked: false }; },
    approve: async () => { order.push("approve"); return { blocked: false }; },
    guard: async () => { order.push("guard"); return { blocked: false }; },
    execute: async () => { order.push("execute"); return "ok"; },
    post: async (v) => { order.push("post"); return v + "+post"; },
    settle: async (v) => { order.push("settle"); return v + "+settle"; },
    onStage: (stage) => order.push("obs:" + stage),
  });
  assert.equal(result, "ok+post+settle");
  assert.deepEqual(
    order.filter((x) => !x.startsWith("obs:")),
    ["validate", "pre", "approve", "guard", "execute", "post", "settle"],
  );
  assert.ok(order.includes("obs:execute"));
});

test("工具管线审批拒绝短路、超时与结构化错误", async () => {
  let executed = false;
  const denied = await runToolPipeline({
    name: "demo",
    abortedResult: () => "aborted",
    approve: () => ({ blocked: true, result: "needs-approval" }),
    execute: async () => { executed = true; return "x"; },
  });
  assert.equal(denied, "needs-approval");
  assert.equal(executed, false);

  await assert.rejects(
    runToolPipeline({
      name: "slow",
      abortedResult: () => "aborted",
      timeoutMs: 20,
      execute: () => new Promise((resolve) => setTimeout(() => resolve("late"), 200)),
    }),
    (error) => {
      assert.ok(error instanceof ToolPipelineError);
      assert.equal(error.code, "TOOL_TIMEOUT");
      assert.equal(error.stage, "execute");
      assert.equal(serializeToolPipelineError(error, "slow").retryable, true);
      return true;
    },
  );

  await assert.rejects(
    runToolPipeline({
      name: "bad",
      abortedResult: () => "aborted",
      execute: async () => { throw new Error("boom"); },
    }),
    (error) => error instanceof ToolPipelineError && error.code === "TOOL_EXEC_FAILED" && /boom/.test(error.message),
  );
});

test("ExecPolicy：规则匹配、deny 优先、内置 blocked 不可覆盖、危险前缀被拒绝", () => {
  const rules = normalizeExecPolicyRules([
    { id: "allow-git", effect: "allow", command: "git status", note: "只读" },
    { id: "allow-rm-prefix", effect: "allow", commandPrefix: "rm -rf" },
    { id: "allow-prefix-git", effect: "allow", commandPrefix: "git status" },
    { id: "ask-npm", effect: "ask", commandPrefix: "npm install" },
    { id: "deny-npm", effect: "deny", commandPrefix: "npm install" },
    { id: "bad-wildcard", effect: "allow", commandPrefix: "*" },
    { id: "bad-empty", effect: "allow" },
  ]);
  assert.deepEqual(rules.map((r) => r.id).sort(), ["allow-git", "allow-prefix-git", "ask-npm", "deny-npm"]);

  const git = evaluateExecPolicy("git status", rules);
  assert.equal(git.action, "allow");
  assert.deepEqual(git.matchedRules.sort(), ["allow-git", "allow-prefix-git"]);
  assert.equal(evaluateCommandWithPolicy("git status", rules).level, "safe");

  const npm = evaluateExecPolicy("npm install lodash", rules);
  assert.equal(npm.action, "deny", "deny 优先于 ask");
  assert.equal(evaluateCommandWithPolicy("npm install lodash", rules).level, "blocked");

  const blocked = evaluateCommandWithPolicy("rm -rf /", [
    { id: "allow-all-rm", effect: "allow", command: "rm -rf /" },
  ]);
  assert.equal(blocked.level, "blocked", "内置 blocked 不可被 allow 覆盖");

  const askOnly = evaluateExecPolicy("npm install lodash", [{ id: "ask-npm-only", effect: "ask", commandPrefix: "npm install" }]);
  assert.equal(askOnly.action, "ask");

  const allowRule = buildAlwaysAllowRule("git status", { id: "allow-exact-1" });
  assert.equal(allowRule.effect, "allow");
  assert.equal(allowRule.command, "git status");
  assert.equal(evaluateExecPolicy("git status --short", [allowRule]).action, "fallback", "始终允许只精确匹配整条命令");

  assert.equal(evaluateExecPolicy("git status", [{ id: "expired", effect: "allow", command: "git status", expiresAt: 1 }], { now: 2 }).action, "fallback");
});

test("损坏修复与幂等恢复：状态投影、恢复 meta 只补一次、草稿去重、幂等键识别", () => {
  const events = [
    { type: "turn", payload: { turnId: 1, messageStart: 0, uiStart: 0 }, ts: 1 },
    { type: "meta", payload: { usedTokens: 10, interrupted: false }, ts: 2 },
  ];
  const snapshot = { interrupted: true, lastTurnId: 1, messages: [{ role: "assistant", content: "partial" }] };
  const state = projectRecoveryState(events, snapshot);
  assert.equal(state.status, "interrupted");
  assert.equal(state.lastTurnId, 1);
  assert.deepEqual(state.resumePoint, { messageCount: 0, uiCount: 0 });

  const drafts = buildRecoveryDrafts(events, snapshot, { now: 123 });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].type, "meta");
  assert.equal(drafts[0].payload.recovered, true);
  assert.equal(drafts[0].payload.recoveredTurnId, 1);

  const withRecovery = [...events, { type: "meta", payload: drafts[0].payload, ts: 3 }];
  assert.equal(buildRecoveryDrafts(withRecovery, snapshot).length, 0, "同一中断回合不重复补恢复 meta");
  assert.deepEqual(dedupeThreadDrafts(events, [{ type: "turn", payload: { turnId: 1 } }, ...drafts, ...drafts]), drafts);
  assert.equal(projectRecoveryState(withRecovery, snapshot).recoveredTurnId, 1);

  const running = projectRecoveryState(
    [{ type: "turn", payload: { turnId: 2, messageStart: 0, uiStart: 0 }, ts: 1 }],
    { interrupted: false, lastTurnId: 2, messages: [{ role: "user", content: "hi" }] },
  );
  assert.equal(running.status, "running");

  // 已恢复并正常收尾的回合：后续重复存档不能把 completed 改回 running，也不重复补恢复 meta
  const completedAgain = projectRecoveryState(withRecovery, {
    interrupted: false,
    lastTurnId: 1,
    messages: [{ role: "assistant", content: "done" }],
  });
  assert.equal(completedAgain.status, "completed");
  assert.equal(completedAgain.recoveredTurnId, 1);
  assert.deepEqual(
    dedupeThreadDrafts(withRecovery, [
      { type: "turn", payload: { turnId: 1, messageStart: 0, uiStart: 0 } },
      ...buildRecoveryDrafts(withRecovery, snapshot),
    ]),
    [],
  );

  const keyed = [{ type: "meta", payload: { idempotencyKey: "idem-1" }, ts: 1 }];
  assert.equal(hasIdempotencyKey(keyed, "idem-1"), true);
  assert.equal(hasIdempotencyKey(keyed, "idem-2"), false);
});

test("ACP 桥接：协议方法识别、prompt 转文本、事件转 session/update、停止理由", () => {
  assert.equal(isAcpMethod("initialize"), true);
  assert.equal(isAcpMethod("session/prompt"), true);
  assert.equal(isAcpMethod("thread/start"), false);
  const init = acpInitializeResult({ protocolVersion: 1 });
  assert.equal(init.agentCapabilities.loadSession, true);
  assert.equal(init.agentCapabilities.promptCapabilities.image, true);
  assert.equal(init.agentCapabilities.promptCapabilities.audio, true);
  assert.equal(init.agentCapabilities.promptCapabilities.embeddedContext, true);
  assert.equal(init.agentCapabilities.mcpCapabilities.http, true, "内置 MCP 客户端支持 HTTP 传输");
  assert.equal(init.agentCapabilities.mcpCapabilities.sse, true, "内置 MCP 客户端支持旧版 SSE 传输");
  assert.equal(acpPromptToText([{ type: "text", text: "你好" }, { type: "resource_link", uri: "file:///a.ts", title: "a.ts" }]), "你好\n[资源] a.ts file:///a.ts");
  const turn = acpPromptToTurnStart({ sessionId: "s-1", prompt: [{ type: "text", text: "写个测试" }] });
  assert.deepEqual(turn, { conversationId: "s-1", text: "写个测试" });
  const imagePart = { type: "image", mimeType: "image/png", data: "aGVsbG8=" };
  assert.deepEqual(acpPromptImages([imagePart]), [{ mimeType: "image/png", dataUrl: "data:image/png;base64,aGVsbG8=" }]);
  const withImage = acpPromptToTurnStart({ sessionId: "s-1", prompt: [imagePart] });
  assert.equal(withImage.images.length, 1);
  const audioPart = { type: "audio", mimeType: "audio/wav", data: "UklGRg==" };
  assert.deepEqual(acpPromptAudio([audioPart]), [{ mimeType: "audio/wav", dataUrl: "data:audio/wav;base64,UklGRg==" }]);
  const withAudio = acpPromptToTurnStart({ sessionId: "s-1", prompt: [audioPart] });
  assert.equal(withAudio.audio.length, 1);
  assert.equal(withAudio.audio[0].mimeType, "audio/wav");
  const permission = acpPermissionRequest({
    sessionId: "s-1",
    approvalId: "ap-1",
    requestId: "perm-1",
    event: { scope: "command", action: "执行命令", subject: "rm -rf tmp", reasons: ["高风险"] },
  });
  assert.equal(permission.method, "session/request_permission");
  assert.equal(permission.params.toolCall.toolCallId, "ap-1");
  assert.deepEqual(permission.params.options.map((item) => item.optionId), ["allow_once", "reject_once"]);
  assert.equal(acpPermissionDecision({ result: { outcome: { outcome: "selected", optionId: "allow_once" } } }), true);
  assert.equal(acpPermissionDecision({ result: { outcome: { outcome: "selected", optionId: "reject_once" } } }), false);
  assert.equal(acpPermissionDecision({ result: { outcome: { outcome: "cancelled" } } }), false);
  assert.equal(acpStopReason({ interrupted: true }), "cancelled");
  assert.equal(acpStopReason({}), "end_turn");

  const chunks = agentEventToAcpUpdates({ method: "event/stream", phase: "delta", text: "abc", conversationId: "s-1" });
  assert.equal(chunks[0].update.sessionUpdate, "agent_message_chunk");
  assert.equal(chunks[0].update.content.text, "abc");
  const toolCall = agentEventToAcpUpdates({ method: "event/ui", kind: "tool-card", content: "读取文件", meta: { tool: "read_file" }, conversationId: "s-1" });
  assert.equal(toolCall[0].update.sessionUpdate, "tool_call");
  assert.equal(toolCall[0].update.status, "in_progress");
  const err = agentEventToAcpUpdates({ method: "event/error", message: "失败", conversationId: "s-1" });
  assert.match(err[0].update.content.text, /失败/);
});

test("stdio 帧解析器兼容 NDJSON 与 Content-Length", () => {
  const got = [];
  const errors = [];
  const parser = createStdioJsonRpcParser((m) => got.push(m), (e) => errors.push(e));
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" });
  parser.feed('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
  parser.feed('{"jsonrpc":"2.0","id":2,"method":"session/new"}\n{"jsonrpc":"2.0","id":3');
  parser.feed(',"method":"thread/start"}\n');
  parser.feed("not-json\n");
  assert.deepEqual(got.map((m) => m.id), [1, 2, 3]);
  assert.equal(errors.length, 1);
});

test("agent-server-stdio 可启动并应答 ACP initialize", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const script = path.resolve(here, "../scripts/agent-server-stdio.mjs");
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, XIAOLUO_BASE_URL: "http://127.0.0.1:1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    const response = await new Promise((resolve, reject) => {
      let buffer = "";
      const timer = setTimeout(() => reject(new Error("stdio initialize 超时")), 5000);
      child.stdout.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const nl = buffer.indexOf("\n");
        if (nl >= 0) {
          clearTimeout(timer);
          resolve(JSON.parse(buffer.slice(0, nl)));
        }
      });
      child.on("error", reject);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: 1 } }) + "\n");
    });
    assert.equal(response.id, 7);
    assert.equal(response.result.agentInfo.name, "xiaoluo-agent-os");
    assert.equal(response.result.protocolVersion, 1);

    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 8, method: "session/load", params: { sessionId: "x" } }) + "\n");
    const second = await new Promise((resolve, reject) => {
      let buffer = "";
      const timer = setTimeout(() => reject(new Error("stdio session/load 超时")), 5000);
      child.stdout.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const nl = buffer.indexOf("\n");
        if (nl >= 0) {
          clearTimeout(timer);
          resolve(JSON.parse(buffer.slice(0, nl)));
        }
      });
    });
    assert.equal(second.id, 8);
    assert.equal(second.error.code, -32002, "未知会话的 session/load 应返回会话不存在，而不是方法未实现");
  } finally {
    child.kill();
  }
});