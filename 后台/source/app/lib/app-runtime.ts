/**
 * P5 — App Runtime
 *
 * 运行态和 App 私有数据落在 .data/app-runtime，不引入新的数据库表。
 * Package 仍然是 App 的安装载体；内置参考 App 由代码直接注册。
 */

import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { and, desc, eq, ne } from "drizzle-orm";
import { getDb } from "../../db";
import { assets, packages, packageCapabilities, packageVersions, registryEvents } from "../../db/schema";
import {
  parsePackagePayload,
  type XiaoLuoPackageManifest,
} from "./package-contract";
import {
  canonicalPackageManifest,
  packageManifestSha256,
} from "./package-trust";
import { packageAvailableToUser } from "./package-availability";
import {
  canAccessRegistryResource,
  packageAccessScope,
} from "./registry-access";
import { mysqlNow } from "./mysql";
import { getFileBucket, sanitizeAssetName, storeAsset, storeAssetVersion } from "./asset-kernel";
import {
  registerSupervisedProcess,
  releaseSupervisedSlot,
  reserveSupervisedProcess,
  unregisterSupervisedProcess,
} from "./process-supervisor";
import {
  APP_PROTOCOL_VERSION,
  CAD_STUDIO_APP,
  CAD_STUDIO_APP_ID,
  REFERENCE_APP_ID,
  REFERENCE_REVIEW_APP,
  REFERENCE_REVIEW_APP_V11,
  appManifestFromPackage,
  builtinAppManifest,
  normalizeAppManifest,
  validateAppManifest,
  type AppApiMethod,
  type AppLifecycleStatus,
  type AppManifest,
  type AppProcessRuntime,
} from "./app-runtime-contract";

type PlatformRole = "system_admin" | "user";

interface AppWindowState {
  open: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  maximized: boolean;
  zIndex: number;
  updatedAt: string;
}

interface AppProcessState {
  pid: number;
  command: string;
  startedAt: string;
  logPath: string;
  healthUrl?: string;
  lastExitAt?: string;
  lastExitCode?: number | null;
  restarts: number;
}

interface AppRuntimeStateFile {
  appId: string;
  workspaceId: string;
  version: string;
  status: AppLifecycleStatus;
  packageId?: string;
  installedAt: string;
  startedAt?: string;
  stoppedAt?: string;
  updatedAt: string;
  previousVersion?: string;
  lastError?: string;
  crashCount: number;
  process?: AppProcessState;
  window?: AppWindowState;
}


interface AppDefinition {
  manifest: AppManifest;
  source: "builtin" | "package";
  packageId?: string;
  packageKey?: string;
  enabled: boolean;
  healthStatus: string;
}

interface AppSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  host: AppManifest["host"];
  entry: string;
  source: AppDefinition["source"];
  packageId?: string;
  installed: boolean;
  status: AppLifecycleStatus;
  enabled: boolean;
  healthStatus: string;
  permissionCount: number;
  apiMethods: Array<Pick<AppApiMethod, "name" | "title" | "description" | "risk">>;
  window: AppManifest["window"];
  windowState?: AppWindowState;
  process?: AppProcessState;
  dataNamespace: string;
  lastError?: string;
  startedAt?: string;
  updatedAt?: string;
}

export interface AppApiResult {
  ok: boolean;
  appId: string;
  method: string;
  result?: unknown;
  error?: string;
  events: AppEvent[];
  auditId: string;
  durationMs: number;
}

export interface AppEvent {
  id: string;
  type: string;
  appId: string;
  workspaceId: string;
  data: Record<string, unknown>;
  createdAt: string;
  cursor: number;
}

const SAFE_ID = /^[a-z][a-z0-9.-]{2,119}$/;

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function isoNow() {
  return new Date().toISOString();
}

function safeSegment(value: string, fallback = "_") {
  const safe = value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  return safe && safe !== "." && safe !== ".." ? safe : fallback;
}

export function appRuntimeRoot() {
  return path.join(process.cwd(), ".data", "app-runtime");
}

function stateRoot(workspaceId: string) {
  return path.join(appRuntimeRoot(), "states", safeSegment(workspaceId));
}

function statePath(appId: string, workspaceId: string) {
  return path.join(stateRoot(workspaceId), `${safeSegment(appId)}.json`);
}

export function appDataRoot(appId: string, workspaceId: string) {
  return path.join(
    appRuntimeRoot(),
    "data",
    safeSegment(appId),
    safeSegment(workspaceId),
  );
}

function eventsPath(appId: string, workspaceId: string) {
  return path.join(
    appRuntimeRoot(),
    "events",
    safeSegment(workspaceId),
    `${safeSegment(appId)}.jsonl`,
  );
}

function dataPath(appId: string, workspaceId: string, fileName = "data.json") {
  return path.join(appDataRoot(appId, workspaceId), safeSegment(fileName));
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonFile(filePath: string, value: unknown) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(temp, filePath);
}

async function readState(
  appId: string,
  workspaceId: string,
  fallbackVersion = "1.0.0",
): Promise<AppRuntimeStateFile> {
  const now = isoNow();
  const stored = await readJsonFile<AppRuntimeStateFile | null>(
    statePath(appId, workspaceId),
    null,
  );
  if (stored) return stored;
  return {
    appId,
    workspaceId,
    version: fallbackVersion,
    status: "installed",
    installedAt: now,
    updatedAt: now,
    crashCount: 0,
  };
}

async function writeState(state: AppRuntimeStateFile) {
  state.updatedAt = isoNow();
  await writeJsonFile(statePath(state.appId, state.workspaceId), state);
}

interface ManagedProcess {
  child: ChildProcess;
  logStream: ReturnType<typeof createWriteStream>;
  appId: string;
  workspaceId: string;
  runtime: AppProcessRuntime;
  monitor?: NodeJS.Timeout;
  cpuSample?: { seconds: number; at: number };
  overLimitSamples: number;
  supervisorId?: string;
}

interface ManagedContext {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
  lifecycle: AppManifest["lifecycle"];
}


const managedProcesses = new Map<string, ManagedProcess>();
const managedContexts = new Map<string, ManagedContext>();
const stoppingProcesses = new Set<string>();
const terminationReasons = new Map<string, string>();
const autoRestartTimers = new Map<string, NodeJS.Timeout>();

function processKey(appId: string, workspaceId: string) {
  return `${workspaceId}:${appId}`;
}

function stopMarker(key: string, pid: number | undefined | null) {
  return `${key}:${pid ?? 0}`;
}

function projectRoot() {
  return path.resolve(process.cwd());
}

