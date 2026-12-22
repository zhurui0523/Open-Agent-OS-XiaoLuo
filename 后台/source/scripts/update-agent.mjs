#!/usr/bin/env node
/**
 * 小逻独立更新器。
 *
 * 由服务端 `/api/v2/system/update/apply` 复制到 `<home>/updates/bin/update-agent.mjs`
 * 后以 detached 进程启动；只依赖 Node 内置模块，负责：
 * 下载 → 校验 sha256 / Ed25519 签名 → 安全解包 → 停服 → 备份旧代码 →
 * 白名单替换 → 执行迁移（可选）→ 启动并做健康/版本校验 → 失败自动回滚。
 *
 * 只替换代码白名单；`.env.local`、`.data`、`.local-data`、`data`、`storage`、
 * `.backups`、`updates`、日志永远不会被写入或删除。
 */
import { spawn, spawnSync } from "node:child_process";
import {
  createHash,
  verify as cryptoVerify,
} from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

export const ALLOWED_TOP_LEVEL = [
  "dist",
  "node_modules",
  "shared",
  "public",
  "scripts",
  "adapters",
  "server.js",
  "package.json",
  "build-info.json",
  "ensure-server.ps1",
  "start.bat",
  "migrate.bat",
  "create-admin.bat",
  "README.md",
  "xiaoluo.service",
];
const ALLOWED_SET = new Set(ALLOWED_TOP_LEVEL);
const MAX_UPDATE_BYTES = 200 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 1500 * 1024 * 1024;
const MAX_EXTRACTED_FILES = 30_000;
const KEEP_BACKUPS = 2;

/* ------------------------------- tar.gz ------------------------------- */

function writeOctal(buffer, offset, length, value) {
  const text = value.toString(8).padStart(length - 1, "0");
  buffer.write(text.slice(-(length - 1)), offset, length - 1, "ascii");
  buffer[offset + length - 1] = 0;
}

function makeTarHeader(path, size, mode, type) {
  const header = Buffer.alloc(512, 0);
  let name = path;
  let prefix = "";
  if (Buffer.byteLength(name) > 100) {
    const parts = path.split("/");
    let split = -1;
    for (let index = parts.length - 1; index > 0; index -= 1) {
      const head = parts.slice(0, index).join("/");
      const tail = parts.slice(index).join("/");
      if (Buffer.byteLength(tail) <= 100 && Buffer.byteLength(head) <= 155) {
        split = index;
        break;
      }
    }
    if (split > 0) {
      prefix = parts.slice(0, split).join("/");
      name = parts.slice(split).join("/");
    } else {
      name = path.slice(-100);
    }
  }
  header.write(name, 0, 100, "utf8");
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  if (prefix) header.write(prefix, 345, 155, "utf8");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  const checksumText = checksum.toString(8).padStart(6, "0");
  header.write(checksumText, 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body) + 1;
  for (;;) {
    const candidate = `${length}${body}`;
    const actual = Buffer.byteLength(candidate);
    if (actual === length) return Buffer.from(candidate, "utf8");
    length = actual;
  }
}

