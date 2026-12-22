import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("the OS shell exposes the top-level workspaces", async () => {
  const [styles, sidebar, topbar, appShell, brain, dock, canvas, settings, section] = await Promise.all([
    source("app/globals.css"),
    source("app/components/os-sidebar.tsx"),
    source("app/components/os-topbar.tsx"),
    source("app/components/app-shell.tsx"),
    source("app/components/brain-workspace-view.tsx"),
    source("app/components/brain-result-dock.tsx"),
    source("app/components/canvas-view.tsx"),
    source("app/components/settings-center.tsx"),
    source("app/components/os-section-view.tsx"),
  ]);

  for (const label of [
    "能力库",
    "文件存储",
    "回收站",
  ]) {
    assert.match(sidebar, new RegExp(`label: "${label}"`));
  }
  // 五类能力收进一个入口，不再各占一级导航
  for (const retired of ["Agent 中心", "Skill 中心", "应用中心", "label: \"Workflow\"", "生态集市"]) {
    assert.doesNotMatch(sidebar, new RegExp(retired));
  }
  // AI Brain 已移到顶栏，不再占左侧导航
  assert.match(topbar, /label: "AI Brain"/);
  // 全局能力 / 文件 / 回收站页面不渲染整条顶栏，内容贴顶；「最近」列表仍保留
  assert.match(topbar, /areasHidden/);
  assert.match(appShell, /GLOBAL_LIBRARY_VIEWS/);
  assert.match(appShell, /!GLOBAL_LIBRARY_VIEWS\.has\(os\.view\) && \(\s*<OsTopbar/);
  assert.doesNotMatch(appShell, /areasHidden=\{GLOBAL_LIBRARY_VIEWS\.has\(os\.view\)\}/);
  assert.match(styles, /\.app-shell\.is-global-library \.os-main \{\s*top: 0;[\s\S]{0,120}?left: 232px;[\s\S]{0,120}?border: 0;/);
  // 全局页不能被记成任务工作区状态，否则从能力库点任务会又跳回能力库
  assert.match(appShell, /GLOBAL_LIBRARY_VIEWS\.has\(os\.view\)\) return taskWorkspaceUi/);
  assert.match(appShell, /target && !GLOBAL_LIBRARY_VIEWS\.has\(target\.view\)/);
  assert.match(appShell, /if \(!key \|\| GLOBAL_LIBRARY_VIEWS\.has\(os\.view\)\) return;/);
  assert.match(sidebar, /className="os-recent"/);
  assert.match(sidebar, /!GLOBAL_LIBRARY_VIEWS\.has\(currentView\)/);
  assert.doesNotMatch(sidebar, /\{!GLOBAL_LIBRARY_VIEWS\.has\(currentView\) && \(\s*<section className="os-recent"/);
  assert.match(sidebar, /"assets",[\s\S]{0,40}?"trash",/);

  // 新建工作任务固定在侧栏顶部，创建后回到 AI Brain 的任务执行页
  assert.match(sidebar, /新建工作任务/);
  assert.match(appShell, /onNewTask=/);
  assert.match(appShell, /os\.createTaskWorkspace\(\)/);

  // 运行与日志、开发者中心等入口统一内嵌在设置弹窗，不再另开弹窗或跳整页
  assert.doesNotMatch(sidebar, /view: "tasks"/);
  assert.match(settings, /运行与日志/);
  assert.match(settings, /selectTab\("tasks"\)/);
  assert.match(settings, /<TaskCenter[\s\S]{0,200}?inline/);
  assert.match(settings, /tab === "tasks"/);
  assert.doesNotMatch(appShell, /onOpenTasks=/);

  // 创建工厂不再占工作台和画布入口；开发者中心收进设置，不再占一级导航
  assert.doesNotMatch(sidebar, /label: "创建工厂"/);
  assert.doesNotMatch(sidebar, /label: "开发者中心"/);
  assert.match(sidebar, /智能体 · 技能 · 应用 · 工作流/);
  assert.match(settings, /settings-developer-entry/);
  assert.match(settings, /开发者中心/);
  assert.match(settings, /selectTab\("developer"\)/);
  assert.match(settings, /tab === "developer"/);
  assert.doesNotMatch(appShell, /onOpenDeveloper=/);
  // 后台管理与账号与企业也复用同一个设置弹窗容器
  assert.match(settings, /tab === "admin"/);
  assert.match(settings, /<AdminCenter[\s\S]{0,120}?embedded/);
  assert.match(settings, /<AccountCenter[\s\S]{0,120}?embedded/);
  assert.match(settings, /settings-embedded-view/);
  assert.match(styles, /\.settings-embedded-view \{/);
  assert.match(styles, /\.admin-center-embedded \.admin-center-sidebar \{/);
  assert.doesNotMatch(dock, /创建工厂|onOpenFactory/);
  assert.doesNotMatch(dock, /开发者中心/);
  assert.doesNotMatch(canvas, /onOpenFactory/);
  assert.doesNotMatch(canvas, /onOpenDeveloper/);
  // 创建工厂页只保留工厂自己的标题，不再叠加一层 os-section hero
  assert.match(section, /mode !== "factory" && \([\s\S]{0,120}?os-section-header/);

  // 导航挂在壳上，主内容区固定在侧栏和顶栏之间
  assert.match(appShell, /<OsSidebar[\s\S]*?currentView=\{os\.view\}/);
  assert.match(appShell, /<OsTopbar[\s\S]*?onNavigate=\{navigate\}/);
  assert.match(styles, /\.app-shell \.os-main \{[\s\S]*?left: 248px;/);
  assert.match(styles, /\.os-sidebar \{[\s\S]*?width: 232px;/);

  // 每个工作区都有真实入口，不再靠底部浮条兜底
  assert.match(appShell, /os\.view === "brain"[\s\S]*?<BrainWorkspaceView/);
  assert.doesNotMatch(appShell, /os\.view === "tasks"/);
  assert.match(appShell, /tasksOpen/);
  assert.match(appShell, /<CapabilityHubView/);
  assert.match(appShell, /activeView=\{os\.view\}/);
  assert.match(appShell, /os\.view === "factory"[\s\S]*?mode="factory"/);
  assert.match(
    appShell,
    /os\.view === "developer"[\s\S]*?<EcosystemView[\s\S]{0,120}?initialTab="developer"/,
  );
  assert.match(appShell, /os\.view === "canvas"[\s\S]*?<CanvasView/);
  // 画布原有的左侧工具栏保留；底部浮条里的导航项并入侧栏，浮条本身删除
  assert.match(appShell, /os\.view === "canvas"[\s\S]*?<CanvasToolbar/);
  assert.doesNotMatch(appShell, /<CanvasFloatBar/);
  assert.match(sidebar, /label: "文件存储"/);

  // AI Brain 是任务图主界面，能力缺口和权限审批都在同屏可见
  assert.match(brain, /brain-graph/);
  assert.match(brain, /DceGapCard/);
  assert.match(brain, /brain-rail/);
  assert.match(brain, /submitIntent/);
  assert.match(styles, /\.brain-workspace \{/);
  assert.match(styles, /\.brain-graph \{/);
  assert.match(styles, /\.brain-rail \{/);
});

test("the top bar exposes four area tabs and search lives in the capability hub", async () => {
  const [topbar, styles, appShell, sidebar, hub, searchBox] = await Promise.all([
    source("app/components/os-topbar.tsx"),
    source("app/globals.css"),
    source("app/components/app-shell.tsx"),
    source("app/components/os-sidebar.tsx"),
    source("app/components/capability-hub-view.tsx"),
    source("app/components/os-search-box.tsx"),
  ]);

  // 顶栏按固定顺序：画布 → 工作台 → 插件台 → AI Brain
  assert.match(
    topbar,
    /label: "画布"[\s\S]*label: "工作台"[\s\S]*label: "插件台"[\s\S]*label: "AI Brain"/,
  );
  // 搜索已收口到能力中心，不再占用侧栏
  assert.match(sidebar, /OS_NAV_ITEMS\.map/);
  assert.match(hub, /<OsSearchBox workspaceId=\{os\.workspaceId\} \/>/);
  assert.match(searchBox, /capability-hub-search-box capability-discovery-search/);
  assert.doesNotMatch(topbar, /os-topbar-actions|os-running-pill|os-user-chip/);
  assert.match(topbar, /onToggleSidebar/);
  assert.match(topbar, /aria-label={sidebarCollapsed \? "展开左侧导航" : "收起左侧导航"}/);
  assert.match(appShell, /is-sidebar-collapsed/);
  assert.match(styles, /\.app-shell\.is-sidebar-collapsed \.os-sidebar \{/);
  assert.match(styles, /\.app-shell\.is-sidebar-collapsed \.os-main \{/);
  assert.match(styles, /\.os-search-results \{/);
});

test("the canvas keeps its left toolbar and drops the duplicate bottom bar", async () => {
  const [appShell, toolbar, topbar, styles] = await Promise.all([
    source("app/components/app-shell.tsx"),
    source("app/components/canvas-toolbar.tsx"),
    source("app/components/os-topbar.tsx"),
    source("app/globals.css"),
  ]);

  assert.doesNotMatch(appShell, /<CanvasFloatBar/);
  // 左侧只留画布工具（选择 / 多选 / 灵境画布），插件台入口归顶栏
  assert.match(toolbar, /<MousePointer2/);
  assert.match(toolbar, /<ListChecks/);
  assert.match(toolbar, /共享画布/);
  assert.match(topbar, /label: "插件台"/);
  // 工具栏贴着侧栏右侧，不压住导航
  assert.match(styles, /\.app-shell \.canvas-toolbar \{[\s\S]*?left: 248px;/);
  assert.match(styles, /@media \(max-width: 1280px\) \{[\s\S]*?\.app-shell \.canvas-toolbar \{[\s\S]*?left: 88px;/);
});

test("the conversation no longer offers a full-window collapse mode", async () => {
  const [styles, canvasView, intentConsole] = await Promise.all([
    source("app/globals.css"),
    source("app/components/canvas-view.tsx"),
    source("app/components/intent-console.tsx"),
  ]);

  // 老板判定「全」这一档多余：画布永远占屏，收起态的 CSS 与档位状态机一起删掉
  assert.doesNotMatch(styles, /is-canvas-collapsed/);
  assert.doesNotMatch(canvasView, /canvasCollapsed|dockMode|DockMode/);
  assert.doesNotMatch(canvasView, /selectDockMode|expandCanvasPane|paneModeRef/);
  assert.doesNotMatch(intentConsole, /dockMode|DockMode/);

  // 对话栏始终是那条可拖的分栏
  assert.match(
    styles,
    /\.canvas-view > \.intent-dock \{[\s\S]*?flex: 0 0 clamp\(360px, var\(--intent-dock-width, 420px\), 680px\);/,
  );
});

test("对话器固定挂载，可收起为气泡并再次展开", async () => {
  const [intentConsole, canvasView, brain, styles] = await Promise.all([
    source("app/components/intent-console.tsx"),
    source("app/components/canvas-view.tsx"),
    source("app/components/brain-workspace-view.tsx"),
    source("app/globals.css"),
  ]);

  assert.doesNotMatch(intentConsole, /折叠 Intent Console|onClose: \(\) => void/);
  assert.doesNotMatch(canvasView, /ConversationRailTabs|setConsoleOpen\(false\)|收起右侧区域/);
  // 对话器可收起，但必须保留气泡展开入口，不能永久消失
  assert.match(brain, /brain-rail-collapse/);
  assert.match(brain, /brain-rail-expand/);
  assert.match(brain, /aria-label="收起对话器"/);
  assert.match(brain, /aria-label="展开对话器"/);
  assert.match(styles, /\.brain-rail-collapse/);
  assert.match(styles, /\.brain-rail-expand/);
  // 画布右栏不再受开关控制，固定挂载
  assert.match(canvasView, /<div className="intent-dock"/);
  // 宽度只能靠把手拖，或把手上 Home 回默认，不再有预设档按钮
  assert.match(canvasView, /setIntentDockWidth\(clampIntentDockWidth\(intentDockWidth \+ 16\)\)/);
  assert.match(canvasView, /setIntentDockWidth\(INTENT_DOCK_DEFAULT_WIDTH\)/);
  assert.doesNotMatch(intentConsole, /"narrow"/);
  assert.doesNotMatch(intentConsole, /label="最窄"/);
  assert.doesNotMatch(intentConsole, /label="展开画布"/);
  assert.doesNotMatch(canvasView, /"narrow"/);
});

test("the sidebar and top bar live outside the fixed main pane", async () => {
  const [styles, appShell] = await Promise.all([
    source("app/globals.css"),
    source("app/components/app-shell.tsx"),
  ]);

  // 侧栏和顶栏必须和固定定位的 .os-main 同级挂在壳上
  assert.match(
    appShell,
    /<OsSidebar[\s\S]*?<OsTopbar[\s\S]*?<main className="app-main os-main">/,
  );
  assert.match(styles, /\.os-topbar \{[\s\S]*?position: fixed;[\s\S]*?left: 232px;/);
  assert.match(styles, /\.app-shell \.os-main \{[\s\S]*?top: 60px;[\s\S]*?left: 248px;/);
  // 运行与日志保持居中弹窗尺寸，不再铺成整页
  assert.match(styles, /\.task-center\.task-center-modal \{/);
  assert.match(styles, /height: min\(820px, 88vh\)/);
});

test("执行详情不再作为右侧独立页签，只保留任务页状态摘要", async () => {
  const [brain, appShell, styles] = await Promise.all([
    source("app/components/brain-workspace-view.tsx"),
    source("app/components/app-shell.tsx"),
    source("app/globals.css"),
  ]);

  assert.doesNotMatch(brain, /\[\s*"execution"\s*,\s*"执行详情"\s*\]/);
  // 右侧只保留「对话」；系统事件、能力推荐都属于重复入口
  assert.doesNotMatch(brain, /系统事件/);
  assert.doesNotMatch(brain, /railTab === "events"/);
  assert.doesNotMatch(brain, /能力推荐/);
  assert.doesNotMatch(brain, /railTab|RailTab|brain-rail-tabs/);
  assert.match(brain, /brain-rail-collapse/);
  assert.doesNotMatch(appShell, /执行详情/);
  assert.match(appShell, /is-brain-view/);

  // 任务页顶部保留一行摘要：当前执行者、待审批和运行与日志入口
  assert.match(brain, /brain-execution-meta/);
  assert.match(brain, /当前执行者/);
  assert.match(brain, /待审批/);
  assert.match(brain, /onOpenRuns/);
  assert.match(appShell, /onOpenRuns=\{\(\) => setTasksOpen\(true\)\}/);
  assert.match(styles, /\.brain-execution-meta \{/);
});

test("回答操作行只保留复制与追问，不再提供新建对话", async () => {
  const [panel, consoleSource] = await Promise.all([
    source("app/components/xiaoluo-brain-panel.tsx"),
    source("app/components/intent-console.tsx"),
  ]);

  assert.doesNotMatch(panel, /新建对话|onNewConversation|freshCid|newConversationSignal/);
  assert.doesNotMatch(panel, /分叉对话|返回原对话|forkCurrentConversation|branchCid/);
  assert.match(panel, /title="就这条回答继续追问"/);
  assert.match(panel, /<span>追问<\/span>/);
  assert.match(panel, /onQuoteText\(content, id, role\)/);
  assert.match(consoleSource, /function followUpMessage/);
  assert.doesNotMatch(consoleSource, /新建对话|requestNewConversation|onNewTaskWithMessage/);
  assert.match(consoleSource, /setQuotedMessage\(\{ id, role, content \}\)/);
  assert.match(consoleSource, /\.node-prompt-rich-input/);
});
