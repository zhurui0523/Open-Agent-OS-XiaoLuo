/**
 * P0-1 历史事件回填：把 .data/brain-thread/*.jsonl 全量导入 MySQL `xiaoluo_v2_session_events`。
 *
 * 用法（在后台源码目录或部署目录）：
 *   node --env-file=.env.local scripts/backfill-session-events.mjs --dry-run
 *   node --env-file=.env.local scripts/backfill-session-events.mjs --apply
 *
 * 幂等：同一 (user_id, conversation_id, seq) 走 ON DUPLICATE KEY UPDATE，可安全重跑。
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import mysql from "mysql2/promise";
import { mysqlSslOptions } from "./mysql-tls.mjs";

const apply = process.argv.includes("--apply");
const required = ["DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME"];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) throw new Error(`Missing database configuration: ${missing.join(", ")}`);

const root = process.env.XIAOLUO_THREAD_EVENTS_ROOT
  ? path.resolve(process.env.XIAOLUO_THREAD_EVENTS_ROOT)
  : path.join(process.cwd(), ".data", "brain-thread");

function eventId(userId, conversationId, seq) {
  return (
    "se_" +
    createHash("sha1")
      .update(userId + "\u0000" + conversationId + "\u0000" + String(seq))
      .digest("hex")
  );
}

function parseFile(fileName, text) {
  const cut = fileName.lastIndexOf(".jsonl");
  const base = (cut >= 0 ? fileName.slice(0, cut) : fileName);
  const split = base.indexOf("__");
  if (split <= 0) return { skipped: true, events: [] };
  const userId = base.slice(0, split);
  const conversationId = base.slice(split + 2);
  const events = [];
  let skippedLines = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (
        typeof parsed?.seq === "number" &&
        typeof parsed?.type === "string" &&
        parsed?.payload &&
        typeof parsed.payload === "object"
      ) {
        events.push({
          seq: parsed.seq,
          ts: typeof parsed.ts === "number" ? parsed.ts : Date.now(),
          type: parsed.type,
          payload: parsed.payload,
        });
      } else {
        skippedLines += 1;
      }
    } catch {
      skippedLines += 1;
    }
  }
  events.sort((a, b) => a.seq - b.seq);
  return { skipped: false, userId, conversationId, events, skippedLines };
}

let files;
try {
  files = (await readdir(root)).filter((name) => name.endsWith(".jsonl"));
} catch {
  console.log(JSON.stringify({ root, ok: true, files: 0, message: "事件目录不存在，无需回填" }));
  process.exit(0);
}

let totalEvents = 0;
let skippedLines = 0;
let skippedFiles = 0;
const parsedFiles = [];
for (const fileName of files) {
  const text = await readFile(path.join(root, fileName), "utf8");
  const parsed = parseFile(fileName, text);
  if (parsed.skipped) {
    skippedFiles += 1;
    continue;
  }
  totalEvents += parsed.events.length;
  skippedLines += parsed.skippedLines;
  parsedFiles.push(parsed);
}

if (!apply) {
  console.log(
    JSON.stringify({
      root,
      dryRun: true,
      files: files.length,
      skippedFiles,
      events: totalEvents,
      skippedLines,
    }),
  );
  process.exit(0);
}

const connection = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  charset: "utf8mb4",
  ssl: mysqlSslOptions(),
});

let written = 0;
try {
  for (const file of parsedFiles) {
    for (let offset = 0; offset < file.events.length; offset += 100) {
      const batch = file.events.slice(offset, offset + 100);
      const placeholders = batch.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
      const values = [];
      for (const event of batch) {
        values.push(
          eventId(file.userId, file.conversationId, event.seq),
          file.userId,
          file.conversationId,
          event.seq,
          event.type,
          JSON.stringify(event.payload),
          event.ts,
          new Date(event.ts),
        );
      }
      await connection.execute(
        `INSERT INTO xiaoluo_v2_session_events
           (id, user_id, conversation_id, seq, type, payload_json, ts_ms, created_at)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
           type = VALUES(type),
           payload_json = VALUES(payload_json),
           ts_ms = VALUES(ts_ms)`,
        values,
      );
      written += batch.length;
    }
  }
} finally {
  await connection.end();
}

console.log(
  JSON.stringify({
    root,
    ok: true,
    files: files.length,
    skippedFiles,
    events: totalEvents,
    written,
    skippedLines,
  }),
);