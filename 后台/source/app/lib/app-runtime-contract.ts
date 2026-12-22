/**
 * P5 — App Runtime 协议 v0.1
 *
 * App 与具体实现解耦：Host 只读取归一化后的 AppManifest，
 * 再根据 entry 决定是内置处理器、同源页面还是远程 AppAPI。
 */

import type { XiaoLuoPackageManifest } from "./package-contract";

export const APP_PROTOCOL_VERSION = "agentos.app/v0.1";
export const REFERENCE_APP_ID = "app.reference.review";

export type AppHost = "web" | "desktop" | "hybrid";
export type AppLifecycleStatus =
  | "not_installed"
  | "installed"
  | "starting"
  | "running"
  | "stopped"
  | "crashed"
  | "updating";
export type AppApiRisk = "read" | "write" | "destructive";

export interface AppWindowConfig {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  resizable: boolean;
  titlebar: boolean;
}

export interface AppProcessLimits {
  maxMemoryMb: number;
  maxCpuPercent: number;
  maxProcessCount: number;
}

export interface AppProcessRuntime {
  type: "process";
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
  healthUrl?: string;
  startupTimeoutMs: number;
  limits: AppProcessLimits;
}

function normalizeProcessLimits(raw: unknown): AppProcessLimits {
  const value = record(raw);
  return {
    maxMemoryMb: num(value.maxMemoryMb, 0, 0, 8192),
    maxCpuPercent: num(value.maxCpuPercent, 0, 0, 3200),
    maxProcessCount: num(value.maxProcessCount, 0, 0, 64),
  };
}



export interface AppApiMethod {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  risk: AppApiRisk;
  timeoutMs: number;
}

export interface AppManifest {
  protocol: typeof APP_PROTOCOL_VERSION;
  id: string;
  name: string;
  version: string;
  description: string;
  host: AppHost;
  entry: string;
  window: AppWindowConfig;
  runtime?: AppProcessRuntime;
  lifecycle: {
    autoStart: boolean;
    restartPolicy: "never" | "on-failure";
    maxRestarts: number;
  };
  permissions: string[];
  data: {
    namespace: string;
    scopes: Array<"workspace" | "personal">;
  };
  api: {
    methods: AppApiMethod[];
  };
  events: {
    publishes: string[];
    subscribes: string[];
  };
}

export interface AppManifestValidation {
  passed: boolean;
  issues: string[];
  checks: Array<{ name: string; passed: boolean }>;
}

const APP_ID = /^[a-z][a-z0-9.-]{2,119}$/;
const API_NAME = /^[a-z][a-z0-9_]{1,63}$/;
const SAFE_ENV_KEY = /^[A-Z][A-Z0-9_]{0,63}$/;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