function ensureInsideProject(target: string, label: string) {
  const root = projectRoot();
  const resolved = path.resolve(target);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${label} 必须位于 Agent OS 工作目录内`);
  }
  return resolved;
}

function resolveRuntimeCommand(runtime: AppProcessRuntime) {
  const command = runtime.command.trim();
  if (!command) throw new Error("runtime.command 不能为空");
  if (path.isAbsolute(command)) return ensureInsideProject(command, "runtime.command");
  if (command.includes("/") || command.includes("\\")) {
    return ensureInsideProject(path.resolve(projectRoot(), command), "runtime.command");
  }
  return command;
}

function resolveRuntimeCwd(runtime: AppProcessRuntime) {
  return runtime.cwd
    ? ensureInsideProject(path.resolve(projectRoot(), runtime.cwd), "runtime.cwd")
    : projectRoot();
}

function processLogPath(appId: string, workspaceId: string) {
  return path.join(
    appRuntimeRoot(),
    "logs",
    safeSegment(workspaceId),
    `${safeSegment(appId)}.log`,
  );
}

function defaultWindowState(manifest: AppManifest): AppWindowState {
  return {
    open: false,
    x: 96,
    y: 64,
    width: manifest.window.width,
    height: manifest.window.height,
    minimized: false,
    maximized: false,
    zIndex: 80,
    updatedAt: isoNow(),
  };
}

function normalizeWindowState(
  manifest: AppManifest,
  stored?: AppWindowState,
): AppWindowState {
  const fallback = defaultWindowState(manifest);
  if (!stored) return fallback;
  return {
    open: Boolean(stored.open),
    x: Math.max(0, Math.round(Number(stored.x) || 0)),
    y: Math.max(0, Math.round(Number(stored.y) || 0)),
    width: Math.max(
      manifest.window.minWidth,
      Math.min(2400, Math.round(Number(stored.width) || fallback.width)),
    ),
    height: Math.max(
      manifest.window.minHeight,
      Math.min(1600, Math.round(Number(stored.height) || fallback.height)),
    ),
    minimized: Boolean(stored.minimized),
    maximized: Boolean(stored.maximized),
    zIndex: Math.max(1, Math.round(Number(stored.zIndex) || 80)),
    updatedAt: stored.updatedAt || fallback.updatedAt,
  };
}

function pidFromState(state: AppRuntimeStateFile) {
  return state.process?.pid && Number.isInteger(state.process.pid)
    ? state.process.pid
    : null;
}

function isPidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForProcessReady(
  child: ChildProcess,
  runtime: AppProcessRuntime,
): Promise<void> {
  const deadline = Date.now() + runtime.startupTimeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode) {
      throw new Error(`App 进程启动后立即退出（exit=${child.exitCode ?? child.signalCode}）`);
    }
    if (runtime.healthUrl) {
      try {
        const response = await fetch(runtime.healthUrl, {
          signal: AbortSignal.timeout(800),
        });
        if (response.ok) return;
      } catch {
        // 启动阶段连接失败属于正常现象，继续轮询。
      }
    } else {
      await new Promise((resolve) => setTimeout(resolve, 350));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  throw new Error(`App 进程健康检查超时（${runtime.startupTimeoutMs}ms）`);
}

const PROCESS_MONITOR_INTERVAL_MS = 15_000;

function limitConfigured(runtime: AppProcessRuntime) {
  const limits = runtime.limits;
  return Boolean(
    limits &&
      (limits.maxMemoryMb > 0 ||
        limits.maxCpuPercent > 0 ||
        limits.maxProcessCount > 0),
  );
}

async function probeProcess(pid: number): Promise<{
  alive: boolean;
  memoryBytes: number;
  cpuSeconds: number;
  processCount: number;
} | null> {
  const script = [
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    "if (-not $p) { Write-Output '{\"alive\":false}'; exit 0 }",
    `$children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" -ErrorAction SilentlyContinue)`,
    "$childMem = 0",
    "foreach ($c in $children) { $childMem += [int64]$c.WorkingSetSize }",
    "$totalMem = [int64]$p.WorkingSet64 + $childMem",
    "[pscustomobject]@{ alive = $true; memoryBytes = $totalMem; cpuSeconds = [double]$p.CPU; processCount = 1 + $children.Count } | ConvertTo-Json -Compress",
  ].join("; ");
  const probe = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const output = await new Promise<string>((resolve) => {
    let data = "";
    probe.stdout?.on("data", (chunk) => {
      data += String(chunk);
    });
    probe.once("close", () => resolve(data.trim()));
    probe.once("error", () => resolve(""));
  });
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as {
      alive?: boolean;
      memoryBytes?: number;
      cpuSeconds?: number;
      processCount?: number;
    };
    if (!parsed.alive) return { alive: false, memoryBytes: 0, cpuSeconds: 0, processCount: 0 };
    return {
      alive: true,
      memoryBytes: Number(parsed.memoryBytes) || 0,
      cpuSeconds: Number(parsed.cpuSeconds) || 0,
      processCount: Number(parsed.processCount) || 1,
    };
  } catch {
    return null;
  }
}

async function sampleManagedProcess(managed: ManagedProcess) {
  if (managed.child.exitCode !== null) return;
  const probe = await probeProcess(managed.child.pid ?? 0);
  if (!probe || !probe.alive) return;
  const limits = managed.runtime.limits;
  const reasons: string[] = [];
  if (limits.maxMemoryMb > 0) {
    const memoryMb = probe.memoryBytes / 1024 / 1024;
    if (memoryMb > limits.maxMemoryMb * 1.05) {
      reasons.push(`内存 ${memoryMb.toFixed(1)}MB 超过 ${limits.maxMemoryMb}MB`);
    }
  }
  if (limits.maxProcessCount > 0 && probe.processCount > limits.maxProcessCount) {
    reasons.push(`进程数 ${probe.processCount} 超过 ${limits.maxProcessCount}`);
  }
  if (limits.maxCpuPercent > 0 && managed.cpuSample) {
    const elapsed = (Date.now() - managed.cpuSample.at) / 1000;
    const delta = probe.cpuSeconds - managed.cpuSample.seconds;
    if (elapsed > 0 && delta >= 0) {
      const percent = (delta / elapsed) * 100;
      if (percent > limits.maxCpuPercent) {
        managed.overLimitSamples += 1;
        if (managed.overLimitSamples >= 2) {
          reasons.push(`CPU ${percent.toFixed(1)}% 超过 ${limits.maxCpuPercent}%`);
        }
      } else {
        managed.overLimitSamples = 0;
      }
    }
  }
  managed.cpuSample = { seconds: probe.cpuSeconds, at: Date.now() };
  if (!reasons.length) return;
  await terminateForLimit(managed, reasons.join("；"));
}

async function terminateForLimit(managed: ManagedProcess, reason: string) {
  const key = processKey(managed.appId, managed.workspaceId);
  if (managed.monitor) clearInterval(managed.monitor);
  managed.monitor = undefined;
  terminationReasons.set(stopMarker(key, managed.child.pid), `资源限制：${reason}`);
  await killProcessTree(managed.child.pid);
}

function startProcessMonitor(managed: ManagedProcess) {
  if (!limitConfigured(managed.runtime)) return;
  managed.monitor = setInterval(() => {
    void sampleManagedProcess(managed);
  }, PROCESS_MONITOR_INTERVAL_MS);
  managed.monitor.unref?.();
}

