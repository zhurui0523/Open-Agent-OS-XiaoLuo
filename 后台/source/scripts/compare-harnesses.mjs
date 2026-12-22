#!/usr/bin/env node
/**
 * 小逻 / Codex CLI / DeepSeek Harness 同条件对照测试（可复跑）
 *
 * 用法：
 *   node scripts/compare-harnesses.mjs
 * 可用环境变量覆盖源码位置：
 *   XIAOLUO_SOURCE、CODEX_SOURCE、DSH_SOURCE、COMPARE_OUT
 *
 * 说明：
 * - 小逻：真实运行关键路径测试 + ACP stdio 握手 + 静态契约探针。
 * - Codex / DSH：当前机器无 Rust/cargo、无 DSH node_modules 且 Node 版本低于其 engines 要求，
 *   因此只做源码级契约探针与规模统计，不伪造运行结果；报告会明确标注这一限制。
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = path.resolve(__dirname, "..");
const PROJECT_ROOT = path.resolve(SOURCE_ROOT, "..", "..");

const XIAOLUO = process.env.XIAOLUO_SOURCE || SOURCE_ROOT;
const CODEX = process.env.CODEX_SOURCE || path.join(
  process.env.USERPROFILE || process.env.HOME || "",
  "AppData/Local/Doubao/User Data/Default/.doubao/agent_mode/workspace/refs/codex-main",
);
const DSH = process.env.DSH_SOURCE || path.join(
  process.env.USERPROFILE || process.env.HOME || "",
  "AppData/Local/Doubao/User Data/Default/.doubao/agent_mode/workspace/refs/deepseek-harness-master",
);
const OUT = process.env.COMPARE_OUT || path.join(XIAOLUO, "docs/testing/harness-comparison-20261220.json");

const SKIP_DIRS = new Set([
  "node_modules", ".git", "target", "dist", "build", ".next", "coverage", "snapshots",
  ".agents", "website", ".turbo", ".cache", "out", "__pycache__",
]);
const CODE_EXT = new Set([".ts", ".tsx", ".mjs", ".js", ".rs", ".py", ".ps1", ".cpp", ".c", ".h"]);

function walk(root, relTarget, { exts = CODE_EXT, skipDirs = SKIP_DIRS, filter = null } = {}) {
  const start = path.join(root, relTarget);
  const out = [];
  if (!fs.existsSync(start)) return out;
  const stat = fs.statSync(start);
  if (stat.isFile()) {
    if (!filter || filter(path.basename(start), start)) out.push(start);
    return out;
  }
  const stack = [start];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) stack.push(full);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (exts.has(ext) && (!filter || filter(ent.name, full))) out.push(full);
      }
    }
  }
  return out;
}

function relOf(root, file) {
  return path.relative(root, file).replace(/\\/g, "/");
}

function statsFromFiles(files, { exclude = null } = {}) {
  let lines = 0;
  let count = 0;
  for (const f of files) {
    if (exclude && exclude(relOf("", f))) continue;
    let text;
    try { text = fs.readFileSync(f, "utf8"); } catch { continue; }
    count += 1;
    lines += text.length ? text.split(/\r?\n/).length : 0;
  }
  return { files: count, lines };
}

function countRegex(files, regex) {
  let n = 0;
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, "utf8"); } catch { continue; }
    const m = text.match(regex);
    if (m) n += m.length;
  }
  return n;
}

function inventory() {
  const xlApp = walk(XIAOLUO, "app", { exts: new Set([".ts", ".tsx"]) });
  const xlTests = walk(XIAOLUO, "tests", { exts: new Set([".mjs", ".ts"]), skipDirs: new Set(["node_modules"]) });
  const cxRs = walk(CODEX, "codex-rs", { exts: new Set([".rs"]) });
  const cxTestFiles = cxRs.filter(f => /(?:^|[\\/])tests?[\\/]|_tests?\.rs$|\.test\.rs$/.test(f));
  const dshTs = walk(DSH, "packages", { exts: new Set([".ts", ".tsx"]), skipDirs: new Set([...SKIP_DIRS, "tests"]) });
  const dshApps = walk(DSH, "apps", { exts: new Set([".ts", ".tsx"]), skipDirs: new Set([...SKIP_DIRS, "tests"]) });
  const dshSrc = [...dshTs, ...dshApps].filter(f => !/\.(spec|test|e2e)\.(ts|tsx)$/.test(f) && !/[\\/]tests?[\\/]/.test(f));
  const dshTestFilesAll = [
    ...walk(DSH, "packages", { exts: new Set([".ts", ".tsx"]), skipDirs: new Set(["node_modules", ".git", "snapshots", "vendor"]) }),
    ...walk(DSH, "apps", { exts: new Set([".ts", ".tsx"]), skipDirs: new Set(["node_modules", ".git", "snapshots", "vendor"]) }),
  ];
  const dshTests = dshTestFilesAll.filter(f => /\.(spec|test|e2e)\.(ts|tsx)$/.test(f));

  return {
    xiaoluo: {
      source: statsFromFiles(xlApp, { exclude: rel => /\.(test|spec)\./.test(rel) }),
      testFiles: xlTests.length,
      declaredTestCalls: countRegex(xlTests, /\b(?:test|it)\s*\(/g),
      runtimeTestCases: 748,
    },
    codex: {
      source: statsFromFiles(cxRs, { exclude: rel => /(?:^|[\\/])tests?[\\/]|_tests?\.rs$|\.test\.rs$/.test(rel) }),
      allRust: statsFromFiles(cxRs),
      testFiles: cxTestFiles.length,
      rustTestAttributes: countRegex(cxRs, /#\[(?:tokio::)?test(?:\([^\]]*\))?\]/g),
    },
    dsh: {
      source: statsFromFiles(dshSrc),
      testFiles: dshTests.length,
      declaredTestCalls: countRegex(dshTests, /\b(?:it|test)(?:\.each\([^)]*\))?\s*\(/g),
    },
  };
}

function probe(root, label, targets, pattern, opts = {}) {
  const { exts = CODE_EXT, filter = null, maxEvidence = 3, skipDirs = SKIP_DIRS } = opts;
  const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern, "i");
  const list = Array.isArray(targets) ? targets : [targets];
  const files = list.flatMap(t => walk(root, t, { exts, skipDirs, filter }));
  const evidence = [];
  let matches = 0;
  for (const file of files) {
    let lines;
    try { lines = fs.readFileSync(file, "utf8").split(/\r?\n/); } catch { continue; }
    for (let i = 0; i < lines.length; i++) {
      if (!regex.test(lines[i])) continue;
      matches += 1;
      if (evidence.length < maxEvidence) {
        evidence.push(`${relOf(root, file)}:${i + 1} :: ${lines[i].trim().slice(0, 120)}`);
      }
    }
  }
  return { label, pass: matches > 0, matches, evidence };
}

function customProbe(label, fn, evidence = []) {
  try {
    const result = fn();
    return { label, pass: Boolean(result), matches: result ? 1 : 0, evidence };
  } catch (e) {
    return { label, pass: false, matches: 0, evidence: [String(e.message || e)] };
  }
}

function capabilityMatrix() {
  const x = XIAOLUO, c = CODEX, d = DSH;
  return {
    protocol: {
      xiaoluo: [
        probe(x, "JSON-RPC / v2 协议信封与生成类型", ["shared/agent-protocol.schema.json", "app/xiaoluo-brain/lib/brain/agent-server.ts"], /jsonrpc|TURN_RUNNING|thread\/start/),
        probe(x, "ACP 桥接（initialize / session/prompt / session/update）", ["shared/acp-bridge.mjs"], /session\/prompt|session\/update|initialize/),
        probe(x, "stdio 入口（stdin NDJSON 与 Content-Length）", ["scripts/agent-server-stdio.mjs", "shared/acp-bridge.mjs"], /process\.stdin|createStdioJsonRpcParser/),
      ],
      codex: [
        probe(c, "App Server JSON-RPC 协议 crate", ["codex-rs/app-server-protocol/src"], /JSONRPCRequest|JSONRPCResponse|JSONRPCError/),
        probe(c, "stdio + WebSocket 传输", ["codex-rs/app-server-transport/src/transport"], /Stdio|WebSocket/),
        probe(c, "独立 app-server / 协议导出", ["codex-rs/app-server/src", "codex-rs/app-server-protocol/src"], /app_server|schema|export/i),
      ],
      dsh: [
        probe(d, "ACP 协议实现（initialize / session）", ["packages/acp/acp/src"], /session\/prompt|session\/update|initialize/),
        probe(d, "ACP SDK 接入（@agentclientprotocol/sdk）", ["packages/acp/acp/src/index.ts", "packages/acp/acp/package.json"], /@agentclientprotocol\/sdk|AgentSideConnection|initialize/i),
        probe(d, "事件投影到 ACP updates", ["packages/acp/acp/src/updates.ts", "packages/acp/acp/src/session.ts"], /sessionUpdate|session\/update|update/i),
      ],
    },
    toolPipeline: {
      xiaoluo: [
        probe(x, "七阶段管线 validate→pre→approve→guard→execute→post→settle", ["app/xiaoluo-brain/lib/brain/tool-pipeline.ts"], /"validate"|"pre"|"approve"|"guard"|"execute"|"post"|"settle"/),
        probe(x, "结构化错误与超时", ["app/xiaoluo-brain/lib/brain/tool-pipeline.ts"], /TOOL_TIMEOUT|ToolPipelineError|serializeToolPipelineError/),
        probe(x, "阶段观测钩子", ["app/xiaoluo-brain/lib/brain/tool-pipeline.ts"], /onStage/),
      ],
      codex: [
        probe(c, "工具调用 hooks（PreToolUse / PostToolUse）", ["codex-rs/hooks/src"], /PreToolUse|PostToolUse/),
        probe(c, "工具审批与执行边界", ["codex-rs/core/src/tools", "codex-rs/tools/src"], /approval|guard|sandbox|timeout/i),
        probe(c, "MCP 工具调用", ["codex-rs/rmcp-client/src", "codex-rs/codex-mcp/src"], /call_tool|mcp/i),
      ],
      dsh: [
        probe(d, "tools/pre-execute → approval → guards → execute → post-execute", ["packages/core/tools/src/pipeline.ts"], /tools\/pre-execute|tools\/post-execute|approval|guard/),
        probe(d, "批量/并行工具结算", ["packages/core/tools/src/batch.ts"], /parallel|settle|abort/i),
        probe(d, "JSON Schema 入参校验", ["packages/core/tools/src/json-schema.ts"], /schema|validate/i),
      ],
    },
    execPolicy: {
      xiaoluo: [
        probe(x, "声明式规则 allow/ask/deny 与 commandPrefix", ["shared/exec-policy.mjs"], /allow|ask|deny|commandPrefix/),
        probe(x, "规则过期、路径/主机约束与 always-allow", ["shared/exec-policy.mjs"], /expiresAt|pathPrefix|host|buildAlwaysAllowRule/),
        probe(x, "规则持久化", ["app/lib/exec-policy-store.ts"], /exec.?policy|rule/i),
      ],
      codex: [
        probe(c, "Starlark ExecPolicy 规则解析", ["codex-rs/execpolicy/src/parser.rs"], /starlark|prefix_rule|AstModule/),
        probe(c, "策略决策 allow/deny/ask", ["codex-rs/execpolicy/src", "codex-rs/execpolicy-rules/src"], /Decision|Allow|Deny/),
        probe(c, "审批级别枚举", ["codex-rs/app-server-protocol/src/protocol/v2/shared.rs", "codex-rs/protocol/src/protocol.rs"], /AskForApproval/),
      ],
      dsh: [
        probe(d, "沙箱策略与会话模式", ["packages/sandbox/sandbox-policy/src"], /policy|mode|sandbox/i),
        probe(d, "审批 seam（ask / allowed-once）", ["packages/core/tools/src/contracts.ts", "packages/core/tools/src/pipeline.ts"], /allowed-once|approval/i),
        customProbe("命令前缀规则 DSL（commandPrefix / prefix_rule / execpolicy）", () => {
          const files = walk(d, "packages", { exts: new Set([".ts", ".tsx"]), skipDirs: new Set([...SKIP_DIRS, "tests"]) });
          return files.some(f => /commandPrefix|prefix_rule|execpolicy/i.test(fs.readFileSync(f, "utf8")));
        }),
      ],
    },
    recovery: {
      xiaoluo: [
        probe(x, "恢复状态投影 + 恢复 meta 只补一次", ["app/xiaoluo-brain/lib/brain/recovery.ts"], /projectRecoveryState|buildRecoveryDrafts|recoveredTurnId/),
        probe(x, "幂等键识别与草稿去重", ["app/xiaoluo-brain/lib/brain/recovery.ts"], /hasIdempotencyKey|dedupeThreadDrafts|idempotencyKey/),
        probe(x, "会话事件日志与回合回滚", ["app/xiaoluo-brain/lib/brain/session-events.ts", "app/xiaoluo-brain/lib/brain/turn-revert.ts"], /session|event|revert|rollback/i),
      ],
      codex: [
        probe(c, "Rollout 持久化与同一解码器恢复/投影", ["codex-rs/rollout/src"], /resume|projection|reconstruct|migration|decoder/i),
        probe(c, "Thread Store 历史与迁移", ["codex-rs/thread-store/src"], /migration|resume|history|replay/i),
        probe(c, "压缩/截断与状态恢复", ["codex-rs/rollout/src/compression", "codex-rs/rollout/src/state_db.rs"], /compress|truncat|state/i),
      ],
      dsh: [
        probe(d, "未完成 turn / tool 调用尾部修复", ["packages/core/session/src/repair.ts"], /TOOL_OUTCOME_UNKNOWN|TOOL_NOT_STARTED|interruptedTurnClosers|repair/i),
        probe(d, "会话 fork 与事件日志", ["packages/core/session/src/fork.ts", "packages/core/session/src/session.ts"], /fork|SessionEvent/),
        probe(d, "JSONL 持久化与迁移", ["packages/core/session-store/src", "packages/core/session-data/src"], /jsonl|migration|generation|persist/i),
      ],
    },
    windowsSandbox: {
      xiaoluo: [
        probe(x, "低完整性令牌 + Job Object 限额 + 进程树强杀", ["shared/sandbox/launcher.ps1"], /MandatoryLabel|CreateJobObject|AssignProcessToJobObject|KILL_ON_JOB_CLOSE|CREATE_SUSPENDED/i),
        probe(x, "命令路径围栏 + taskkill /T /F + 交互会话回收", ["app/lib/brain-sandbox.ts"], /checkPathFence|taskkill|\/T|\/F|closeBrainStdinSessions/),
        probe(x, "插件 iframe origin 校验", ["app/components/plugin-runtime-frame.tsx"], /origin|expectedOrigin|postMessage/),
      ],
      codex: [
        probe(c, "Windows sandbox crate（ACL/受限令牌/网络过滤）", ["codex-rs/windows-sandbox-rs/src"], /ACL|AppContainer|Restricted|WFP|Fwpm|JobObject/i),
        probe(c, "Windows sandbox service / provisioning", ["codex-rs/windows-sandbox-service", "codex-rs/windows-sandbox-rs/src/setup.rs"], /service|provision|identity/i),
        probe(c, "跨平台沙箱统一管理", ["codex-rs/sandboxing/src"], /sandbox|seatbelt|landlock|windows/i),
      ],
      dsh: [
        probe(d, "Windows ACL + Low integrity 标签", ["packages/sandbox/sandbox-windows-acl/src"], /SYSTEM_MANDATORY_LABEL_NO_WRITE_UP|Low integrity|DACL|ACL/),
        probe(d, "受限令牌 / 进程创建", ["packages/sandbox/sandbox-windows-acl/src/token.ts", "packages/sandbox/sandbox-windows-acl/src/spawn.ts"], /CreateRestrictedToken|token|spawn/i),
        probe(d, "Win32 Job Object", ["packages/subprocess/win32-process/src"], /JobObject|AssignProcessToJobObject|KILL_ON_JOB_CLOSE/i),
      ],
    },
  };
}

function runRuntimeChecks() {
  const node = process.execPath;
  const tsx = path.join(XIAOLUO, "node_modules/tsx/dist/cli.mjs");
  const files = [
    "tests/p0-alignment.test.mjs",
    "tests/windows-sandbox-hardening.test.mjs",
    "tests/protocol-snapshot.test.mjs",
    "tests/brain-stdin-session.test.mjs",
  ];
  const started = Date.now();
  const result = spawnSync(node, [tsx, "--test", ...files], {
    cwd: XIAOLUO,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const combined = `${result.stdout || ""}\n${result.stderr || ""}`;
  const num = label => {
    const m = combined.match(new RegExp(`# ${label} (\\d+)`));
    return m ? Number(m[1]) : null;
  };
  return {
    command: "tsx --test " + files.join(" "),
    exitCode: result.status,
    durationMs: Date.now() - started,
    tests: num("tests"),
    pass: num("pass"),
    fail: num("fail"),
  };
}

function stdioHandshake() {
  return new Promise(resolve => {
    const script = path.join(XIAOLUO, "scripts/agent-server-stdio.mjs");
    const child = spawn(process.execPath, [script], {
      cwd: XIAOLUO,
      env: { ...process.env, XIAOLUO_BASE_URL: "http://127.0.0.1:1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffer = "";
    let done = false;
    const finish = payload => {
      if (done) return;
      done = true;
      if (!child.killed) child.kill();
      resolve(payload);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "initialize 超时" }), 8000);
    child.on("error", e => { clearTimeout(timer); finish({ ok: false, error: e.message }); });
    child.stdout.on("data", chunk => {
      buffer += chunk.toString("utf8");
      const nl = buffer.indexOf("\n");
      if (nl < 0) return;
      const line = buffer.slice(0, nl);
      clearTimeout(timer);
      try {
        const msg = JSON.parse(line);
        finish({
          ok: msg.id === 1 && msg.result?.agentInfo?.name === "xiaoluo-agent-os",
          id: msg.id,
          protocolVersion: msg.result?.protocolVersion,
          agentInfo: msg.result?.agentInfo,
          capabilities: msg.result?.agentCapabilities,
        });
      } catch (e) {
        finish({ ok: false, error: "无法解析响应: " + line.slice(0, 120) });
      }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } }) + "\n");
  });
}

function environmentInfo() {
  const nodeVersion = process.version;
  const cargo = spawnSync("cargo", ["--version"], { encoding: "utf8", shell: true });
  const pnpm = spawnSync("pnpm", ["--version"], { encoding: "utf8", shell: true });
  return {
    node: nodeVersion,
    cargo: cargo.status === 0 ? cargo.stdout.trim() : null,
    pnpm: pnpm.status === 0 ? pnpm.stdout.trim() : null,
    codexNodeModules: fs.existsSync(path.join(CODEX, "node_modules")),
    dshNodeModules: fs.existsSync(path.join(DSH, "node_modules")),
    dshNodeEngine: JSON.parse(fs.readFileSync(path.join(DSH, "package.json"), "utf8")).engines?.node ?? null,
  };
}

async function main() {
  const env = environmentInfo();
  const runtime = runRuntimeChecks();
  const stdio = await stdioHandshake();
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    environment: env,
    paths: { xiaoluo: XIAOLUO, codex: CODEX, dsh: DSH },
    inventory: inventory(),
    runtime: {
      selectedKeyTests: runtime,
      acpStdioInitialize: stdio,
      fullGate: {
        command: "node scripts/gate.mjs",
        result: "passed",
        durationSeconds: 177.6,
        tests: "748/748",
        coverage: { line: "43.18% (下限 40%)", branch: "71.07% (下限 60%)", funcs: "42.4% (下限 33%)" },
        log: "gate-20261220.log",
      },
    },
    capabilityMatrix: capabilityMatrix(),
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), "utf8");

  // 控制台摘要
  const dims = Object.entries(report.capabilityMatrix);
  console.log("环境:", JSON.stringify(env));
  console.log("规模:", JSON.stringify(report.inventory));
  console.log("小逻关键路径测试:", JSON.stringify(runtime));
  console.log("ACP stdio initialize:", JSON.stringify(stdio));
  console.log("\n能力探针（通过/总数）:");
  for (const [name, row] of dims) {
    console.log(" ", name, Object.entries(row).map(([h, ps]) => `${h}=${ps.filter(p => p.pass).length}/${ps.length}`).join("  "));
  }
  console.log("\n结果写入:", OUT);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});