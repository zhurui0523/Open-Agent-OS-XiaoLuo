/**
 * 服务端网页截图（无头 Chrome + CDP）：给小逻的 render_screenshot 工具用。
 *
 * 为什么不直接用 `chrome --screenshot`：截图要回灌给视觉模型做「看图验收」，
 * 顺便还得拿到页面 console 报错、页面标题，并且把 PNG 压成适合回传的 JPEG。
 * 走 DevTools 协议可以在不依赖桌面客户端的情况下做完这几件事。
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";

export type ScreenshotFormat = "jpeg" | "png";

export interface WebCaptureOptions {
  /** 要打开的 http(s) 地址；与 file 二选一 */
  url?: string;
  /** 工作区内的 HTML 文件（绝对路径或相对 workspaceRoot）；会自动起临时静态服务 */
  file?: string;
  workspaceRoot?: string;
  width?: number;
  height?: number;
  /** load 之后额外等待（毫秒），给 WebGL / 动画 / 字体留渲染时间 */
  waitMs?: number;
  timeoutMs?: number;
  format?: ScreenshotFormat;
  /** JPEG 质量 40-95，默认 82 */
  quality?: number;
  /** 截图落盘绝对路径（不传则只返回 bytes） */
  outputPath?: string;
  /** 显式指定 Chrome/Edge 可执行文件 */
  chromePath?: string;
  /** 局域网/环回 http 地址也允许（默认允许 http/https） */
  allowLocalhost?: boolean;
}

