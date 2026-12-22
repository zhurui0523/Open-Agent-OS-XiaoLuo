/**
 * Coding Session 运行时行为（不是源码正则）：
 *  - 用户一句编程需求 → 真开一个会话，记录写过的文件；
 *  - 收尾前自动跑 package.json 推断的验收命令；
 *  - 验收失败把真实输出回注，让模型继续修，而不是直接收口。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createChatAgent } from "../app/xiaoluo-brain/lib/brain/agent-host.ts";

const usage = { promptTokens: 900, completionTokens: 40 };
const reply = (content, extra = {}) => ({ content, usage, ...extra });

test("编程需求会建会话、记文件，并在收尾前自动验收失败后继续修", async () => {
  const events = [];
  const runs = [];
  const writes = [];
  let llm = 0;
  const ports = {
    postUI: (kind, content, meta) => events.push({ kind, content, meta }),
    callLLM: async () => {
      llm += 1;
      if (llm === 1) {
        return reply("", {
          toolCalls: [{ id: "c1", name: "write_file", arguments: { path: "src/a.ts", content: "export const a = 1;\n" } }],
        });
      }
      return reply("已完成。");
    },
    fs: {
      readFile: async (path) => {
        if (path === "package.json") return { content: JSON.stringify({ scripts: { test: "node --test" } }) };
        if (path === "src/a.ts" && writes.some((w) => w.path === path)) return { content: "export const a = 1;\n" };
        throw new Error("ENOENT " + path);
      },
      writeFile: async (path, content) => writes.push({ path, content }),
      listDir: async () => [],
    },
    command: {
      run: async (command, opts) => {
        runs.push({ command, opts });
        return { exitCode: 1, stdout: "1 failing", stderr: "AssertionError: expected 1 to equal 2" };
      },
    },
  };

  const agent = createChatAgent({ ports, model: "stub", conversationId: "cid-coding-session-runtime" });
  await agent.reply("帮我写一个登录页面，修到测试通过");

  const session = agent.serialize().codingSession;
  assert.ok(session, "应该建立编程会话");
  assert.equal(session.goal.includes("登录页面"), true);
  assert.equal(session.files.includes("src/a.ts"), true, JSON.stringify(session));
  assert.ok(runs.some((r) => r.command === "npm test"), JSON.stringify(runs));
  assert.ok(
    events.some((e) => String(e.content).includes("自动验收失败")),
    JSON.stringify(events.map((e) => e.content)),
  );
  assert.ok(
    agent.serialize().messages.some((m) => m.role === "system" && m.content.includes("编程会话验收")),
    "失败输出必须回注给模型",
  );
});

test("本轮才写出 package.json 时，收尾前仍能重新推断验收命令并自动跑", async () => {
  const runs = [];
  const writes = [];
  let llm = 0;
  const ports = {
    postUI: () => {},
    callLLM: async () => {
      llm += 1;
      if (llm === 1) {
        return reply("", {
          toolCalls: [{ id: "c1", name: "write_file", arguments: { path: "package.json", content: JSON.stringify({ scripts: { test: "node --test" } }) } }],
        });
      }
      if (llm === 2) {
        return reply("", {
          toolCalls: [{ id: "c2", name: "write_file", arguments: { path: "src/a.ts", content: "export const a = 1;\n" } }],
        });
      }
      return reply("已完成。");
    },
    fs: {
      readFile: async (path) => {
        const hit = writes.find((w) => w.path === path);
        if (hit) return { content: hit.content };
        throw new Error("ENOENT " + path);
      },
      writeFile: async (path, content) => writes.push({ path, content }),
      listDir: async () => [],
    },
    command: {
      run: async (command, opts) => {
        runs.push({ command, opts });
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    },
  };

  const agent = createChatAgent({ ports, model: "stub", conversationId: "cid-coding-session-late-pkg" });
  await agent.reply("帮我写一个登录页面，跑测试验收");

  const session = agent.serialize().codingSession;
  assert.equal(session?.verifyCommand, "npm test");
  assert.ok(runs.some((r) => r.command === "npm test"), JSON.stringify(runs));
  assert.equal(session?.lastVerify?.exitCode, 0);
});

test("没显式传 cwd 时，从动过的文件反推最近 package.json 的仓库根", async () => {
  const runs = [];
  const writes = [];
  let llm = 0;
  const ports = {
    postUI: () => {},
    callLLM: async () => {
      llm += 1;
      if (llm === 1) {
        return reply("", {
          toolCalls: [{ id: "c1", name: "write_file", arguments: { path: "后台/source/src/a.ts", content: "export const a = 1;\n" } }],
        });
      }
      return reply("已完成。");
    },
    fs: {
      readFile: async (path) => {
        if (path === "后台/source/package.json") {
          return { content: JSON.stringify({ scripts: { test: "node --test" } }) };
        }
        const hit = writes.find((w) => w.path === path);
        if (hit) return { content: hit.content };
        throw new Error("ENOENT " + path);
      },
      writeFile: async (path, content) => writes.push({ path, content }),
      listDir: async () => [],
    },
    command: {
      run: async (command, opts) => {
        runs.push({ command, opts });
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    },
  };

  const agent = createChatAgent({ ports, model: "stub", conversationId: "cid-coding-session-infer-repo" });
  await agent.reply("改一下后台 source 里的代码，跑测试验收");

  const session = agent.serialize().codingSession;
  assert.equal(session?.repoPath, "后台/source");
  assert.equal(session?.verifyCommand, "npm test");
  assert.equal(runs[0]?.opts?.cwd, "后台/source", JSON.stringify(runs));
});

test("写完子目录文件后，run_command 没传 cwd 也自动落在仓库根", async () => {
  const runs = [];
  const writes = [];
  let llm = 0;
  const ports = {
    postUI: () => {},
    callLLM: async () => {
      llm += 1;
      if (llm === 1) {
        return reply("", {
          toolCalls: [{ id: "c1", name: "write_file", arguments: { path: "后台/source/src/a.ts", content: "export const a = 1;\n" } }],
        });
      }
      if (llm === 2) {
        return reply("", {
          toolCalls: [{ id: "c2", name: "run_command", arguments: { command: "npm test" } }],
        });
      }
      return reply("已完成。");
    },
    fs: {
      readFile: async (path) => {
        if (path === "后台/source/package.json") {
          return { content: JSON.stringify({ scripts: { test: "node --test" } }) };
        }
        const hit = writes.find((w) => w.path === path);
        if (hit) return { content: hit.content };
        throw new Error("ENOENT " + path);
      },
      writeFile: async (path, content) => writes.push({ path, content }),
      listDir: async () => [],
    },
    command: {
      run: async (command, opts) => {
        runs.push({ command, opts });
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    },
  };

  const agent = createChatAgent({ ports, model: "stub", conversationId: "cid-coding-session-cwd-default" });
  await agent.reply("改一下后台 source 里的代码，跑测试验收");

  assert.equal(runs[0]?.command, "npm test");
  assert.equal(runs[0]?.opts?.cwd, "后台/source", JSON.stringify(runs));
  assert.ok(agent.serialize().messages.some((m) => m.role === "tool" && String(m.content).includes("未传 cwd")), "应告诉模型默认 cwd");
});

test("部署后自动锁定项目目录：相对读写与 run_command 不再落回工作区根", async () => {
  const runs = [];
  const writes = [];
  let llm = 0;
  const scene = "export function createScene() {\n  return { village: true, lights: 3 };\n}\n";
  const ports = {
    postUI: () => {},
    deployProgram: async (artifact) => ({ dir: "riverwood-walk-test", path: "D:/workspace/riverwood-walk-test", fileCount: artifact.files.length }),
    callLLM: async () => {
      llm += 1;
      if (llm === 1) {
        return reply("", {
          toolCalls: [{ id: "c1", name: "write_code", arguments: { files: [{ path: "src/scene.js", language: "javascript", content: scene }] } }],
        });
      }
      if (llm === 2) {
        return reply("", { toolCalls: [{ id: "c2", name: "deploy_program", arguments: { name: "riverwood" } }] });
      }
      if (llm === 3) {
        return reply("", { toolCalls: [{ id: "c3", name: "write_file", arguments: { path: "server.js", content: "console.log('serve')\n" } }] });
      }
      if (llm === 4) {
        return reply("", { toolCalls: [{ id: "c4", name: "run_command", arguments: { command: "node --check server.js" } }] });
      }
      return reply("已部署并验证完成。");
    },
    fs: {
      readFile: async (path) => {
        const hit = writes.find((w) => w.path === path);
        if (hit) return { content: hit.content };
        throw new Error("ENOENT " + path);
      },
      writeFile: async (path, content) => writes.push({ path, content }),
      listDir: async () => [],
    },
    command: {
      run: async (command, opts) => {
        runs.push({ command, opts });
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    },
  };

  const agent = createChatAgent({ ports, model: "stub", conversationId: "cid-deploy-lock-cwd" });
  await agent.reply("做一个中世纪村庄三维网页，部署到我机器上跑起来");

  assert.ok(writes.some((w) => w.path === "riverwood-walk-test/server.js"), JSON.stringify(writes.map((w) => w.path)));
  assert.equal(runs[0]?.command, "node --check server.js");
  assert.equal(runs[0]?.opts?.cwd, "riverwood-walk-test", "部署后 run_command 不传 cwd 应默认项目目录");
  assert.ok(
    agent.serialize().messages.some((m) => m.role === "tool" && String(m.content).includes("工作目录已锁定")),
    "部署结果必须明确告诉模型工作目录已经锁定",
  );
});
