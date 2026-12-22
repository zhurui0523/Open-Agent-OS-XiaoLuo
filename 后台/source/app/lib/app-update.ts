import { verify as cryptoVerify } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type UpdateState =
  | "idle"
  | "scheduled"
  | "downloading"
  | "verifying"
  | "extracting"
  | "stopping"
  | "backing_up"
  | "replacing"
  | "migrating"
  | "starting"
  | "verifying_server"
  | "done"
  | "failed"
  | "rolled_back";

export interface BuildInfo {
  version: string;
  commit?: string;
  builtAt?: string;
}

export interface UpdateManifest {
  version: string;
  minVersion?: string;
  url: string;
  sha256: string;
  size: number;
  signature?: string;
  notes?: string;
  migrations?: boolean;
  releasedAt?: string;
}

export interface UpdateStatus {
  state: UpdateState;
  version?: string;
  fromVersion?: string;
  message?: string;
  error?: string;
  progress?: number;
  updatedAt?: string;
}

export const MAX_UPDATE_BYTES = 200 * 1024 * 1024;

const TERMINAL_STATES = new Set<UpdateState>([
  "idle",
  "done",
  "failed",
  "rolled_back",
]);

export function updateHome() {
  return process.env.XIAOLUO_UPDATE_HOME?.trim() || process.cwd();
}

export function updatePaths(home = updateHome()) {
  const root = join(home, "updates");
  return {
    root,
    pending: join(root, "pending.json"),
    status: join(root, "status.json"),
    lock: join(root, "update.lock"),
    staging: join(root, "staging"),
    backups: join(root, "backups"),
    bin: join(root, "bin"),
    runtimeAgent: join(root, "bin", "update-agent.mjs"),
    inflight: join(root, "inflight.json"),
  };
}

export function readBuildInfo(home = updateHome()): BuildInfo {
  const envVersion = process.env.XIAOLUO_APP_VERSION?.trim();
  let version = envVersion || "";
  let commit = process.env.XIAOLUO_GIT_COMMIT?.trim() || "";
  let builtAt = "";
  try {
    const infoPath = join(home, "build-info.json");
    if (existsSync(infoPath)) {
      const parsed = JSON.parse(readFileSync(infoPath, "utf8")) as Record<
        string,
        unknown
      >;
      if (!version && typeof parsed.version === "string") {
        version = parsed.version.trim();
      }
      if (!commit && typeof parsed.commit === "string") {
        commit = parsed.commit.trim();
      }
      if (typeof parsed.builtAt === "string") builtAt = parsed.builtAt;
    }
  } catch {
    // build-info.json 损坏时回退到 package.json
  }
  if (!version) {
    try {
      const pkg = JSON.parse(
        readFileSync(join(home, "package.json"), "utf8"),
      ) as { version?: unknown };
      if (typeof pkg.version === "string") version = pkg.version.trim();
    } catch {
      // ignore
    }
  }
  return {
    version: version || "0.0.0",
    ...(commit ? { commit } : {}),
    ...(builtAt ? { builtAt } : {}),
  };
}

export function readUpdateStatus(home = updateHome()): UpdateStatus {
  try {
    const statusPath = updatePaths(home).status;
    if (!existsSync(statusPath)) return { state: "idle" };
    const parsed = JSON.parse(readFileSync(statusPath, "utf8")) as Partial<
      UpdateStatus
    >;
    if (typeof parsed.state !== "string") return { state: "idle" };
    return {
      state: parsed.state as UpdateState,
      ...(typeof parsed.version === "string" ? { version: parsed.version } : {}),
      ...(typeof parsed.fromVersion === "string"
        ? { fromVersion: parsed.fromVersion }
        : {}),
      ...(typeof parsed.message === "string"
        ? { message: parsed.message }
        : {}),
      ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
      ...(typeof parsed.progress === "number"
        ? { progress: parsed.progress }
        : {}),
      ...(typeof parsed.updatedAt === "string"
        ? { updatedAt: parsed.updatedAt }
        : {}),
    };
  } catch {
    return { state: "idle" };
  }
}

export function isTerminalUpdateState(state: UpdateState) {
  return TERMINAL_STATES.has(state);
}

/** 版本号按数字段比较；非数字后缀按字典序比较，避免 `0.1.0` 与日期版本无法比较。 */
export function compareVersions(left: string, right: string) {
  const parse = (value: string) => {
    const cleaned = value.trim().replace(/^v/i, "");
    const [main, ...preParts] = cleaned.split("-");
    const parts = main.split(".").map((part) => {
      const match = /^\d+/.exec(part);
      return match ? Number.parseInt(match[0], 10) : Number.NaN;
    });
    return { parts, pre: preParts.join("-").toLowerCase() };
  };
  const a = parse(left);
  const b = parse(right);
  const numeric =
    [...a.parts, ...b.parts].every((part) => !Number.isNaN(part));
  if (numeric) {
    const length = Math.max(a.parts.length, b.parts.length);
    for (let index = 0; index < length; index += 1) {
      const av = a.parts[index] ?? 0;
      const bv = b.parts[index] ?? 0;
      if (av !== bv) return av > bv ? 1 : -1;
    }
  } else {
    const av = left.trim().replace(/^v/i, "");
    const bv = right.trim().replace(/^v/i, "");
    if (av !== bv) return av > bv ? 1 : -1;
  }
  if (a.pre === b.pre) return 0;
  if (!a.pre) return 1;
  if (!b.pre) return -1;
  return a.pre > b.pre ? 1 : -1;
}

