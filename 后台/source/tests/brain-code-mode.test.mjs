/**
 * 长驻 code-mode 运行时行为：
 *  - 同一 JavaScript 会话里连续两次调用复用同一个 REPL，变量状态保留；
 *  - runner 脚本落在仓库根 .xiaoluo-code/；
 *  - close=true 会关闭会话，下一次重新开。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createChatAgent } from "../app/xiaoluo-brain/lib/brain/agent-host.ts";
import { CODE_MODE_NODE_SCRIPT } from "../app/xiaoluo-brain/lib/brain/chat-agent.ts";

const usage = { promptTokens: 400, completionTokens: 30 };
const reply = (content, extra = {}) => ({ content, usage, ...extra });

function codeModePorts() {
  const events = [];
  const writes = [];
  const calls = { start: [], write: [], close: [] };
  let seq = 0;
  let current = null;
  let x = 0;
  const command = {
    startSession: async (cmd, opts) => {
      seq += 1;
      current = "s" + seq;
      calls.start.push({ cmd, opts, id: current });
      return { sessionId: current, status: "running", output: "" };
    },
    writeSession: async (sessionId, input, opts) => {
      if (opts?.close) {
        calls.close.push(sessionId);
        current = null;
        return { sessionId, status: "running", output: "" };
      }
      calls.write.push({ sessionId, input, opts });
      const req = input.trim() ? JSON.parse(input) : {};
      let out;
      if (String(req.code).includes("const x")) {
        x = 1;
        out = "1";
      } else if (String(req.code).includes("x + 1")) {
        out = String(x + 1);
      } else {
        out = "ok";
      }
      return { sessionId, status: "running", output: JSON.stringify({ ok: true, output: out }) + "\n" };
    },
  };
  const ports = {
    postUI: (kind, content, meta) => events.push({ kind, content, meta }),
    fs: {
      readFile: async () => {
        throw new Error("ENOENT");
      },
      writeFile: async (path, content) => writes.push({ path, content }),
      listDir: async () => [],
    },
    command,
  };
  return { events, writes, calls, ports };
}

test("code_mode 同一会话复用，变量跨调用保留", async () => {
  const { events, writes, calls, ports } = codeModePorts();
  let llm = 0;
  ports.callLLM = async () => {
    llm += 1;
    if (llm === 1) {
      return reply("", { toolCalls: [{ id: "c1", name: "code_mode", arguments: { language: "javascript", code: "const x = 1; x" } }] });
    }
    if (llm === 2) {
      return reply("", { toolCalls: [{ id: "c2", name: "code_mode", arguments: { language: "javascript", code: "x + 1" } }] });
    }
    return reply("算完了。");
  };

  const agent = createChatAgent({ ports, model: "stub", conversationId: "cid-code-mode-reuse" });
  await agent.reply("帮我连续算一下");

  assert.equal(calls.start.length, 1, JSON.stringify(calls.start));
  assert.equal(calls.write.length, 2, JSON.stringify(calls.write));
  assert.equal(calls.close.length, 0, "没 close 时不应自动关会话");
  assert.ok(writes.some((w) => w.path.endsWith(".xiaoluo-code/code-mode.mjs")), JSON.stringify(writes.map((w) => w.path)));
  assert.ok(writes[0].content.includes("vm.runInContext"), "runner 必须是持久 REPL，不是一次性脚本");
  assert.ok(events.some((e) => String(e.content).includes("代码会话执行成功")), JSON.stringify(events));
  assert.ok(
    agent.serialize().messages.some((m) => m.role === "tool" && m.content.includes("2")),
    "第二次调用应拿到保留的 x=1 后结果 2",
  );
});

test("code_mode close=true 关闭会话，下一次重新开", async () => {
  const { calls, ports } = codeModePorts();
  let llm = 0;
  ports.callLLM = async () => {
    llm += 1;
    if (llm === 1) {
      return reply("", { toolCalls: [{ id: "c1", name: "code_mode", arguments: { language: "javascript", code: "const x = 1; x", close: true } }] });
    }
    if (llm === 2) {
      return reply("", { toolCalls: [{ id: "c2", name: "code_mode", arguments: { language: "javascript", code: "x + 1" } }] });
    }
    return reply("好。");
  };

  const agent = createChatAgent({ ports, model: "stub", conversationId: "cid-code-mode-close" });
  await agent.reply("关掉再开");

  assert.equal(calls.start.length, 2, JSON.stringify(calls.start));
  assert.equal(calls.close.length, 1, JSON.stringify(calls.close));
  assert.equal(calls.write.length, 2, JSON.stringify(calls.write));
});

test("真实 Node runner 在同一进程内保留变量", async () => {
  const file = path.join(os.tmpdir(), `xiaoluo-code-mode-${randomUUID()}.mjs`);
  await fs.writeFile(file, CODE_MODE_NODE_SCRIPT, "utf8");
  const child = spawn(process.execPath, [file], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = [];
  const waiters = [];
  const rl = (await import("node:readline")).createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    const waiter = waiters.shift();
    if (waiter) waiter(line);
    else lines.push(line);
  });
  const nextLine = () => new Promise((resolve, reject) => {
    if (lines.length) return resolve(lines.shift());
    const timer = setTimeout(() => reject(new Error("runner 输出超时")), 10_000);
    waiters.push((line) => {
      clearTimeout(timer);
      resolve(line);
    });
  });
  try {
    child.stdin.write(JSON.stringify({ code: "const x = 1; x" }) + "\n");
    assert.equal(JSON.parse(await nextLine()).output, "1");
    child.stdin.write(JSON.stringify({ code: "x + 1" }) + "\n");
    assert.equal(JSON.parse(await nextLine()).output, "2");
  } finally {
    child.kill();
    await fs.rm(file, { force: true });
  }
});