async function startManagedProcess(input: {
  appId: string;
  workspaceId: string;
  runtime: AppProcessRuntime;
  context: ManagedContext;
}) {
  const key = processKey(input.appId, input.workspaceId);
  const current = managedProcesses.get(key);
  if (current && current.child.exitCode === null) {
    return {
      pid: current.child.pid ?? 0,
      logPath: processLogPath(input.appId, input.workspaceId),
    };
  }
  const existingTimer = autoRestartTimers.get(key);
  if (existingTimer) {
    clearTimeout(existingTimer);
    autoRestartTimers.delete(key);
  }
  managedContexts.set(key, input.context);
  const logPath = processLogPath(input.appId, input.workspaceId);
  await fs.mkdir(path.dirname(logPath), { recursive: true });
  const reservation = reserveSupervisedProcess({
    kind: "app",
    resourceId: input.appId,
    workspaceId: input.workspaceId,
    memoryLimitMb: input.runtime.limits?.maxMemoryMb ?? 256,
  });
  const logStream = createWriteStream(logPath, { flags: "a" });
  const command = resolveRuntimeCommand(input.runtime);
  const cwd = resolveRuntimeCwd(input.runtime);
  let child: ChildProcess;
  try {
    child = spawn(command, input.runtime.args, {
      cwd,
      env: {
        ...process.env,
        ...input.runtime.env,
        XIAOLUO_APP_ID: input.appId,
        XIAOLUO_WORKSPACE_ID: input.workspaceId,
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    releaseSupervisedSlot(reservation.slotId);
    logStream.end();
    throw error;
  }
  if (!child.pid) {
    releaseSupervisedSlot(reservation.slotId);
    logStream.end();
    throw new Error("App 进程未能创建 PID");
  }
  child.stdout?.pipe(logStream);
  child.stderr?.pipe(logStream);
  const managed: ManagedProcess = {
    child,
    logStream,
    appId: input.appId,
    workspaceId: input.workspaceId,
    runtime: input.runtime,
    overLimitSamples: 0,
  };
  managedProcesses.set(key, managed);
  managed.supervisorId = registerSupervisedProcess({
    slotId: reservation.slotId,
    kind: "app",
    resourceId: input.appId,
    workspaceId: input.workspaceId,
    pid: child.pid,
    command: `${command} ${input.runtime.args.join(" ")}`.trim(),
    memoryLimitMb: reservation.memoryLimitMb,
    cpuPercentLimit: input.runtime.limits?.maxCpuPercent ?? 0,
    stop: async () => {
      await stopApp({
        appId: input.appId,
        workspaceId: input.workspaceId,
        userId: input.context.userId,
        platformRole: input.context.platformRole,
      });
    },
  }).id;
  child.once("error", () => {
    if (managed.monitor) clearInterval(managed.monitor);
    logStream.end();
    managedProcesses.delete(key);
    if (managed.supervisorId) unregisterSupervisedProcess(managed.supervisorId);
  });
  child.once("exit", (code, signal) => {
    if (managed.monitor) clearInterval(managed.monitor);
    logStream.end();
    managedProcesses.delete(key);
    if (managed.supervisorId) unregisterSupervisedProcess(managed.supervisorId);
    if (stoppingProcesses.has(stopMarker(key, child.pid))) return;
    const marker = stopMarker(key, child.pid);
    const limitReason = terminationReasons.get(marker);
    terminationReasons.delete(marker);
    void handleUnexpectedProcessExit({
      appId: input.appId,
      workspaceId: input.workspaceId,
      pid: child.pid ?? 0,
      code,
      signal,
      reason: limitReason,
    }).catch(() => {
      // 崩溃事件写入失败时保留 already-crashed 状态，不阻塞进程回收。
    });
  });
  try {
    await waitForProcessReady(child, input.runtime);
  } catch (error) {
    await stopManagedProcess(input.appId, input.workspaceId, child.pid);
    throw error;
  }
  startProcessMonitor(managed);
  return { pid: child.pid, logPath };
}

async function handleUnexpectedProcessExit(input: {
  appId: string;
  workspaceId: string;
  pid: number;
  code: number | null;
  signal: NodeJS.Signals | null;
  reason?: string;
}) {
  const state = await readState(input.appId, input.workspaceId);
  if (state.status !== "running" && state.status !== "starting") return;
  if (state.process?.pid !== input.pid) return;
  state.status = "crashed";
  state.lastError =
    input.reason ??
    `App 进程异常退出（exit=${input.code ?? input.signal ?? "unknown"}）`;
  state.crashCount += 1;
  if (state.process) {
    state.process.lastExitAt = isoNow();
    state.process.lastExitCode = input.code;
  }
  await writeState(state);
  await appendEvent({
    appId: input.appId,
    workspaceId: input.workspaceId,
    type: input.reason ? "app.resource_limit" : "app.crashed",
    data: {
      pid: input.pid,
      exitCode: input.code,
      signal: input.signal,
      crashCount: state.crashCount,
      reason: state.lastError,
    },
  });
  await scheduleAutoRestart(input.appId, input.workspaceId, state);
}

async function scheduleAutoRestart(
  appId: string,
  workspaceId: string,
  state: AppRuntimeStateFile,
) {
  const key = processKey(appId, workspaceId);
  const context = managedContexts.get(key);
  if (!context || context.lifecycle.restartPolicy !== "on-failure") return;
  if (autoRestartTimers.has(key)) return;
  const restarts = state.process?.restarts ?? 0;
  if (restarts >= context.lifecycle.maxRestarts) {
    state.lastError = `${state.lastError ?? "App 进程异常"}；自动重启已达上限（${context.lifecycle.maxRestarts} 次）`;
    await writeState(state);
    await appendEvent({
      appId,
      workspaceId,
      type: "app.restart_exhausted",
      data: { restarts, maxRestarts: context.lifecycle.maxRestarts },
    });
    return;
  }
  const delay = Math.min(30_000, 2_000 * 2 ** restarts);
  const timer = setTimeout(() => {
    autoRestartTimers.delete(key);
    void (async () => {
      const fresh = await readState(appId, workspaceId);
      if (fresh.status !== "crashed") return;
      fresh.process = {
        ...(fresh.process ?? {
          pid: 0,
          command: "unknown",
          startedAt: isoNow(),
          logPath: processLogPath(appId, workspaceId),
        }),
        restarts: restarts + 1,
      };
      await writeState(fresh);
      await appendEvent({
        appId,
        workspaceId,
        type: "app.restarting",
        data: {
          attempt: restarts + 1,
          maxRestarts: context.lifecycle.maxRestarts,
          delayMs: delay,
        },
      });
      try {
        const app = await startApp({
          appId,
          workspaceId,
          userId: context.userId,
          platformRole: context.platformRole,
        });
        await appendEvent({
          appId,
          workspaceId,
          type: "app.restarted",
          data: {
            attempt: restarts + 1,
            pid: app.state.process?.pid,
          },
        });
      } catch (error) {
        const failed = await readState(appId, workspaceId);
        failed.lastError = error instanceof Error ? error.message : "App 自动重启失败";
        await writeState(failed);
        await scheduleAutoRestart(appId, workspaceId, failed);
      }
    })();
  }, delay);
  timer.unref?.();
  autoRestartTimers.set(key, timer);
}

async function stopManagedProcess(
  appId: string,
  workspaceId: string,
  fallbackPid?: number | null,
  reason?: string,
) {
  const key = processKey(appId, workspaceId);
  const restartTimer = autoRestartTimers.get(key);
  if (restartTimer) {
    clearTimeout(restartTimer);
    autoRestartTimers.delete(key);
  }
  managedContexts.delete(key);
  const managed = managedProcesses.get(key);
  if (!managed) {
    if (fallbackPid && isPidAlive(fallbackPid)) {
      await killProcessTree(fallbackPid);
    }
    return { stopped: Boolean(fallbackPid), reason: reason ?? null };
  }
  if (managed.monitor) clearInterval(managed.monitor);
  const marker = stopMarker(key, managed.child.pid);
  stoppingProcesses.add(marker);
  managedProcesses.delete(key);
  if (managed.supervisorId) unregisterSupervisedProcess(managed.supervisorId);
  const child = managed.child;
  if (child.exitCode !== null) {
    setTimeout(() => stoppingProcesses.delete(marker), 5_000);
    return { stopped: false, reason: reason ?? null };
  }
  await killProcessTree(child.pid);
  setTimeout(() => stoppingProcesses.delete(marker), 5_000);
  return { stopped: true, reason: reason ?? null };
}

async function killProcessTree(pid: number | null | undefined) {
  if (!pid) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.once("exit", () => resolve());
      killer.once("error", () => resolve());
    });
    return;
  }
  try {
    process.kill(pid, "SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 进程可能已经退出。
    }
  } catch {
    // 进程可能已经退出。
  }
}

export async function getAppWindow(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  const state = await readState(input.appId, input.workspaceId, definition.manifest.version);
  return {
    appId: input.appId,
    window: normalizeWindowState(definition.manifest, state.window),
    config: definition.manifest.window,
    status: state.status,
  };
}

