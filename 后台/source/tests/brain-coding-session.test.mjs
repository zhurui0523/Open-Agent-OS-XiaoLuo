/**
 * 编程会话（Coding Session）接线测试
 *
 * 目标（2026-11-21 老板要求拉平 Codex 的 coding session）：
 *  - 跨轮/跨刷新保留仓库、已改文件、验收命令与最近验证；
 *  - 收尾前自动跑验收，失败把真实输出回注，要求继续修；
 *  - 验收命令不可用时不能当“代码失败”反复逼修。
 * 这里用源码断言锁接线，行为细节由运行中的 Agent 承担。
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = async (path) => readFile(new URL(path, root), "utf8");

test("Coding Session 跨轮持久化：仓库、文件、验收命令、最近验证都进快照", async () => {
  const chatAgent = await source("app/xiaoluo-brain/lib/brain/chat-agent.ts");
  const wire = await source("app/xiaoluo-brain/lib/brain/agent-wire.ts");
  const server = await source("app/xiaoluo-brain/lib/brain/agent-server.ts");
  const types = await source("app/xiaoluo-brain/lib/brain/types.ts");

  assert.match(types, /export interface CodingSession \{/);
  assert.match(chatAgent, /private codingSession: CodingSession \| null = null;/);
  assert.match(chatAgent, /codingSession: this\.codingSession\n\s*\? \{/, "快照必须是副本，不能把活对象直接交给分叉");
  assert.match(chatAgent, /codingSession: CodingSession \| null;/);
  assert.match(wire, /codingSession\?: CodingSession \| null;/);
  assert.match(server, /codingSession: input\.snapshot\.codingSession \?\? null,/);
  assert.match(server, /codingSession: s\.codingSession,/);
  assert.match(server, /codingSession: p\.codingSession \?\? null,/);
});

test("轮首注入编程会话上下文：先清旧、再推当前仓库与最近验证", async () => {
  const chatAgent = await source("app/xiaoluo-brain/lib/brain/chat-agent.ts");

  assert.match(chatAgent, /await this\.prepareCodingSession\(text\);/);
  assert.match(chatAgent, /this\.messages = this\.messages\.filter\(\(m\) => !\(m\.role === "system" && m\.content\.startsWith\("\[编程会话\]"\)\)\);/);
  assert.match(chatAgent, /\[编程会话\] 仓库：/);
  assert.match(chatAgent, /继续任务时：先读上面的文件与仓库结构/);
  assert.match(chatAgent, /不要重新猜路径/);
  assert.match(chatAgent, /改动后必须跑验收命令并拿到真实输出/);
});

test("收尾前自动验收：失败回注继续修，最多两次；命令不可用不误判", async () => {
  const chatAgent = await source("app/xiaoluo-brain/lib/brain/chat-agent.ts");

  assert.match(chatAgent, /if \(await this\.runCodingSessionVerification\(\)\) continue;/);
  assert.match(chatAgent, /if \(this\.sessionVerifyRuns >= 2 \|\| this\.aborted\) return false;/);
  assert.match(chatAgent, /\[系统提示·编程会话验收\] 自动验收命令失败/);
  assert.match(chatAgent, /先按它修到通过，再收尾/);
  assert.match(chatAgent, /looksUnavailableCommand/);
  assert.match(chatAgent, /自动验收命令不可用，已清除/);
});

test("验收命令推断与模型命令记账都有接线", async () => {
  const chatAgent = await source("app/xiaoluo-brain/lib/brain/chat-agent.ts");

  assert.match(chatAgent, /private async findCodingRepoDir/);
  assert.match(chatAgent, /private async detectCodingVerifyCommand/);
  assert.match(chatAgent, /const markers = \["package\.json", "go\.mod", "Cargo\.toml", "tsconfig\.json"\];/);
  assert.match(chatAgent, /this\.ensureCodingRepoForPath\(args\.path\);/);
  assert.match(chatAgent, /const effectiveCwd = args\.cwd \|\| this\.codingSession\?\.repoPath \|\| undefined;/);
  assert.match(chatAgent, /if \(scripts\.test\) return "npm test";/);
  assert.match(chatAgent, /\["go\.mod", "go test \.\/\.\.\."\],/);
  assert.match(chatAgent, /\["Cargo\.toml", "cargo test"\],/);
  assert.match(chatAgent, /return command;/);
  assert.match(chatAgent, /return "npx --no-install tsc --noEmit";/);
  assert.match(chatAgent, /this\.noteCodingCommand\(args\.command, result\.exitCode, tail, effectiveCwd\);/);
  assert.match(chatAgent, /this\.codingSession\.lastVerify = \{ command, exitCode, summary, at: Date\.now\(\) \};/);
});