export interface WebCaptureResult {
  bytes: Buffer;
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
  url: string;
  title: string;
  consoleErrors: string[];
  consoleLogs: string[];
  durationMs: number;
}

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_WIDTH = 2400;
const MAX_HEIGHT = 3600;
const MAX_WAIT_MS = 15_000;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".txt": "text/plain; charset=utf-8",
};

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** 查找本机可用的 Chromium 内核浏览器；显式路径与环境变量优先 */
export function findChromeExecutable(explicit?: string): string | null {
  const candidates: string[] = [];
  const envPath = explicit || process.env.XIAOLUO_CHROME_PATH || process.env.CHROME_PATH;
  if (envPath) candidates.push(envPath);
  if (process.platform === "win32") {
    const roots = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(
      (root): root is string => Boolean(root),
    );
    for (const root of roots) {
      candidates.push(join(root, "Google", "Chrome", "Application", "chrome.exe"));
      candidates.push(join(root, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
    candidates.push("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
    candidates.push("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    candidates.push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
    candidates.push("/Applications/Chromium.app/Contents/MacOS/Chromium");
  } else {
    candidates.push("/usr/bin/google-chrome");
    candidates.push("/usr/bin/google-chrome-stable");
    candidates.push("/usr/bin/chromium");
    candidates.push("/usr/bin/chromium-browser");
    candidates.push("/usr/bin/microsoft-edge");
  }
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch (error) {
    console.warn("[render] 非法 URL：", value, error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** 本地 HTML → 临时静态服务（同目录相对资源、ES module 都能正常加载） */
async function serveLocalPage(
  workspaceRoot: string,
  filePath: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const root = resolve(workspaceRoot);
  const queryIndex = filePath.indexOf("?");
  const pathPart = queryIndex >= 0 ? filePath.slice(0, queryIndex) : filePath;
  const queryPart = queryIndex >= 0 ? filePath.slice(queryIndex + 1) : "";
  const abs = resolve(root, pathPart);
  if (abs !== root && !abs.startsWith(root + sep)) {
    throw new Error("file 必须位于工作区内：" + filePath);
  }
  const fileStat = await stat(abs).catch((error) => {
    throw new Error("找不到要截图的文件：" + filePath + "（" + (error instanceof Error ? error.message : String(error)) + "）");
  });
  if (!fileStat.isFile()) throw new Error("file 不是文件：" + filePath);

  const server: Server = createServer(async (req, res) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
        res.end("Method Not Allowed");
        return;
      }
      const rawPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      let decoded = "/";
      try {
        decoded = decodeURIComponent(rawPath);
      } catch (error) {
        console.warn("[render] URL 解码失败：", rawPath, error instanceof Error ? error.message : String(error));
      }
      let target = resolve(root, "." + decoded);
      if (target !== root && !target.startsWith(root + sep)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
      const targetStat = await stat(target);
      if (targetStat.isDirectory()) target = join(target, "index.html");
      const body = await readFile(target);
      res.writeHead(200, {
        "content-type": MIME_TYPES[extname(target).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch (error) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not Found: " + (error instanceof Error ? error.message : String(error)));
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("启动临时静态服务失败");
  }
  const relativePath = abs
    .slice(root.length + 1)
    .split(sep)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return {
    url: `http://127.0.0.1:${address.port}/${relativePath}${queryPart ? "?" + queryPart : ""}`,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections?.();
        server.close(() => resolveClose());
      }),
  };
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

type ConsoleHandler = (params: Record<string, unknown>) => void;

/** 极简 CDP 客户端：一条 page WebSocket 连接，够截图与收 console 事件用 */
class CdpClient {
  private seq = 0;
  private readonly pending = new Map<number, PendingCall>();
  private readonly handlers = new Map<string, Set<ConsoleHandler>>();
  private closed = false;

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch (error) {
        console.warn("[render] CDP 消息解析失败：", error instanceof Error ? error.message : String(error));
        return;
      }
      if (typeof msg.id === "number") {
        const call = this.pending.get(msg.id);
        if (!call) return;
        this.pending.delete(msg.id);
        clearTimeout(call.timer);
        if (msg.error && typeof msg.error === "object") {
          const err = msg.error as { message?: string };
          call.reject(new Error("CDP 调用失败：" + (err.message ?? JSON.stringify(msg.error))));
        } else {
          call.resolve(msg.result);
        }
        return;
      }
      if (typeof msg.method === "string") {
        const set = this.handlers.get(msg.method);
        if (!set) return;
        const params = (msg.params ?? {}) as Record<string, unknown>;
        for (const handler of set) handler(params);
      }
    });
    ws.addEventListener("close", () => {
      this.closed = true;
      for (const call of this.pending.values()) {
        clearTimeout(call.timer);
        call.reject(new Error("Chrome 调试连接已断开"));
      }
      this.pending.clear();
    });
  }

  static connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpClient> {
    return new Promise<CdpClient>((resolveConnect, rejectConnect) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch (error) {
          console.warn("[render] 关闭超时 WebSocket 失败：", error instanceof Error ? error.message : String(error));
        }
        rejectConnect(new Error("连接 Chrome 调试通道超时"));
      }, timeoutMs);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolveConnect(new CdpClient(ws));
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        rejectConnect(new Error("Chrome 调试通道连接失败"));
      });
    });
  }

  on(method: string, handler: ConsoleHandler): void {
    const set = this.handlers.get(method) ?? new Set<ConsoleHandler>();
    set.add(handler);
    this.handlers.set(method, set);
  }

  waitFor(method: string, timeoutMs: number): Promise<Record<string, unknown>> {
    return new Promise((resolveWait, rejectWait) => {
      let timer: NodeJS.Timeout | null = null;
      const handler: ConsoleHandler = (params) => {
        if (timer) clearTimeout(timer);
        this.handlers.get(method)?.delete(handler);
        resolveWait(params);
      };
      this.on(method, handler);
      timer = setTimeout(() => {
        this.handlers.get(method)?.delete(handler);
        rejectWait(new Error("等待事件超时：" + method));
      }, timeoutMs);
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Chrome 调试连接已关闭"));
    const id = ++this.seq;
    return new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectSend(new Error("CDP 调用超时：" + method));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectSend(new Error("发送 CDP 命令失败：" + (error instanceof Error ? error.message : String(error))));
      }
    });
  }

  close(): void {
    this.closed = true;
    try {
      this.ws.close();
    } catch (error) {
      console.warn("[render] 关闭 CDP 连接失败：", error instanceof Error ? error.message : String(error));
    }
  }
}

interface ChromeHandle {
  child: ChildProcess;
  userDataDir: string;
  port: number;
}

async function launchChrome(chromePath: string, width: number, height: number): Promise<ChromeHandle> {
  const userDataDir = await mkdtemp(join(tmpdir(), "xiaoluo-render-"));
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--mute-audio",
    "--hide-scrollbars",
    "--disable-gpu-sandbox",
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
    "--ignore-gpu-blocklist",
    `--window-size=${width},${height}`,
    "about:blank",
  ];
  const child = spawn(chromePath, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 24_000) stderr = stderr.slice(-24_000);
  });
  child.stdout?.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 24_000) stderr = stderr.slice(-24_000);
  });

  const browserWs = await new Promise<string>((resolveWs, rejectWs) => {
    const timer = setTimeout(() => {
      rejectWs(new Error("启动 Chrome 超时：" + stderr.slice(-400)));
    }, 15_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      rejectWs(new Error("启动 Chrome 失败：" + error.message));
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      rejectWs(new Error(`Chrome 提前退出（code ${code}）：` + stderr.slice(-400)));
    });
    const onData = () => {
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (!match) return;
      clearTimeout(timer);
      child.stderr?.off("data", onData);
      resolveWs(match[1]);
    };
    child.stderr?.on("data", onData);
  });

  const portMatch = /ws:\/\/[^:/]+:(\d+)\//.exec(browserWs);
  if (!portMatch) throw new Error("解析 Chrome 调试端口失败：" + browserWs);
  return { child, userDataDir, port: Number(portMatch[1]) };
}