/** 将文件列表打成 tar.gz（供发布脚本与测试使用）。 */
export function createTarGz(files) {
  const chunks = [];
  const pushFile = (path, data, mode) => {
    const normalized = path.replace(/\\/g, "/");
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (Buffer.byteLength(normalized) > 255) {
      const pax = paxRecord("path", normalized);
      chunks.push(
        makeTarHeader(`PaxHeaders/${Date.now()}.pax`, pax.length, 0o644, "x"),
      );
      chunks.push(pax);
      const pad = (512 - (pax.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad, 0));
    }
    chunks.push(makeTarHeader(normalized, buffer.length, mode ?? 0o644, "0"));
    chunks.push(buffer);
    const padding = (512 - (buffer.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding, 0));
  };
  for (const file of files) {
    pushFile(file.path, file.data, file.mode);
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

function parseOctal(buffer, offset, length) {
  const raw = buffer
    .subarray(offset, offset + length)
    .toString("ascii")
    .replace(/\0.*$/, "")
    .trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error("tar 数字字段损坏");
  return Number.parseInt(raw, 8);
}

function parsePax(data) {
  const result = new Map();
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) break;
    const length = Number.parseInt(data.subarray(offset, space).toString(), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = data
      .subarray(space + 1, offset + length)
      .toString("utf8")
      .replace(/\n$/, "");
    const equals = record.indexOf("=");
    if (equals > 0) {
      result.set(record.slice(0, equals), record.slice(equals + 1));
    }
    offset += length;
  }
  return result;
}

/** 解包 tar.gz，返回文件列表；拒绝路径穿越、绝对路径、符号链接与硬链接。 */
export function extractTarGz(gzipBuffer) {
  const tar = gunzipSync(gzipBuffer);
  const files = [];
  let offset = 0;
  let paxPath = "";
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header
      .subarray(0, 100)
      .toString("utf8")
      .replace(/\0.*$/, "");
    const prefix = header
      .subarray(345, 500)
      .toString("utf8")
      .replace(/\0.*$/, "");
    const size = parseOctal(header, 124, 12);
    const mode = parseOctal(header, 100, 8);
    const type = String.fromCharCode(header[156] || 0x30);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new Error("tar 数据截断");
    const data = tar.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === "x") {
      const pax = parsePax(data);
      paxPath = pax.get("path") ?? "";
      continue;
    }
    if (type === "g") continue;
    const fullPath = (paxPath || (prefix ? `${prefix}/${name}` : name))
      .replace(/\\/g, "/")
      .replace(/^\.\//, "");
    paxPath = "";
    if (!fullPath) continue;
    if (
      fullPath.startsWith("/") ||
      /^[A-Za-z]:/.test(fullPath) ||
      fullPath.split("/").some((part) => part === ".." || part === "")
    ) {
      throw new Error(`更新包包含非法路径: ${fullPath}`);
    }
    if (type === "5") continue;
    if (type !== "0" && type !== "\0" && type !== "7") {
      throw new Error(`更新包包含不支持的条目类型: ${type}`);
    }
    files.push({ path: fullPath, data: Buffer.from(data), mode });
    if (files.length > MAX_EXTRACTED_FILES) {
      throw new Error("更新包文件数量超出限制");
    }
  }
  const total = files.reduce((sum, file) => sum + file.data.length, 0);
  if (total > MAX_EXTRACTED_BYTES) {
    throw new Error("更新包解压后体积超出限制");
  }
  return files;
}

/* ---------------------------- 同步文件工具 ---------------------------- */

function logLine(home, message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    appendFileSync(join(home, "updates", "update-agent.log"), line, "utf8");
  } catch {
    // ignore
  }
  console.log(line.trimEnd());
}

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  try {
    renameSync(temp, file);
  } catch {
    try {
      unlinkSync(file);
    } catch {
      // ignore
    }
    renameSync(temp, file);
  }
}

function movePath(source, target) {
  mkdirSync(dirname(target), { recursive: true });
  try {
    renameSync(source, target);
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : "";
    if (code !== "EXDEV" && code !== "EPERM" && code !== "EACCES") throw error;
    copyTree(source, target);
    rmSync(source, { recursive: true, force: true });
  }
}

function copyTree(source, target) {
  const stat = statSync(source);
  if (stat.isDirectory()) {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source)) {
      copyTree(join(source, entry), join(target, entry));
    }
  } else {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
}

function wait(ms) {
  return new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

function isAllowedUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:") {
      return (
        process.env.UPDATE_ALLOW_INSECURE_FEED === "1" ||
        ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)
      );
    }
    return false;
  } catch {
    return false;
  }
}

function updateSignaturePayload(manifest) {
  return `${manifest.version}\n${manifest.url}\n${String(
    manifest.sha256,
  ).toLowerCase()}\n${manifest.size}`;
}

