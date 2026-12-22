/**
 * App Bridge —— 开源软件适配器注册与调用层。
 *
 * 设计原则：
 *  - AI 只看到「已注册适配器」的结构化工具，不直接拿到任意 shell；
 *  - 每个软件一个目录（manifest + 适配器进程），进程通过一行 JSON 通信；
 *  - 适配器自己负责调用 FreeCAD/Blender 等原生 API，宿主只做注册、校验、超时与产物边界。
 */

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type AppAdapterRuntime = "python" | "exec";
export type AppToolRisk = "read" | "write" | "destructive";

export interface AppAdapterTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  risk?: AppToolRisk;
  timeoutMs?: number;
}

export interface AppAdapterManifest {
  id: string;
  name: string;
  version?: string;
  description?: string;
  runtime: AppAdapterRuntime;
  /** runtime=exec 时按顺序尝试的可执行文件；runtime=python 时默认 python */
  commandCandidates?: string[];
  /** 适配器入口脚本，必须位于适配器目录内 */
  entry: string;
  /** 启动可执行文件时追加在入口前的参数 */
  args?: string[];
  timeoutMs?: number;
  tools: AppAdapterTool[];
}

export interface AppAdapterSummary extends AppAdapterManifest {
  status: "available" | "unavailable";
  command: string | null;
  unavailableReason?: string;
  toolCount: number;
}

export interface AppToolCallResult {
  ok: boolean;
  adapter: string;
  tool: string;
  result?: string;
  error?: string;
  artifacts: Array<{ name: string; path: string; kind?: string }>;
  durationMs: number;
}

const ADAPTER_ID = /^[a-z][a-z0-9-]{0,63}$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_STDOUT = 512 * 1024;
const MAX_STDERR = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const HARD_TIMEOUT_MS = 300_000;

const commandCache = new Map<string, string | null>();

/** sidecar 安装完成后清理探测缓存，下一次 list 立即看到新路径。 */
export function clearAppAdapterCommandCache() {
  commandCache.clear();
}

function adapterRoots(): string[] {
  return [
    path.join(process.cwd(), "adapters"),
    path.join(process.cwd(), ".data", "app-bridge", "adapters"),
  ];
}

export function appBridgeDataRoot(): string {
  return path.join(process.cwd(), ".data", "app-bridge");
}

function safeSessionId(value?: string): string {
  const raw = (value ?? "default").trim();
  if (!raw) return "default";
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96) || "default";
}

function sessionDir(sessionId?: string): string {
  return path.join(appBridgeDataRoot(), "sessions", safeSessionId(sessionId));
}

function commandExists(candidate: string): string | null {
  const cached = commandCache.get(candidate);
  if (cached !== undefined) return cached;
  // sidecar 安装的是绝对路径，不再依赖 PATH。
  if (path.isAbsolute(candidate)) {
    const found = existsSync(candidate) ? candidate : null;
    commandCache.set(candidate, found);
    return found;
  }
  const locator = process.platform === "win32" ? "where.exe" : "which";
  const probe = spawnSync(locator, [candidate], {
    windowsHide: true,
    timeout: 4_000,
    encoding: "utf8",
  });
  const found =
    probe.status === 0
      ? (probe.stdout ?? "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) ?? null
      : null;
  commandCache.set(candidate, found);
  return found;
}

function resolveCommand(manifest: AppAdapterManifest): string | null {
  if (manifest.runtime === "python") {
    const candidates = manifest.commandCandidates?.length
      ? manifest.commandCandidates
      : ["python"];
    for (const candidate of candidates) {
      const found = commandExists(candidate);
      if (found) return found;
    }
    return null;
  }
  for (const candidate of manifest.commandCandidates ?? []) {
    const found = commandExists(candidate);
    if (found) return found;
  }
  return null;
}

function isSafeRelativePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || path.isAbsolute(trimmed)) return false;
  const normalized = path.normalize(trimmed);
  return !normalized.startsWith("..") && !path.isAbsolute(normalized);
}

