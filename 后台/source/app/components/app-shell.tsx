"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { useIntentOS } from "../hooks/use-intent-os";
import type { AccountUser, AppView, ModelConnection, NodeKind } from "../types";
import { AppDialogProvider } from "./app-dialog";
import { AssetsView } from "./assets-view";
import { AuthScreen } from "./auth-screen";
import { BrainWorkspaceView } from "./brain-workspace-view";
import { CanvasToolbar } from "./canvas-toolbar";
import { CanvasView } from "./canvas-view";
import { CapabilitiesView } from "./capabilities-view";
import { CapabilityHubView } from "./capability-hub-view";
import { EcosystemView } from "./ecosystem-view";
import { ModelLibraryView } from "./model-library-view";
import { OsSectionView } from "./os-section-view";
import { OsSidebar, type RecentConversation } from "./os-sidebar";
import { OsTopbar, type OsArea } from "./os-topbar";
import { SettingsCenter } from "./settings-center";
import { UpdateBanner } from "./update-center";
import { TaskCenter } from "./task-center";
import { TrashView } from "./trash-view";
import { watchDesktopReopen } from "../lib/desktop-window";

type TaskWorkspaceUi = {
  view: AppView;
  brainDockOpen: boolean;
  pluginsHubOpen: boolean;
  hubRunningTabId: string | null;
};

const TASK_WORKSPACE_UI_KEY = "xiaoluo.task-workspace-ui.v1";

/** 全局管理页：不展示任务级「画布 / 工作台 / 插件台 / AI Brain」导航 */
const GLOBAL_LIBRARY_VIEWS = new Set<AppView>([
  "abilities",
  "agents",
  "capabilities",
  "apps",
  "workflows",
  "marketplace",
  "models",
  "assets",
  "trash",
]);

const EMPTY_TASK_WORKSPACE_UI: TaskWorkspaceUi = {
  view: "brain",
  brainDockOpen: false,
  pluginsHubOpen: false,
  hubRunningTabId: null,
};