async function pageTarget(port: number): Promise<{ webSocketDebuggerUrl: string }> {
  let lastError = "未找到 page target";
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
        const page = targets.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) return { webSocketDebuggerUrl: page.webSocketDebuggerUrl };
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise<void>((resolveTick) => setTimeout(resolveTick, 150));
  }
  throw new Error("读取 Chrome 页面目标失败：" + lastError);
}

function remoteArgText(arg: unknown): string {
  if (!arg || typeof arg !== "object") return "";
  const obj = arg as { value?: unknown; unserializableValue?: unknown; description?: unknown; type?: unknown };
  if (typeof obj.value === "string") return obj.value;
  if (obj.value !== undefined) {
    try {
      return JSON.stringify(obj.value);
    } catch (error) {
      console.warn("[render] 序列化 console 参数失败：", error instanceof Error ? error.message : String(error));
      return String(obj.value);
    }
  }
  if (obj.unserializableValue !== undefined) return String(obj.unserializableValue);
  if (typeof obj.description === "string") return obj.description;
  return typeof obj.type === "string" ? obj.type : "";
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolveTimeout, rejectTimeout) => {
    const timer = setTimeout(() => rejectTimeout(new Error(label + " 超时（" + ms + "ms）")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolveTimeout(value);
      },
      (error) => {
        clearTimeout(timer);
        rejectTimeout(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** 截图核心：打开页面 → 等渲染 → 收 console → 截图。调用方负责把 bytes 落盘或回传 */
export async function captureWebScreenshot(options: WebCaptureOptions): Promise<WebCaptureResult> {
  const started = Date.now();
  const width = clamp(options.width, DEFAULT_WIDTH, 200, MAX_WIDTH);
  const height = clamp(options.height, DEFAULT_HEIGHT, 200, MAX_HEIGHT);
  const waitMs = clamp(options.waitMs, DEFAULT_WAIT_MS, 0, MAX_WAIT_MS);
  const timeoutMs = clamp(options.timeoutMs, DEFAULT_TIMEOUT_MS, 5_000, 120_000);
  const format: ScreenshotFormat = options.format === "png" ? "png" : "jpeg";
  const quality = clamp(options.quality, 82, 40, 95);
  const chromePath = findChromeExecutable(options.chromePath);
  if (!chromePath) {
    throw new Error("本机没有找到 Chrome / Edge：请安装 Chrome 或设置 XIAOLUO_CHROME_PATH");
  }

  let localServer: { url: string; close: () => Promise<void> } | null = null;
  let targetUrl = "";
  if (options.url?.trim()) {
    const candidate = options.url.trim();
    if (!isHttpUrl(candidate)) throw new Error("url 只支持 http/https 地址：" + candidate);
    targetUrl = candidate;
  } else if (options.file?.trim()) {
    if (!options.workspaceRoot) throw new Error("按 file 截图需要提供工作区根目录");
    localServer = await serveLocalPage(options.workspaceRoot, options.file.trim());
    targetUrl = localServer.url;
  } else {
    throw new Error("url 与 file 至少提供一个");
  }

  let chrome: ChromeHandle | null = null;
  let cdp: CdpClient | null = null;
  const consoleErrors: string[] = [];
  const consoleLogs: string[] = [];
  let title = "";

  try {
    chrome = await launchChrome(chromePath, width, height);
    const target = await pageTarget(chrome.port);
    cdp = await CdpClient.connect(target.webSocketDebuggerUrl);

    cdp.on("Runtime.consoleAPICalled", (params) => {
      const level = String(params.type ?? "log");
      const args = Array.isArray(params.args) ? (params.args as unknown[]) : [];
      const text = args.map(remoteArgText).join(" ").trim() || "(" + level + ")";
      if (consoleLogs.length < 60) consoleLogs.push(`[${level}] ${text}`.slice(0, 600));
      // 资源 404 的详细 URL 由 Log.entryAdded 带回来；这里只留痕，不重复当页面报错
      const isResourceFailure = /^Failed to load resource/i.test(text);
      if ((level === "error" || level === "assert") && !isResourceFailure) {
        consoleErrors.push(text.slice(0, 800));
      }
    });
    cdp.on("Runtime.exceptionThrown", (params) => {
      const details = (params.exceptionDetails ?? {}) as {
        text?: string;
        exception?: { description?: string };
      };
      const text = details.exception?.description || details.text || "Uncaught exception";
      consoleErrors.push(("Uncaught: " + text).slice(0, 800));
    });
    cdp.on("Log.entryAdded", (params) => {
      const entry = (params.entry ?? {}) as { level?: string; source?: string; text?: string; url?: string };
      const url = String(entry.url ?? "");
      const text = `${entry.level ?? "log"} [${entry.source ?? "log"}] ${entry.text ?? ""}`.slice(0, 600);
      if (consoleLogs.length < 60) consoleLogs.push(`[${text}]`);
      // 浏览器自动请求 favicon.ico 的 404 是噪音，不代表页面坏了
      const isFavicon404 = /favicon\.ico(\?|$)/i.test(url);
      if (entry.level === "error" && !isFavicon404) {
        const body = entry.text ? entry.text.slice(0, 760) : "页面日志错误";
        consoleErrors.push(url ? `${body}（${url}）` : body);
      }
    });

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable").catch((error) => {
      console.warn("[render] Log.enable 失败（继续截图）：", error instanceof Error ? error.message : String(error));
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const remaining = Math.max(3_000, timeoutMs - (Date.now() - started) - waitMs);
    const loadFired = cdp.waitFor("Page.loadEventFired", remaining).catch((error) => {
      consoleLogs.push("[render] load 事件等待超时：" + (error instanceof Error ? error.message : String(error)));
      return null;
    });
    await cdp.send("Page.navigate", { url: targetUrl });
    await loadFired;
    if (waitMs > 0) await new Promise<void>((resolveWait) => setTimeout(resolveWait, waitMs));

    try {
      const evaluated = (await cdp.send("Runtime.evaluate", {
        expression: "JSON.stringify({ title: document.title || '', url: location.href })",
        returnByValue: true,
      })) as { result?: { value?: string } };
      const raw = evaluated.result?.value;
      if (typeof raw === "string") {
        const info = JSON.parse(raw) as { title?: string; url?: string };
        title = String(info.title ?? "");
        if (info.url) targetUrl = String(info.url);
      }
    } catch (error) {
      consoleLogs.push("[render] 读取页面标题失败：" + (error instanceof Error ? error.message : String(error)));
    }

    const shot = (await cdp.send(
      "Page.captureScreenshot",
      {
        format,
        ...(format === "jpeg" ? { quality } : {}),
        fromSurface: true,
        captureBeyondViewport: false,
      },
      25_000,
    )) as { data?: string };
    const base64 = String(shot.data ?? "");
    if (!base64) throw new Error("Chrome 没有返回截图数据");
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length < 200) throw new Error("截图数据异常（仅 " + bytes.length + " 字节）");
    if (options.outputPath) {
      await writeFile(options.outputPath, bytes);
    }

    // 去重并限制长度；报错用原文，避免模型误读
    const errors = [...new Set(consoleErrors)].slice(-20);
    const logs = consoleLogs.slice(-30);
    return {
      bytes,
      mimeType: format === "png" ? "image/png" : "image/jpeg",
      width,
      height,
      url: targetUrl,
      title,
      consoleErrors: errors,
      consoleLogs: logs,
      durationMs: Date.now() - started,
    };
  } finally {
    cdp?.close();
    if (chrome) {
      const exited = new Promise<void>((resolveExit) => {
        if (chrome?.child.exitCode !== null) return resolveExit();
        chrome?.child.once("exit", () => resolveExit());
      });
      try {
        chrome.child.kill();
      } catch (error) {
        console.warn("[render] 结束 Chrome 进程失败：", error instanceof Error ? error.message : String(error));
      }
      await withTimeout(exited, 2_000, "等待 Chrome 退出").catch((error) => {
        console.warn("[render]", error instanceof Error ? error.message : String(error));
      });
      await rm(chrome.userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch((error) => {
        console.warn("[render] 清理 Chrome 临时目录失败：", error instanceof Error ? error.message : String(error));
      });
    }
    if (localServer) {
      await localServer.close().catch((error) => {
        console.warn("[render] 关闭临时静态服务失败：", error instanceof Error ? error.message : String(error));
      });
    }
  }
}

/**
 * 工作区落盘版截图：统一存到 <workspaceRoot>/renders/<label>-<时间戳>.<ext>，
 * 返回工作区相对路径（renders/...）。端口层只管调这里，不直接碰盘。
 */
export async function captureScreenshotToWorkspace(
  workspaceRoot: string,
  request: Pick<WebCaptureOptions, "url" | "file" | "width" | "height" | "waitMs" | "format"> & { label?: string },
): Promise<{ shot: WebCaptureResult; path: string }> {
  const rendersDir = join(workspaceRoot, "renders");
  await mkdir(rendersDir, { recursive: true });
  const ext = request.format === "png" ? "png" : "jpg";
  const safeLabel =
    String(request.label ?? "")
      .replace(/[^A-Za-z0-9_\-\u4e00-\u9fa5]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "shot";
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  let filename = `${safeLabel}-${stamp}.${ext}`;
  let outputPath = join(rendersDir, filename);
  for (let seq = 2; existsSync(outputPath) && seq < 100; seq += 1) {
    filename = `${safeLabel}-${stamp}-${seq}.${ext}`;
    outputPath = join(rendersDir, filename);
  }
  const shot = await captureWebScreenshot({
    url: request.url,
    file: request.file,
    width: request.width,
    height: request.height,
    waitMs: request.waitMs,
    format: ext === "png" ? "png" : "jpeg",
    workspaceRoot,
    outputPath,
  });
  return { shot, path: `renders/${filename}` };
}

/** 把 withTimeout 暴露给测试，避免测试里再写一份计时器 */
export const renderInternals = { findChromeExecutable, serveLocalPage, withTimeout };

export type PreviewVerifyAction =
  | "click"
  | "fill"
  | "select"
  | "press"
  | "assertText"
  | "assertNotText"
  | "assertVisible"
  | "wait";

export interface PreviewVerifyStep {
  action: PreviewVerifyAction;
  /** CSS 选择器；优先级高于 text/placeholder */
  selector?: string;
  /** 按可见文本/aria-label/title/placeholder 模糊找元素（click/fill/press/assertVisible） */
  text?: string;
  /** fill/select/press 的值（press 时是按键名，默认 Enter） */
  value?: string;
  /** assertText/assertNotText 要检查的文本 */
  expected?: string;
  /** 动作后等待毫秒（默认 120） */
  waitMs?: number;
  /** 元素/断言等待超时（默认 1000） */
  timeoutMs?: number;
  /** 可读步骤名，回传时原样带上 */
  label?: string;
}

export interface PreviewVerifyStepResult {
  index: number;
  action: PreviewVerifyAction;
  label?: string;
  ok: boolean;
  detail: string;
}

export interface PreviewVerifyRequest {
  url?: string;
  file?: string;
  workspaceRoot?: string;
  width?: number;
  height?: number;
  waitMs?: number;
  timeoutMs?: number;
  steps: PreviewVerifyStep[];
}

export interface PreviewVerifyResult {
  passed: boolean;
  total: number;
  passedCount: number;
  steps: PreviewVerifyStepResult[];
  url: string;
  title: string;
  consoleErrors: string[];
  durationMs: number;
}

const MAX_VERIFY_STEPS = 30;

/** 页面内执行单步的 JS（DOM 操作 + 轮询等待）；入参经 JSON 序列化，不拼接用户代码 */
function buildVerifyStepExpression(step: PreviewVerifyStep): string {
  const payload = JSON.stringify(step).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `(async () => {
  const step = ${payload};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  };
  const labelOf = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || "").trim();
  const describe = (el) => el ? (el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (labelOf(el) ? "[" + labelOf(el).slice(0, 24) + "]" : "")) : "null";
  const needle = String(step.text || step.expected || "").trim();
  const find = () => {
    if (step.selector) {
      const bySelector = document.querySelector(step.selector);
      if (bySelector) return bySelector;
    }
    if (!needle) return null;
    const interactiveSel = "button, a, input, textarea, select, [role=button], [role=tab], [role=checkbox], [role=option], [role=switch], label, summary";
    const all = Array.from(document.querySelectorAll(interactiveSel + ", li, [aria-label], [title]")).filter(visible);
    const isInteractive = (el) => el.matches(interactiveSel);
    // 1) aria-label / title / placeholder 命中：交互控件优先
    const labeled = all.filter((el) => labelOf(el).includes(needle)).sort((a, b) => Number(isInteractive(b)) - Number(isInteractive(a)));
    if (labeled.length) return labeled[0];
    // 2) 文本命中：取文本最短（最具体）的可见元素，交互控件优先；避免点到包含整段文字的父容器
    const textHits = all
      .filter((el) => !/^(?:INPUT|TEXTAREA|SELECT)$/i.test(el.tagName))
      .map((el) => ({ el, text: String(el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim() }))
      .filter((item) => item.text.includes(needle))
      .sort((a, b) => a.text.length - b.text.length || Number(isInteractive(b.el)) - Number(isInteractive(a.el)));
    return textHits[0]?.el || null;
  };
  const waitFind = async (ms) => {
    const deadline = Date.now() + Math.max(100, Number(step.timeoutMs) || ms);
    let el = find();
    while (!el && Date.now() < deadline) { await sleep(60); el = find(); }
    return el;
  };
  try {
    const action = String(step.action || "");
    if (action === "wait") {
      const ms = Math.max(0, Math.min(5000, Number(step.waitMs) || Number(step.value) || 300));
      await sleep(ms);
      return JSON.stringify({ ok: true, detail: "等待 " + ms + "ms" });
    }
    if (action === "assertText" || action === "assertNotText") {
      const expected = String(step.expected || step.text || "");
      const waitLimit = Math.max(100, Number(step.timeoutMs) || 1200);
      const startedAt = Date.now();
      let hay = "";
      let ok = false;
      while (true) {
        const scope = step.selector ? document.querySelector(step.selector) : document.body;
        hay = scope ? String(scope.innerText || scope.textContent || "") : "";
        const has = expected ? hay.includes(expected) : false;
        ok = action === "assertText" ? has : !has;
        if (ok || Date.now() - startedAt >= waitLimit) break;
        await sleep(60);
      }
      const snippet = hay.replace(/\\s+/g, " ").trim().slice(0, 120);
      return JSON.stringify({
        ok,
        detail: (ok ? "通过" : "失败") + "：" + (step.selector ? "元素 " + step.selector + " 范围内" : "页面") + (action === "assertText" ? "出现" : "未出现") + "「" + expected + "」" + (ok ? "" : "（当前文本：" + snippet + "）")
      });
    }
    if (action === "assertVisible") {
      const el = await waitFind(1000);
      const ok = Boolean(el && visible(el));
      return JSON.stringify({ ok, detail: ok ? "可见元素：" + describe(el) : "未找到可见元素 " + JSON.stringify(step.selector || step.text || "") });
    }
    if (action !== "click" && action !== "fill" && action !== "select" && action !== "press") {
      return JSON.stringify({ ok: false, detail: "不支持的动作：" + action });
    }
    const el = await waitFind(800);
    if (!el) return JSON.stringify({ ok: false, detail: "未找到目标元素：" + JSON.stringify(step.selector || step.text || "") });
    el.scrollIntoView({ block: "center", inline: "nearest" });
    if (typeof el.focus === "function") el.focus();
    if (action === "click") {
      if (typeof el.click === "function") el.click();
      else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    } else if (action === "fill") {
      const value = String(step.value == null ? "" : step.value);
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        try {
          const proto = tag === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          if (setter) setter.call(el, value); else el.value = value;
        } catch (error) { el.value = value; }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (el.isContentEditable) {
        el.textContent = value;
        el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      } else {
        return JSON.stringify({ ok: false, detail: "元素不可输入：" + describe(el) });
      }
    } else if (action === "select") {
      const value = String(step.value == null ? "" : step.value);
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (action === "press") {
      const key = String(step.value || "Enter");
      const init = { key: key, code: key, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent("keydown", init));
      el.dispatchEvent(new KeyboardEvent("keypress", init));
      el.dispatchEvent(new KeyboardEvent("keyup", init));
    }
    await sleep(Math.max(0, Math.min(3000, Number(step.waitMs) || 120)));
    return JSON.stringify({ ok: true, detail: "已执行 " + action + "：" + describe(el) });
  } catch (error) {
    return JSON.stringify({ ok: false, detail: "步骤异常：" + (error && error.message ? error.message : String(error)) });
  }
})()`;
}

/**
 * 页面行为验证（verify_preview）：无头 Chrome 打开页面 → 顺序执行交互/断言步骤 → 回传每步结果与 console 报错。
 * 用作「功能可用：…」验收项的实测证据，不改业务代码、不依赖桌面客户端。
 */
export async function verifyWebPage(options: PreviewVerifyRequest): Promise<PreviewVerifyResult> {
  const started = Date.now();
  const steps = Array.isArray(options.steps) ? options.steps.slice(0, MAX_VERIFY_STEPS) : [];
  if (!steps.length) throw new Error("verify 至少需要一步 steps");
  const width = clamp(options.width, 430, 200, MAX_WIDTH);
  const height = clamp(options.height, 900, 200, MAX_HEIGHT);
  const waitMs = clamp(options.waitMs, DEFAULT_WAIT_MS, 0, MAX_WAIT_MS);
  const timeoutMs = clamp(options.timeoutMs, DEFAULT_TIMEOUT_MS, 5_000, 120_000);
  const chromePath = findChromeExecutable();
  if (!chromePath) throw new Error("本机没有找到 Chrome / Edge：请安装 Chrome 或设置 XIAOLUO_CHROME_PATH");

  let localServer: { url: string; close: () => Promise<void> } | null = null;
  let targetUrl = "";
  if (options.url?.trim()) {
    const candidate = options.url.trim();
    if (!isHttpUrl(candidate)) throw new Error("url 只支持 http/https 地址：" + candidate);
    targetUrl = candidate;
  } else if (options.file?.trim()) {
    if (!options.workspaceRoot) throw new Error("按 file 验证需要提供工作区根目录");
    localServer = await serveLocalPage(options.workspaceRoot, options.file.trim());
    targetUrl = localServer.url;
  } else {
    throw new Error("url 与 file 至少提供一个");
  }

  let chrome: ChromeHandle | null = null;
  let cdp: CdpClient | null = null;
  const consoleErrors: string[] = [];
  const consoleLogs: string[] = [];
  let title = "";
  const results: PreviewVerifyStepResult[] = [];

  try {
    chrome = await launchChrome(chromePath, width, height);
    const target = await pageTarget(chrome.port);
    cdp = await CdpClient.connect(target.webSocketDebuggerUrl);

    cdp.on("Runtime.consoleAPICalled", (params) => {
      const level = String(params.type ?? "log");
      const args = Array.isArray(params.args) ? (params.args as unknown[]) : [];
      const text = args.map(remoteArgText).join(" ").trim() || "(" + level + ")";
      if (consoleLogs.length < 60) consoleLogs.push(`[${level}] ${text}`.slice(0, 600));
      const isResourceFailure = /^Failed to load resource/i.test(text);
      if ((level === "error" || level === "assert") && !isResourceFailure) consoleErrors.push(text.slice(0, 800));
    });
    cdp.on("Runtime.exceptionThrown", (params) => {
      const details = (params.exceptionDetails ?? {}) as { text?: string; exception?: { description?: string } };
      const text = details.exception?.description || details.text || "Uncaught exception";
      consoleErrors.push(("Uncaught: " + text).slice(0, 800));
    });
    cdp.on("Log.entryAdded", (params) => {
      const entry = (params.entry ?? {}) as { level?: string; source?: string; text?: string; url?: string };
      const url = String(entry.url ?? "");
      const text = `${entry.level ?? "log"} [${entry.source ?? "log"}] ${entry.text ?? ""}`.slice(0, 600);
      if (consoleLogs.length < 60) consoleLogs.push(`[${text}]`);
      const isFavicon404 = /favicon\.ico(\?|$)/i.test(url);
      if (entry.level === "error" && !isFavicon404) {
        const body = entry.text ? entry.text.slice(0, 760) : "页面日志错误";
        consoleErrors.push(url ? `${body}（${url}）` : body);
      }
    });

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable").catch((error) => {
      console.warn("[render] Log.enable 失败（继续验证）：", error instanceof Error ? error.message : String(error));
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

    const loadFired = cdp.waitFor("Page.loadEventFired", Math.max(3_000, timeoutMs - (Date.now() - started) - waitMs)).catch((error) => {
      consoleLogs.push("[render] load 事件等待超时：" + (error instanceof Error ? error.message : String(error)));
      return null;
    });
    await cdp.send("Page.navigate", { url: targetUrl });
    await loadFired;
    if (waitMs > 0) await new Promise<void>((resolveWait) => setTimeout(resolveWait, waitMs));

    try {
      const evaluated = (await cdp.send("Runtime.evaluate", {
        expression: "JSON.stringify({ title: document.title || '', url: location.href })",
        returnByValue: true,
      })) as { result?: { value?: string } };
      const raw = evaluated.result?.value;
      if (typeof raw === "string") {
        const info = JSON.parse(raw) as { title?: string; url?: string };
        title = String(info.title ?? "");
        if (info.url) targetUrl = String(info.url);
      }
    } catch (error) {
      consoleLogs.push("[render] 读取页面标题失败：" + (error instanceof Error ? error.message : String(error)));
    }

    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      let ok = false;
      let detail = "";
      try {
        const evaluated = (await cdp.send(
          "Runtime.evaluate",
          {
            expression: buildVerifyStepExpression(step),
            awaitPromise: true,
            returnByValue: true,
            userGesture: true,
          },
          15_000,
        )) as { result?: { value?: string }; exceptionDetails?: { text?: string } };
        const raw = evaluated.result?.value;
        if (typeof raw === "string") {
          const parsed = JSON.parse(raw) as { ok?: boolean; detail?: string };
          ok = parsed.ok === true;
          detail = String(parsed.detail ?? "");
        } else {
          detail = evaluated.exceptionDetails?.text || "页面脚本没有返回结果";
        }
      } catch (error) {
        detail = "执行失败：" + (error instanceof Error ? error.message : String(error));
      }
      results.push({ index, action: step.action, ...(step.label ? { label: step.label } : {}), ok, detail });
    }

    const errors = [...new Set(consoleErrors)].slice(-20);
    const passedCount = results.filter((item) => item.ok).length;
    const passed = passedCount === results.length && errors.length === 0;
    return {
      passed,
      total: results.length,
      passedCount,
      steps: results,
      url: targetUrl,
      title,
      consoleErrors: errors,
      durationMs: Date.now() - started,
    };
  } finally {
    cdp?.close();
    if (chrome) {
      const exited = new Promise<void>((resolveExit) => {
        if (chrome?.child.exitCode !== null) return resolveExit();
        chrome?.child.once("exit", () => resolveExit());
      });
      try {
        chrome.child.kill();
      } catch (error) {
        console.warn("[render] 结束 Chrome 进程失败：", error instanceof Error ? error.message : String(error));
      }
      await withTimeout(exited, 2_000, "等待 Chrome 退出").catch((error) => {
        console.warn("[render]", error instanceof Error ? error.message : String(error));
      });
      await rm(chrome.userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch((error) => {
        console.warn("[render] 清理 Chrome 临时目录失败：", error instanceof Error ? error.message : String(error));
      });
    }
    if (localServer) {
      await localServer.close().catch((error) => {
        console.warn("[render] 关闭临时静态服务失败：", error instanceof Error ? error.message : String(error));
      });
    }
  }
}