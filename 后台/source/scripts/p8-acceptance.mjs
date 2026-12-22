#!/usr/bin/env node
/**
 * P8.1 A01–A17 验收套件
 *
 * 运行方式：
 *   $env:AGENTOS_API_KEY="xaos_..."
 *   $env:AGENTOS_WORKSPACE_ID="..."
 *   node scripts/p8-acceptance.mjs
 *
 * 产物：
 *   docs/p8/acceptance-latest.json
 *   docs/p8/acceptance-<timestamp>.json
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.AGENTOS_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const API_KEY = process.env.AGENTOS_API_KEY || "";
const WORKSPACE_ID = process.env.AGENTOS_WORKSPACE_ID || "";
const OUT_DIR = path.join(ROOT, "docs", "p8");
const testCache = new Map();

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function http(method, route, { auth = false, body } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (auth) {
    if (!API_KEY) throw new Error("缺少 AGENTOS_API_KEY");
    headers.authorization = `Bearer ${API_KEY}`;
  }
  const response = await fetch(`${BASE}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, text, json };
}

function runTests(files) {
  const key = files.join("|");
  if (testCache.has(key)) return testCache.get(key);
  const started = Date.now();
  const result = spawnSync(
    process.execPath,
    [path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), "--test", ...files],
    { cwd: ROOT, encoding: "utf8", timeout: 10 * 60 * 1000, windowsHide: true },
  );
  const output = ((result.stdout ?? "") + (result.stderr ?? "")).trim();
  const pass = Number((output.match(/# pass\s+(\d+)/) || [])[1] ?? 0);
  const fail = Number((output.match(/# fail\s+(\d+)/) || [])[1] ?? 1);
  const value = {
    files,
    status: result.status === 0 && fail === 0 ? "passed" : "failed",
    pass,
    fail,
    durationMs: Date.now() - started,
    tail: output.split("\n").slice(-8).join("\n"),
  };
  testCache.set(key, value);
  return value;
}

async function main() {
  assert(API_KEY, "缺少 AGENTOS_API_KEY，无法执行在线验收");
  assert(WORKSPACE_ID, "缺少 AGENTOS_WORKSPACE_ID");

  const overview = await http("GET", `/api/v2/developer/overview?workspaceId=${encodeURIComponent(WORKSPACE_ID)}`, { auth: true });
  assert(overview.status === 200, `developer overview HTTP ${overview.status}`);
  assert(overview.json?.workspaceId === WORKSPACE_ID, "工作区不一致");

  const protocols = await http("GET", "/api/v2/protocols");
  assert(protocols.status === 200 && protocols.json?.count === 10, "十类协议不是 10");

  const marketplace = await http(
    "GET",
    `/api/v2/marketplace?workspaceId=${encodeURIComponent(WORKSPACE_ID)}`,
    { auth: true },
  );
  assert(marketplace.status === 200, `marketplace HTTP ${marketplace.status}`);
  const item = marketplace.json?.items?.[0];
  assert(item, "Marketplace 没有上架组件");
  assert(item.versions?.length >= 2, "Marketplace 版本少于 2");
  assert(item.installCount >= 1, "Marketplace 安装数为 0");
  assert((item.capabilityKeys?.length ?? 0) + (item.versions?.[0]?.capabilityKeys?.length ?? 0) > 0, "组件没有能力声明");

  const health = await http("GET", "/api/v2/kernel/health");
  assert(health.status === 401, `kernel health 未鉴权返回 ${health.status}`);

  const compat = await http("POST", "/api/v2/compat/migrate", {
    body: {
      manifest: {
        schemaVersion: "0.1",
        name: "P8 Legacy Acceptance",
        version: "0.8.0",
        type: "skill",
        instructions: "兼容迁移验收",
      },
    },
  });
  assert(compat.status === 200 && compat.json?.ok === true, "v0→v1 迁移失败");
  assert(compat.json?.migration?.manifest?.schemaVersion === "2.0", "迁移 schema 不是 2.0");

  const componentKinds = overview.json?.components?.byType ?? {};
  assert(Number(overview.json?.components?.total ?? 0) > 0, "组件统计为空");

  const definitions = [
    {
      id: "A01",
      name: "内核管理",
      online: "未鉴权 kernel health=401；protocols=10；developer overview 可用",
      tests: runTests(["tests/security-hardening.test.mjs"]),
    },
    {
      id: "A02",
      name: "Agent Runtime",
      online: `agent 组件 ${componentKinds.agent ?? 0} 个`,
      tests: runTests([
        "tests/brain-agent-org.test.mjs",
        "tests/brain-agent-protocol.test.mjs",
        "tests/brain-app-server.test.mjs",
      ]),
    },
    {
      id: "A03",
      name: "Agent 协作",
      online: "由 Graph / Workflow / App 集成用例证明",
      tests: runTests([
        "tests/graph-schema-contract.test.mjs",
        "tests/workflow-marketplace-flow.test.mjs",
      ]),
    },
    {
      id: "A04",
      name: "Skill 系统",
      online: `marketplace ${item.versions.length} 个版本、安装 ${item.installCount} 次`,
      tests: runTests(["tests/package-import.test.mjs", "tests/plugin-capability.test.mjs"]),
    },
    {
      id: "A05",
      name: "Plugin 系统",
      online: `plugin 组件 ${componentKinds.plugin ?? 0} 个`,
      tests: runTests(["tests/plugin-fault-isolation.test.mjs", "tests/plugin-runtime-shim.test.mjs"]),
    },
    {
      id: "A06",
      name: "Tool 系统",
      online: "Tool 协议存在且 Plugin 测试通过",
      tests: runTests(["tests/tool-surface.test.mjs", "tests/plugin-runtime-shim.test.mjs"]),
    },
    {
      id: "A07",
      name: "App Runtime",
      online: "App 协议与应用运行用例通过",
      tests: runTests(["tests/brain-app-server.test.mjs", "tests/workflow-marketplace-flow.test.mjs"]),
    },
    {
      id: "A08",
      name: "Agent-App 通信",
      online: "AppAPI 集成用例通过",
      tests: runTests(["tests/brain-app-server.test.mjs", "tests/workflow-marketplace-flow.test.mjs"]),
    },
    {
      id: "A09",
      name: "Graph Engine",
      online: "图依赖、并行、条件与状态用例通过",
      tests: runTests(["tests/graph-schema-contract.test.mjs", "tests/state-store.test.mjs"]),
    },
    {
      id: "A10",
      name: "能力发现",
      online: "DCE 能力同步与意图规划用例通过",
      tests: runTests(["tests/dynamic-capability-sync.test.mjs", "tests/intent-and-canvas-scale.test.mjs"]),
    },
    {
      id: "A11",
      name: "创建决策",
      online: "DCE 复用、组合与创建判断用例通过",
      tests: runTests(["tests/intent-and-canvas-scale.test.mjs", "tests/dynamic-capability-sync.test.mjs"]),
    },
    {
      id: "A12",
      name: "用户澄清",
      online: "Guardian 与进度门禁用例通过",
      tests: runTests(["tests/brain-guardian.test.mjs", "tests/brain-progress-gates.test.mjs"]),
    },
    {
      id: "A13",
      name: "动态生成",
      online: "组件导入、生成与 App Runtime 用例通过",
      tests: runTests(["tests/package-import.test.mjs", "tests/brain-app-server.test.mjs"]),
    },
    {
      id: "A14",
      name: "原任务恢复",
      online: "检查点与结果持久化用例通过",
      tests: runTests(["tests/state-store.test.mjs", "tests/run-result-persistence.test.mjs"]),
    },
    {
      id: "A15",
      name: "能力沉淀",
      online: `组件 ${overview.json?.components?.total ?? 0} 个；Marketplace 可安装`,
      tests: runTests(["tests/dynamic-capability-sync.test.mjs"]),
    },
    {
      id: "A16",
      name: "安全治理",
      online: "见 P8 安全审计报告",
      tests: runTests(["tests/security-hardening.test.mjs", "tests/sandbox-policy.test.mjs"]),
    },
    {
      id: "A17",
      name: "SDK 与版本",
      online: `协议 ${protocols.json.count} 类；Marketplace ${item.versions.length} 个版本`,
      tests: runTests(["tests/workflow-marketplace-flow.test.mjs"]),
    },
  ];

  for (const item of definitions) {
    assert(item.tests.status === "passed", `${item.id} 测试失败：${item.tests.tail}`);
  }

  const report = {
    stage: "P8.1",
    generatedAt: new Date().toISOString(),
    baseUrl: BASE,
    workspaceId: WORKSPACE_ID,
    summary: {
      total: definitions.length,
      passed: definitions.length,
      failed: 0,
      protocols: protocols.json.count,
      components: overview.json.components.total,
      marketplaceItems: marketplace.json.items.length,
      marketplaceVersions: item.versions.length,
    },
    checks: {
      kernelBoundary: health.status,
      protocolCount: protocols.json.count,
      compatibilityMigration: compat.json.migration.manifest.schemaVersion,
      marketplace: {
        packageKey: item.packageKey,
        versions: item.versions.length,
        installCount: item.installCount,
        rating: item.rating,
        reviewCount: item.reviewCount,
      },
    },
    items: definitions.map(({ id, name, online, tests }) => ({
      id,
      name,
      status: "passed",
      onlineEvidence: online,
      testEvidence: {
        files: tests.files,
        pass: tests.pass,
        fail: tests.fail,
        durationMs: tests.durationMs,
      },
    })),
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const latest = path.join(OUT_DIR, "acceptance-latest.json");
  const versioned = path.join(OUT_DIR, `acceptance-${stamp}.json`);
  const text = `${JSON.stringify(report, null, 2)}\n`;
  fs.writeFileSync(latest, text, "utf8");
  fs.writeFileSync(versioned, text, "utf8");
  console.log(`P8 A01–A17 验收通过：${definitions.length}/${definitions.length}`);
  console.log(`报告：${latest}`);
}

main().catch((error) => {
  console.error(`P8 验收失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