function normalizeManifest(raw: unknown, dir: string): AppAdapterManifest {
  if (!raw || typeof raw !== "object") throw new Error("manifest 不是对象");
  const value = raw as Partial<AppAdapterManifest>;
  const id = String(value.id ?? "").trim();
  if (!ADAPTER_ID.test(id)) throw new Error("adapter id 非法：" + id);
  const runtime = value.runtime;
  if (runtime !== "python" && runtime !== "exec") {
    throw new Error("runtime 只支持 python / exec");
  }
  const entry = String(value.entry ?? "").trim();
  if (!isSafeRelativePath(entry)) throw new Error("entry 必须是适配器目录内的相对路径");
  const tools = Array.isArray(value.tools) ? value.tools : [];
  if (!tools.length) throw new Error("tools 不能为空");
  const normalizedTools: AppAdapterTool[] = tools.map((tool) => {
    const name = String(tool?.name ?? "").trim();
    if (!TOOL_NAME.test(name)) throw new Error("tool 名非法：" + name);
    const schema =
      tool?.inputSchema && typeof tool.inputSchema === "object"
        ? (tool.inputSchema as Record<string, unknown>)
        : { type: "object", properties: {} };
    return {
      name,
      description: String(tool?.description ?? "").trim() || name,
      inputSchema: schema,
      risk: tool?.risk === "write" || tool?.risk === "destructive" ? tool.risk : "read",
      timeoutMs:
        typeof tool?.timeoutMs === "number" && Number.isFinite(tool.timeoutMs)
          ? Math.max(1_000, Math.min(tool.timeoutMs, HARD_TIMEOUT_MS))
          : undefined,
    };
  });
  const unique = new Set(normalizedTools.map((tool) => tool.name));
  if (unique.size !== normalizedTools.length) throw new Error("tool 名重复");
  return {
    id,
    name: String(value.name ?? id).trim() || id,
    version: String(value.version ?? "1.0.0").trim() || "1.0.0",
    description: String(value.description ?? "").trim(),
    runtime,
    commandCandidates: Array.isArray(value.commandCandidates)
      ? value.commandCandidates.map((item) => String(item ?? "").trim()).filter(Boolean)
      : undefined,
    entry,
    args: Array.isArray(value.args) ? value.args.map((item) => String(item ?? "")) : undefined,
    timeoutMs:
      typeof value.timeoutMs === "number" && Number.isFinite(value.timeoutMs)
        ? Math.max(1_000, Math.min(value.timeoutMs, HARD_TIMEOUT_MS))
        : undefined,
    tools: normalizedTools,
    ...{ directory: dir },
  };
}

async function readManifestsFrom(root: string): Promise<AppAdapterManifest[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const manifests: AppAdapterManifest[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    try {
      const manifest = normalizeManifest(
        JSON.parse(await fs.readFile(path.join(dir, "adapter.json"), "utf8")),
        dir,
      );
      if (manifest.id !== entry.name) continue;
      manifests.push(manifest);
    } catch {
      // 单个坏适配器不拖垮整个注册表
    }
  }
  return manifests;
}

/** 列出内置与用户目录下的适配器；同 id 时用户目录覆盖内置。 */
export async function listAppAdapters(): Promise<AppAdapterSummary[]> {
  const byId = new Map<string, AppAdapterManifest>();
  for (const root of adapterRoots()) {
    for (const manifest of await readManifestsFrom(root)) byId.set(manifest.id, manifest);
  }
  const manifests = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  return await Promise.all(
    manifests.map(async (manifest) => {
      const directory = (manifest as AppAdapterManifest & { directory?: string }).directory ?? "";
      const entryPath = path.join(directory, manifest.entry);
      const command = resolveCommand(manifest);
      let unavailableReason = "";
      if (!command) unavailableReason = "未找到适配器所需的可执行文件";
      else {
        try {
          const stat = await fs.stat(entryPath);
          if (!stat.isFile()) unavailableReason = "适配器入口不是文件";
        } catch {
          unavailableReason = "适配器入口脚本缺失";
        }
      }
      return {
        ...manifest,
        status: unavailableReason ? "unavailable" : "available",
        command,
        unavailableReason: unavailableReason || undefined,
        toolCount: manifest.tools.length,
      };
    }),
  );
}

