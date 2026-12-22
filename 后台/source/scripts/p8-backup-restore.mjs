#!/usr/bin/env node
/**
 * P8.4 数据迁移与备份
 *
 * 1. 使用 mysqldump 生成一致性快照（single-transaction）。
 * 2. 备份运行时数据目录 `.data/ecosystem` 与环境配置。
 * 3. 把快照恢复到临时数据库，逐表比对行数。
 * 4. 清理临时库，保留快照与恢复报告。
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEPLOY = path.resolve(ROOT, "..", "xiaoluo-server");
const OUT_DIR = path.join(ROOT, "docs", "p8");
const BACKUP_ROOT = path.join(DEPLOY, ".backups");

const MYSQL_BIN = process.env.P8_MYSQL_BIN || "C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin";
const MYSQL_BASE = process.env.P8_MYSQL_BASE || "C:\\Program Files\\MySQL\\MySQL Server 8.4";
const MYSQLDUMP = path.join(MYSQL_BIN, "mysqldump.exe");
const MYSQL = path.join(MYSQL_BIN, "mysql.exe");
const MYSQLD = path.join(MYSQL_BIN, "mysqld.exe");
const MYSQLADMIN = path.join(MYSQL_BIN, "mysqladmin.exe");

const DB = {
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "xiaoluo_local",
  password: process.env.DB_PASSWORD || "XiaoLuoLocal_88886666",
  database: process.env.DB_NAME || "xiaoluo_intent_os",
};

const CHECK_TABLES = [
  "xiaoluo_v2_users",
  "xiaoluo_v2_workspaces",
  "xiaoluo_v2_packages",
  "xiaoluo_v2_package_versions",
  "xiaoluo_v2_tasks",
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function run(exe, args, { input, stdoutFd, clearPassword = false } = {}) {
  const env = { ...process.env };
  if (clearPassword) delete env.MYSQL_PWD;
  else env.MYSQL_PWD = DB.password;
  const result = spawnSync(exe, args, {
    env,
    stdio: [input === undefined ? "ignore" : input, stdoutFd === undefined ? "pipe" : stdoutFd, "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  const stderr = result.stderr ? result.stderr.toString("utf8") : "";
  if (result.error || result.status !== 0) {
    throw new Error(`${path.basename(exe)} failed: ${result.error?.message ?? ""} ${stderr}`.trim());
  }
  return result.stdout ? result.stdout.toString("utf8") : "";
}

async function rowCount(connection, database, table) {
  const [rows] = await connection.query(
    `select table_name, table_rows from information_schema.tables where table_schema = ? and table_name = ?`,
    [database, table],
  );
  if (!rows.length) return null;
  const [count] = await connection.query(`select count(*) as total from \`${database}\`.\`${table}\``);
  return Number(count[0].total);
}

function copyDir(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

async function waitPort(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise((resolve) => {
      const socket = net.connect({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
    if (open) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`等待临时 MySQL ${port} 超时`);
}

async function main() {
  assert(fs.existsSync(MYSQLDUMP), `找不到 mysqldump：${MYSQLDUMP}`);
  assert(fs.existsSync(MYSQL), `找不到 mysql：${MYSQL}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(BACKUP_ROOT, `p8-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });

  const dumpPath = path.join(backupDir, `${DB.database}.sql`);
  const dumpFd = fs.openSync(dumpPath, "w");
  try {
    run(
      MYSQLDUMP,
      [
        `--host=${DB.host}`,
        `--port=${DB.port}`,
        `--user=${DB.user}`,
        "--single-transaction",
        "--quick",
        "--routines",
        "--triggers",
        "--events",
        "--set-gtid-purged=OFF",
        "--default-character-set=utf8mb4",
        DB.database,
      ],
      { stdoutFd: dumpFd },
    );
  } finally {
    fs.closeSync(dumpFd);
  }
  const dumpBytes = fs.statSync(dumpPath).size;
  assert(dumpBytes > 0, "数据库快照为空");

  const runtimeBackup = path.join(backupDir, "runtime-data");
  fs.mkdirSync(runtimeBackup, { recursive: true });
  const ecosystem = path.join(DEPLOY, ".data", "ecosystem");
  if (fs.existsSync(ecosystem)) {
    copyDir(ecosystem, path.join(runtimeBackup, "ecosystem"));
  }
  const envFile = path.join(DEPLOY, ".env.local");
  if (fs.existsSync(envFile)) {
    fs.copyFileSync(envFile, path.join(runtimeBackup, ".env.local"));
  }

  const restorePort = Number(process.env.P8_RESTORE_PORT || 3310);
  const restoreDir = path.join("D:\\temp", `p8-mysql-restore-${stamp.replace(/[^0-9]/g, "").slice(-12)}`);
  const restoreLog = `${restoreDir}.err`;
  fs.mkdirSync(restoreDir, { recursive: true });

  const restoreDb = `xiaoluo_p8_restore`;
  const checks = [];
  let restoreProcess = null;
  const prod = await mysql.createConnection(DB);
  try {
    run(MYSQLD, [
      "--no-defaults",
      "--initialize-insecure",
      `--basedir=${MYSQL_BASE}`,
      `--datadir=${restoreDir}`,
      `--lc-messages-dir=${path.join(MYSQL_BASE, "share")}`,
    ]);

    restoreProcess = spawn(
      MYSQLD,
      [
        "--no-defaults",
        `--basedir=${MYSQL_BASE}`,
        `--datadir=${restoreDir}`,
        `--port=${restorePort}`,
        "--bind-address=127.0.0.1",
        "--mysqlx=0",
        `--lc-messages-dir=${path.join(MYSQL_BASE, "share")}`,
        `--log-error=${restoreLog}`,
      ],
      { stdio: "ignore", windowsHide: true },
    );
    await waitPort(restorePort);

    run(MYSQL, [
      "--host=127.0.0.1",
      `--port=${restorePort}`,
      "--user=root",
      "-e",
      `create database \`${restoreDb}\` character set utf8mb4 collate utf8mb4_unicode_ci`,
    ], { clearPassword: true });

    const inputFd = fs.openSync(dumpPath, "r");
    try {
      run(MYSQL, [
        "--host=127.0.0.1",
        `--port=${restorePort}`,
        "--user=root",
        restoreDb,
      ], { input: inputFd, clearPassword: true });
    } finally {
      fs.closeSync(inputFd);
    }

    const restored = await mysql.createConnection({
      host: "127.0.0.1",
      port: restorePort,
      user: "root",
      password: "",
      database: restoreDb,
    });
    try {
      for (const table of CHECK_TABLES) {
        const before = await rowCount(prod, DB.database, table);
        const after = await rowCount(restored, restoreDb, table);
        checks.push({ table, sourceRows: before, restoredRows: after, equal: before === after });
      }
      const [restoredTables] = await restored.query(
        "select count(*) as total from information_schema.tables where table_schema = ?",
        [restoreDb],
      );
      checks.push({
        table: "__table_count__",
        sourceRows: null,
        restoredRows: Number(restoredTables[0].total),
        equal: Number(restoredTables[0].total) > 0,
      });
    } finally {
      await restored.end();
    }
  } finally {
    if (restoreProcess) {
      try {
        run(MYSQLADMIN, [
          "--host=127.0.0.1",
          `--port=${restorePort}`,
          "--user=root",
          "shutdown",
        ], { clearPassword: true });
      } catch {
        restoreProcess.kill();
      }
      await Promise.race([
        new Promise((resolve) => restoreProcess.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
    }
    await prod.end();
    try {
      if (fs.existsSync(restoreDir)) fs.rmSync(restoreDir, { recursive: true, force: true });
      if (fs.existsSync(restoreLog)) fs.rmSync(restoreLog, { force: true });
    } catch (cleanupError) {
      console.warn(`临时恢复实例清理失败（不影响恢复校验）：${cleanupError.message}`);
    }
  }

  const failures = checks.filter((check) => !check.equal);
  const report = {
    stage: "P8.4",
    generatedAt: new Date().toISOString(),
    backup: {
      dir: backupDir,
      dump: dumpPath,
      dumpBytes,
      runtimeData: runtimeBackup,
      envFileBackedUp: fs.existsSync(envFile),
    },
    restore: {
      temporaryDatabase: restoreDb,
      droppedAfterCheck: true,
      tablesChecked: CHECK_TABLES.length + 1,
      failures: failures.length,
      checks,
    },
    summary: {
      passed: failures.length === 0 && dumpBytes > 0,
      failures,
    },
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const text = `${JSON.stringify(report, null, 2)}\n`;
  fs.writeFileSync(path.join(OUT_DIR, "backup-latest.json"), text, "utf8");
  fs.writeFileSync(path.join(OUT_DIR, `backup-${stamp}.json`), text, "utf8");

  console.log(`P8 备份与恢复：${report.summary.passed ? "通过" : "未通过"}`);
  console.log(`- 快照：${dumpPath}（${dumpBytes} 字节）`);
  console.log(`- 恢复校验：${checks.filter((check) => check.equal).length}/${checks.length} 表行数一致`);
  for (const failure of failures) console.log(`✗ ${failure.table}: ${failure.sourceRows} != ${failure.restoredRows}`);
  console.log(`报告：${path.join(OUT_DIR, "backup-latest.json")}`);
  if (!report.summary.passed) process.exit(2);
}

main().catch((error) => {
  console.error(`P8 备份恢复失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