function bool(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function num(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function safeEntry(value: string) {
  if (!value) return false;
  if (value.startsWith("builtin:")) {
    return /^builtin:[a-z][a-z0-9-]{1,63}$/.test(value);
  }
  if (value.startsWith("/")) {
    return !value.includes("..") && !value.includes("\\") && !value.includes("\0");
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeMethod(raw: unknown, index: number): AppApiMethod {
  const value = record(raw);
  const name = text(value.name);
  if (!API_NAME.test(name)) {
    throw new Error(`api.methods[${index}].name 非法：${name || "(空)"}`);
  }
  return {
    name,
    title: text(value.title) || name,
    description: text(value.description),
    inputSchema: record(value.inputSchema),
    outputSchema: record(value.outputSchema),
    risk:
      value.risk === "write" || value.risk === "destructive"
        ? value.risk
        : "read",
    timeoutMs: num(value.timeoutMs, 30_000, 1_000, 300_000),
  };
}

export function normalizeAppManifest(input: {
  raw: Record<string, unknown>;
  packageId?: string;
  name?: string;
  version?: string;
  description?: string;
}): AppManifest {
  const raw = input.raw;
  const id = text(raw.id) || input.packageId || "";
  if (!APP_ID.test(id)) throw new Error(`App ID 非法：${id || "(空)"}`);
  const entry = text(raw.entry);
  if (!safeEntry(entry)) throw new Error("app.entry 必须是 builtin:、站内 / 路径或 HTTPS 地址");
  const windowRaw = record(raw.window);
  const lifecycleRaw = record(raw.lifecycle);
  const dataRaw = record(raw.data);
  const apiRaw = record(raw.api);
  const eventsRaw = record(raw.events);
  const runtimeRaw = record(raw.runtime);
  const processRuntime =
    runtimeRaw.type === "process"
      ? {
          type: "process" as const,
          command: text(runtimeRaw.command),
          args: (Array.isArray(runtimeRaw.args) ? runtimeRaw.args : [])
            .map((item) => text(item))
            .filter(Boolean)
            .slice(0, 32),
          cwd: text(runtimeRaw.cwd) || undefined,
          env: Object.fromEntries(
            Object.entries(record(runtimeRaw.env))
              .map(([key, value]) => [key, text(value)] as const)
              .filter(([key, value]) => SAFE_ENV_KEY.test(key) && value)
              .slice(0, 32),
          ),
          healthUrl: text(runtimeRaw.healthUrl) || undefined,
          startupTimeoutMs: num(runtimeRaw.startupTimeoutMs, 20_000, 1_000, 120_000),
          limits: normalizeProcessLimits(runtimeRaw.limits),
        }
      : undefined;
  const methodsRaw = Array.isArray(apiRaw.methods) ? apiRaw.methods : [];
  const methods = methodsRaw.map((method, index) => normalizeMethod(method, index));
  if (new Set(methods.map((method) => method.name)).size !== methods.length) {
    throw new Error("app.api.methods 名称不能重复");
  }
  if (methods.length > 64) throw new Error("app.api.methods 最多 64 个");
  const permissionsRaw = Array.isArray(raw.permissions) ? raw.permissions : [];
  const permissions = permissionsRaw.map((item) => text(item)).filter(Boolean);
  const scopesRaw = Array.isArray(dataRaw.scopes) ? dataRaw.scopes : ["workspace"];
  const scopes = scopesRaw
    .map((scope) => text(scope))
    .filter((scope): scope is "workspace" | "personal" =>
      ["workspace", "personal"].includes(scope),
    );
  return {
    protocol: APP_PROTOCOL_VERSION,
    id,
    name: text(raw.name) || input.name || id,
    version: text(raw.version) || input.version || "1.0.0",
    description: text(raw.description) || input.description || "",
    host:
      raw.host === "desktop" || raw.host === "hybrid" ? raw.host : "web",
    entry,
    window: {
      width: num(windowRaw.width, 960, 320, 2400),
      height: num(windowRaw.height, 680, 240, 1600),
      minWidth: num(windowRaw.minWidth, 480, 320, 1600),
      minHeight: num(windowRaw.minHeight, 360, 240, 1200),
      resizable: bool(windowRaw.resizable, true),
      titlebar: bool(windowRaw.titlebar, true),
    },
    ...(processRuntime ? { runtime: processRuntime } : {}),
    lifecycle: {
      autoStart: bool(lifecycleRaw.autoStart, false),
      restartPolicy:
        lifecycleRaw.restartPolicy === "on-failure" ? "on-failure" : "never",
      maxRestarts: num(lifecycleRaw.maxRestarts, 3, 0, 10),
    },
    permissions: [...new Set(permissions)],
    data: {
      namespace: text(dataRaw.namespace) || id,
      scopes: scopes.length ? [...new Set(scopes)] : ["workspace"],
    },
    api: { methods },
    events: {
      publishes: (Array.isArray(eventsRaw.publishes) ? eventsRaw.publishes : [])
        .map((item) => text(item))
        .filter(Boolean),
      subscribes: (Array.isArray(eventsRaw.subscribes) ? eventsRaw.subscribes : [])
        .map((item) => text(item))
        .filter(Boolean),
    },
  };
}

export function validateAppManifest(manifest: AppManifest): AppManifestValidation {
  const issues: string[] = [];
  if (!APP_ID.test(manifest.id)) issues.push("App ID 非法");
  if (!safeEntry(manifest.entry)) issues.push("entry 非法");
  if (manifest.window.minWidth > manifest.window.width) {
    issues.push("window.minWidth 不能大于 width");
  }
  if (manifest.window.minHeight > manifest.window.height) {
    issues.push("window.minHeight 不能大于 height");
  }
  if (manifest.runtime) {
    if (manifest.runtime.type !== "process") issues.push("runtime.type 只支持 process");
    if (!manifest.runtime.command.trim()) issues.push("runtime.command 不能为空");
    if (manifest.runtime.command.includes("\0")) issues.push("runtime.command 非法");
    if (manifest.host === "web") issues.push("process runtime 需要 host 为 desktop 或 hybrid");
    if (
      manifest.runtime.healthUrl &&
      !/^https?:\/\/[^\s]+$/.test(manifest.runtime.healthUrl)
    ) {
      issues.push("runtime.healthUrl 必须是 http(s) 地址");
    }
  }
  for (const method of manifest.api.methods) {
    if (!API_NAME.test(method.name)) issues.push(`API 方法名非法：${method.name}`);
  }
  const knownPermissions = [
    "app:ui",
    "app:data:read",
    "app:data:write",
    "app:event:publish",
    "app:event:subscribe",
    "app:network:external",
  ];
  for (const permission of manifest.permissions) {
    if (!knownPermissions.includes(permission)) {
      issues.push(`未知 App 权限：${permission}`);
    }
  }
  if (
    manifest.api.methods.some((method) => method.risk !== "read") &&
    !manifest.permissions.includes("app:data:write")
  ) {
    issues.push("写操作 API 必须声明 app:data:write");
  }
  const checks = [
    { name: "protocol", passed: manifest.protocol === APP_PROTOCOL_VERSION },
    { name: "identity", passed: APP_ID.test(manifest.id) },
    { name: "entry", passed: safeEntry(manifest.entry) },
    { name: "window", passed: !issues.some((issue) => issue.startsWith("window.")) },
    { name: "api", passed: manifest.api.methods.length > 0 },
    { name: "permissions", passed: !issues.some((issue) => issue.startsWith("未知 App 权限")) },
    { name: "data", passed: manifest.data.scopes.length > 0 },
    { name: "events", passed: true },
  ];
  return { passed: issues.length === 0, issues, checks };
}

export function appManifestFromPackage(
  manifest: XiaoLuoPackageManifest,
): AppManifest | null {
  if (!manifest.app) return null;
  return normalizeAppManifest({
    raw: manifest.app,
    packageId: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
  });
}

const method = (
  name: string,
  title: string,
  description: string,
  risk: AppApiRisk,
  input: Record<string, unknown> = {},
  output: Record<string, unknown> = {},
): AppApiMethod => ({
  name,
  title,
  description,
  inputSchema: input,
  outputSchema: output,
  risk,
  timeoutMs: 30_000,
});

export const REFERENCE_REVIEW_APP: AppManifest = {
  protocol: APP_PROTOCOL_VERSION,
  id: REFERENCE_APP_ID,
  name: "审阅看板",
  version: "1.0.0",
  description:
    "轻量参考 App：验证 App Manifest、生命周期、AppAPI、事件与独立数据命名空间。",
  host: "web",
  entry: "builtin:reference-review",
  window: {
    width: 980,
    height: 720,
    minWidth: 680,
    minHeight: 480,
    resizable: true,
    titlebar: true,
  },
  lifecycle: {
    autoStart: false,
    restartPolicy: "on-failure",
    maxRestarts: 3,
  },
  permissions: [
    "app:ui",
    "app:data:read",
    "app:data:write",
    "app:event:publish",
    "app:event:subscribe",
  ],
  data: {
    namespace: "reference-review",
    scopes: ["workspace"],
  },
  api: {
    methods: [
      method(
        "summary",
        "读取看板统计",
        "返回审阅项总数、待处理、已通过和驳回数量。",
        "read",
        { type: "object", properties: {} },
        {
          type: "object",
          properties: {
            total: { type: "number" },
            pending: { type: "number" },
            approved: { type: "number" },
            rejected: { type: "number" },
          },
        },
      ),
      method(
        "list_items",
        "列出审阅项",
        "按状态筛选审阅项，默认返回全部。",
        "read",
        {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["all", "pending", "approved", "rejected"],
            },
          },
        },
      ),
      method(
        "add_item",
        "新增审阅项",
        "新增一条待审阅内容。",
        "write",
        {
          type: "object",
          required: ["title"],
          properties: {
            title: { type: "string" },
            note: { type: "string" },
          },
        },
      ),
      method(
        "update_item",
        "更新审阅状态",
        "把审阅项改为 approved 或 rejected。",
        "write",
        {
          type: "object",
          required: ["id", "status"],
          properties: {
            id: { type: "string" },
            status: { type: "string", enum: ["pending", "approved", "rejected"] },
          },
        },
      ),
      method(
        "delete_item",
        "删除审阅项",
        "从当前 App 数据命名空间中删除一条记录。",
        "destructive",
        {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
      ),
    ],
  },
  events: {
    publishes: ["review.created", "review.updated", "review.deleted"],
    subscribes: ["agent.task.completed"],
  },
};

export const REFERENCE_REVIEW_APP_V11: AppManifest = {
  ...REFERENCE_REVIEW_APP,
  version: "1.1.0",
  api: {
    methods: [
      ...REFERENCE_REVIEW_APP.api.methods,
      method(
        "export_csv",
        "导出 CSV",
        "1.1.0 新增：把当前审阅结果导出为 CSV 文本。",
        "read",
        { type: "object", properties: {} },
        {
          type: "object",
          properties: {
            filename: { type: "string" },
            content: { type: "string" },
          },
        },
      ),
    ],
  },
};

export const CAD_STUDIO_APP_ID = "app.cad.studio";

export const CAD_STUDIO_APP: AppManifest = {
  protocol: APP_PROTOCOL_VERSION,
  id: CAD_STUDIO_APP_ID,
  name: "CADStudio",
  version: "1.0.0",
  description:
    "L4 CAD 工作台：通过 FreeCAD sidecar 创建参数化实体、查看模型对象并导出 STL/STEP/OBJ。",
  host: "hybrid",
  entry: "/apps/cad-studio",
  window: {
    width: 960,
    height: 720,
    minWidth: 560,
    minHeight: 480,
    resizable: true,
    titlebar: true,
  },
  lifecycle: {
    autoStart: false,
    restartPolicy: "never",
    maxRestarts: 0,
  },
  permissions: ["app:ui", "app:data:read", "app:data:write"],
  data: {
    namespace: "app.cad.studio",
    scopes: ["workspace"],
  },
  api: {
    methods: [
      method(
        "status",
        "FreeCAD 状态",
        "检查 FreeCAD sidecar 是否可用并返回版本。",
        "read",
      ),
      method(
        "list_objects",
        "列出模型对象",
        "列出当前 CADStudio 会话中的对象、类型与体积。",
        "read",
      ),
      method(
        "create_box",
        "创建长方体",
        "按毫米尺寸创建参数化长方体。",
        "write",
        {
          type: "object",
          properties: {
            name: { type: "string" },
            length: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
          required: ["length", "width", "height"],
        },
      ),
      method(
        "export_model",
        "导出模型",
        "把当前模型导出为 STL / STEP / OBJ。",
        "write",
        {
          type: "object",
          properties: {
            format: { type: "string", enum: ["stl", "step", "obj"] },
          },
          required: ["format"],
        },
      ),
    ],
  },
  events: {
    publishes: [],
    subscribes: [],
  },
};

export function builtinAppManifest(appId: string, version?: string) {
  if (appId === CAD_STUDIO_APP_ID) return CAD_STUDIO_APP;
  if (!appId.startsWith("app.reference.")) return null;
  if (version === "1.1.0") return REFERENCE_REVIEW_APP_V11;
  return REFERENCE_REVIEW_APP;
}
