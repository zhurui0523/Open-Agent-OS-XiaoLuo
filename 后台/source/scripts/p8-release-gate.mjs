#!/usr/bin/env node
/**
 * P8.6 发布门禁
 *
 * 汇总 P8.1–P8.5 的真实证据，检查线上边界、文档与门禁日志。
 * 只有当全部证据存在且通过时才允许发布 V1.0。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.AGENTOS_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const OUT = path.join(ROOT, "docs", "p8");

function readJson(name) {
  const file = path.join(OUT, name);
  if (!fs.existsSync(file)) throw new Error(`缺少证据：${file}`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const acceptance = readJson("acceptance-latest.json");
  const security = readJson("security-latest.json");
  const performance = readJson("performance-latest.json");
  const backup = readJson("backup-latest.json");

  const docs = [
    "V1.0-用户手册.md",
    "V1.0-运维手册.md",
    "V1.0-演示脚本.md",
    "V1.0-发布说明.md",
  ].map((name) => ({ name, exists: fs.existsSync(path.join(OUT, name)) }));

  const gateLog = fs
    .readdirSync(ROOT)
    .filter((name) => /^gate-\d{8}\.log$/.test(name))
    .map((name) => path.join(ROOT, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  const gateText = gateLog && fs.existsSync(gateLog) ? fs.readFileSync(gateLog, "utf8") : "";
  const gatePassed = gateText.includes("门禁通过");

  const kernel = await fetch(`${BASE}/api/v2/kernel/health`, { redirect: "manual" });
  const protocolsResponse = await fetch(`${BASE}/api/v2/protocols`);
  const protocols = await protocolsResponse.json().catch(() => null);

  const git = spawnSync("git", ["status", "--porcelain"], {
    cwd: path.resolve(ROOT, "..", ".."),
    encoding: "utf8",
    windowsHide: true,
  });
  const dirtyCount = git.status === 0 ? git.stdout.split("\n").filter(Boolean).length : -1;

  const checks = [
    { id: "GATE-01", name: "A01–A17 验收 17/17", passed: acceptance.summary?.passed === 17 && acceptance.summary?.failed === 0, evidence: `${acceptance.summary?.passed}/${acceptance.summary?.total}` },
    { id: "GATE-02", name: "安全审计 12/12", passed: security.summary?.passed === 12 && security.summary?.failed === 0, evidence: `${security.summary?.passed}/${security.summary?.total}` },
    { id: "GATE-03", name: "性能与可靠性通过", passed: performance.summary?.passed === true, evidence: `failures=${performance.summary?.failures}` },
    { id: "GATE-04", name: "备份恢复 6/6 表一致", passed: backup.summary?.passed === true, evidence: `${backup.restore?.checks?.filter((item) => item.equal).length}/${backup.restore?.checks?.length}` },
    { id: "GATE-05", name: "发布文档齐全", passed: docs.every((item) => item.exists), evidence: docs.filter((item) => !item.exists).map((item) => item.name).join("、") || "4/4" },
    { id: "GATE-06", name: "全量门禁通过", passed: gatePassed, evidence: gateLog ? path.basename(gateLog) : "缺少 gate 日志" },
    { id: "GATE-07", name: "内核鉴权边界 401", passed: kernel.status === 401, evidence: `HTTP ${kernel.status}` },
    { id: "GATE-08", name: "协议目录 10 类", passed: protocolsResponse.status === 200 && (protocols?.count === 10 || protocols?.protocols?.length === 10), evidence: `HTTP ${protocolsResponse.status}, count=${protocols?.count ?? protocols?.protocols?.length ?? "?"}` },
  ];

  const failed = checks.filter((check) => !check.passed);
  const report = {
    stage: "P8.6",
    generatedAt: new Date().toISOString(),
    baseUrl: BASE,
    summary: {
      passed: failed.length === 0,
      checks: checks.length,
      failed: failed.length,
      releaseReady: failed.length === 0,
      uncommittedFiles: dirtyCount,
    },
    checks,
    docs,
    evidence: {
      acceptance: "docs/p8/acceptance-latest.json",
      security: "docs/p8/security-latest.json",
      performance: "docs/p8/performance-latest.json",
      backup: "docs/p8/backup-latest.json",
      gate: gateLog ? path.relative(ROOT, gateLog).replace(/\\/g, "/") : null,
    },
  };

  fs.writeFileSync(path.join(OUT, "release-gate-latest.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`P8 发布门禁：${report.summary.passed ? "通过" : "未通过"}`);
  for (const check of checks) console.log(`${check.passed ? "✓" : "✗"} ${check.id} ${check.name} — ${check.evidence}`);
  if (dirtyCount > 0) console.log(`！工作区仍有 ${dirtyCount} 项未提交，发布前必须提交并让 CI 复跑。`);
  console.log(`报告：${path.join(OUT, "release-gate-latest.json")}`);
  if (failed.length) process.exit(2);
}

main().catch((error) => {
  console.error(`P8 发布门禁失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
