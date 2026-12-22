import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  compareVersions,
  evaluateUpdate,
  updateSignaturePayload,
  validateUpdateManifest,
  verifyManifestSignature,
} from "../app/lib/app-update.ts";
import { createTarGz, extractTarGz } from "../scripts/update-agent.mjs";

const sourceRoot = join(fileURLToPath(new URL("..", import.meta.url)));
const updaterScript = join(sourceRoot, "scripts", "update-agent.mjs");

function fakeServerSource() {
  return `import http from "node:http";
import { readFileSync } from "node:fs";
const port = Number(process.env.PORT);
const version = readFileSync(new URL("./dist/version.txt", import.meta.url), "utf8").trim();
const server = http.createServer((req, res) => {
  const send = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.url === "/api/v2/health/ready") return send(200, { ok: true });
  if (req.url === "/api/v2/system/version") return send(200, { ok: true, current: { version } });
  send(404, { error: "not found" });
});
server.listen(port, "127.0.0.1");
`;
}

function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKey,
  };
}

function signManifest(manifest, privateKey) {
  return sign(
    null,
    Buffer.from(updateSignaturePayload(manifest), "utf8"),
    privateKey,
  ).toString("base64");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(check, timeoutMs = 15_000, intervalMs = 120) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw lastError ?? new Error("waitFor timeout");
}

async function waitHealthy(port, expectedVersion, timeoutMs = 6000) {
  return waitFor(
    async () => {
      try {
        const ready = await fetch(`http://127.0.0.1:${port}/api/v2/health/ready`, {
          signal: AbortSignal.timeout(800),
        });
        if (!ready.ok) return false;
        const version = await fetch(
          `http://127.0.0.1:${port}/api/v2/system/version`,
          { signal: AbortSignal.timeout(800) },
        );
        if (!version.ok) return false;
        const payload = await version.json();
        return payload?.current?.version === expectedVersion;
      } catch {
        return false;
      }
    },
    timeoutMs,
    150,
  );
}

function createFakeDeployment(version) {
  const home = mkdtempSync(join(tmpdir(), "xiaoluo-update-test-"));
  mkdirSync(join(home, "dist"), { recursive: true });
  mkdirSync(join(home, ".data"), { recursive: true });
  mkdirSync(join(home, "data"), { recursive: true });
  mkdirSync(join(home, "storage"), { recursive: true });
  mkdirSync(join(home, "scripts"), { recursive: true });
  writeFileSync(join(home, "dist", "version.txt"), version, "utf8");
  writeFileSync(join(home, "server.js"), fakeServerSource(), "utf8");
  writeFileSync(
    join(home, "package.json"),
    JSON.stringify({ name: "fake-xiaoluo", version, type: "module" }),
    "utf8",
  );
  writeFileSync(join(home, ".data", "keep.txt"), "user-data-must-survive", "utf8");
  writeFileSync(join(home, "data", "workspace.txt"), "workspace-must-survive", "utf8");
  writeFileSync(join(home, "storage", "asset.txt"), "asset-must-survive", "utf8");
  writeFileSync(join(home, "scripts", "migrate-v2.mjs"), "console.log('noop');\n", "utf8");
  writeFileSync(
    join(home, "build-info.json"),
    JSON.stringify({ version, builtAt: "2026-12-21T00:00:00.000Z" }),
    "utf8",
  );
  return home;
}

async function startFakeServer(home, port) {
  writeFileSync(join(home, ".env.local"), `PORT=${port}\nKEEP_ME=1\n`, "utf8");
  const child = spawn(process.execPath, ["--env-file=.env.local", "server.js"], {
    cwd: home,
    stdio: "ignore",
    windowsHide: true,
  });
  await waitHealthy(port, JSON.parse(readFileSync(join(home, "build-info.json"), "utf8")).version);
  return child;
}

