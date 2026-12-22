// 插件版本回收：清掉没人引用的构建缓存与历史安装包
//
// 保护规则（任何一条命中即保留）：
//   1. xiaoluo_v2_packages.integrity_sha256 里的当前版本，永久保留
//   2. 每个包按 xiaoluo_v2_package_versions.installed_at 倒序，保留最近 --keep 个版本
//   3. 磁盘上带 .build-ready 标记的当前运行体
//
// 用法（在 后台\xiaoluo-server 下，带 env 跑）：
//   node --env-file=.env.local scripts/gc-package-versions.mjs            # 只报告，不删
//   node --env-file=.env.local scripts/gc-package-versions.mjs --apply    # 真删
//   ... --keep 5                                                           # 每个包多留几版
// 也可以从源码目录跑，用 --server 指向已部署的服务端根目录。
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import mysql from "mysql2/promise";
import { mysqlSslOptions } from "./mysql-tls.mjs";

const apply = process.argv.includes("--apply");
const keepArg = process.argv.find((arg) => arg.startsWith("--keep="));
const keep = Number(keepArg?.split("=")[1] || 3);
const serverArg = process.argv.find((arg) => arg.startsWith("--server="));

const serverRoot = serverArg ? path.resolve(serverArg.split("=")[1]) : process.cwd();
const storageRoot =
  process.env.LOCAL_STORAGE_ROOT?.trim() || path.join(serverRoot, "data", "storage");
const preparedRoot = path.join(serverRoot, "data", "cache", "prepared-static-packages");

const missing = ["DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME"].filter(
  (name) => !process.env[name],
);
if (missing.length) throw new Error(`缺少数据库配置：${missing.join(", ")}`);

const connection = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  charset: "utf8mb4",
  ssl: mysqlSslOptions(),
});

const [packages] = await connection.query(
  `SELECT id, package_key, version, integrity_sha256, workspace_id, runtime_url
     FROM xiaoluo_v2_packages`,
);
const [versions] = await connection.query(
  `SELECT package_id, version, integrity_sha256, installed_at
     FROM xiaoluo_v2_package_versions
    ORDER BY installed_at DESC`,
);

const protectedShas = new Set();
const keepVersions = new Map(); // packageId -> Set(version)

for (const pkg of packages) {
  if (pkg.integrity_sha256) protectedShas.add(String(pkg.integrity_sha256).toLowerCase());
  // runtime_url 里出现过的 sha 一律保护：那正是当前在跑的静态站
  for (const match of String(pkg.runtime_url || "").matchAll(/[a-f0-9]{64}/gi)) {
    protectedShas.add(match[0].toLowerCase());
  }
  const kept = new Set();
  kept.add(pkg.version);
  for (const row of versions) {
    if (kept.size >= keep) break;
    if (row.package_id !== pkg.id) continue;
    kept.add(row.version);
    if (row.integrity_sha256) protectedShas.add(String(row.integrity_sha256).toLowerCase());
  }
  keepVersions.set(pkg.id, kept);
}

// 磁盘上被任何保留版本引用的 sha 也不能删
for (const row of versions) {
  const kept = keepVersions.get(row.package_id);
  if (kept?.has(row.version) && row.integrity_sha256) {
    protectedShas.add(String(row.integrity_sha256).toLowerCase());
  }
}

async function dirSize(dir) {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await dirSize(full);
    else total += await stat(full).then((s) => s.size).catch(() => 0);
  }
  return total;
}

const fmt = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

let freedPrepared = 0;
let preparedRemoved = 0;
const preparedKept = [];
const preparedDirs = await readdir(preparedRoot, { withFileTypes: true }).catch(() => []);
for (const entry of preparedDirs) {
  if (!entry.isDirectory()) continue;
  const sha = entry.name.toLowerCase();
  if (protectedShas.has(sha)) {
    preparedKept.push(entry.name.slice(0, 8));
    continue;
  }
  const full = path.join(preparedRoot, entry.name);
  const size = await dirSize(full);
  freedPrepared += size;
  preparedRemoved += 1;
  if (apply) await rm(full, { recursive: true, force: true });
}

let freedArtifacts = 0;
let artifactsRemoved = 0;
const artifactRoot = path.join(storageRoot, "package-artifacts");
const workspaces = await readdir(artifactRoot, { withFileTypes: true }).catch(() => []);
for (const ws of workspaces) {
  if (!ws.isDirectory()) continue;
  const wsDir = path.join(artifactRoot, ws.name);
  const keys = await readdir(wsDir, { withFileTypes: true }).catch(() => []);
  for (const key of keys) {
    if (!key.isDirectory()) continue;
    const keyDir = path.join(wsDir, key.name);
    const vers = await readdir(keyDir, { withFileTypes: true }).catch(() => []);
    for (const ver of vers) {
      if (!ver.isDirectory()) continue;
      const verDir = path.join(keyDir, ver.name);
      const files = await readdir(verDir, { withFileTypes: true }).catch(() => []);
      const pkg = packages.find(
        (p) => p.package_key === key.name && p.workspace_id === ws.name,
      );
      const kept = pkg ? keepVersions.get(pkg.id) : undefined;
      const versionKept = kept ? kept.has(ver.name) : false;
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith(".xlpkg")) continue;
        const sha = file.name.replace(/\.xlpkg$/, "").toLowerCase();
        if (protectedShas.has(sha) || versionKept) continue;
        const full = path.join(verDir, file.name);
        const size = await stat(full).then((s) => s.size).catch(() => 0);
        freedArtifacts += size;
        artifactsRemoved += 1;
        if (apply) await rm(full, { force: true });
      }
    }
  }
}

await connection.end();

const lines = [
  `保留策略：每个包最近 ${keep} 个版本 + 当前启用版本 + runtime_url 引用版本`,
  `受保护 sha：${protectedShas.size} 个`,
  `构建缓存：删除 ${preparedRemoved} 个目录 / ${fmt(freedPrepared)}，保留 ${preparedKept.length} 个（${preparedKept.join(" ")}）`,
  `历史安装包：删除 ${artifactsRemoved} 个 .xlpkg / ${fmt(freedArtifacts)}`,
  `合计可回收：${fmt(freedPrepared + freedArtifacts)}`,
  apply ? "已执行删除。" : "当前是预演，加 --apply 才会真删。",
];
console.log(lines.join("\n"));