export async function updateAppWindow(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
  patch: Partial<Omit<AppWindowState, "updatedAt">>;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  const state = await readState(input.appId, input.workspaceId, definition.manifest.version);
  const previous = normalizeWindowState(definition.manifest, state.window);
  const patch = input.patch;
  const next: AppWindowState = {
    ...previous,
    ...(typeof patch.open === "boolean" ? { open: patch.open } : {}),
    ...(typeof patch.minimized === "boolean" ? { minimized: patch.minimized } : {}),
    ...(typeof patch.maximized === "boolean" ? { maximized: patch.maximized } : {}),
    ...(Number.isFinite(patch.x) ? { x: Math.max(0, Math.round(Number(patch.x))) } : {}),
    ...(Number.isFinite(patch.y) ? { y: Math.max(0, Math.round(Number(patch.y))) } : {}),
    ...(Number.isFinite(patch.width)
      ? {
          width: Math.max(
            definition.manifest.window.minWidth,
            Math.min(2400, Math.round(Number(patch.width))),
          ),
        }
      : {}),
    ...(Number.isFinite(patch.height)
      ? {
          height: Math.max(
            definition.manifest.window.minHeight,
            Math.min(1600, Math.round(Number(patch.height))),
          ),
        }
      : {}),
    ...(Number.isFinite(patch.zIndex)
      ? { zIndex: Math.max(1, Math.min(10_000, Math.round(Number(patch.zIndex)))) }
      : {}),
    updatedAt: isoNow(),
  };
  if (next.open) {
    next.minimized = false;
  }
  state.window = next;
  await writeState(state);
  return { appId: input.appId, window: next, config: definition.manifest.window };
}

async function appendEvent(input: {
  appId: string;
  workspaceId: string;
  type: string;
  data?: Record<string, unknown>;
}): Promise<AppEvent> {
  const filePath = eventsPath(input.appId, input.workspaceId);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const createdAt = isoNow();
  const event: AppEvent = {
    id: crypto.randomUUID(),
    type: input.type,
    appId: input.appId,
    workspaceId: input.workspaceId,
    data: input.data ?? {},
    createdAt,
    cursor: 0,
  };
  const line = JSON.stringify({ ...event, cursor: undefined }) + "\n";
  await fs.appendFile(filePath, line, "utf8");
  return event;
}

export async function listAppEvents(input: {
  workspaceId: string;
  appId?: string;
  after?: number;
  limit?: number;
}) {
  const appIds = input.appId
    ? [input.appId]
    : (await listApps({
        workspaceId: input.workspaceId,
        userId: "system",
        platformRole: "system_admin",
      }).catch(() => [])).map((app) => app.id);
  const events: AppEvent[] = [];
  for (const appId of appIds) {
    let raw = "";
    try {
      raw = await fs.readFile(eventsPath(appId, input.workspaceId), "utf8");
    } catch {
      continue;
    }
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const after = Math.max(0, input.after ?? 0);
    for (let index = after; index < lines.length; index += 1) {
      try {
        const parsed = JSON.parse(lines[index]) as Omit<AppEvent, "cursor">;
        events.push({ ...parsed, cursor: index });
      } catch {
        // 跳过损坏行，不影响后续事件读取
      }
    }
  }
  events.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  return events.slice(-limit);
}

async function auditAppEvent(input: {
  workspaceId: string;
  actorUserId: string;
  eventType: string;
  entityId: string;
  detail: Record<string, unknown>;
}) {
  const db = await getDb();
  const id = crypto.randomUUID();
  await db.insert(registryEvents).values({
    id,
    workspaceId: input.workspaceId,
    actorUserId: input.actorUserId,
    eventType: input.eventType,
    entityId: input.entityId,
    detailJson: JSON.stringify(input.detail),
  });
  return id;
}

async function packageAppDefinitions(input: {
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}): Promise<AppDefinition[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(packages)
    .where(
      and(
        eq(packages.packageType, "plugin"),
        packageAvailableToUser(input.workspaceId, input.userId),
        ne(packages.lifecycleState, "uninstalled"),
      ),
    )
    .orderBy(desc(packages.updatedAt));
  const definitions: AppDefinition[] = [];
  for (const row of rows) {
    const manifest = parseJson<XiaoLuoPackageManifest | null>(
      row.manifestJson,
      null,
    );
    if (!manifest) continue;
    if (
      !canAccessRegistryResource({
        scope: packageAccessScope(manifest),
        createdBy: row.createdBy,
        userId: input.userId,
        platformRole: input.platformRole,
      })
    ) {
      continue;
    }
    try {
      const app = appManifestFromPackage(manifest);
      if (!app) continue;
      const validation = validateAppManifest(app);
      if (!validation.passed) continue;
      definitions.push({
        manifest: app,
        source: "package",
        packageId: row.id,
        packageKey: row.packageKey,
        enabled: row.enabled,
        healthStatus: row.healthStatus,
      });
    } catch {
      // 坏 App Manifest 不拖垮整个 App Center
    }
  }
  return definitions;
}

async function allAppDefinitions(input: {
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const packageApps = await packageAppDefinitions(input);
  const definitions = new Map<string, AppDefinition>();
  for (const app of packageApps) definitions.set(app.manifest.id, app);
  // 内置参考 App 始终可见；同 ID 时以 Package 安装版本为准。
  if (!definitions.has(REFERENCE_APP_ID)) {
    definitions.set(REFERENCE_APP_ID, {
      manifest: REFERENCE_REVIEW_APP,
      source: "builtin",
      enabled: true,
      healthStatus: "healthy",
    });
  }
  if (!definitions.has(CAD_STUDIO_APP_ID)) {
    definitions.set(CAD_STUDIO_APP_ID, {
      manifest: CAD_STUDIO_APP,
      source: "builtin",
      enabled: true,
      healthStatus: "healthy",
    });
  }
  return [...definitions.values()].sort((a, b) =>
    a.manifest.name.localeCompare(b.manifest.name),
  );
}

async function resolveApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}): Promise<AppDefinition | null> {
  const definitions = await allAppDefinitions(input);
  return definitions.find((item) => item.manifest.id === input.appId) ?? null;
}

async function reconcileProcessState(
  definition: AppDefinition,
  state: AppRuntimeStateFile,
) {
  if (!definition.manifest.runtime || state.status !== "running") return;
  const pid = pidFromState(state);
  if (!pid || isPidAlive(pid)) return;
  state.status = "crashed";
  state.lastError = `App 进程 ${pid} 已不存在`;
  state.crashCount += 1;
  if (state.process) {
    state.process.lastExitAt = isoNow();
    state.process.lastExitCode = null;
  }
  await writeState(state);
  await appendEvent({
    appId: state.appId,
    workspaceId: state.workspaceId,
    type: "app.crashed",
    data: { pid, reason: "process_not_found", crashCount: state.crashCount },
  });
  await scheduleAutoRestart(state.appId, state.workspaceId, state);
}

export async function listApps(input: {
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}): Promise<AppSummary[]> {
  const definitions = await allAppDefinitions(input);
  return Promise.all(
    definitions.map(async (definition) => {
      const state = await readState(
        definition.manifest.id,
        input.workspaceId,
        definition.manifest.version,
      );
      await reconcileProcessState(definition, state);
      return {
        id: definition.manifest.id,
        name: definition.manifest.name,
        version: state.version || definition.manifest.version,
        description: definition.manifest.description,
        host: definition.manifest.host,
        entry: definition.manifest.entry,
        source: definition.source,
        packageId: definition.packageId,
        installed: state.status !== "not_installed",
        status: state.status,
        enabled: definition.enabled,
        healthStatus: definition.healthStatus,
        permissionCount: definition.manifest.permissions.length,
        apiMethods: definition.manifest.api.methods.map((method) => ({
          name: method.name,
          title: method.title,
          description: method.description,
          risk: method.risk,
        })),
        window: definition.manifest.window,
        windowState: normalizeWindowState(definition.manifest, state.window),
        process: state.process,
        dataNamespace: definition.manifest.data.namespace,
        lastError: state.lastError,
        startedAt: state.startedAt,
        updatedAt: state.updatedAt,
      };
    }),
  );
}

export async function getApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  const state = await readState(
    input.appId,
    input.workspaceId,
    definition.manifest.version,
  );
  const manifest =
    definition.source === "builtin"
      ? builtinAppManifest(input.appId, state.version) ?? definition.manifest
      : { ...definition.manifest, version: state.version || definition.manifest.version };
  return {
    manifest,
    validation: validateAppManifest(manifest),
    state,
    source: definition.source,
    packageId: definition.packageId,
    enabled: definition.enabled,
    healthStatus: definition.healthStatus,
  };
}