async function servePackage(buffer) {
  const server = createServer((req, res) => {
    if (req.url === "/package.tar.gz") {
      res.writeHead(200, {
        "content-type": "application/gzip",
        "content-length": String(buffer.length),
      });
      res.end(buffer);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { server, port };
}

function buildPackage(version, serverSource = fakeServerSource()) {
  return createTarGz([
    { path: "dist/version.txt", data: Buffer.from(version, "utf8") },
    { path: "server.js", data: Buffer.from(serverSource, "utf8") },
    {
      path: "package.json",
      data: Buffer.from(
        JSON.stringify({ name: "fake-xiaoluo", version, type: "module" }),
        "utf8",
      ),
    },
    {
      path: "scripts/migrate-v2.mjs",
      data: Buffer.from("console.log('migrated');\n", "utf8"),
    },
    {
      path: "build-info.json",
      data: Buffer.from(JSON.stringify({ version }), "utf8"),
    },
  ]);
}

function runUpdater({ home, pid, healthTimeoutMs = 12_000 }) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        updaterScript,
        "--home",
        home,
        "--pid",
        String(pid),
        "--node",
        process.execPath,
        "--health-timeout-ms",
        String(healthTimeoutMs),
      ],
      { cwd: home, stdio: "ignore", windowsHide: true },
    );
    child.on("exit", (code) => resolve(code));
  });
}

function killPid(pid) {
  if (!pid) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // ignore
  }
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  }
}

function killRecordedServer(home) {
  try {
    const pid = Number.parseInt(
      readFileSync(join(home, "updates", "server.pid"), "utf8"),
      10,
    );
    killPid(pid);
  } catch {
    // ignore
  }
}

test("compareVersions 按数字段与预发布后缀比较", () => {
  assert.equal(compareVersions("2026.12.21.2", "2026.12.21.1"), 1);
  assert.equal(compareVersions("2026.12.21.1", "2026.12.21.1"), 0);
  assert.equal(compareVersions("0.1.0", "2026.12.21.1"), -1);
  assert.equal(compareVersions("1.2.0", "1.10.0"), -1);
  assert.equal(compareVersions("1.2.0-beta", "1.2.0"), -1);
  assert.equal(compareVersions("1.2.0", "1.2.0-beta"), 1);
});

test("更新清单校验：拒绝不安全地址、坏哈希与超大包", () => {
  const base = {
    version: "2026.12.21.2",
    url: "https://example.com/releases/pkg.tar.gz",
    sha256: "a".repeat(64),
    size: 1024,
  };
  const manifest = validateUpdateManifest(base);
  assert.equal(manifest.version, "2026.12.21.2");
  assert.equal(manifest.migrations, false);
  const local = validateUpdateManifest({
    ...base,
    url: "http://127.0.0.1:8080/pkg.tar.gz",
  });
  assert.equal(local.url, "http://127.0.0.1:8080/pkg.tar.gz");
  assert.throws(
    () => validateUpdateManifest({ ...base, url: "http://example.com/pkg.tar.gz" }),
    /HTTPS/,
  );
  assert.throws(
    () => validateUpdateManifest({ ...base, sha256: "xyz" }),
    /sha256/,
  );
  assert.throws(
    () => validateUpdateManifest({ ...base, size: 1024 * 1024 * 1024 }),
    /大小/,
  );
  assert.throws(
    () => validateUpdateManifest({ ...base, version: "../bad" }),
    /version/,
  );
});

test("Ed25519 签名与版本评估：签名错误/无公钥/旧版本均不可更新", () => {
  const { publicKeyPem, privateKey } = makeKeyPair();
  const manifest = validateUpdateManifest({
    version: "2026.12.21.2",
    url: "https://example.com/pkg.tar.gz",
    sha256: "b".repeat(64),
    size: 2048,
  });
  const signed = { ...manifest, signature: signManifest(manifest, privateKey) };
  assert.equal(verifyManifestSignature(signed, publicKeyPem), true);
  assert.equal(verifyManifestSignature(manifest, publicKeyPem), false);
  assert.equal(
    verifyManifestSignature(
      { ...signed, sha256: "c".repeat(64) },
      publicKeyPem,
    ),
    false,
  );

  const config = { feedUrl: "https://example.com/latest.json", publicKey: publicKeyPem, allowUnsigned: false };
  assert.equal(evaluateUpdate(signed, "2026.12.21.1", config).updateAvailable, true);
  assert.equal(evaluateUpdate(signed, "2026.12.21.2", config).updateAvailable, false);
  assert.equal(
    evaluateUpdate(signed, "2026.12.21.1", { ...config, publicKey: "" }).updateAvailable,
    false,
  );
  assert.equal(
    evaluateUpdate(signed, "2026.12.21.1", {
      ...config,
      publicKey: "",
      allowUnsigned: true,
    }).updateAvailable,
    true,
  );
  assert.equal(
    evaluateUpdate(
      { ...signed, minVersion: "2026.12.22.0" },
      "2026.12.21.1",
      config,
    ).updateAvailable,
    false,
  );
});