function validateArgs(
  schema: Record<string, unknown>,
  args: Record<string, unknown>,
): string | null {
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  for (const key of required) {
    if (!(key in args)) return "缺少参数：" + key;
  }
  const properties =
    schema.properties && typeof schema.properties === "object"
      ? (schema.properties as Record<string, unknown>)
      : {};
  const allowUnknown = schema.additionalProperties !== false;
  for (const [key, value] of Object.entries(args)) {
    const property = properties[key] as Record<string, unknown> | undefined;
    if (!property) {
      if (!allowUnknown) return "未知参数：" + key;
      continue;
    }
    const type = property.type;
    if (type === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
      return "参数 " + key + " 必须是数字";
    }
    if (type === "string" && typeof value !== "string") return "参数 " + key + " 必须是字符串";
    if (type === "boolean" && typeof value !== "boolean") return "参数 " + key + " 必须是布尔值";
    if (type === "array" && !Array.isArray(value)) return "参数 " + key + " 必须是数组";
    if (type === "object" && (value === null || typeof value !== "object" || Array.isArray(value))) {
      return "参数 " + key + " 必须是对象";
    }
    if (Array.isArray(property.enum) && !property.enum.includes(value)) {
      return "参数 " + key + " 不在允许值内";
    }
  }
  return null;
}

function parseAdapterResponse(stdout: string): {
  ok: boolean;
  result?: string;
  error?: string;
  artifacts?: Array<{ name?: string; path?: string; kind?: string }>;
} | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index]) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && "ok" in parsed) {
        return {
          ok: parsed.ok === true,
          result: typeof parsed.result === "string" ? parsed.result : undefined,
          error: typeof parsed.error === "string" ? parsed.error : undefined,
          artifacts: Array.isArray(parsed.artifacts)
            ? (parsed.artifacts as Array<{ name?: string; path?: string; kind?: string }>)
            : undefined,
        };
      }
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * FreeCADCmd 在 Windows 上对“脚本参数”要求纯 ASCII 路径；项目位于中文目录时
 * 直接传 adapter.py 会打印 “Application unexpectedly terminated”。
 * 这里在系统临时目录（ASCII）生成一个 launcher，由它去执行真实入口。
 */
async function windowsAsciiLauncher(adapterId: string, entryPath: string): Promise<string> {
  if (process.platform !== "win32" || /^[\x00-\x7F]+$/.test(entryPath)) return entryPath;
  const dir = path.join(os.tmpdir(), "xiaoluo-app-bridge");
  await fs.mkdir(dir, { recursive: true });
  const launcher = path.join(dir, adapterId + "-launcher.py");
  const literal = JSON.stringify(entryPath);
  await fs.writeFile(
    launcher,
    "ns = {\"__name__\": \"__main__\"}\n" +
      "exec(compile(open(" +
      literal +
      ", encoding=\"utf-8\").read(), " +
      literal +
      ", \"exec\"), ns)\n",
    "utf8",
  );
  return launcher;
}

/**
 * 调用一个适配器工具。
 * 每次调用独立进程，状态由适配器自己落到 session 目录（FreeCAD 用 .FCStd，Blender 用 .blend）。
 */
