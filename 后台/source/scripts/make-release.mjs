#!/usr/bin/env node
/**
 * 生成小逻服务端自动更新发布包（tar.gz + latest.json）。
 *
 * 用法示例：
 *   node scripts/make-release.mjs \
 *     --home . --version 2026.12.21.1 \
 *     --out ./releases \
 *     --url https://your-bucket.oss-cn-shenzhen.aliyuncs.com/releases/XiaoLuo-Server-Update-2026.12.21.1.tar.gz \
 *     --notes "修复预览持久化" --migrations \
 *     --private-key ./update-signing-key.pem
 *
 * 只打包代码白名单；`.env*`、数据目录、日志、历史备份永远不会进入发布包。
 */
import { createHash, createPrivateKey, sign } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTarGz } from "./update-agent.mjs";

const PACKAGE_TOP_LEVEL = [
  "dist",
  "node_modules",
  "shared",
  "public",
  "scripts",
  "adapters",
  "server.js",
  "package.json",
  "ensure-server.ps1",
  "start.bat",
  "migrate.bat",
  "create-admin.bat",
  "README.md",
  "xiaoluo.service",
];
const EXCLUDED_NAMES = new Set([
  ".env",
  ".env.local",
  ".env.local.example",
  ".data",
  ".local-data",
  "data",
  "storage",
  ".backups",
  "updates",
  ".git",
]);

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      result[key] = next;
      index += 1;
    } else {
      result[key] = "true";
    }
  }
  return result;
}

function collectFiles(home, relativePath, files) {
  const absolute = join(home, relativePath);
  if (!existsSync(absolute)) return;
  const stat = statSync(absolute);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(absolute).sort()) {
      if (EXCLUDED_NAMES.has(entry)) continue;
      if (entry.startsWith("dist.prev-")) continue;
      collectFiles(home, `${relativePath}/${entry}`, files);
    }
    return;
  }
  if (!stat.isFile()) return;
  files.push({
    path: relativePath.replace(/\\/g, "/"),
    data: readFileSync(absolute),
    mode: relativePath.endsWith(".sh") || relativePath.endsWith(".mjs")
      ? 0o755
      : 0o644,
  });
}

function signaturePayload(manifest) {
  return `${manifest.version}\n${manifest.url}\n${manifest.sha256.toLowerCase()}\n${manifest.size}`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const home = resolve(args.home || process.cwd());
  const version = String(args.version || "").trim();
  if (!/^[0-9A-Za-z._+-]{1,64}$/.test(version)) {
    throw new Error("必须指定合法版本号：--version 2026.12.21.1");
  }
  const url = String(args.url || "").trim();
  if (!/^https?:\/\//.test(url)) {
    throw new Error("必须指定下载地址：--url https://.../XiaoLuo-Server-Update-<version>.tar.gz");
  }
  const outDir = resolve(args.out || join(home, "releases"));
  mkdirSync(outDir, { recursive: true });

  const files = [];
  for (const top of PACKAGE_TOP_LEVEL) {
    collectFiles(home, top, files);
  }
  if (!files.some((file) => file.path.startsWith("dist/"))) {
    throw new Error(`目录 ${home} 下没有 dist/，无法生成发布包`);
  }
  if (!files.some((file) => file.path === "server.js")) {
    throw new Error(`目录 ${home} 下没有 server.js，无法生成发布包`);
  }
  const buildInfo = {
    version,
    commit: String(args.commit || process.env.XIAOLUO_GIT_COMMIT || ""),
    builtAt: new Date().toISOString(),
  };
  files.push({
    path: "build-info.json",
    data: Buffer.from(`${JSON.stringify(buildInfo, null, 2)}\n`, "utf8"),
    mode: 0o644,
  });

  const archive = createTarGz(files);
  const archiveName = `XiaoLuo-Server-Update-${version}.tar.gz`;
  const archivePath = join(outDir, archiveName);
  writeFileSync(archivePath, archive);
  const sha256 = createHash("sha256").update(archive).digest("hex");

  let privateKeyRaw = args["private-key"]
    ? readFileSync(resolve(args["private-key"]), "utf8")
    : process.env.UPDATE_SIGNING_KEY || "";
  if (privateKeyRaw && !privateKeyRaw.includes("BEGIN PRIVATE KEY")) {
    if (existsSync(privateKeyRaw)) {
      privateKeyRaw = readFileSync(privateKeyRaw, "utf8");
    } else {
      privateKeyRaw = privateKeyRaw.replace(/\\n/g, "\n");
    }
  }

  const manifest = {
    version,
    ...(args["min-version"]
      ? { minVersion: String(args["min-version"]).trim() }
      : {}),
    url,
    sha256,
    size: archive.length,
    ...(args.notes ? { notes: String(args.notes).slice(0, 5000) } : {}),
    migrations: args.migrations === "true",
    releasedAt: new Date().toISOString(),
  };
  if (privateKeyRaw) {
    const key = createPrivateKey(privateKeyRaw);
    manifest.signature = sign(
      null,
      Buffer.from(signaturePayload(manifest), "utf8"),
      key,
    ).toString("base64");
  } else {
    console.warn(
      "[warn] 未提供签名私钥（--private-key 或 UPDATE_SIGNING_KEY），latest.json 将不包含 signature；生产环境会被更新校验拒绝。",
    );
  }

  const manifestPath = join(outDir, "latest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(
    JSON.stringify(
      {
        ok: true,
        archive: archivePath,
        manifest: manifestPath,
        version,
        size: archive.length,
        files: files.length,
        sha256,
        signed: Boolean(manifest.signature),
      },
      null,
      2,
    ),
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