test("tar.gz 打包解包支持长路径与中文，拒绝路径穿越", () => {
  const longPath = `node_modules/${"nested/".repeat(18)}index.js`;
  const archive = createTarGz([
    { path: "dist/index.html", data: Buffer.from("<h1>你好</h1>") },
    { path: longPath, data: Buffer.from("module.exports = 1;\n") },
  ]);
  const extracted = extractTarGz(archive);
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].data.toString("utf8"), "<h1>你好</h1>");
  assert.equal(extracted[1].path, longPath);
  assert.equal(extracted[1].data.toString("utf8"), "module.exports = 1;\n");

  const evil = createTarGz([{ path: "../evil.txt", data: Buffer.from("x") }]);
  assert.throws(() => extractTarGz(evil), /非法路径/);
  const absolute = createTarGz([{ path: "/etc/passwd", data: Buffer.from("x") }]);
  assert.throws(() => extractTarGz(absolute), /非法路径/);
});

test("更新器端到端：下载校验、停服、备份替换、重启、版本确认，数据目录不被覆盖", async () => {
  const port = await freePort();
  const home = createFakeDeployment("1.0.0");
  let oldServer;
  let feedServer;
  try {
    oldServer = await startFakeServer(home, port);
    const pkg = buildPackage("2.0.0");
    const feed = await servePackage(pkg);
    feedServer = feed.server;
    const { publicKeyPem, privateKey } = makeKeyPair();
    const manifest = {
      version: "2.0.0",
      url: `http://127.0.0.1:${feed.port}/package.tar.gz`,
      sha256: (await import("node:crypto"))
        .createHash("sha256")
        .update(pkg)
        .digest("hex"),
      size: pkg.length,
      notes: "修复问题",
      migrations: false,
    };
    manifest.signature = signManifest(manifest, privateKey);
    mkdirSync(join(home, "updates"), { recursive: true });
    writeFileSync(
      join(home, "updates", "pending.json"),
      JSON.stringify({
        manifest,
        fromVersion: "1.0.0",
        publicKey: publicKeyPem,
        allowUnsigned: false,
        port,
        pid: oldServer.pid,
      }),
      "utf8",
    );

    const code = await runUpdater({ home, pid: oldServer.pid });
    assert.equal(code, 0);
    const status = JSON.parse(
      readFileSync(join(home, "updates", "status.json"), "utf8"),
    );
    assert.equal(status.state, "done");
    assert.equal(status.version, "2.0.0");
    await waitHealthy(port, "2.0.0");
    assert.equal(readFileSync(join(home, "dist", "version.txt"), "utf8"), "2.0.0");
    assert.equal(
      JSON.parse(readFileSync(join(home, "build-info.json"), "utf8")).version,
      "2.0.0",
    );
    assert.equal(readFileSync(join(home, ".env.local"), "utf8"), `PORT=${port}\nKEEP_ME=1\n`);
    assert.equal(
      readFileSync(join(home, ".data", "keep.txt"), "utf8"),
      "user-data-must-survive",
    );
    assert.equal(
      readFileSync(join(home, "data", "workspace.txt"), "utf8"),
      "workspace-must-survive",
    );
    assert.equal(
      readFileSync(join(home, "storage", "asset.txt"), "utf8"),
      "asset-must-survive",
    );
    assert.equal(existsSync(join(home, "updates", "pending.json")), false);
    assert.equal(existsSync(join(home, "updates", "update.lock")), false);
    const backupsRoot = join(home, "updates", "backups");
    const backups = (await import("node:fs")).readdirSync(backupsRoot);
    assert.equal(backups.length, 1);
    assert.equal(
      readFileSync(join(backupsRoot, backups[0], "dist", "version.txt"), "utf8"),
      "1.0.0",
    );
  } finally {
    killRecordedServer(home);
    killPid(oldServer?.pid);
    feedServer?.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    rmSync(home, { recursive: true, force: true });
  }
});