async function syncPackageState(input: {
  packageId?: string;
  enabled: boolean;
  lifecycleState: string;
  healthStatus?: string;
  version?: string;
  manifestJson?: string;
  integritySha256?: string;
  permissionsJson?: string;
}) {
  if (!input.packageId) return;
  const db = await getDb();
  await db
    .update(packages)
    .set({
      enabled: input.enabled,
      lifecycleState: input.lifecycleState,
      healthStatus: input.healthStatus ?? "healthy",
      updatedAt: mysqlNow(),
      ...(input.version ? { version: input.version } : {}),
      ...(input.manifestJson ? { manifestJson: input.manifestJson } : {}),
      ...(input.integritySha256 ? { integritySha256: input.integritySha256 } : {}),
      ...(input.permissionsJson ? { permissionsJson: input.permissionsJson } : {}),
    })
    .where(eq(packages.id, input.packageId));
}

export async function installApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  const state = await readState(
    input.appId,
    input.workspaceId,
    definition.manifest.version,
  );
  state.status = "installed";
  state.installedAt = state.installedAt || isoNow();
  state.lastError = undefined;
  await writeState(state);
  await syncPackageState({
    packageId: definition.packageId,
    enabled: false,
    lifecycleState: "installed",
    healthStatus: "healthy",
  });
  await appendEvent({
    appId: input.appId,
    workspaceId: input.workspaceId,
    type: "app.installed",
    data: { version: state.version, source: definition.source },
  });
  await auditAppEvent({
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "app.installed",
    entityId: input.appId,
    detail: { version: state.version, source: definition.source },
  });
  return getApp(input);
}

export async function installAppPackage(input: {
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
  payload: unknown;
}) {
  const manifest = parsePackagePayload(input.payload);
  if (manifest.type !== "plugin" || !manifest.app) {
    throw new Error("App 安装包必须是带 app 协议段的 plugin Package");
  }
  const app = appManifestFromPackage(manifest);
  if (!app) throw new Error("App Manifest 无法解析");
  const validation = validateAppManifest(app);
  if (!validation.passed) {
    throw new Error(`App Manifest 校验失败：${validation.issues.join("；")}`);
  }
  if (app.runtime && input.platformRole !== "system_admin") {
    throw new Error("带 process runtime 的 App 只能由系统管理员安装");
  }
  const existing = await resolveApp({
    appId: app.id,
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
  });
  if (existing) throw new Error(`App ${app.id} 已安装，请使用 update 更新版本`);

  const manifestJson = canonicalPackageManifest(manifest);
  const integritySha256 = packageManifestSha256(manifestJson);
  const db = await getDb();
  const now = mysqlNow();
  const packageId = crypto.randomUUID();
  await db.insert(packages).values({
    id: packageId,
    packageKey: app.id,
    workspaceId: input.workspaceId,
    createdBy: input.userId,
    name: app.name,
    version: app.version,
    description: app.description,
    packageType: "plugin",
    runtimeType: manifest.runtime.type,
    runtimeUrl: app.entry.startsWith("https://") ? app.entry : null,
    manifestJson,
    permissionsJson: JSON.stringify(app.permissions),
    lifecycleState: "installed",
    healthStatus: "healthy",
    integritySha256,
    trustState: "reviewed",
    enabled: false,
    installedAt: now,
    updatedAt: now,
  });
  if (app.api.methods.length) {
    await db.insert(packageCapabilities).values(
      app.api.methods.map((method) => ({
        id: crypto.randomUUID(),
        capabilityKey: `${app.id}.${method.name}`,
        packageId,
        title: method.title,
        description: method.description,
        modality: "text",
        contributionType: "tool",
        inputSchemaJson: JSON.stringify(method.inputSchema),
        outputSchemaJson: JSON.stringify(method.outputSchema),
        uiSchemaJson: "{}",
        portsJson: "[]",
        modelRequirementsJson: "{}",
        executionMode: "remote",
        enabled: true,
      })),
    );
  }
  await Promise.all([
    db.insert(packageVersions).values({
      id: crypto.randomUUID(),
      packageId,
      version: app.version,
      manifestJson,
      permissionsJson: JSON.stringify(app.permissions),
      integritySha256,
      installedBy: input.userId,
      installedAt: now,
    }),
    db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      eventType: "app.package.installed",
      entityId: app.id,
      detailJson: JSON.stringify({
        packageId,
        version: app.version,
        entry: app.entry,
        apiMethods: app.api.methods.length,
      }),
    }),
  ]);
  const state = await readState(app.id, input.workspaceId, app.version);
  state.status = "installed";
  state.packageId = packageId;
  state.installedAt = isoNow();
  await writeState(state);
  await appendEvent({
    appId: app.id,
    workspaceId: input.workspaceId,
    type: "app.installed",
    data: { packageId, version: app.version, source: "package" },
  });
  return getApp({
    appId: app.id,
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
  });
}

export async function startApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  const state = await readState(
    input.appId,
    input.workspaceId,
    definition.manifest.version,
  );
  if (state.status === "running") {
    const pid = pidFromState(state);
    if (!definition.manifest.runtime || (pid && isPidAlive(pid))) {
      return getApp(input);
    }
    state.status = "crashed";
    state.lastError = pid ? `App 进程 ${pid} 已不存在` : "App 进程状态缺失";
    await writeState(state);
  }
  state.status = "starting";
  state.lastError = undefined;
  await writeState(state);
  const runtime = definition.manifest.runtime;
  try {
    if (runtime) {
      const launched = await startManagedProcess({
        appId: input.appId,
        workspaceId: input.workspaceId,
        runtime,
        context: {
          appId: input.appId,
          workspaceId: input.workspaceId,
          userId: input.userId,
          platformRole: input.platformRole,
          lifecycle: definition.manifest.lifecycle,
        },
      });
      state.process = {
        pid: launched.pid,
        command: runtime.command,
        startedAt: isoNow(),
        logPath: launched.logPath,
        healthUrl: runtime.healthUrl,
        restarts: state.process?.restarts ?? 0,
      };
    } else {
      state.process = undefined;
    }
  } catch (error) {
    state.status = "crashed";
    state.lastError =
      error instanceof Error ? error.message : "App 进程启动失败";
    state.crashCount += 1;
    await writeState(state);
    await appendEvent({
      appId: input.appId,
      workspaceId: input.workspaceId,
      type: "app.start_failed",
      data: { error: state.lastError },
    });
    await scheduleAutoRestart(input.appId, input.workspaceId, state);
    throw error;
  }
  state.status = "running";
  state.startedAt = isoNow();
  state.lastError = undefined;
  await writeState(state);
  await syncPackageState({
    packageId: definition.packageId,
    enabled: true,
    lifecycleState: "active",
    healthStatus: "healthy",
  });
  await appendEvent({
    appId: input.appId,
    workspaceId: input.workspaceId,
    type: "app.started",
    data: { version: state.version, host: definition.manifest.host },
  });
  await auditAppEvent({
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "app.started",
    entityId: input.appId,
    detail: { version: state.version, host: definition.manifest.host },
  });
  return getApp(input);
}

export async function stopApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  const state = await readState(
    input.appId,
    input.workspaceId,
    definition.manifest.version,
  );
  await stopManagedProcess(input.appId, input.workspaceId, state.process?.pid);
  state.process = undefined;
  state.status = "stopped";
  state.stoppedAt = isoNow();
  await writeState(state);
  await syncPackageState({
    packageId: definition.packageId,
    enabled: false,
    lifecycleState: "stopped",
    healthStatus: "stopped",
  });
  await appendEvent({
    appId: input.appId,
    workspaceId: input.workspaceId,
    type: "app.stopped",
    data: { version: state.version },
  });
  await auditAppEvent({
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "app.stopped",
    entityId: input.appId,
    detail: { version: state.version },
  });
  return getApp(input);
}