function normalizePublicKey(raw) {
  const value = raw.trim().replace(/\\n/g, "\n");
  if (value.includes("BEGIN PUBLIC KEY")) return value;
  const body = value.replace(/\s+/g, "");
  const lines = body.match(/.{1,64}/g)?.join("\n") ?? body;
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`;
}

function verifySignature(manifest, publicKey) {
  if (!manifest.signature) return false;
  try {
    return cryptoVerify(
      null,
      Buffer.from(updateSignaturePayload(manifest), "utf8"),
      normalizePublicKey(publicKey),
      Buffer.from(manifest.signature, "base64"),
    );
  } catch {
    return false;
  }
}

/* ------------------------------ 更新流程 ------------------------------ */

function pathsFor(home) {
  const root = join(home, "updates");
  return {
    root,
    pending: join(root, "pending.json"),
    status: join(root, "status.json"),
    lock: join(root, "update.lock"),
    staging: join(root, "staging"),
    backups: join(root, "backups"),
    inflight: join(root, "inflight.json"),
  };
}

function setStatus(home, next) {
  writeJsonAtomic(pathsFor(home).status, {
    ...next,
    updatedAt: new Date().toISOString(),
  });
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function acquireLock(home) {
  const lock = pathsFor(home).lock;
  mkdirSync(pathsFor(home).root, { recursive: true });
  if (existsSync(lock)) {
    try {
      const parsed = JSON.parse(readFileSync(lock, "utf8"));
      if (parsed?.pid && pidAlive(parsed.pid) && parsed.pid !== process.pid) {
        throw new Error("已有更新进程正在运行");
      }
    } catch (error) {
      if (error instanceof Error && error.message === "已有更新进程正在运行") {
        throw error;
      }
    }
    rmSync(lock, { force: true });
  }
  writeFileSync(
    lock,
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    "utf8",
  );
}

function releaseLock(home) {
  rmSync(pathsFor(home).lock, { force: true });
}

function portClosed(port, timeoutMs = 600) {
  return new Promise((resolvePort) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (closed) => {
      socket.removeAllListeners();
      socket.destroy();
      resolvePort(closed);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(false));
    socket.once("timeout", () => done(true));
    socket.once("error", () => done(true));
  });
}

async function waitPortClosed(ports, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const checks = await Promise.all(ports.map((port) => portClosed(port)));
    if (checks.every(Boolean)) return true;
    await wait(300);
  }
  return false;
}

async function stopServer(pid, ports) {
  if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // 进程可能已退出
    }
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
  }
  const closed = await waitPortClosed(ports, 20_000);
  if (!closed) {
    // 端口仍被占用时按 PID 再兜底一次
    if (Number.isInteger(pid) && pid > 0) {
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/PID", String(pid), "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } else {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }
    if (!(await waitPortClosed(ports, 12_000))) {
      throw new Error(`旧服务端口未释放: ${ports.join(", ")}`);
    }
  }
}

function startServer(home, nodePath) {
  const logFile = join(home, "updates", "server-restart.log");
  mkdirSync(dirname(logFile), { recursive: true });
  const fd = openSync(logFile, "a");
  try {
    const child = spawn(
      nodePath || process.execPath,
      ["--env-file=.env.local", "server.js"],
      {
        cwd: home,
        detached: true,
        stdio: ["ignore", fd, fd],
        windowsHide: true,
        env: { ...process.env, XIAOLUO_UPDATE_CHILD: "1" },
      },
    );
    child.unref();
    try {
      writeFileSync(
        join(home, "updates", "server.pid"),
        String(child.pid ?? ""),
        "utf8",
      );
    } catch {
      // ignore
    }
    return child.pid;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
  }
}

async function waitHealthy(port, expectedVersion, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const ready = await fetch(`http://127.0.0.1:${port}/api/v2/health/ready`, {
        signal: AbortSignal.timeout(3000),
      });
      if (ready.ok) {
        const versionResponse = await fetch(
          `http://127.0.0.1:${port}/api/v2/system/version`,
          { signal: AbortSignal.timeout(3000) },
        );
        if (versionResponse.ok) {
          const payload = await versionResponse.json();
          const actual = payload?.current?.version;
          if (!expectedVersion || actual === expectedVersion) return true;
          lastError = `版本不匹配：期望 ${expectedVersion}，实际 ${actual ?? "未知"}`;
        } else {
          lastError = `版本接口 HTTP ${versionResponse.status}`;
        }
      } else {
        lastError = `健康检查 HTTP ${ready.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : "健康检查失败";
    }
    await wait(500);
  }
  throw new Error(`新版本健康检查超时${lastError ? `：${lastError}` : ""}`);
}

function backupCurrentCode(home, backupDir) {
  mkdirSync(backupDir, { recursive: true });
  const backedUp = [];
  for (const name of ALLOWED_TOP_LEVEL) {
    const source = join(home, name);
    if (!existsSync(source)) continue;
    movePath(source, join(backupDir, name));
    backedUp.push(name);
  }
  writeJsonAtomic(join(backupDir, "backup.json"), {
    backedUp,
    createdAt: new Date().toISOString(),
  });
  return backedUp;
}

function restoreBackup(home, backupDir) {
  if (!existsSync(backupDir)) return;
  for (const name of ALLOWED_TOP_LEVEL) {
    rmSync(join(home, name), { recursive: true, force: true });
  }
  for (const name of readdirSync(backupDir)) {
    if (name === "backup.json") continue;
    movePath(join(backupDir, name), join(home, name));
  }
}

function cleanupOldBackups(home) {
  const backupsDir = pathsFor(home).backups;
  if (!existsSync(backupsDir)) return;
  const dirs = readdirSync(backupsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
  for (const name of dirs.slice(KEEP_BACKUPS)) {
    rmSync(join(backupsDir, name), { recursive: true, force: true });
  }
}

async function downloadPackage(manifest, dest) {
  if (!isAllowedUrl(manifest.url)) {
    throw new Error("更新包地址必须是 HTTPS（本机调试地址除外）");
  }
  const response = await fetch(manifest.url, {
    headers: { accept: "application/octet-stream" },
    signal: AbortSignal.timeout(180_000),
    redirect: "follow",
  });
  if (!response.ok) {
    throw new Error(`下载更新包失败：HTTP ${response.status}`);
  }
  if (!isAllowedUrl(response.url)) {
    throw new Error("更新包重定向到了不安全地址");
  }
  const length = Number(response.headers.get("content-length") || 0);
  if (length > MAX_UPDATE_BYTES) throw new Error("更新包超出大小限制");
  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.length > MAX_UPDATE_BYTES) throw new Error("更新包超出大小限制");
  if (buffer.length !== manifest.size) {
    throw new Error(
      `更新包大小不符：清单 ${manifest.size}，实际 ${buffer.length}`,
    );
  }
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, buffer);
  return buffer;
}

function runMigrations(home, nodePath) {
  return new Promise((resolveMigration, rejectMigration) => {
    const script = join(home, "scripts", "migrate-v2.mjs");
    if (!existsSync(script)) {
      rejectMigration(new Error("更新清单要求迁移，但未找到 scripts/migrate-v2.mjs"));
      return;
    }
    const logFile = join(
      home,
      "updates",
      `migrate-${new Date().toISOString().replace(/[:.]/g, "-")}.log`,
    );
    const useEnvFile = existsSync(join(home, ".env.local"));
    const args = [
      ...(useEnvFile ? ["--env-file=.env.local"] : []),
      "scripts/migrate-v2.mjs",
    ];
    const child = spawn(nodePath || process.execPath, args, {
      cwd: home,
      windowsHide: true,
      env: process.env,
    });
    let output = "";
    const collect = (chunk) => {
      output += chunk.toString();
      if (output.length > 100_000) output = output.slice(-100_000);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.on("error", rejectMigration);
    child.on("exit", (code) => {
      try {
        writeFileSync(logFile, output, "utf8");
      } catch {
        // ignore
      }
      if (code === 0) resolveMigration();
      else rejectMigration(new Error(`数据库迁移失败（退出码 ${code}）`));
    });
  });
}

async function runUpdate(options) {
  const { home, pid, nodePath, healthTimeoutMs, skipKill } = options;
  const paths = pathsFor(home);
  mkdirSync(paths.root, { recursive: true });
  acquireLock(home);
  let stage = "init";
  let stopped = false;
  let replaced = false;
  let backupDir = "";
  let manifest;
  let oldVersion = "";
  let port = 3000;
  let newPid = 0;
  try {
    if (!existsSync(paths.pending)) throw new Error("缺少 pending.json");
    const pending = JSON.parse(readFileSync(paths.pending, "utf8"));
    manifest = pending.manifest;
    oldVersion = String(pending.fromVersion || "unknown");
    port = Number(pending.port) || 3000;
    if (!manifest || typeof manifest !== "object") {
      throw new Error("pending.json 中的更新清单无效");
    }
    if (!manifest.version || !manifest.url || !manifest.sha256) {
      throw new Error("更新清单缺少必要字段");
    }
    const publicKey = String(pending.publicKey || process.env.UPDATE_PUBLIC_KEY || "");
    const allowUnsigned = pending.allowUnsigned === true;
    if (publicKey) {
      if (!verifySignature(manifest, publicKey)) {
        throw new Error("更新清单签名校验失败");
      }
    } else if (!allowUnsigned) {
      throw new Error("未配置更新公钥，已拒绝未签名更新");
    }
    if (
      manifest.minVersion &&
      compareVersionNumbers(manifest.version, manifest.minVersion) < 0 &&
      compareVersionNumbers(oldVersion, manifest.minVersion) < 0
    ) {
      throw new Error(`当前版本过低，需要先升级到 ${manifest.minVersion}`);
    }

    setStatus(home, {
      state: "downloading",
      version: manifest.version,
      fromVersion: oldVersion,
      message: "正在下载更新包",
      progress: 10,
    });
    stage = "download";
    const versionDir = join(paths.staging, manifest.version);
    rmSync(versionDir, { recursive: true, force: true });
    mkdirSync(versionDir, { recursive: true });
    const packageFile = join(versionDir, "package.tar.gz");
    const buffer = await downloadPackage(manifest, packageFile);

    setStatus(home, {
      state: "verifying",
      version: manifest.version,
      fromVersion: oldVersion,
      message: "正在校验更新包",
      progress: 30,
    });
    stage = "verify";
    const digest = createHash("sha256").update(buffer).digest("hex");
    if (digest !== String(manifest.sha256).toLowerCase()) {
      throw new Error("更新包 sha256 校验失败");
    }

    setStatus(home, {
      state: "extracting",
      version: manifest.version,
      fromVersion: oldVersion,
      message: "正在解包并检查文件",
      progress: 45,
    });
    stage = "extract";
    const files = extractTarGz(buffer);
    if (files.length === 0) throw new Error("更新包为空");
    const topLevels = new Set(files.map((file) => file.path.split("/")[0]));
    for (const top of topLevels) {
      if (!ALLOWED_SET.has(top)) {
        throw new Error(`更新包包含不允许覆盖的路径: ${top}`);
      }
    }
    if (!topLevels.has("dist") || !topLevels.has("server.js")) {
      throw new Error("更新包缺少 dist/ 或 server.js");
    }
    const extractedRoot = join(versionDir, "extracted");
    rmSync(extractedRoot, { recursive: true, force: true });
    mkdirSync(extractedRoot, { recursive: true });
    for (const file of files) {
      const dest = join(extractedRoot, ...file.path.split("/"));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, file.data);
    }

    if (!skipKill) {
      setStatus(home, {
        state: "stopping",
        version: manifest.version,
        fromVersion: oldVersion,
        message: "正在停止旧服务",
        progress: 55,
      });
      stage = "stop";
      await stopServer(pid, [port, port + 1]);
      stopped = true;
    } else {
      stopped = true;
    }

    setStatus(home, {
      state: "backing_up",
      version: manifest.version,
      fromVersion: oldVersion,
      message: "正在备份旧版本代码",
      progress: 65,
    });
    stage = "backup";
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupDir = join(paths.backups, `${oldVersion}-${stamp}`);
    backupCurrentCode(home, backupDir);
    writeJsonAtomic(paths.inflight, {
      backupDir,
      fromVersion: oldVersion,
      toVersion: manifest.version,
      startedAt: new Date().toISOString(),
    });

    setStatus(home, {
      state: "replacing",
      version: manifest.version,
      fromVersion: oldVersion,
      message: "正在替换程序文件",
      progress: 75,
    });
    stage = "replace";
    for (const top of ALLOWED_TOP_LEVEL) {
      const source = join(extractedRoot, top);
      if (!existsSync(source)) continue;
      movePath(source, join(home, top));
    }
    replaced = true;

    if (manifest.migrations === true) {
      setStatus(home, {
        state: "migrating",
        version: manifest.version,
        fromVersion: oldVersion,
        message: "正在执行数据库迁移",
        progress: 82,
      });
      stage = "migrate";
      await runMigrations(home, nodePath);
    }

    setStatus(home, {
      state: "starting",
      version: manifest.version,
      fromVersion: oldVersion,
      message: "正在启动新版本",
      progress: 90,
    });
    stage = "start";
    newPid = startServer(home, nodePath);
    setStatus(home, {
      state: "verifying_server",
      version: manifest.version,
      fromVersion: oldVersion,
      message: "正在等待新版本就绪",
      progress: 95,
    });
    stage = "health";
    await waitHealthy(port, manifest.version, healthTimeoutMs);
    rmSync(paths.inflight, { force: true });
    rmSync(paths.pending, { force: true });
    setStatus(home, {
      state: "done",
      version: manifest.version,
      fromVersion: oldVersion,
      message: "更新完成，服务已恢复",
      progress: 100,
    });
    logLine(home, `更新成功：${oldVersion} -> ${manifest.version}`);
    cleanupOldBackups(home);
    return { ok: true, state: "done", version: manifest.version };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logLine(home, `更新失败（stage=${stage}）：${message}`);
    if (replaced) {
      try {
        if (newPid) {
          try {
            process.kill(newPid, "SIGTERM");
          } catch {
            // ignore
          }
          if (process.platform === "win32") {
            spawnSync("taskkill", ["/PID", String(newPid), "/F"], {
              stdio: "ignore",
              windowsHide: true,
            });
          }
          await waitPortClosed([port, port + 1], 12_000);
        }
        restoreBackup(home, backupDir);
        rmSync(paths.inflight, { force: true });
        startServer(home, nodePath);
        try {
          await waitHealthy(port, oldVersion, healthTimeoutMs);
        } catch {
          // 旧版本启动失败也要记录，交给人工处理
        }
        setStatus(home, {
          state: "rolled_back",
          version: oldVersion,
          fromVersion: oldVersion,
          message: "更新失败，已自动回滚到旧版本",
          error: message,
          progress: 100,
        });
        return { ok: false, state: "rolled_back", error: message };
      } catch (rollbackError) {
        const rollbackMessage =
          rollbackError instanceof Error
            ? rollbackError.message
            : String(rollbackError);
        setStatus(home, {
          state: "failed",
          version: manifest?.version,
          fromVersion: oldVersion,
          message: "更新失败，且自动回滚失败",
          error: `${message}；回滚失败：${rollbackMessage}`,
        });
        return {
          ok: false,
          state: "failed",
          error: `${message}；回滚失败：${rollbackMessage}`,
        };
      }
    }
    if (stopped) {
      // 还没替换代码但旧服务已停：重新拉起旧服务
      try {
        startServer(home, nodePath);
      } catch {
        // ignore
      }
    }
    setStatus(home, {
      state: "failed",
      version: manifest?.version,
      fromVersion: oldVersion,
      message: "更新失败，旧版本代码未被改动",
      error: message,
    });
    return { ok: false, state: "failed", error: message };
  } finally {
    releaseLock(home);
  }
}

function compareVersionNumbers(left, right) {
  const parse = (value) =>
    String(value)
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((part) => Number.parseInt(part, 10))
      .map((part) => (Number.isNaN(part) ? 0 : part));
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const av = a[index] ?? 0;
    const bv = b[index] ?? 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  return 0;
}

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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const home = resolve(args.home || process.cwd());
  const pid = args.pid ? Number.parseInt(args.pid, 10) : 0;
  const healthTimeoutMs = Number.parseInt(args["health-timeout-ms"] || "", 10) || 60_000;
  const result = await runUpdate({
    home,
    pid,
    nodePath: args.node || process.execPath,
    healthTimeoutMs,
    skipKill: args["skip-kill"] === "true",
  });
  if (!result.ok) process.exitCode = 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}