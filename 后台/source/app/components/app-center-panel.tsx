"use client";

import {
  Activity,
  AppWindow,
  ArrowUpCircle,
  Boxes,
  ExternalLink,
  LayoutTemplate,
  LoaderCircle,
  Play,
  RotateCcw,
  Square,
  WandSparkles,
  Workflow,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { HubAvail, HubSpecs, HubStatusBox } from "./hub-card-parts";

type AppStatus =
  | "not_installed"
  | "installed"
  | "starting"
  | "running"
  | "stopped"
  | "crashed"
  | "updating";

interface AppSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  host: "web" | "desktop" | "hybrid";
  entry: string;
  source: "builtin" | "package";
  packageId?: string;
  installed: boolean;
  status: AppStatus;
  enabled: boolean;
  healthStatus: string;
  permissionCount: number;
  apiMethods: Array<{
    name: string;
    title: string;
    description: string;
    risk: string;
  }>;
  window: {
    width: number;
    height: number;
    minWidth: number;
    minHeight: number;
    resizable: boolean;
    titlebar: boolean;
  };
  windowState?: {
    open: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
    minimized: boolean;
    maximized: boolean;
    zIndex: number;
    updatedAt: string;
  };
  process?: {
    pid: number;
    command: string;
    startedAt: string;
    logPath: string;
    healthUrl?: string;
    lastExitAt?: string;
    lastExitCode?: number | null;
    restarts: number;
  };
  dataNamespace: string;
  lastError?: string;
  startedAt?: string;
  updatedAt?: string;
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const payload = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  return payload;
}

/** 从工作台独立出来的两块内置能力，只从应用列表进入、在插件台运行 */
const BUILTIN_APPS = [
  {
    tabId: "builtin:prototype",
    name: "原型",
    icon: "prototype" as const,
    description: "小逻原型工坊：拖拽组件、逐页编辑、导出可交互页面，在插件台里整屏运行。",
  },
  {
    tabId: "builtin:mindmap",
    name: "导图",
    icon: "mindmap" as const,
    description: "思维导图工作台：节点自由编排、大纲与导图双向切换，在插件台里整屏运行。",
  },
];

const statusMeta: Record<AppStatus, { label: string; color: string }> = {  not_installed: { label: "未安装", color: "#8b93a7" },
  installed: { label: "已安装", color: "#8aa4ff" },
  starting: { label: "启动中", color: "#f5b544" },
  running: { label: "运行中", color: "#42c98b" },
  stopped: { label: "已停止", color: "#8b93a7" },
  crashed: { label: "已崩溃", color: "#f06d6d" },
  updating: { label: "更新中", color: "#f5b544" },
};

function appUrl(app: AppSummary, workspaceId: string) {
  if (app.entry.startsWith("builtin:reference-review")) {
    return `/apps/reference-review?workspaceId=${encodeURIComponent(workspaceId)}&appId=${encodeURIComponent(app.id)}`;
  }
  const url = app.entry.startsWith("/") ? app.entry : app.entry;
  const joiner = url.includes("?") ? "&" : "?";
  return `${url}${joiner}workspaceId=${encodeURIComponent(workspaceId)}&appId=${encodeURIComponent(app.id)}`;
}

