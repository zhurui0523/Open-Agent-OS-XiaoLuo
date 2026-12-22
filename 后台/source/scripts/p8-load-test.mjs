#!/usr/bin/env node
/**
 * P8.3 性能与可靠性测试
 *
 * 场景：
 *   - 公共协议目录：50 VUs × 12s
 *   - Marketplace 读取：30 VUs × 12s
 *   - 开发者概览（API Key + DB）：20 VUs × 12s
 *
 * 可靠性：
 *   - 内核边界连续 30 次均为 401
 *   - 协议目录连续 20 次均返回 10 类协议
 *
 * 用法：
 *   $env:AGENTOS_API_KEY="xaos_..."
 *   node scripts/p8-load-test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.AGENTOS_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const API_KEY = process.env.AGENTOS_API_KEY || "";
const WORKSPACE_ID = process.env.AGENTOS_WORKSPACE_ID || "";
const OUT_DIR = path.join(ROOT, "docs", "p8");

const THRESHOLDS = {
  p95Ms: 800,
  p99Ms: 1500,
  errorRate: 0.01,
  fiveHundredRate: 0,
  minRps: 20,
};

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

async function one(url, { key } = {}) {
  const started = performance.now();
  let status = 0;
  let ok = false;
  try {
    const response = await fetch(url, {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      redirect: "manual",
    });
    status = response.status;
    ok = response.ok;
    await response.arrayBuffer();
  } catch {
    status = 0;
  }
  return { durationMs: performance.now() - started, status, ok };
}

async function scenario(name, route, { concurrency, durationMs, key }) {
  const url = `${BASE}${route}`;
  const samples = [];
  const startedAt = Date.now();
  let stop = false;

  async function worker() {
    while (!stop) {
      samples.push(await one(url, { key }));
      if (Date.now() - startedAt >= durationMs) stop = true;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedSec = (Date.now() - startedAt) / 1000;
  const durations = samples.map((sample) => sample.durationMs);
  const errors = samples.filter((sample) => !sample.ok);
  const fiveHundred = samples.filter((sample) => sample.status >= 500);
  return {
    name,
    route,
    concurrency,
    elapsedSec: Number(elapsedSec.toFixed(2)),
    requests: samples.length,
    rps: Number((samples.length / elapsedSec).toFixed(1)),
    errorRate: Number((errors.length / Math.max(1, samples.length)).toFixed(4)),
    fiveHundred: fiveHundred.length,
    latencyMs: {
      min: Math.round(Math.min(...durations)),
      p50: Math.round(percentile(durations, 50)),
      p95: Math.round(percentile(durations, 95)),
      p99: Math.round(percentile(durations, 99)),
      max: Math.round(Math.max(...durations)),
    },
    statuses: Object.fromEntries(
      [...new Set(samples.map((sample) => sample.status))].sort().map((status) => [
        String(status),
        samples.filter((sample) => sample.status === status).length,
      ]),
    ),
  };
}

async function reliability() {
  const kernel = [];
  for (let i = 0; i < 30; i += 1) {
    kernel.push((await one(`${BASE}/api/v2/kernel/health`)).status);
  }
  const kernelConsistent = kernel.every((status) => status === 401);

  const protocols = [];
  for (let i = 0; i < 20; i += 1) {
    const response = await fetch(`${BASE}/api/v2/protocols`);
    const json = await response.json().catch(() => null);
    protocols.push({ status: response.status, count: json?.count ?? json?.protocols?.length ?? 0 });
  }
  const protocolConsistent = protocols.every((item) => item.status === 200 && item.count === 10);

  const marketplace = [];
  for (let i = 0; i < 20; i += 1) {
    const response = await fetch(`${BASE}/api/v2/marketplace`, {
      headers: { authorization: `Bearer ${API_KEY}` },
    });
    const json = await response.json().catch(() => null);
    marketplace.push({ status: response.status, items: Array.isArray(json?.items) ? json.items.length : -1 });
  }
  const marketplaceConsistent = marketplace.every((item) => item.status === 200 && item.items >= 1);

  return {
    kernelBoundary: {
      runs: kernel.length,
      allUnauthorized: kernelConsistent,
      statuses: [...new Set(kernel)],
    },
    protocolCatalog: {
      runs: protocols.length,
      allTenProtocols: protocolConsistent,
      counts: [...new Set(protocols.map((item) => item.count))],
    },
    marketplaceRead: {
      runs: marketplace.length,
      allNonEmpty: marketplaceConsistent,
      itemCounts: [...new Set(marketplace.map((item) => item.items))],
    },
  };
}

async function main() {
  if (!API_KEY || !WORKSPACE_ID) {
    throw new Error("缺少 AGENTOS_API_KEY 或 AGENTOS_WORKSPACE_ID");
  }

  // 预热
  await Promise.all([
    one(`${BASE}/api/v2/protocols`),
    one(`${BASE}/api/v2/marketplace`),
    one(`${BASE}/api/v2/developer/overview?workspaceId=${encodeURIComponent(WORKSPACE_ID)}`, { key: API_KEY }),
  ]);

  const scenarios = [];
  scenarios.push(await scenario("公共协议目录", "/api/v2/protocols", { concurrency: 50, durationMs: 12000 }));
  scenarios.push(await scenario("Marketplace 读取", "/api/v2/marketplace", { concurrency: 30, durationMs: 12000, key: API_KEY }));
  scenarios.push(
    await scenario(
      "开发者概览（API Key + DB）",
      `/api/v2/developer/overview?workspaceId=${encodeURIComponent(WORKSPACE_ID)}`,
      { concurrency: 20, durationMs: 12000, key: API_KEY },
    ),
  );
  const reliable = await reliability();

  const failures = [];
  for (const item of scenarios) {
    if (item.latencyMs.p95 > THRESHOLDS.p95Ms) failures.push(`${item.name} p95 ${item.latencyMs.p95}ms > ${THRESHOLDS.p95Ms}ms`);
    if (item.latencyMs.p99 > THRESHOLDS.p99Ms) failures.push(`${item.name} p99 ${item.latencyMs.p99}ms > ${THRESHOLDS.p99Ms}ms`);
    if (item.errorRate > THRESHOLDS.errorRate) failures.push(`${item.name} 错误率 ${item.errorRate} > ${THRESHOLDS.errorRate}`);
    if (item.fiveHundred > THRESHOLDS.fiveHundredRate) failures.push(`${item.name} 出现 ${item.fiveHundred} 个 5xx`);
    if (item.rps < THRESHOLDS.minRps) failures.push(`${item.name} RPS ${item.rps} < ${THRESHOLDS.minRps}`);
  }
  if (!reliable.kernelBoundary.allUnauthorized) failures.push("内核边界未保持 401");
  if (!reliable.protocolCatalog.allTenProtocols) failures.push("协议目录数量不稳定");
  if (!reliable.marketplaceRead.allNonEmpty) failures.push("Marketplace 读取不稳定");

  const report = {
    stage: "P8.3",
    generatedAt: new Date().toISOString(),
    baseUrl: BASE,
    thresholds: THRESHOLDS,
    summary: {
      scenarios: scenarios.length,
      totalRequests: scenarios.reduce((sum, item) => sum + item.requests, 0),
      failures: failures.length,
      passed: failures.length === 0,
    },
    scenarios,
    reliability: reliable,
    failures,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const text = `${JSON.stringify(report, null, 2)}\n`;
  fs.writeFileSync(path.join(OUT_DIR, "performance-latest.json"), text, "utf8");
  fs.writeFileSync(path.join(OUT_DIR, `performance-${stamp}.json`), text, "utf8");

  console.log(`P8 性能与可靠性：${failures.length === 0 ? "通过" : "未通过"}`);
  for (const item of scenarios) {
    console.log(
      `- ${item.name}: ${item.requests} req / ${item.elapsedSec}s, RPS ${item.rps}, p50 ${item.latencyMs.p50}ms, p95 ${item.latencyMs.p95}ms, p99 ${item.latencyMs.p99}ms, 错误率 ${(item.errorRate * 100).toFixed(2)}%, 5xx ${item.fiveHundred}`,
    );
  }
  console.log(
    `- 可靠性: kernel 30/30=${reliable.kernelBoundary.allUnauthorized}, protocols 20/20=${reliable.protocolCatalog.allTenProtocols}, marketplace 20/20=${reliable.marketplaceRead.allNonEmpty}`,
  );
  if (failures.length) {
    for (const failure of failures) console.log(`✗ ${failure}`);
    process.exit(2);
  }
}

main().catch((error) => {
  console.error(`P8 性能测试失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