export async function restartApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  await stopApp(input);
  return startApp(input);
}

export async function recoverApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  await stopApp(input);
  const app = await startApp(input);
  await appendEvent({
    appId: input.appId,
    workspaceId: input.workspaceId,
    type: "app.recovered",
    data: { host: definition.manifest.host },
  });
  return app;
}

export async function reportAppCrash(input: {
  appId: string;
  workspaceId: string;
  error: string;
}) {
  const state = await readState(input.appId, input.workspaceId);
  state.status = "crashed";
  state.lastError = input.error.slice(0, 500);
  state.crashCount += 1;
  await writeState(state);
  await appendEvent({
    appId: input.appId,
    workspaceId: input.workspaceId,
    type: "app.crashed",
    data: { error: state.lastError, crashCount: state.crashCount },
  });
  return state;
}

export async function updateApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
  targetVersion?: string;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  const state = await readState(
    input.appId,
    input.workspaceId,
    definition.manifest.version,
  );
  const targetVersion =
    input.targetVersion ||
    (definition.source === "builtin" ? "1.1.0" : state.version);
  if (definition.source === "builtin") {
    const target = builtinAppManifest(input.appId, targetVersion);
    if (!target) throw new Error("内置 App 不支持该版本");
    state.previousVersion = state.version;
    state.version = target.version;
    state.status = state.status === "running" ? "running" : "installed";
    await writeState(state);
    await appendEvent({
      appId: input.appId,
      workspaceId: input.workspaceId,
      type: "app.updated",
      data: { from: state.previousVersion, to: state.version },
    });
    await auditAppEvent({
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      eventType: "app.updated",
      entityId: input.appId,
      detail: { from: state.previousVersion, to: state.version },
    });
    return getApp(input);
  }

  if (!definition.packageId) throw new Error("App Package 缺失");
  const db = await getDb();
  const versions = await db
    .select()
    .from(packageVersions)
    .where(eq(packageVersions.packageId, definition.packageId))
    .orderBy(desc(packageVersions.installedAt));
  const target =
    versions.find((item) => item.version === targetVersion) ?? versions[0];
  if (!target) throw new Error("没有可用的 App 版本");
  state.previousVersion = state.version;
  state.version = target.version;
  await writeState(state);
  await syncPackageState({
    packageId: definition.packageId,
    enabled: state.status === "running",
    lifecycleState: state.status === "running" ? "active" : "installed",
    version: target.version,
    manifestJson: target.manifestJson,
    integritySha256: target.integritySha256,
    permissionsJson: target.permissionsJson,
  });
  await appendEvent({
    appId: input.appId,
    workspaceId: input.workspaceId,
    type: "app.updated",
    data: { from: state.previousVersion, to: state.version },
  });
  return getApp(input);
}

export async function rollbackApp(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const definition = await resolveApp(input);
  if (!definition) throw new Error("App 不存在或当前账号不可用");
  const state = await readState(
    input.appId,
    input.workspaceId,
    definition.manifest.version,
  );
  const targetVersion = state.previousVersion || "1.0.0";
  if (definition.source === "builtin") {
    const target = builtinAppManifest(input.appId, targetVersion);
    if (!target) throw new Error("内置 App 不支持该回滚版本");
    state.version = target.version;
    state.previousVersion = undefined;
    await writeState(state);
    await appendEvent({
      appId: input.appId,
      workspaceId: input.workspaceId,
      type: "app.rollback",
      data: { to: state.version },
    });
    return getApp(input);
  }
  return updateApp({ ...input, targetVersion });
}

function validateArgs(
  schema: Record<string, unknown>,
  args: Record<string, unknown>,
): string | null {
  const required = Array.isArray(schema.required)
    ? schema.required.map(String)
    : [];
  for (const key of required) {
    if (!(key in args)) return `缺少参数：${key}`;
  }
  const properties =
    schema.properties && typeof schema.properties === "object"
      ? (schema.properties as Record<string, unknown>)
      : {};
  for (const [key, value] of Object.entries(args)) {
    const property = properties[key] as Record<string, unknown> | undefined;
    if (!property) continue;
    if (
      property.type === "string" &&
      typeof value !== "string"
    ) {
      return `参数 ${key} 必须是字符串`;
    }
    if (property.type === "number" && typeof value !== "number") {
      return `参数 ${key} 必须是数字`;
    }
    if (property.type === "boolean" && typeof value !== "boolean") {
      return `参数 ${key} 必须是布尔值`;
    }
    if (
      Array.isArray(property.enum) &&
      !property.enum.includes(value)
    ) {
      return `参数 ${key} 不在允许值内`;
    }
  }
  return null;
}

interface ReviewItem {
  id: string;
  title: string;
  note: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  updatedAt: string;
}

interface ReviewData {
  items: ReviewItem[];
  updatedAt: string;
}

async function readReviewData(appId: string, workspaceId: string): Promise<ReviewData> {
  const fallback: ReviewData = { items: [], updatedAt: isoNow() };
  const data = await readJsonFile<ReviewData>(dataPath(appId, workspaceId), fallback);
  return {
    items: Array.isArray(data.items) ? data.items : [],
    updatedAt: data.updatedAt || isoNow(),
  };
}

async function writeReviewData(
  appId: string,
  workspaceId: string,
  data: ReviewData,
) {
  data.updatedAt = isoNow();
  await writeJsonFile(dataPath(appId, workspaceId), data);
  return data;
}