export async function callAppAdapterTool(input: {
  adapter: string;
  tool: string;
  args?: Record<string, unknown>;
  conversationId?: string;
  workspaceId?: string;
  sessionId?: string;
}): Promise<AppToolCallResult> {
  const startedAt = Date.now();
  const adapters = await listAppAdapters();
  const adapter = adapters.find((item) => item.id === input.adapter);
  const fail = (error: string): AppToolCallResult => ({
    ok: false,
    adapter: input.adapter,
    tool: input.tool,
    error,
    artifacts: [],
    durationMs: Date.now() - startedAt,
  });
  if (!adapter) return fail("适配器不存在：" + input.adapter);
  if (adapter.status !== "available") {
    return fail(adapter.unavailableReason || "适配器当前不可用");
  }
  const tool = adapter.tools.find((item) => item.name === input.tool);
  if (!tool) return fail("工具不存在：" + input.tool);
  const args = input.args && typeof input.args === "object" ? input.args : {};
  const validation = validateArgs(tool.inputSchema, args);
  if (validation) return fail(validation);

  const directory = (adapter as AppAdapterManifest & { directory?: string }).directory ?? "";
  const entryPath = path.join(directory, adapter.entry);
  const artifactsDir = path.join(sessionDir(input.sessionId ?? input.conversationId), adapter.id);
  await fs.mkdir(artifactsDir, { recursive: true });
  const timeoutMs = tool.timeoutMs ?? adapter.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const requestId = randomUUID();
  const requestPath = path.join(artifactsDir, ".request-" + requestId + ".json");
  const requestPayload = {
    id: requestId,
    tool: tool.name,
    args,
    context: {
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      sessionId: safeSessionId(input.sessionId ?? input.conversationId),
    },
    artifactsDir,
  };
  await fs.writeFile(requestPath, JSON.stringify(requestPayload, null, 2), "utf8");

  const launchEntry = await windowsAsciiLauncher(adapter.id, entryPath);
  return await new Promise<AppToolCallResult>((resolve) => {
    const child = spawn(adapter.command!, [...(adapter.args ?? []), launchEntry], {
      cwd: directory,
      windowsHide: true,
      env: {
        ...process.env,
        XIAOLUO_APP_ADAPTER: adapter.id,
        XIAOLUO_APP_SESSION: safeSessionId(input.sessionId ?? input.conversationId),
        XIAOLUO_APP_ARTIFACTS: artifactsDir,
        XIAOLUO_APP_REQUEST: requestPath,
      },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      void fs.unlink(requestPath).catch(() => undefined);
      resolve(fail("适配器执行超时（" + timeoutMs + "ms）"));
    }, timeoutMs);

    const finish = (result: AppToolCallResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void fs.unlink(requestPath).catch(() => undefined);
      resolve(result);
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_STDOUT) stdout += chunk.toString("utf8").slice(0, MAX_STDOUT - stdout.length);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_STDERR) stderr += chunk.toString("utf8").slice(0, MAX_STDERR - stderr.length);
    });
    child.on("error", (error) => {
      finish(fail("无法启动适配器：" + error.message));
    });
    child.on("close", (code) => {
      const parsed = parseAdapterResponse(stdout);
      if (!parsed) {
        finish(
          fail(
            "适配器没有返回合法 JSON（退出码 " +
              code +
              "）" +
              (stderr.trim() ? "：" + stderr.trim().slice(0, 500) : stdout.trim() ? "：" + stdout.trim().slice(0, 500) : ""),
          ),
        );
        return;
      }
      const artifacts: Array<{ name: string; path: string; kind?: string }> = [];
      for (const item of parsed.artifacts ?? []) {
        if (typeof item?.path !== "string") continue;
        const absolute = path.resolve(artifactsDir, item.path);
        if (!absolute.startsWith(artifactsDir + path.sep) && absolute !== artifactsDir) continue;
        artifacts.push({
          name: String(item.name ?? path.basename(absolute)),
          path: absolute,
          kind: item.kind ? String(item.kind) : undefined,
        });
      }
      finish({
        ok: parsed.ok,
        adapter: adapter.id,
        tool: tool.name,
        result: parsed.ok ? parsed.result ?? "" : undefined,
        error: parsed.ok ? undefined : parsed.error || "适配器执行失败",
        artifacts,
        durationMs: Date.now() - startedAt,
      });
    });

    child.stdin.end(
      JSON.stringify({
        id: randomUUID(),
        tool: tool.name,
        args,
        context: {
          conversationId: input.conversationId,
          workspaceId: input.workspaceId,
          sessionId: safeSessionId(input.sessionId ?? input.conversationId),
        },
        artifactsDir,
      }) + "\n",
    );
  });
}