function isLocalHost(hostname: string) {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

export function isAllowedUpdateUrl(
  value: string,
  allowInsecure = process.env.UPDATE_ALLOW_INSECURE_FEED === "1",
) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:") {
      return allowInsecure || isLocalHost(url.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

export function validateUpdateManifest(raw: unknown): UpdateManifest {
  if (!raw || typeof raw !== "object") {
    throw new Error("更新清单格式错误");
  }
  const record = raw as Record<string, unknown>;
  const version =
    typeof record.version === "string" ? record.version.trim() : "";
  if (!/^[0-9A-Za-z._+-]{1,64}$/.test(version)) {
    throw new Error("更新清单 version 无效");
  }
  const url = typeof record.url === "string" ? record.url.trim() : "";
  if (!isAllowedUpdateUrl(url)) {
    throw new Error("更新包地址必须是 HTTPS（本机调试地址除外）");
  }
  const sha256 =
    typeof record.sha256 === "string" ? record.sha256.trim().toLowerCase() : "";
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("更新清单 sha256 无效");
  }
  const size = Number(record.size);
  if (!Number.isInteger(size) || size <= 0 || size > MAX_UPDATE_BYTES) {
    throw new Error("更新包大小超出限制");
  }
  const minVersion =
    typeof record.minVersion === "string" && record.minVersion.trim()
      ? record.minVersion.trim()
      : undefined;
  if (minVersion && !/^[0-9A-Za-z._+-]{1,64}$/.test(minVersion)) {
    throw new Error("更新清单 minVersion 无效");
  }
  const signature =
    typeof record.signature === "string" && record.signature.trim()
      ? record.signature.trim()
      : undefined;
  if (signature && !/^[A-Za-z0-9+/=]{20,1024}$/.test(signature)) {
    throw new Error("更新清单 signature 无效");
  }
  const notes =
    typeof record.notes === "string" ? record.notes.slice(0, 5000) : undefined;
  const releasedAt =
    typeof record.releasedAt === "string"
      ? record.releasedAt.trim().slice(0, 64)
      : undefined;
  return {
    version,
    ...(minVersion ? { minVersion } : {}),
    url,
    sha256,
    size,
    ...(signature ? { signature } : {}),
    ...(notes ? { notes } : {}),
    migrations: record.migrations === true,
    ...(releasedAt ? { releasedAt } : {}),
  };
}

export function updateSignaturePayload(manifest: {
  version: string;
  url: string;
  sha256: string;
  size: number;
}) {
  return `${manifest.version}\n${manifest.url}\n${manifest.sha256.toLowerCase()}\n${manifest.size}`;
}

function normalizePublicKey(raw: string) {
  const value = raw.trim().replace(/\\n/g, "\n");
  if (value.includes("BEGIN PUBLIC KEY")) return value;
  const body = value.replace(/\s+/g, "");
  const lines = body.match(/.{1,64}/g)?.join("\n") ?? body;
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`;
}

export function verifyManifestSignature(
  manifest: UpdateManifest,
  publicKey: string | undefined,
) {
  if (!publicKey?.trim()) return false;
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


export interface UpdateFeedConfig {
  feedUrl: string;
  publicKey: string;
  allowUnsigned: boolean;
}

export function updateFeedConfig(): UpdateFeedConfig {
  return {
    feedUrl: process.env.UPDATE_FEED_URL?.trim() || "",
    publicKey: process.env.UPDATE_PUBLIC_KEY?.trim() || "",
    allowUnsigned: process.env.UPDATE_ALLOW_UNSIGNED === "1",
  };
}

export async function fetchUpdateManifest(
  feedUrl: string,
  timeoutMs = 8000,
): Promise<UpdateManifest> {
  if (!isAllowedUpdateUrl(feedUrl)) {
    throw new Error("更新源地址必须是 HTTPS（本机调试地址除外）");
  }
  const response = await fetch(feedUrl, {
    cache: "no-store",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`更新源返回 HTTP ${response.status}`);
  }
  const text = await response.text();
  if (text.length > 256 * 1024) {
    throw new Error("更新清单过大");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("更新源返回的不是有效 JSON");
  }
  return validateUpdateManifest(parsed);
}

export interface UpdateDecision {
  updateAvailable: boolean;
  reason?: string;
  signed: boolean;
}

export function evaluateUpdate(
  manifest: UpdateManifest,
  currentVersion: string,
  config: UpdateFeedConfig,
): UpdateDecision {
  const signed = verifyManifestSignature(manifest, config.publicKey);
  if (config.publicKey && !signed) {
    return { updateAvailable: false, signed: false, reason: "更新清单签名校验失败" };
  }
  if (!config.publicKey && !config.allowUnsigned) {
    return {
      updateAvailable: false,
      signed: false,
      reason: "未配置更新公钥（UPDATE_PUBLIC_KEY），已禁用自动更新",
    };
  }
  if (compareVersions(manifest.version, currentVersion) <= 0) {
    return { updateAvailable: false, signed, reason: "当前已是最新版本" };
  }
  if (
    manifest.minVersion &&
    compareVersions(currentVersion, manifest.minVersion) < 0
  ) {
    return {
      updateAvailable: false,
      signed,
      reason: `当前版本过低，请先升级到 ${manifest.minVersion} 或更高版本`,
    };
  }
  return { updateAvailable: true, signed };
}