function csvEscape(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

async function dispatchReferenceReview(input: {
  appId: string;
  workspaceId: string;
  method: string;
  args: Record<string, unknown>;
  version: string;
}) {
  const data = await readReviewData(input.appId, input.workspaceId);
  switch (input.method) {
    case "summary": {
      return {
        total: data.items.length,
        pending: data.items.filter((item) => item.status === "pending").length,
        approved: data.items.filter((item) => item.status === "approved").length,
        rejected: data.items.filter((item) => item.status === "rejected").length,
        updatedAt: data.updatedAt,
      };
    }
    case "list_items": {
      const status = String(input.args.status ?? "all");
      return {
        items:
          status === "all"
            ? data.items
            : data.items.filter((item) => item.status === status),
        total: data.items.length,
      };
    }
    case "add_item": {
      const title = String(input.args.title ?? "").trim();
      if (!title) throw new Error("title 不能为空");
      if (title.length > 200) throw new Error("title 最多 200 字");
      if (data.items.length >= 500) throw new Error("审阅项最多 500 条");
      const now = isoNow();
      const item: ReviewItem = {
        id: crypto.randomUUID(),
        title,
        note: String(input.args.note ?? "").slice(0, 2000),
        status: "pending",
        createdAt: now,
        updatedAt: now,
      };
      data.items.unshift(item);
      await writeReviewData(input.appId, input.workspaceId, data);
      await appendEvent({
        appId: input.appId,
        workspaceId: input.workspaceId,
        type: "review.created",
        data: { itemId: item.id, title: item.title },
      });
      return { item, total: data.items.length };
    }
    case "update_item": {
      const id = String(input.args.id ?? "");
      const status = String(input.args.status ?? "");
      if (!["pending", "approved", "rejected"].includes(status)) {
        throw new Error("status 非法");
      }
      const item = data.items.find((candidate) => candidate.id === id);
      if (!item) throw new Error("审阅项不存在");
      item.status = status as ReviewItem["status"];
      item.updatedAt = isoNow();
      await writeReviewData(input.appId, input.workspaceId, data);
      await appendEvent({
        appId: input.appId,
        workspaceId: input.workspaceId,
        type: "review.updated",
        data: { itemId: item.id, status: item.status },
      });
      return { item, total: data.items.length };
    }
    case "delete_item": {
      const id = String(input.args.id ?? "");
      const index = data.items.findIndex((item) => item.id === id);
      if (index < 0) throw new Error("审阅项不存在");
      const [removed] = data.items.splice(index, 1);
      await writeReviewData(input.appId, input.workspaceId, data);
      await appendEvent({
        appId: input.appId,
        workspaceId: input.workspaceId,
        type: "review.deleted",
        data: { itemId: removed.id },
      });
      return { removed, total: data.items.length };
    }
    case "export_csv": {
      if (input.version !== "1.1.0") {
        throw new Error("export_csv 仅在 App 1.1.0 可用，请先更新 App");
      }
      const header = "id,title,status,note,createdAt,updatedAt\n";
      const rows = data.items
        .map((item) =>
          [
            csvEscape(item.id),
            csvEscape(item.title),
            csvEscape(item.status),
            csvEscape(item.note),
            csvEscape(item.createdAt),
            csvEscape(item.updatedAt),
          ].join(","),
        )
        .join("\n");
      return {
        filename: `${input.appId}-review-${new Date().toISOString().slice(0, 10)}.csv`,
        content: header + rows,
      };
    }
    default:
      throw new Error(`未知 AppAPI：${input.method}`);
  }
}

async function dispatchRemote(input: {
  manifest: AppManifest;
  method: string;
  args: Record<string, unknown>;
  context: Record<string, unknown>;
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(input.manifest.entry, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        protocol: APP_PROTOCOL_VERSION,
        appId: input.manifest.id,
        method: input.method,
        args: input.args,
        context: input.context,
      }),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // 远程 App 返回纯文本也算结构化结果
    }
    if (!response.ok) throw new Error(`远程 AppAPI 返回 HTTP ${response.status}`);
    if (parsed && typeof parsed === "object" && "result" in (parsed as Record<string, unknown>)) {
      return (parsed as Record<string, unknown>).result;
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

async function dispatchProcess(input: {
  manifest: AppManifest;
  method: string;
  args: Record<string, unknown>;
  context: Record<string, unknown>;
}) {
  const runtime = input.manifest.runtime;
  if (!runtime?.healthUrl) {
    throw new Error("process App 未配置 runtime.healthUrl，无法调用 AppAPI");
  }
  const base = new URL(runtime.healthUrl);
  const endpoint = new URL(`/api/${encodeURIComponent(input.method)}`, base.origin);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        protocol: APP_PROTOCOL_VERSION,
        appId: input.manifest.id,
        method: input.method,
        args: input.args,
        context: input.context,
      }),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // 纯文本结果同样有效。
    }
    if (!response.ok) throw new Error(`App 进程 AppAPI 返回 HTTP ${response.status}`);
    if (parsed && typeof parsed === "object" && "result" in (parsed as Record<string, unknown>)) {
      return (parsed as Record<string, unknown>).result;
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 同源静态包 App（Package 的 app 段注册、entry 指向插件运行时）没有独立进程，
 * AppAPI 由宿主进程代为执行：工程数据写 App 私有命名空间，导出文件写工作区资产库。
 * 这样插件内不必自带后端与端口，沙盒 CSP 也不用放开跨端口请求。
 */
const HOSTED_PACKAGE_ENTRY_PREFIX = "/api/v2/packages/runtime/";

function isHostedPackageApp(manifest: AppManifest) {
  return (
    manifest.runtime?.type !== "process" &&
    manifest.entry.startsWith(HOSTED_PACKAGE_ENTRY_PREFIX)
  );
}

interface HostedLibrary {
  v: 1;
  tasks: unknown[];
  currentId: string | null;
  updatedAt: string;
}

function hostedLibraryPath(appId: string, workspaceId: string) {
  return dataPath(appId, workspaceId, "library.json");
}

async function readHostedLibrary(
  appId: string,
  workspaceId: string,
): Promise<HostedLibrary> {
  const raw = await readJsonFile<Partial<HostedLibrary>>(
    hostedLibraryPath(appId, workspaceId),
    {},
  );
  return {
    v: 1,
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    currentId: typeof raw.currentId === "string" ? raw.currentId : null,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : isoNow(),
  };
}

async function writeHostedLibrary(
  appId: string,
  workspaceId: string,
  tasks: unknown[],
  currentId: string | null,
): Promise<HostedLibrary> {
  const next: HostedLibrary = {
    v: 1,
    tasks,
    currentId,
    updatedAt: isoNow(),
  };
  await writeJsonFile(hostedLibraryPath(appId, workspaceId), next);
  return next;
}

function decodeDataUrl(value: string) {
  const match = /^data:([^,]*?),([\s\S]*)$/.exec(value);
  if (!match) throw new Error("dataUrl 格式不正确");
  const meta = match[1] || "";
  const body = match[2] || "";
  const mimeType = (meta.split(";")[0] || "").trim();
  if (!/;base64$/i.test(meta)) {
    return { mimeType, bytes: new TextEncoder().encode(decodeURIComponent(body)) };
  }
  const buffer = Buffer.from(body, "base64");
  const bytes = new Uint8Array(buffer.byteLength);
  bytes.set(buffer);
  return { mimeType, bytes };
}

/* ---------- 工程草稿：App 私有 project.json，替代浏览器 IndexedDB ---------- */
function hostedProjectPath(appId: string, workspaceId: string) {
  return dataPath(appId, workspaceId, "project.json");
}

async function readHostedProject(appId: string, workspaceId: string) {
  const raw = await readJsonFile<{
    v?: number;
    project?: unknown;
    name?: string;
    updatedAt?: string;
  }>(hostedProjectPath(appId, workspaceId), {});
  return {
    initialized: Boolean(raw && raw.project),
    project: raw?.project ?? null,
    name: typeof raw?.name === "string" ? raw.name : "",
    updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : null,
  };
}

async function writeHostedProject(
  appId: string,
  workspaceId: string,
  project: unknown,
  name: string,
) {
  const next = { v: 1, project, name, updatedAt: isoNow() };
  await writeJsonFile(hostedProjectPath(appId, workspaceId), next);
  return next;
}

function bytesFromArgs(args: Record<string, unknown>) {
  let bytes: Uint8Array | null = null;
  let mimeType =
    typeof args.mimeType === "string" ? args.mimeType.trim() : "";
  const dataUrl = typeof args.dataUrl === "string" ? args.dataUrl : "";
  if (dataUrl) {
    const decoded = decodeDataUrl(dataUrl);
    bytes = decoded.bytes;
    mimeType = mimeType || decoded.mimeType;
  } else if (typeof args.text === "string") {
    bytes = new TextEncoder().encode(args.text);
    mimeType = mimeType || "text/plain;charset=utf-8";
  }
  if (!bytes || !bytes.byteLength) throw new Error("需要 dataUrl 或 text");
  return { bytes, mimeType: mimeType || "application/octet-stream" };
}

async function dispatchHostedPackage(input: {
  appId: string;
  workspaceId: string;
  method: string;
  args: Record<string, unknown>;
}) {
  switch (input.method) {
    case "library_read": {
      const library = await readHostedLibrary(input.appId, input.workspaceId);
      return {
        ok: true,
        initialized: library.tasks.length > 0 || Boolean(library.currentId),
        count: library.tasks.length,
        tasks: library.tasks,
        currentId: library.currentId,
        updatedAt: library.updatedAt,
      };
    }
    case "library_write": {
      const tasks = Array.isArray(input.args.tasks) ? input.args.tasks : null;
      if (!tasks) throw new Error("tasks 必须是数组");
      const currentId =
        typeof input.args.currentId === "string" ? input.args.currentId : null;
      const saved = await writeHostedLibrary(
        input.appId,
        input.workspaceId,
        tasks,
        currentId,
      );
      return {
        ok: true,
        count: saved.tasks.length,
        currentId: saved.currentId,
        updatedAt: saved.updatedAt,
      };
    }
    case "library_select": {
      const library = await readHostedLibrary(input.appId, input.workspaceId);
      const id = typeof input.args.id === "string" ? input.args.id : null;
      const saved = await writeHostedLibrary(
        input.appId,
        input.workspaceId,
        library.tasks,
        id,
      );
      return { ok: true, currentId: saved.currentId, updatedAt: saved.updatedAt };
    }
    case "project_read": {
      const draft = await readHostedProject(input.appId, input.workspaceId);
      return { ok: true, ...draft };
    }
    case "project_write": {
      const project = input.args.project ?? null;
      if (!project || typeof project !== "object") {
        throw new Error("project 必须是对象");
      }
      const name =
        typeof input.args.name === "string" ? input.args.name.slice(0, 180) : "";
      const saved = await writeHostedProject(
        input.appId,
        input.workspaceId,
        project,
        name,
      );
      return { ok: true, name: saved.name, updatedAt: saved.updatedAt };
    }
    /* 工程文件：同一个 App 的同一个工程名永远是同一个资产，再存就是升版本 */
    case "asset_publish": {
      const rawName =
        typeof input.args.name === "string" && input.args.name.trim()
          ? input.args.name.trim()
          : "未命名工程.xlproj";
      const name = sanitizeAssetName(rawName);
      const { bytes, mimeType } = bytesFromArgs(input.args);
      const db = await getDb();
      const bucket = await getFileBucket();
      const [existing] = await db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.workspaceId, input.workspaceId),
            eq(assets.sourceType, "app-project"),
            eq(assets.sourceRef, input.appId),
            eq(assets.name, name),
          ),
        )
        .limit(1);
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      if (existing) {
        const asset = await storeAssetVersion(db, bucket, existing, {
          name,
          mimeType,
          bytes: buffer,
          sourceType: "app-project",
          sourceRef: input.appId,
        });
        return {
          ok: true,
          created: false,
          version: existing.currentVersion + 1,
          asset,
        };
      }
      const asset = await storeAsset(db, bucket, {
        workspaceId: input.workspaceId,
        name,
        mimeType,
        bytes: buffer,
        tags: Array.isArray(input.args.tags)
          ? input.args.tags.filter((tag): tag is string => typeof tag === "string")
          : ["工程", "电影工作台"],
        description:
          typeof input.args.description === "string"
            ? input.args.description.slice(0, 2000)
            : "电影工作台自动保存的工程文件",
        sourceType: "app-project",
        sourceRef: input.appId,
      });
      return { ok: true, created: true, version: 1, asset };
    }
    case "asset_save": {
      const name =
        typeof input.args.name === "string" && input.args.name.trim()
          ? input.args.name.trim().slice(0, 180)
          : "导出文件";
      let bytes: Uint8Array | null = null;
      let mimeType =
        typeof input.args.mimeType === "string" ? input.args.mimeType.trim() : "";
      const dataUrl =
        typeof input.args.dataUrl === "string" ? input.args.dataUrl : "";
      if (dataUrl) {
        const decoded = decodeDataUrl(dataUrl);
        bytes = decoded.bytes;
        mimeType = mimeType || decoded.mimeType;
      } else if (typeof input.args.text === "string") {
        bytes = new TextEncoder().encode(input.args.text);
        mimeType = mimeType || "text/plain;charset=utf-8";
      }
      if (!bytes || !bytes.byteLength) {
        throw new Error("asset_save 需要 dataUrl 或 text");
      }
      const tags = Array.isArray(input.args.tags)
        ? input.args.tags.filter((tag): tag is string => typeof tag === "string")
        : [];
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      const db = await getDb();
      const bucket = await getFileBucket();
      const asset = await storeAsset(db, bucket, {
        workspaceId: input.workspaceId,
        name,
        mimeType: mimeType || "application/octet-stream",
        bytes: buffer,
        tags,
        description:
          typeof input.args.description === "string"
            ? input.args.description.slice(0, 2000)
            : "",
        sourceType: "app-export",
        sourceRef: input.appId,
      });
      return { ok: true, asset };
    }
    default:
      throw new Error(`未知 AppAPI：${input.method}`);
  }
}

