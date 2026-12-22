#!/usr/bin/env node
/**
 * P8.2 安全测试
 *
 * 覆盖：未鉴权边界、越权、SQL 注入、登录限流、供应链签名、路径穿越、
 * 安全响应头、密钥明文泄露。
 *
 * 用法：
 *   $env:AGENTOS_API_KEY="xaos_..."
 *   node scripts/p8-security-audit.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.AGENTOS_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const API_KEY = process.env.AGENTOS_API_KEY || "";
const WORKSPACE_ID = process.env.AGENTOS_WORKSPACE_ID || "";
const OUT_DIR = path.join(ROOT, "docs", "p8");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function http(method, route, { auth = false, key, body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (auth) headers.authorization = `Bearer ${key || API_KEY}`;
  const response = await fetch(`${BASE}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers.entries()),
    text,
    json,
  };
}

function manifest(extra = {}) {
  return {
    schemaVersion: "2.0",
    protocolVersion: "1.0.0",
    id: "dev.security.p8-audit",
    name: "P8 安全审计组件",
    version: "1.0.0",
    description: "仅用于安全门禁拒绝验证，不应进入 Registry。",
    type: "skill",
    access: { scope: "marketplace" },
    runtime: { type: "declarative" },
    permissions: ["models:list", "models:invoke"],
    contributes: {
      skills: [
        {
          id: "dev.security.p8-audit.main",
          title: "P8 安全审计",
          description: "安全门禁用例",
          modality: "text",
          inputSchema: { type: "object", properties: {} },
          outputSchema: { type: "object", properties: {} },
          "x-xiaoluo-instructions": "只用于安全测试。",
        },
      ],
      agents: [],
      workflows: [],
      nodes: [],
      panels: [],
      modelProviders: [],
    },
    ...extra,
  };
}

async function main() {
  assert(API_KEY, "缺少 AGENTOS_API_KEY");
  assert(WORKSPACE_ID, "缺少 AGENTOS_WORKSPACE_ID");

  const checks = [];
  const record = (id, name, passed, evidence) => checks.push({ id, name, passed, evidence });

  // 1. 未鉴权边界
  const adminAnon = await http("GET", "/api/v2/admin/package-trust");
  record("SEC-01", "未鉴权不能读取信任中心", adminAnon.status === 401, `HTTP ${adminAnon.status}`);

  const keysAnon = await http("GET", "/api/v2/developer/keys");
  record("SEC-02", "未鉴权不能读取 API Key", keysAnon.status === 401, `HTTP ${keysAnon.status}`);

  // 2. API Key 不能冒充系统管理员
  const adminByKey = await http("GET", "/api/v2/admin/package-trust", { auth: true });
  record("SEC-03", "API Key 不能访问系统管理员接口", adminByKey.status === 401 || adminByKey.status === 403, `HTTP ${adminByKey.status}`);

  // 3. API Key 不能跨工作区
  const crossWorkspace = await http(
    "GET",
    "/api/v2/developer/overview?workspaceId=00000000-0000-0000-0000-000000000000",
    { auth: true },
  );
  record("SEC-04", "API Key 不能跨工作区读取", crossWorkspace.status === 403, `HTTP ${crossWorkspace.status}`);

  // 4. SQL 注入
  const sqlInjection = await http("POST", "/api/v2/auth/login", {
    body: { identifier: "' OR 1=1 --", password: "x" },
  });
  record("SEC-05", "登录不接受 SQL 注入", sqlInjection.status === 401, `HTTP ${sqlInjection.status}`);

  // 5. 登录限流
  let limitedAt = 0;
  const rateProbe = `p8-rate-limit-${Date.now()}@xiaoluo.local`;
  for (let i = 0; i < 12; i += 1) {
    const response = await http("POST", "/api/v2/auth/login", {
      body: { identifier: rateProbe, password: `bad-${i}` },
    });
    if (response.status === 429) {
      limitedAt = i + 1;
      break;
    }
  }
  record("SEC-06", "连续失败登录触发限流", limitedAt > 0, limitedAt ? `第 ${limitedAt} 次返回 429` : "12 次未触发 429");

  // 6. 未签名发布被拒绝
  const unsigned = await http("POST", "/api/v2/developer/publish", {
    auth: true,
    body: { workspaceId: WORKSPACE_ID, manifest: manifest({ id: "dev.security.p8-unsigned" }) },
  });
  record("SEC-07", "未签名 Package 被拒绝", unsigned.status === 400, `HTTP ${unsigned.status}`);

  // 7. 伪造签名被拒绝
  const forged = await http("POST", "/api/v2/developer/publish", {
    auth: true,
    body: {
      workspaceId: WORKSPACE_ID,
      manifest: manifest({ id: "dev.security.p8-forged" }),
      signature: Buffer.from("forged signature").toString("base64"),
      publisherKeyId: "publisher_key_does_not_exist",
    },
  });
  record("SEC-08", "伪造签名 Package 被拒绝", forged.status >= 400 && forged.status < 500, `HTTP ${forged.status}`);

  // 8. 路径穿越 Manifest 被安全扫描标记
  const traversal = await http("POST", "/api/v2/developer/validate", {
    auth: true,
    body: {
      workspaceId: WORKSPACE_ID,
      manifest: manifest({
        id: "dev.security.p8-traversal",
        runtime: { type: "remote-api", entry: "file:///C:/Windows/System32/config/SAM" },
        permissions: ["models:invoke"],
      }),
    },
  });
  const traversalIssues = traversal.json?.security?.issues ?? [];
  const migrationIssues = traversal.json?.migration?.issues ?? [];
  const traversalHigh = traversal.json?.security?.risk === "high" ||
    traversalIssues.some((issue) => /origin|runtime|path|url|permission/i.test(String(issue.code ?? issue.message)));
  record(
    "SEC-09",
    "路径穿越/非法运行入口被标记",
    traversal.status === 200 && (traversal.json?.ok === false || traversalHigh),
    `HTTP ${traversal.status}, ok=${traversal.json?.ok}, scanIssues=${traversalIssues.length}, migrationIssues=${migrationIssues.length}`,
  );

  // 9. 安全响应头
  const root = await http("GET", "/");
  const csp = root.headers["content-security-policy"] ?? "";
  record(
    "SEC-10",
    "应用返回 CSP / nosniff / frame 限制",
    csp.includes("default-src") &&
      csp.includes("frame-ancestors") &&
      root.headers["x-content-type-options"] === "nosniff" &&
      (root.headers["x-frame-options"] === "DENY" || csp.includes("frame-ancestors 'none'") || csp.includes("frame-ancestors 'self'")),
    `CSP=${csp.slice(0, 80)}…`,
  );

  // 10. 响应不泄露明文 Key
  const overview = await http(
    "GET",
    `/api/v2/developer/overview?workspaceId=${encodeURIComponent(WORKSPACE_ID)}`,
    { auth: true },
  );
  const keys = await http("GET", "/api/v2/developer/keys", { auth: true });
  const leakedInResponse = [overview.text, keys.text].some((text) => text.includes(API_KEY));
  record("SEC-11", "开发者接口不回显明文 Key", overview.status === 200 && !leakedInResponse, `overview=${overview.status}, keys=${keys.status}`);

  // 11. 静态文件不泄露明文 Key
  const keyFile = process.env.P8_KEY_FILE ||
    path.resolve(ROOT, "..", "xiaoluo-server", ".data", "ecosystem", "api-keys.json");
  const keyFileText = fs.existsSync(keyFile) ? fs.readFileSync(keyFile, "utf8") : "";
  record("SEC-12", "API Key 仅存 SHA-256 摘要", keyFileText.length > 0 && !keyFileText.includes(API_KEY), `文件 ${keyFileText.length} 字节，未含明文`);

  const failed = checks.filter((check) => !check.passed);
  const report = {
    stage: "P8.2",
    generatedAt: new Date().toISOString(),
    baseUrl: BASE,
    summary: {
      total: checks.length,
      passed: checks.length - failed.length,
      failed: failed.length,
      risk: failed.length === 0 ? "none" : "P0/P1",
    },
    checks,
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const latest = path.join(OUT_DIR, "security-latest.json");
  const versioned = path.join(OUT_DIR, `security-${stamp}.json`);
  const text = `${JSON.stringify(report, null, 2)}\n`;
  fs.writeFileSync(latest, text, "utf8");
  fs.writeFileSync(versioned, text, "utf8");
  console.log(`P8 安全审计：${report.summary.passed}/${report.summary.total} 通过`);
  for (const check of checks) {
    console.log(`${check.passed ? "✓" : "✗"} ${check.id} ${check.name} — ${check.evidence}`);
  }
  console.log(`报告：${latest}`);
  if (failed.length) process.exit(2);
}

main().catch((error) => {
  console.error(`P8 安全审计失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