export function AppCenterPanel({
  workspaceId,
  onRunBuiltinApp,
  filterSource = "all",
  extraCards,
  onAppsResolved,
}: {
  workspaceId: string;
  /** 内置应用（原型 / 导图）直接在插件台跑，不走 App Runtime 进程 */
  onRunBuiltinApp?: (tabId: string, appName: string) => void;
  /** all = 全部已安装应用；builtin = 仅原生内置应用 */
  filterSource?: "all" | "builtin";
  /** 追加到同一网格里的卡片（已安装插件），与原生/应用卡片连续排列 */
  extraCards?: ReactNode;
  onAppsResolved?: (apps: Array<{ name: string; packageId?: string }>) => void;
}) {
  const [apps, setApps] = useState<AppSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [openWindows, setOpenWindows] = useState<
    Array<{
      app: AppSummary;
      rect: NonNullable<AppSummary["windowState"]>;
    }>
  >([]);
  const [activeWindowId, setActiveWindowId] = useState<string | null>(null);
  const nextZIndexRef = useRef(81);
  const dragRef = useRef<{
    appId: string;
    mode: "move" | "resize";
    pointerX: number;
    pointerY: number;
    x: number;
    y: number;
    width: number;
    height: number;
    rect: NonNullable<AppSummary["windowState"]>;
  } | null>(null);


  async function load() {
    if (!workspaceId) return;
    setLoading(true);
    setError("");
    try {
      const payload = await jsonRequest<{ apps: AppSummary[] }>(
        `/api/v2/apps?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      const nextApps = payload.apps ?? [];
      setApps(nextApps);
      onAppsResolved?.(
        nextApps.map((app) => ({ name: app.name, packageId: app.packageId })),
      );
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "App 列表读取失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    const onRegistryChanged = () => void load();
    window.addEventListener("xiaoluo:registry-changed", onRegistryChanged);
    return () => {
      window.removeEventListener("xiaoluo:registry-changed", onRegistryChanged);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  async function lifecycle(app: AppSummary, action: string) {
    setBusy(`${action}:${app.id}`);
    setError("");
    try {
      await jsonRequest<{ app: unknown }>(
        `/api/v2/apps/${encodeURIComponent(app.id)}/lifecycle`,
        {
          method: "POST",
          body: JSON.stringify({ workspaceId, action }),
        },
      );
      await load();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "App 生命周期操作失败");
    } finally {
      setBusy("");
    }
  }

  async function patchWindow(
    appId: string,
    patch: Partial<NonNullable<AppSummary["windowState"]>>,
  ) {
    const payload = await jsonRequest<{ window: NonNullable<AppSummary["windowState"]> }>(
      `/api/v2/apps/${encodeURIComponent(appId)}/window`,
      {
        method: "PATCH",
        body: JSON.stringify({ workspaceId, patch }),
      },
    );
    return payload.window;
  }

  async function openWindow(app: AppSummary) {
    setBusy(`open:${app.id}`);
    setError("");
    try {
      const payload = await jsonRequest<{
        window: NonNullable<AppSummary["windowState"]>;
      }>(`/api/v2/apps/${encodeURIComponent(app.id)}/window?workspaceId=${encodeURIComponent(workspaceId)}`);
      const zIndex = nextZIndexRef.current++;
      const rect = payload.window.open
        ? await patchWindow(app.id, { zIndex })
        : await patchWindow(app.id, { open: true, zIndex });
      setOpenWindows((current) => {
        const existing = current.find((item) => item.app.id === app.id);
        if (existing) {
          return current.map((item) =>
            item.app.id === app.id
              ? { app: { ...item.app, ...app }, rect: { ...rect, open: true, zIndex } }
              : item,
          );
        }
        return [...current, { app, rect: { ...rect, open: true, zIndex } }];
      });
      setActiveWindowId(app.id);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "App 窗口打开失败");
    } finally {
      setBusy("");
    }
  }

  async function closeWindow(appId: string) {
    setOpenWindows((current) => current.filter((item) => item.app.id !== appId));
    setActiveWindowId((current) => (current === appId ? null : current));
    try {
      await patchWindow(appId, { open: false });
    } catch (error) {
      console.warn("App 窗口关闭状态持久化失败", error);
    }
  }

  function focusWindow(appId: string) {
    if (activeWindowId === appId) return;
    const zIndex = nextZIndexRef.current++;
    setActiveWindowId(appId);
    setOpenWindows((current) =>
      current.map((item) =>
        item.app.id === appId ? { ...item, rect: { ...item.rect, zIndex } } : item,
      ),
    );
    void patchWindow(appId, { zIndex }).catch((error) => {
      console.warn("App 窗口层级持久化失败", error);
    });
  }

  function beginWindowInteraction(
    event: PointerEvent<HTMLElement>,
    appId: string,
    mode: "move" | "resize",
  ) {
    const target = openWindows.find((item) => item.app.id === appId);
    if (!target) return;
    if (mode === "resize" && !target.app.window.resizable) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    focusWindow(appId);
    dragRef.current = {
      appId,
      mode,
      pointerX: event.clientX,
      pointerY: event.clientY,
      x: target.rect.x,
      y: target.rect.y,
      width: target.rect.width,
      height: target.rect.height,
      rect: { ...target.rect },
    };
  }

  function moveWindow(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const target = openWindows.find((item) => item.app.id === drag.appId);
    if (!target) return;
    const dx = event.clientX - drag.pointerX;
    const dy = event.clientY - drag.pointerY;
    const next =
      drag.mode === "move"
        ? {
            ...drag.rect,
            x: Math.max(0, drag.x + dx),
            y: Math.max(0, drag.y + dy),
          }
        : {
            ...drag.rect,
            width: Math.max(target.app.window.minWidth, drag.width + dx),
            height: Math.max(target.app.window.minHeight, drag.height + dy),
          };
    drag.rect = next;
    setOpenWindows((current) =>
      current.map((item) =>
        item.app.id === drag.appId ? { ...item, rect: next } : item,
      ),
    );
  }

  async function endWindowInteraction() {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      await patchWindow(drag.appId, {
        x: drag.rect.x,
        y: drag.rect.y,
        width: drag.rect.width,
        height: drag.rect.height,
      });
    } catch (error) {
      console.warn("App 窗口位置持久化失败", error);
    }
  }

  const visibleApps =
    filterSource === "builtin"
      ? apps.filter((app) => app.source === "builtin")
      : apps;
  const runningCount = useMemo(
    () => visibleApps.filter((app) => app.status === "running").length,
    [visibleApps],
  );
  const apiCount = useMemo(
    () =>
      visibleApps.reduce((total, app) => total + app.apiMethods.length, 0),
    [visibleApps],
  );

  return (
    <div className="agent-center-panel">
      <div className="os-metric-row">
        <div className="os-metric">
          <span><Boxes size={17} /></span>
          <div><small>App Runtime</small><b>{visibleApps.length}</b><em>Protocol v0.1</em></div>
        </div>
        <div className="os-metric">
          <span><Activity size={17} /></span>
          <div><small>运行中</small><b>{runningCount}</b><em>独立数据空间</em></div>
        </div>
        <div className="os-metric">
          <span><AppWindow size={17} /></span>
          <div><small>AppAPI</small><b>{apiCount}</b><em>可被 Agent 调用</em></div>
        </div>
      </div>

      {error ? (
        <div
          style={{
            border: "1px solid #5d2d2d",
            background: "#301b1b",
            color: "#ffb4b4",
            borderRadius: 10,
            padding: "9px 12px",
            fontSize: 12,
            marginBottom: 10,
          }}
        >
          {error}
        </div>
      ) : null}

      <div className="os-card-grid">
        {BUILTIN_APPS.map((app) => (
          <article className="os-agent-card hub-ml-card" key={app.tabId}>
            <header className="hub-card-head">
              <span className="hub-card-icon">
                {app.icon === "prototype" ? <LayoutTemplate size={20} /> : <Workflow size={20} />}
              </span>
              <div className="hub-card-title">
                <h3>{app.name}</h3>
                <small>内置应用 · v0.1</small>
              </div>
            </header>
            <HubStatusBox
              rows={[
                { label: "运行方式", value: "插件台运行", tone: "blue" },
                { label: "可用状态", value: "可用", tone: "ok" },
              ]}
            />
            <p className="hub-desc">{app.description}</p>
            <div className="workflow-card-tags hub-tags">
              <span>内置应用</span>
              <span>免安装</span>
              <span>插件台</span>
            </div>
            <HubSpecs
              rows={[
                ["版本", "v0.1"],
                ["来源", "系统内置"],
                ["入口", "插件台"],
                ["安装", "无需安装"],
              ]}
            />
            <footer className="hub-card-foot">
              <HubAvail tone="ok" label="可用" />
              <div className="hub-card-actions">
                <button
                  type="button"
                  className="hub-action is-primary"
                  title={`在插件台运行${app.name}`}
                  onClick={() => onRunBuiltinApp?.(app.tabId, app.name)}
                  disabled={!onRunBuiltinApp}
                >
                  <Play size={13} /> 运行
                </button>
              </div>
            </footer>
          </article>
        ))}
        {visibleApps.map((app) => {
          const meta = statusMeta[app.status] ?? statusMeta.installed;
          const statusTone =
            app.status === "running"
              ? "ok"
              : app.status === "starting" || app.status === "updating" || app.status === "crashed"
                ? "warn"
                : app.status === "installed"
                  ? "blue"
                  : "off";
          const availLabel =
            app.status === "running"
              ? "服务运行中"
              : app.status === "crashed"
                ? "异常退出"
                : meta.label;
          return (
            <article className="os-agent-card hub-ml-card" key={app.id}>
              <header className="hub-card-head">
                <span className="hub-card-icon"><AppWindow size={20} /></span>
                <div className="hub-card-title">
                  <h3>{app.name}</h3>
                  <small>v{app.version} · {app.source === "builtin" ? "内置参考" : "Package"}</small>
                </div>
              </header>
              <HubStatusBox
                rows={[
                  { label: "运行状态", value: meta.label, tone: statusTone },
                  { label: "接口数量", value: `${app.apiMethods.length} 个 AppAPI`, tone: "off" },
                ]}
              />
              <p className="hub-desc">{app.description || "暂无 App 描述"}</p>
              <div className="workflow-card-tags hub-tags">
                <span>
                  {app.host === "desktop"
                    ? "桌面应用"
                    : app.host === "hybrid"
                      ? "混合应用"
                      : "Web 应用"}
                </span>
                <span>{app.permissionCount} 项权限</span>
                <span>{app.source === "builtin" ? "内置" : "扩展包"}</span>
              </div>
              <HubSpecs
                rows={[
                  ["版本", `v${app.version}`],
                  ["宿主", app.host],
                  ["数据空间", app.dataNamespace],
                  ["运行进程", app.process ? `PID ${app.process.pid}` : app.status === "running" ? "随服务运行" : "未运行"],
                ]}
              />
              {app.lastError ? (
                <div className="hub-card-feedback is-error">{app.lastError}</div>
              ) : null}
              <footer className="hub-card-foot">
                <HubAvail tone={statusTone} label={availLabel} />
                <div className="hub-card-actions">
                  {app.status === "running" ? (
                    <button
                      type="button"
                      className="hub-action is-danger"
                      onClick={() => void lifecycle(app, "stop")}
                      disabled={busy === `stop:${app.id}`}
                    >
                      {busy === `stop:${app.id}` ? <LoaderCircle className="spin" size={13} /> : <Square size={13} />}
                      停止
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="hub-action is-primary"
                      onClick={() => void lifecycle(app, app.status === "not_installed" ? "install" : "start")}
                      disabled={busy === `start:${app.id}` || busy === `install:${app.id}`}
                    >
                      {busy === `start:${app.id}` || busy === `install:${app.id}` ? (
                        <LoaderCircle className="spin" size={13} />
                      ) : app.status === "not_installed" ? (
                        <WandSparkles size={13} />
                      ) : (
                        <Play size={13} />
                      )}
                      {app.status === "not_installed" ? "安装" : "启动"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="hub-action"
                    onClick={() => void openWindow(app)}
                    disabled={app.status !== "running" || busy === `open:${app.id}`}
                  >
                    {busy === `open:${app.id}` ? <LoaderCircle className="spin" size={13} /> : <ExternalLink size={13} />} 打开
                  </button>
                  <button
                    type="button"
                    className="hub-action"
                    onClick={() => void lifecycle(app, "update")}
                    disabled={busy === `update:${app.id}`}
                  >
                    {busy === `update:${app.id}` ? <LoaderCircle className="spin" size={13} /> : <ArrowUpCircle size={13} />}
                    更新
                  </button>
                  <button
                    type="button"
                    className="hub-action"
                    onClick={() => void lifecycle(app, "rollback")}
                    disabled={busy === `rollback:${app.id}`}
                  >
                    <RotateCcw size={13} /> 回滚
                  </button>
                </div>
              </footer>
              </article>
          );
        })}
        {extraCards}
        {!visibleApps.length && !extraCards && loading ? (
          <div className="os-empty-card">
            <LoaderCircle className="spin" size={22} />
            <b>正在读取 App Runtime</b>
            <p>App Manifest、生命周期和 AppAPI 加载中。</p>
          </div>
        ) : null}
        {!visibleApps.length && !extraCards && !loading ? (
          <div className="os-empty-card">
            <AppWindow size={22} />
            <b>还没有 App</b>
            <p>在对话框中上传 .xlpkg / .zip / SKILL.md / manifest.json 并说“导入这个包”，安装后会进入 App Runtime。</p>
          </div>
        ) : null}
      </div>

      {openWindows.map(({ app, rect }) =>
        createPortal(
          <div
            key={app.id}
            onPointerDown={() => focusWindow(app.id)}
            style={{
              position: "fixed",
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
              zIndex: Math.max(60, rect.zIndex),
              background: "#0e1117",
              border:
                activeWindowId === app.id ? "1px solid #4b5b86" : "1px solid #2a3142",
              borderRadius: 14,
              boxShadow:
                activeWindowId === app.id
                  ? "0 26px 70px rgba(0,0,0,0.58)"
                  : "0 18px 44px rgba(0,0,0,0.4)",
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <header
              onPointerDown={(event) => beginWindowInteraction(event, app.id, "move")}
              onPointerMove={moveWindow}
              onPointerUp={() => void endWindowInteraction()}
              onPointerCancel={() => void endWindowInteraction()}
              style={{
                height: 42,
                flexShrink: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 12px 0 16px",
                borderBottom: "1px solid #252c3b",
                background: "#151a24",
                color: "#e8edf8",
                cursor: app.window.titlebar ? "move" : "default",
                touchAction: "none",
                userSelect: "none",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <AppWindow size={15} />
                <b>{app.name}</b>
                <span style={{ color: "#7f889d", fontSize: 11 }}>v{app.version}</span>
                {app.process ? (
                  <span className="eyebrow">PID {app.process.pid}</span>
                ) : null}
              </div>
              <button
                type="button"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => void closeWindow(app.id)}
                style={{
                  background: "transparent",
                  border: 0,
                  color: "#8b93a7",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                }}
                aria-label="关闭 App"
              >
                <X size={16} />
              </button>
            </header>
            <iframe
              title={app.name}
              src={appUrl(app, workspaceId)}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              style={{ flex: 1, width: "100%", border: 0, background: "#0e1117" }}
            />
            {app.window.resizable ? (
              <div
                onPointerDown={(event) => beginWindowInteraction(event, app.id, "resize")}
                onPointerMove={moveWindow}
                onPointerUp={() => void endWindowInteraction()}
                onPointerCancel={() => void endWindowInteraction()}
                style={{
                  position: "absolute",
                  right: 0,
                  bottom: 0,
                  width: 16,
                  height: 16,
                  cursor: "nwse-resize",
                  touchAction: "none",
                  background:
                    "linear-gradient(135deg, transparent 50%, #39445c 50%, #39445c 62%, transparent 62%, transparent 74%, #39445c 74%, #39445c 86%, transparent 86%)",
                }}
                aria-label="调整 App 窗口大小"
              />
            ) : null}
          </div>,
          document.body,
        ),
      )}
    </div>
  );
}
