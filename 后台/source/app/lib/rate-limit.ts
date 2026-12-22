import type { RowDataPacket } from "mysql2/promise";
import { mysqlExecute, mysqlRows } from "./mysql";

interface BucketRow extends RowDataPacket {
  count: number;
  retryAfter: number | string;
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function requestClientIp(request: Request) {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    request.headers.get("x-real-ip") ??
    "unknown"
  )
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .slice(0, 64);
}

export async function privateRateLimitSubject(value: string) {
  return sha256(value.trim().toLowerCase());
}

export async function enforceRateLimit(input: {
  subject: string;
  route: string;
  max: number;
  windowMs: number;
}) {
  const windowSeconds = Math.max(1, Math.ceil(input.windowMs / 1_000));
  const id = await sha256(`${input.subject}\u0000${input.route}`);
  // 时间全部交给数据库：Node 与 MySQL 可能不在同一时区，用 JS 生成
  // 时间串会把“60 秒窗口”变成八小时窗口，桶永远不重置。
  await mysqlExecute(
    `INSERT INTO xiaoluo_v2_rate_limit_buckets
       (id, subject, route, window_started_at, count)
     VALUES (?, ?, ?, NOW(3), 1)
     ON DUPLICATE KEY UPDATE
       count = IF(window_started_at < DATE_SUB(NOW(3), INTERVAL ? SECOND), 1, count + 1),
       window_started_at = IF(window_started_at < DATE_SUB(NOW(3), INTERVAL ? SECOND), NOW(3), window_started_at),
       updated_at = CURRENT_TIMESTAMP(3)`,
    [
      id,
      input.subject,
      input.route,
      windowSeconds,
      windowSeconds,
    ],
  );
  const [bucket] = await mysqlRows<BucketRow>(
    `SELECT count,
            GREATEST(0, TIMESTAMPDIFF(SECOND, NOW(3), DATE_ADD(window_started_at, INTERVAL ? SECOND))) AS retryAfter
     FROM xiaoluo_v2_rate_limit_buckets
     WHERE id = ?
     LIMIT 1`,
    [windowSeconds, id],
  );
  if (!bucket || Number(bucket.count) <= input.max) return;
  const retryAfterSeconds = Math.max(1, Math.ceil(Number(bucket.retryAfter ?? 1)));
  throw new Response(
    JSON.stringify({
      error: "操作过于频繁，请稍后再试",
      code: "RATE_LIMITED",
      retryAfterSeconds,
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "retry-after": String(retryAfterSeconds),
      },
    },
  );
}