test("更新器回滚：新版本无法就绪时自动还原旧代码并重启旧服务", async () => {
  const port = await freePort();
  const home = createFakeDeployment("1.0.0");
  let oldServer;
  let feedServer;
  try {
    oldServer = await startFakeServer(home, port);
    const brokenSource = "process.exit(1);\n";
    const pkg = buildPackage("3.0.0", brokenSource);
    const feed = await servePackage(pkg);
    feedServer = feed.server;
    const { publicKeyPem, privateKey } = makeKeyPair();
    const manifest = {
      version: "3.0.0",
      url: `http://127.0.0.1:${feed.port}/package.tar.gz`,
      sha256: (await import("node:crypto"))
        .createHash("sha256")
        .update(pkg)
        .digest("hex"),
      size: pkg.length,
      migrations: false,
    };
    manifest.signature = signManifest(manifest, privateKey);
    mkdirSync(join(home, "updates"), { recursive: true });
    writeFileSync(
      join(home, "updates", "pending.json"),
      JSON.stringify({
        manifest,
        fromVersion: "1.0.0",
        publicKey: publicKeyPem,
        allowUnsigned: false,
        port,
        pid: oldServer.pid,
      }),
      "utf8",
    );

    const code = await runUpdater({
      home,
      pid: oldServer.pid,
      healthTimeoutMs: 1800,
    });
    assert.equal(code, 1);
    const status = JSON.parse(
      readFileSync(join(home, "updates", "status.json"), "utf8"),
    );
    assert.equal(status.state, "rolled_back");
    assert.equal(status.version, "1.0.0");
    assert.equal(readFileSync(join(home, "dist", "version.txt"), "utf8"), "1.0.0");
    await waitHealthy(port, "1.0.0");
    assert.equal(readFileSync(join(home, ".data", "keep.txt"), "utf8"), "user-data-must-survive");
    assert.equal(existsSync(join(home, "updates", "inflight.json")), false);
    assert.equal(existsSync(join(home, "updates", "update.lock")), false);
  } finally {
    killRecordedServer(home);
    killPid(oldServer?.pid);
    feedServer?.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    rmSync(home, { recursive: true, force: true });
  }
});

test("更新器拒绝篡改包：sha256 不符时不停止旧服务、不改动代码", async () => {
  const port = await freePort();
  const home = createFakeDeployment("1.0.0");
  let oldServer;
  let feedServer;
  try {
    oldServer = await startFakeServer(home, port);
    const pkg = buildPackage("4.0.0");
    const feed = await servePackage(pkg);
    feedServer = feed.server;
    const { publicKeyPem, privateKey } = makeKeyPair();
    const manifest = {
      version: "4.0.0",
      url: `http://127.0.0.1:${feed.port}/package.tar.gz`,
      sha256: "0".repeat(64),
      size: pkg.length,
      migrations: false,
    };
    manifest.signature = signManifest(manifest, privateKey);
    mkdirSync(join(home, "updates"), { recursive: true });
    writeFileSync(
      join(home, "updates", "pending.json"),
      JSON.stringify({
        manifest,
        fromVersion: "1.0.0",
        publicKey: publicKeyPem,
        allowUnsigned: false,
        port,
        pid: oldServer.pid,
      }),
      "utf8",
    );
    const code = await runUpdater({ home, pid: oldServer.pid });
    assert.equal(code, 1);
    const status = JSON.parse(
      readFileSync(join(home, "updates", "status.json"), "utf8"),
    );
    assert.equal(status.state, "failed");
    assert.match(status.error, /sha256/);
    assert.equal(readFileSync(join(home, "dist", "version.txt"), "utf8"), "1.0.0");
    await waitHealthy(port, "1.0.0");
    assert.equal(oldServer.exitCode, null);
  } finally {
    killRecordedServer(home);
    killPid(oldServer?.pid);
    feedServer?.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    rmSync(home, { recursive: true, force: true });
  }
});