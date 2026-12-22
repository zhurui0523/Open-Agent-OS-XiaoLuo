// P0 验收补充：ExecPolicy 持久化 + 命令闸门「始终允许」端到端 + 协议 schema/生成类型同步
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

test("ExecPolicy 持久化与命令闸门始终允许（批准才守规则）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoluo-exec-policy-"));
  process.env.XIAOLUO_WORKSPACE_ROOT = tmp;
  process.env.XIAOLUO_APPROVAL_MODE = "on-request";
  try {
    const store = await import("../app/lib/exec-policy-store.ts");
    const gate = await import("../app/lib/brain-command-gate.ts");
    const userId = "policy-test-user";
    assert.ok(store.execPolicyFilePath(userId).startsWith(tmp));

    // 规则校验：支持 deny/ask/allow 与路径/主机，拒绝裸通配与危险宽前缀
    const saved = await store.saveExecPolicyRules(userId, [
      { id: "deny-rm", effect: "deny", commandPrefix: "rm -rf", note: "禁止递归删除" },
      { id: "ask-pip", effect: "ask", commandPrefix: "pip install" },
      { id: "bad-wild", effect: "allow", commandPrefix: "*" },
    ]);
    assert.deepEqual(saved.map((r) => r.id), ["deny-rm", "ask-pip"]);
    assert.equal(store.evaluateUserCommandPolicy ? true : false, true);

    const askPip = await store.evaluateUserCommandPolicy(userId, "pip install requests", { cwd: tmp });
    assert.equal(askPip.policyAction, "ask");
    assert.deepEqual(askPip.matchedRules, ["ask-pip"]);

    // 始终允许：只持久化这一条完整命令，重复添加幂等
    const rule = await store.addAlwaysAllowCommandRule(userId, "pip install requests", "老板批准");
    assert.ok(rule && rule.id.startsWith("allow-"));
    const again = await store.addAlwaysAllowCommandRule(userId, "pip install requests");
    assert.equal(again.id, rule.id);
    const allowed = await store.evaluateUserCommandPolicy(userId, "pip install requests", { cwd: tmp });
    assert.equal(allowed.level, "safe");
    const differentCmd = await store.evaluateUserCommandPolicy(userId, "pip install requests --upgrade", { cwd: tmp });
    assert.notEqual(differentCmd.level, "safe", "精确规则不放宽到相近命令");

    // 命令闸门：未批准 + remember 不落规则；批准 + remember 才落规则；之后免问
    const gateUser = "policy-gate-user";
    const denied = await gate.gateCommand({
      userId: gateUser,
      text: "pip install requests",
      approved: false,
      remember: true,
      withNetwork: false,
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.ok ? "" : denied.denial.code, "approval_required");
    assert.equal((await store.readExecPolicyRules(gateUser)).length, 0);

    const approved = await gate.gateCommand({
      userId: gateUser,
      text: "pip install requests",
      approved: true,
      remember: true,
      withNetwork: false,
    });
    assert.equal(approved.ok, true);
    const gateRules = await store.readExecPolicyRules(gateUser);
    assert.equal(gateRules.length, 1);
    assert.equal(gateRules[0].command, "pip install requests");

    const nextTime = await gate.gateCommand({
      userId: gateUser,
      text: "pip install requests",
      approved: false,
      withNetwork: false,
    });
    assert.equal(nextTime.ok, true, "始终允许后同一命令不再要求审批");

    const removed = await store.removeExecPolicyRule(gateUser, gateRules[0].id);
    assert.equal(removed.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("协议 schema 与生成 TypeScript 类型保持同步，方法清单完整", async () => {
  const run = spawnSync(process.execPath, [path.join(here, "../scripts/gen-agent-protocol.mjs"), "--check"], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const schema = JSON.parse(fs.readFileSync(path.join(here, "../shared/agent-protocol.schema.json"), "utf8"));
  const meta = schema["x-agent-protocol"];
  assert.equal(meta.jsonrpcVersion, "2.0");
  assert.ok(meta.rpcMethods.includes("thread/start"));
  assert.ok(meta.rpcMethods.includes("turn/start"));
  assert.ok(meta.rpcMethods.includes("approval/decide"));
  assert.ok(meta.eventMethods.includes("event/approval"));
  assert.equal(meta.rpcErrors.TURN_RUNNING, -32011);
  assert.ok(meta.hostToolPorts.includes("mcp"));
  assert.ok(schema.definitions.ThreadStartParams);
  assert.ok(schema.definitions.AgentApprovalEvent);

  const generated = await import("../shared/agent-protocol.generated.ts");
  assert.ok(generated.AGENT_RPC_METHODS.includes("turn/start"));
  assert.ok(generated.AGENT_EVENT_METHODS.includes("event/turn"));
  assert.equal(generated.AGENT_RPC_ERROR_CODES.APPROVAL_STALE, -32015);
});