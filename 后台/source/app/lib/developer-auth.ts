/**
 * P7 开发者 API Key。
 *
 * - 明文只在创建时返回一次
 * - 服务端存 SHA-256 摘要，不存明文
 * - Key 绑定一个用户与一个工作区，权限按 scopes 再校验
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { mysqlRows } from "./mysql";
import type { AuthUser } from "./auth";

const KEY_ROOT = path.resolve(process.cwd(), ".data", "ecosystem");
const KEY_FILE = path.join(KEY_ROOT, "api-keys.json");
const KEY_PREFIX = "xaos_";

export type DeveloperScope =
  | "protocol:read"
  | "manifest:validate"
  | "component:publish"
  | "component:install"
  | "marketplace:read"
  | "marketplace:review"
  | "hybrid:invoke";

export interface DeveloperKeyRecord {
  id: string;
  userId: string;
  workspaceId: string;
  name: string;
  prefix: string;
  hash: string;
  scopes: DeveloperScope[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  useCount: number;
}

interface KeyStore {
  version: 1;
  keys: DeveloperKeyRecord[];
}

export interface DeveloperIdentity {
  user: AuthUser;
  workspaceId: string;
  keyId: string;
  scopes: DeveloperScope[];
  authType: "api-key";
}

const defaultScopes: DeveloperScope[] = [
  "protocol:read",
  "manifest:validate",
  "component:publish",
  "component:install",
  "marketplace:read",
  "marketplace:review",
  "hybrid:invoke",
];

let writeChain: Promise<unknown> = Promise.resolve();

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function cleanScopes(value: unknown): DeveloperScope[] {
  const allowed = new Set<DeveloperScope>(defaultScopes);
  const requested = Array.isArray(value)
    ? value.filter((item): item is DeveloperScope =>
        allowed.has(item as DeveloperScope),
      )
    : [];
  return requested.length ? [...new Set(requested)] : defaultScopes;
}

async function readStore(): Promise<KeyStore> {
  try {
    const raw = await fs.readFile(KEY_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<KeyStore>;
    return {
      version: 1,
      keys: Array.isArray(parsed.keys)
        ? (parsed.keys as DeveloperKeyRecord[])
        : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, keys: [] };
    }
    throw error;
  }
}

async function mutateStore<T>(
  mutator: (store: KeyStore) => T | Promise<T>,
): Promise<T> {
  const run = writeChain.then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    await fs.mkdir(KEY_ROOT, { recursive: true });
    const temp = `${KEY_FILE}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(store, null, 2), "utf8");
    await fs.rename(temp, KEY_FILE);
    return result;
  });
  writeChain = run.catch(() => undefined);
  return run;
}

export function publicDeveloperKey(record: DeveloperKeyRecord) {
  return {
    id: record.id,
    name: record.name,
    prefix: record.prefix,
    workspaceId: record.workspaceId,
    scopes: record.scopes,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt,
    lastUsedAt: record.lastUsedAt,
    useCount: record.useCount,
  };
}

export async function listDeveloperKeys(input: {
  userId: string;
  workspaceId: string;
}) {
  const store = await readStore();
  return store.keys
    .filter(
      (key) =>
        key.userId === input.userId &&
        key.workspaceId === input.workspaceId,
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map(publicDeveloperKey);
}

export async function createDeveloperKey(input: {
  user: AuthUser;
  workspaceId: string;
  name?: string;
  scopes?: unknown;
  expiresDays?: number;
}) {
  const token = `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  const prefix = `${token.slice(0, 16)}…`;
  const id = `devkey_${randomUUID()}`;
  const createdAt = new Date().toISOString();
  const expiresAt =
    input.expiresDays && input.expiresDays > 0
      ? new Date(
          Date.now() + Math.min(input.expiresDays, 365) * 24 * 60 * 60 * 1000,
        ).toISOString()
      : null;
  const record: DeveloperKeyRecord = {
    id,
    userId: input.user.id,
    workspaceId: input.workspaceId,
    name: (input.name ?? "").trim().slice(0, 120) || "开发者 API Key",
    prefix,
    hash: hashToken(token),
    scopes: cleanScopes(input.scopes),
    createdAt,
    expiresAt,
    revokedAt: null,
    lastUsedAt: null,
    useCount: 0,
  };
  await mutateStore((store) => {
    store.keys.push(record);
  });
  return {
    key: publicDeveloperKey(record),
    token,
    warning: "明文 Key 只显示这一次，请立即保存。",
  };
}

export async function revokeDeveloperKey(input: {
  userId: string;
  workspaceId: string;
  keyId: string;
}) {
  return mutateStore((store) => {
    const record = store.keys.find(
      (key) =>
        key.id === input.keyId &&
        key.userId === input.userId &&
        key.workspaceId === input.workspaceId,
    );
    if (!record) return null;
    record.revokedAt = new Date().toISOString();
    return publicDeveloperKey(record);
  });
}

async function userById(userId: string): Promise<AuthUser | null> {
  const [row] = await mysqlRows<
    RowDataPacket & {
      id: string;
      email: string;
      username: string;
      displayName: string;
      phoneLast4: string | null;
      platformRole: "system_admin" | "user";
      status: string;
    }
  >(
    `SELECT id, email, username, display_name AS displayName,
       phone_last4 AS phoneLast4, platform_role AS platformRole, status
     FROM xiaoluo_v2_users WHERE id = ? LIMIT 1`,
    [userId],
  );
  if (!row || row.status !== "active") return null;
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    displayName: row.displayName,
    phoneLast4: row.phoneLast4 ?? null,
    platformRole: row.platformRole,
  };
}

export async function authenticateDeveloperRequest(
  request: Request,
): Promise<DeveloperIdentity | null> {
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) return null;
  const token = match[1].trim();
  if (!token.startsWith(KEY_PREFIX)) return null;
  const hash = hashToken(token);
  const store = await readStore();
  const record = store.keys.find(
    (key) =>
      key.hash === hash &&
      !key.revokedAt &&
      (!key.expiresAt || new Date(key.expiresAt).getTime() > Date.now()),
  );
  if (!record) return null;
  const user = await userById(record.userId);
  if (!user) return null;
  void mutateStore((next) => {
    const current = next.keys.find((key) => key.id === record.id);
    if (current) {
      current.lastUsedAt = new Date().toISOString();
      current.useCount += 1;
    }
  }).catch(() => undefined);
  return {
    user,
    workspaceId: record.workspaceId,
    keyId: record.id,
    scopes: record.scopes,
    authType: "api-key",
  };
}

export function hasDeveloperScope(
  identity: DeveloperIdentity,
  scope: DeveloperScope,
) {
  return identity.scopes.includes(scope);
}

export function apiKeyRoot() {
  return KEY_ROOT;
}