export async function callAppApi(input: {
  appId: string;
  method: string;
  args?: Record<string, unknown>;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
  conversationId?: string;
}): Promise<AppApiResult> {
  const startedAt = Date.now();
  const auditId = crypto.randomUUID();
  const fail = (error: string): AppApiResult => ({
    ok: false,
    appId: input.appId,
    method: input.method,
    error,
    events: [],
    auditId,
    durationMs: Date.now() - startedAt,
  });
  const current = await getApp(input);
  if (current.state.status !== "running") {
    return fail("App 未运行，请先启动 App");
  }
  const method = current.manifest.api.methods.find(
    (candidate) => candidate.name === input.method,
  );
  if (!method) return fail(`AppAPI 不存在：${input.method}`);
  const args = input.args && typeof input.args === "object" ? input.args : {};
  const validation = validateArgs(method.inputSchema, args);
  if (validation) return fail(validation);
  try {
    let result: unknown;
    if (current.manifest.runtime?.type === "process") {
      result = await dispatchProcess({
        manifest: current.manifest,
        method: method.name,
        args,
        context: {
          workspaceId: input.workspaceId,
          userId: input.userId,
          conversationId: input.conversationId,
        },
      });
    } else if (current.manifest.entry === "builtin:reference-review") {
      result = await dispatchReferenceReview({
        appId: input.appId,
        workspaceId: input.workspaceId,
        method: method.name,
        args,
        version: current.state.version,
      });
    } else if (current.manifest.entry.startsWith("https://")) {
      result = await dispatchRemote({
        manifest: current.manifest,
        method: method.name,
        args,
        context: {
          workspaceId: input.workspaceId,
          userId: input.userId,
          conversationId: input.conversationId,
        },
      });
    } else if (isHostedPackageApp(current.manifest)) {
      result = await dispatchHostedPackage({
        appId: input.appId,
        workspaceId: input.workspaceId,
        method: method.name,
        args,
      });
    } else {
      return fail("当前 App 没有可执行的 AppAPI 处理器");
    }
    const events = await listAppEvents({
      workspaceId: input.workspaceId,
      appId: input.appId,
      limit: 5,
    }).catch(() => []);
    await appendEvent({
      appId: input.appId,
      workspaceId: input.workspaceId,
      type: "app.api.called",
      data: { method: method.name, risk: method.risk },
    });
    await auditAppEvent({
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      eventType: "app.api.called",
      entityId: input.appId,
      detail: {
        method: method.name,
        risk: method.risk,
        durationMs: Date.now() - startedAt,
        conversationId: input.conversationId ?? null,
      },
    });
    return {
      ok: true,
      appId: input.appId,
      method: method.name,
      result,
      events,
      auditId,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "AppAPI 执行失败");
  }
}

export async function getAppStorage(input: {
  appId: string;
  workspaceId: string;
  userId: string;
  platformRole: PlatformRole;
}) {
  const current = await getApp(input);
  const directory = appDataRoot(input.appId, input.workspaceId);
  let entries: Array<{ name: string; size: number }> = [];
  try {
    const dirents = await fs.readdir(directory, { withFileTypes: true });
    entries = await Promise.all(
      dirents
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const stat = await fs.stat(path.join(directory, entry.name));
          return { name: entry.name, size: stat.size };
        }),
    );
  } catch {
    // 尚未产生数据
  }
  const data = await readReviewData(input.appId, input.workspaceId);
  return {
    appId: input.appId,
    namespace: current.manifest.data.namespace,
    scopes: current.manifest.data.scopes,
    directory,
    files: entries,
    items: data.items,
    updatedAt: data.updatedAt,
  };
}

export async function listAppRuntimeOverview(workspaceId: string) {
  return {
    protocol: APP_PROTOCOL_VERSION,
    runtimeRoot: appRuntimeRoot(),
    workspaceId,
    referenceApp: REFERENCE_REVIEW_APP,
    referenceAppV11: REFERENCE_REVIEW_APP_V11,
    capabilities: [
      "manifest.validation",
      "lifecycle.install.start.stop.restart.update.rollback.recover",
      "host.builtin-web",
      "appapi.rpc",
      "event.bridge",
      "data.workspace-isolation",
    ],
  };
}