function readTaskWorkspaceUi(): Record<string, TaskWorkspaceUi> {
  try {
    const raw = JSON.parse(
      window.localStorage.getItem(TASK_WORKSPACE_UI_KEY) || "{}",
    ) as Record<string, TaskWorkspaceUi>;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeTaskWorkspaceUi(map: Record<string, TaskWorkspaceUi>) {
  try {
    window.localStorage.setItem(TASK_WORKSPACE_UI_KEY, JSON.stringify(map));
  } catch {
    // 本地存储不可用时只保留当前会话内状态
  }
}

function AuthenticatedShell({
  user,
  onUserUpdate,
  onLogout,
}: {
  user: AccountUser;
  onUserUpdate: (user: AccountUser) => void;
  onLogout: () => void;
}) {
  const os = useIntentOS();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightRailWidth, setRightRailWidth] = useState(400);
  /** 右侧对话器收放：收起后主区铺满，只留右上角一个气泡按钮 */
  const [railCollapsed, setRailCollapsed] = useState(false);

  const clampRailWidth = (width: number) => {
    const viewport =
      typeof window === "undefined" ? 1680 : window.innerWidth;
    const navWidth = sidebarCollapsed ? 72 : 232;
    const maxWidth = Math.min(560, viewport - navWidth - 320);
    return Math.min(560, Math.max(280, Math.min(width, maxWidth)));
  };

  useEffect(() => {
    const fitRail = () => {
      setRightRailWidth((width) => clampRailWidth(width));
    };
    fitRail();
    window.addEventListener("resize", fitRail);
    return () => window.removeEventListener("resize", fitRail);
  }, [sidebarCollapsed]);

  // 对话器识别到接口文档后发事件过来：切到「模型库 → 已使用」，带正文打开文档导入
  useEffect(() => {
    const onImportApiDoc = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text ?? "";
      if (!text.trim()) return;
      setApiDocSeed(text);
      setSettingsOpen(false);
      navigate("models");
    };
    window.addEventListener("xiaoluo:import-api-doc", onImportApiDoc);
    return () =>
      window.removeEventListener("xiaoluo:import-api-doc", onImportApiDoc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 对话器里粘了接口文档时，直接带着正文打开「模型库 → 已使用 → 文档导入」
  const [apiDocSeed, setApiDocSeed] = useState("");
  const [tasksOpen, setTasksOpen] = useState(false);
  /** 小逻结果面板开关：左侧工具栏与画布共享 */
  const [brainDockOpen, setBrainDockOpen] = useState(false);
  // 插件台是画布上独立的一屏，和结果面板抢同一块地方；浮条要常驻，这两份状态只能放在这
  const [pluginsHubOpen, setPluginsHubOpen] = useState(false);
  // 插件台里正在跑哪块面板，null = 清单
  const [hubRunningTabId, setHubRunningTabId] = useState<string | null>(null);
  // 每个工作任务各自记住自己停留的 AI Brain / 画布 / 工作台 / 插件台
  const [taskWorkspaceUi, setTaskWorkspaceUi] = useState<
    Record<string, TaskWorkspaceUi>
  >(() => readTaskWorkspaceUi());

  const runningCount = os.nodes.filter((node) => node.status === "running").length;

  /** 工作任务的工作区状态按对话 id 记，不按项目记：一个项目下多个任务不能共用同一份面板状态 */
  function currentTaskUiKey() {
    return os.conversationId || os.projectId || "";
  }

  function currentTaskWorkspaceUi(): TaskWorkspaceUi {
    return {
      view: os.view,
      brainDockOpen,
      pluginsHubOpen,
      hubRunningTabId,
    };
  }

  function rememberTaskWorkspaceUi() {
    // 全局页不属于任何工作任务，进入时不能把它当成任务的工作区状态存下来
    const key = currentTaskUiKey();
    if (!key || GLOBAL_LIBRARY_VIEWS.has(os.view)) return taskWorkspaceUi;
    const next = {
      ...taskWorkspaceUi,
      [key]: currentTaskWorkspaceUi(),
    };
    setTaskWorkspaceUi(next);
    writeTaskWorkspaceUi(next);
    return next;
  }

  function applyTaskWorkspaceUi(
    taskId?: string,
    map: Record<string, TaskWorkspaceUi> = taskWorkspaceUi,
  ) {
    const target = taskId ? map[taskId] : undefined;
    // 历史数据可能把「能力库 / 文件存储 / 回收站」写进任务状态，打开任务时必须回到任务页
    const ui =
      target && !GLOBAL_LIBRARY_VIEWS.has(target.view)
        ? target
        : EMPTY_TASK_WORKSPACE_UI;
    os.setView(ui.view);
    setBrainDockOpen(ui.brainDockOpen);
    // 空插件台只是「还没选插件」的占位，不该被当成任务落点恢复
    setPluginsHubOpen(ui.pluginsHubOpen && Boolean(ui.hubRunningTabId));
    setHubRunningTabId(ui.hubRunningTabId);
  }

  async function switchTask(task: RecentConversation) {
    const savedMap = rememberTaskWorkspaceUi();
    await os.openTask(task);
    applyTaskWorkspaceUi(task.id, savedMap);
  }

  useEffect(() => {
    const key = currentTaskUiKey();
    if (!key || GLOBAL_LIBRARY_VIEWS.has(os.view)) return;
    setTaskWorkspaceUi((current) => {
      const next = {
        ...current,
        [key]: currentTaskWorkspaceUi(),
      };
      writeTaskWorkspaceUi(next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [os.conversationId, os.projectId, os.view, brainDockOpen, pluginsHubOpen, hubRunningTabId]);

  useEffect(() => {
    if (GLOBAL_LIBRARY_VIEWS.has(os.view)) {
      setSidebarCollapsed(false);
    }
  }, [os.view]);

  function navigate(view: AppView) {
    if (view === "tasks") {
      setTasksOpen(true);
      return;
    }
    os.setView(view);
    if (GLOBAL_LIBRARY_VIEWS.has(view)) {
      setSidebarCollapsed(false);
    }
    if (view !== "canvas") {
      setBrainDockOpen(false);
      setPluginsHubOpen(false);
    }
  }

  /** 顶栏四个大功能导航：AI Brain / 画布 / 结果面板 / 插件台。 */
  const activeArea: OsArea | null =
    pluginsHubOpen
      ? "plugins"
      : brainDockOpen
        ? "result"
        : os.view === "canvas"
          ? "canvas"
          : os.view === "brain"
            ? "brain"
            : null;

  /** 应用列表里的内置应用（原型 / 导图）：切到画布并直接在插件台跑起来 */
  function runBuiltinAppInHub(tabId: string) {
    rememberTaskWorkspaceUi();
    os.setView("canvas");
    setBrainDockOpen(false);
    setPluginsHubOpen(true);
    setHubRunningTabId(tabId);
  }

  /** 模型库卡片上的「调用」：切回画布，用这个模型新建一个对应模态的节点 */
  function useModelInCanvas(model: ModelConnection) {
    const kind = (model.modalities?.[0] ?? "text") as NodeKind;
    navigate("canvas");
    os.addNode(kind, undefined, { modelId: model.id, title: model.name });
  }

  function selectArea(area: OsArea) {
    if (area === "brain") {
      os.setView("brain");
      setBrainDockOpen(false);
      setPluginsHubOpen(false);
      return;
    }
    if (area === "canvas") {
      os.setView("canvas");
      setBrainDockOpen(false);
      setPluginsHubOpen(false);
      return;
    }
    if (area === "result") {
      os.setView("canvas");
      setPluginsHubOpen(false);
      setBrainDockOpen(true);
      return;
    }
    os.setView("canvas");
    setBrainDockOpen(false);
    setHubRunningTabId(null);
    setPluginsHubOpen(true);
  }

  useEffect(() => {
    if (window.matchMedia("(max-width: 1280px)").matches) {
      setSidebarCollapsed(true);
    }
  }, []);

  // 无论是网页版刷新/重新打开，还是客户端启动，默认都落在插件台清单：
  // 显示左侧插件列表与「从左侧选择一个插件」占位，不自动打开任何插件。
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get("view") === "capabilities" || query.has("workflow")) return;
    setPluginsHubOpen(true);
    setHubRunningTabId(null);
    setBrainDockOpen(false);
    os.setView("canvas");
  }, [os.setView]);

  // 桌面端关窗只是隐藏到托盘，重新打开时渲染进程状态还在，会停在上一次的页面。
  // 只有「收进托盘后又被唤起」这一条路径才回到插件台（不打开任何插件）；
  // 切到别的窗口再切回来、或者被别的窗口挡住，一律不动用户当前所在的页面。
  useEffect(() => {
    return watchDesktopReopen(() => {
      setPluginsHubOpen(true);
      setHubRunningTabId(null);
      setBrainDockOpen(false);
      os.setView("canvas");
    });
  }, [os.setView]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = os.preferences.canvasBackground;
    root.style.colorScheme =
      os.preferences.canvasBackground === "night" ? "dark" : "light";

    return () => {
      delete root.dataset.theme;
      root.style.removeProperty("color-scheme");
    };
  }, [os.preferences.canvasBackground]);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (
      query.get("view") === "capabilities" ||
      query.has("workflow")
    ) {
      os.setView("capabilities");
    }
  }, [os.setView]);

  useEffect(() => {
    let refreshing = false;
    const refresh = () => {
      if (refreshing) return;
      refreshing = true;
      void fetch("/api/v2/auth/refresh", { method: "POST" })
        .then(async (response) => {
          if (!response.ok) return;
          const payload = (await response.json().catch(() => ({}))) as {
            user?: AccountUser;
          };
          if (payload.user) onUserUpdate(payload.user);
        })
        .finally(() => {
          refreshing = false;
        });
    };
    const timer = window.setInterval(refresh, 10 * 60 * 1000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [onUserUpdate]);

  return (
    <div
      className={`app-shell theme-${os.preferences.canvasBackground}${
        sidebarCollapsed ? " is-sidebar-collapsed" : ""
      }${
        os.view === "canvas" ? " is-canvas-view" : ""
      }${
        os.view === "brain" ? " is-brain-view" : ""
      }${
        os.view === "canvas" ? " is-intent-docked" : ""
      }${brainDockOpen ? " is-brain-dock-open" : ""}${
        pluginsHubOpen ? " is-plugins-hub-open" : ""
      }${
        pluginsHubOpen && !hubRunningTabId ? " is-plugins-hub-idle" : ""
      }${
        GLOBAL_LIBRARY_VIEWS.has(os.view) ? " is-global-library" : ""
      }`}
      data-theme={os.preferences.canvasBackground}
      style={{ "--brain-rail-width": `${rightRailWidth}px` } as CSSProperties}
    >
      <OsSidebar
        currentView={os.view}
        runningCount={runningCount}
        systemActive={settingsOpen}
        onNavigate={navigate}
        onOpenSettings={() => {
          setApiDocSeed("");
          setSettingsOpen(true);
        }}
        recentConversations={os.conversationHistory}
        activeConversationId={os.conversationId}
        historyCanvasId={os.activeCanvasId}
        onFetchHistory={os.fetchConversationHistory}
        onSelectConversation={(task) => {
          void switchTask(task).catch((error) => {
            console.error("切换工作任务失败", error);
          });
        }}
        onRenameConversation={os.renameConversation}
        onDeleteTask={os.deleteTask}
        onNewTask={async () => {
          rememberTaskWorkspaceUi();
          try {
            await os.createTaskWorkspace();
          } catch (error) {
            console.error("新建工作任务失败", error);
            return;
          }
          applyTaskWorkspaceUi();
        }}
      />

      {!GLOBAL_LIBRARY_VIEWS.has(os.view) && (
        <OsTopbar
          onNavigate={navigate}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((collapsed) => !collapsed)}
          activeArea={activeArea}
          onSelectArea={selectArea}
          areasHidden={false}
        />
      )}

      {os.view === "canvas" && (
        <CanvasToolbar
          currentView={os.view}
          activeTool={os.activeTool}
          onToolChange={os.setActiveTool}
          onToggleMultiSelect={() => {
            if (os.activeTool === "multi-select") {
              os.setActiveTool("select");
              return;
            }
            os.setActiveTool("multi-select");
          }}
          onNavigate={os.setView}
        />
      )}

      <main className="app-main os-main">
        {os.view === "brain" && (
          <BrainWorkspaceView
            os={os}
            onNavigate={navigate}
            railWidth={rightRailWidth}
            onRailResize={(width) => setRightRailWidth(clampRailWidth(width))}
            railCollapsed={railCollapsed}
            onRailCollapsedChange={setRailCollapsed}
            onOpenRuns={() => setTasksOpen(true)}
          />
        )}
        {[
          "abilities",
          "agents",
          "capabilities",
          "apps",
          "workflows",
          "marketplace",
        ].includes(os.view) && (
          <CapabilityHubView
            os={os}
            user={user}
            activeView={os.view}
            onNavigate={navigate}
            onRunBuiltinApp={runBuiltinAppInHub}
          />
        )}
        {os.view === "factory" && (
          <OsSectionView mode="factory" os={os} onNavigate={navigate} />
        )}
        {os.view === "developer" && (
          <EcosystemView os={os} initialTab="developer" hideMarketplace />
        )}
        {os.view === "canvas" && (
          <CanvasView
            os={os}
            brainDockOpen={brainDockOpen}
            onBrainDockOpenChange={setBrainDockOpen}
            pluginsHubOpen={pluginsHubOpen}
            onPluginsHubOpenChange={setPluginsHubOpen}
            hubRunningTabId={hubRunningTabId}
            onHubRunningTabIdChange={setHubRunningTabId}
          />
        )}
        {os.view === "models" && (
          <ModelLibraryView
            os={os}
            onUseModel={useModelInCanvas}
            initialUsedDoc={apiDocSeed}
            onUsedDocConsumed={() => setApiDocSeed("")}
          />
        )}
        {os.view === "assets" && (
          <AssetsView
            workspaceId={os.workspaceId}
            onAddToCanvas={(asset) => {
              os.addAssetToCanvas(asset);
            }}
          />
        )}
        {os.view === "trash" && (
          <TrashView
            workspaceId={os.workspaceId}
            onChanged={() => {
              void os.fetchConversationHistory();
            }}
          />
        )}
      </main>

      <UpdateBanner user={user} />

      {settingsOpen && (
        <SettingsCenter
          os={os}
          user={user}
          onUserUpdate={onUserUpdate}
          onLogout={onLogout}
          onClose={() => {
            setSettingsOpen(false);
            setApiDocSeed("");
          }}
        />
      )}
      {tasksOpen && (
        <TaskCenter workspaceId={os.workspaceId} onClose={() => setTasksOpen(false)} />
      )}
    </div>
  );
}

function AppShellContent() {
  const [status, setStatus] = useState<"loading" | "anonymous" | "ready">("loading");
  const [user, setUser] = useState<AccountUser | null>(null);
  const [serviceError, setServiceError] = useState("");

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8_000);

    void fetch("/api/v2/auth/session", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json().catch(() => ({}))) as {
          user?: AccountUser | null;
          error?: string;
        };
        if (!active) return;
        if (response.ok && payload.user) {
          setUser(payload.user);
          setStatus("ready");
          return;
        }
        if (response.status !== 401) {
          setServiceError(payload.error ?? "云端认证服务暂时不可用");
        }
        setStatus("anonymous");
      })
      .catch(() => {
        if (!active) return;
        setServiceError(
          controller.signal.aborted
            ? "认证服务响应超时，请刷新页面或检查服务器状态"
            : "无法连接云端认证服务，请检查网络与服务器配置",
        );
        setStatus("anonymous");
      })
      .finally(() => {
        window.clearTimeout(timeout);
      });
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, []);

  if (status === "loading") {
    return (
      <main className="app-loading">
        <LoaderCircle className="spin" size={24} />
        <span>正在连接open AI agent OS 云端内核</span>
      </main>
    );
  }
  if (status === "anonymous" || !user) {
    return (
      <AuthScreen
        serviceError={serviceError}
        onAuthenticated={(nextUser) => {
          setServiceError("");
          setUser(nextUser);
          setStatus("ready");
        }}
      />
    );
  }

  return (
    <AuthenticatedShell
      user={user}
      onUserUpdate={setUser}
      onLogout={() => {
        void fetch("/api/v2/auth/logout", { method: "POST" }).finally(() => {
          setUser(null);
          setStatus("anonymous");
        });
      }}
    />
  );
}

export function AppShell() {
  return (
    <AppDialogProvider>
      <AppShellContent />
    </AppDialogProvider>
  );
}
