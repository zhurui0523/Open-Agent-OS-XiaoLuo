import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("result dock tabs only come from enabled sandbox-ui plugins", async () => {
  const registry = await source("app/lib/dock-panel-registry.ts");

  assert.match(registry, /item\.runtimeType !== "sandbox-ui"/);
  assert.match(registry, /if \(!item\.enabled \|\| !item\.runtimeUrl\)/);
  assert.match(registry, /packageInstallStatus\(item\)\.available/);
  assert.match(registry, /DOCK_PANEL_TAB_PREFIX = "plugin:"/);
  assert.match(registry, /xiaoluo\.dock\.panel-pins/);
  // 卸载或停用后钉选自动失效，不留死页签
  assert.match(registry, /\.filter\(\(panel\): panel is DockPanelDescriptor => Boolean\(panel\)\)/);
});

test("panel entry is only appended when it stays inside the plugin static directory", async () => {
  const [registry, contract] = await Promise.all([
    source("app/lib/dock-panel-registry.ts"),
    source("app/lib/package-contract.ts"),
  ]);

  assert.match(registry, /if \(!isSafePanelEntry\(entry\)\) return runtimeUrl;/);
  assert.match(registry, /value\.includes\("\.\."\)/);
  assert.match(registry, /value\.includes\(":\/\/"\)/);
  assert.match(registry, /if \(!path\.includes\(PLUGIN_STATIC_RUNTIME_PREFIX\)\) return runtimeUrl;/);
  assert.match(contract, /entry 只能指向插件内的 html 页面/);
});

test("plugin list on the left switches the runtime on the right", async () => {
  const [dock, hub, canvasView, styles] = await Promise.all([
    source("app/components/brain-result-dock.tsx"),
    source("app/components/plugins-hub-panel.tsx"),
    source("app/components/canvas-view.tsx"),
    source("app/globals.css"),
  ]);

  // 结果面板彻底不碰插件面板：没有页签、没有 iframe，连入参都不收
  assert.doesNotMatch(dock, /PluginRuntimeFrame/);
  assert.doesNotMatch(dock, /pluginPanels/);
  assert.doesNotMatch(dock, /isDockPanelTab/);
  assert.doesNotMatch(dock, /<Puzzle/);
  assert.doesNotMatch(dock, /toggleDockPanelPin/);
  assert.match(dock, /export type DockTab = BuiltinDockTab;/);

  // 左侧插件列表只负责切换，点击直接在本屏运行；右侧整块是运行区
  assert.match(hub, /aria-label="插件列表"/);
  assert.match(hub, /aria-label="插件运行区"/);
  assert.match(hub, /panels\.filter\(\(panel\) => pinnedTabIds\.has\(panel\.tabId\)\)/);
  assert.match(hub, /onClick=\{\(\) => runPanel\(panel\)\}/);
  assert.match(hub, /runningPanel \? \(/);
  assert.match(hub, /<PluginRuntimeFrame/);
  assert.match(hub, /className="plugin-runtime-content hub-plugin-runtime"/);
  // 运行入口不再依赖“固定”这个前置动作
  assert.doesNotMatch(hub, /toggleDockPanelPin/);
  assert.doesNotMatch(hub, /aria-label="已固定插件页签"/);
  // 软件环境收进左栏底部，不再占主区域
  assert.match(hub, /软件环境/);
  assert.match(hub, /bridgeExpanded/);
  // 就地运行要用画布同一份引用上下文
  assert.match(canvasView, /assetContexts=\{dockPanelAssetContexts\}/);
  assert.match(canvasView, /textContexts=\{dockPanelTextContexts\}/);
  // 运行的是哪块面板由壳记，插件台和结果面板互斥；画布只拿 props
  assert.match(canvasView, /runningTabId=\{hubRunningTabId\}/);
  assert.match(canvasView, /onRunningTabIdChange=\{onHubRunningTabIdChange\}/);
  assert.match(canvasView, /\{pluginsHubOpen && \(/);
  assert.match(canvasView, /\{brainDockOpen && \(/);
  // 旧的「交给结果面板承载」那条路要断干净
  assert.doesNotMatch(canvasView, /openDockPanelFromHub|onOpenPanel=/);
  assert.doesNotMatch(styles, /\.dock-plugin-panel|\.dock-plugin-runtime/);
});

test("plugin capability grants live in settings, not in the runtime console", async () => {
  const [hub, settings, capabilityPanel] = await Promise.all([
    source("app/components/plugins-hub-panel.tsx"),
    source("app/components/settings-center.tsx"),
    source("app/components/plugin-capabilities-panel.tsx"),
  ]);

  // 运行页只放运行入口，授权明细从设置里的独立分类进入
  assert.doesNotMatch(hub, /插件能力授权/);
  assert.doesNotMatch(hub, /PluginCapabilitiesPanel/);
  assert.match(settings, /"agent-ops"/);
  assert.match(settings, /<span>Agent 与权限<\/span>/);
  assert.match(settings, /tab === "agent-ops" &&/);
  assert.match(settings, /<PluginCapabilitiesPanel \/>/);
  assert.match(capabilityPanel, /插件能力授权/);
  assert.match(capabilityPanel, /frameless = false/);
  assert.match(capabilityPanel, /frameless \? undefined :/);
});

test("canvas and capability centre both expose the pin action", async () => {
  const [canvasView, contextMenu, capabilityView] = await Promise.all([
    source("app/components/canvas-view.tsx"),
    source("app/components/canvas-context-menu.tsx"),
    source("app/components/capabilities-view.tsx"),
  ]);

  assert.match(canvasView, /usePinnedDockPanels\(os\.packages\)/);
  assert.match(canvasView, /pinnedTabIds=\{new Set\(pinnedDockPanels\.map\(\(panel\) => panel\.tabId\)\)\}/);
  assert.match(canvasView, /setPluginPanelsPinned\(panels, remove\)/);
  // 画布右键固定之后直接开插件台并跑起那块面板，状态写在壳上
  assert.match(canvasView, /onHubRunningTabIdChange\(panels\[0\]\.tabId\);/);
  assert.match(canvasView, /onPluginsHubOpenChange\(true\);/);
  assert.match(contextMenu, /onPinPluginPanel: \(/);
  assert.match(contextMenu, /固定到插件台/);
  assert.match(capabilityView, /固定到插件台/);
});

test("code page restores browser preview left and code right with collapse", async () => {
  const [dock, styles, canvasView, brainPanel] = await Promise.all([
    source("app/components/brain-result-dock.tsx"),
    source("app/globals.css"),
    source("app/components/canvas-view.tsx"),
    source("app/components/xiaoluo-brain-panel.tsx"),
  ]);

  assert.doesNotMatch(dock, /\{ tab: "preview", label:/);
  // 浏览器独占左区；代码与面板收进右侧同一块区域，用「面板 / 代码」切换
  assert.match(dock, /<CodeCard/);
  assert.match(dock, /className="dock-code-area"/);
  assert.match(styles, /\.dock-code-pane-preview \{/);
  const previewPane = dock.indexOf('className="dock-code-pane dock-code-pane-preview"');
  const rail = dock.indexOf('className="dock-panel-rail"');
  assert.ok(previewPane >= 0 && rail > previewPane, "浏览器在左，代码/面板同区在右");
  assert.doesNotMatch(dock, /dock-code-split/);
  assert.doesNotMatch(dock, /dock-code-toggle/);
  assert.doesNotMatch(dock, /dock-code-divider/);
  // 右侧同一块区域顶部：面板 / 代码切换，代码落在红框位置
  assert.match(dock, /className="dock-rail-tabs"/);
  assert.match(dock, /aria-label="右侧区域切换"/);
  assert.match(dock, /railPane === "panel"/);
  assert.match(dock, /railPane === "code"/);
  assert.match(dock, /setRailPane\("code"\)/);
  assert.match(dock, /RAIL_PANE_STORAGE_KEY = "xiaoluo\.dock-rail-pane"/);
  assert.match(styles, /\.dock-rail-tabs \{/);
  assert.match(styles, /\.dock-rail-tab\.is-active \{/);
  assert.match(styles, /\.dock-rail-code \{/);
  // 预览统一走原来的内嵌浏览器，不再另造沙箱空态
  assert.match(dock, /<BrowserFrame[\s\S]{0,120}?preview=\{runtimePreview \?\? sandboxDoc \?\? undefined\}/);
  assert.doesNotMatch(dock, /<SandboxFrame/);
  assert.doesNotMatch(dock, /workbench-pane-split|workbench-preview-empty|workbench-pane-label/);
  // 旧预览/运行页签仍映射到代码，不会打开空白页
  assert.match(dock, /preview: "code"/);
  assert.match(dock, /runtime: "code"/);
  assert.match(dock, /normalizeDockTab\(readStoredDockTab\(\)\)/);
  assert.match(canvasView, /const openBrainDock = useCallback\(\(\) =>/);
  assert.doesNotMatch(brainPanel, /onOpenResult\("preview"\)/);
});

test("the plugins hub is its own surface and runs panels in place", async () => {
  const [dock, hub, canvasView] = await Promise.all([
    source("app/components/brain-result-dock.tsx"),
    source("app/components/plugins-hub-panel.tsx"),
    source("app/components/canvas-view.tsx"),
  ]);

  // 插件台彻底不挂在这排页签上，页签注册表里也没有这一栏
  assert.doesNotMatch(dock, /"plugins"/);
  assert.doesNotMatch(dock, /availablePluginPanels|onInstallSamplePlugin/);
  assert.match(hub, /aria-label="插件台"/);
  assert.match(hub, /panels\.length === 0 \?/);
  assert.match(hub, /安装示例面板插件/);
  assert.match(hub, /onInstallSample \? \(/);

  // 点击左侧插件直接在本屏跑起来，不再有“先固定、再打开”的前置步骤
  assert.match(hub, /onClick=\{\(\) => runPanel\(panel\)\}/);
  assert.doesNotMatch(hub, /toggleDockPanelPin/);
  assert.match(canvasView, /runningTabId=\{hubRunningTabId\}/);
  assert.match(canvasView, /hubDockPanels\(os\.packages\)/);
  assert.match(canvasView, /panels=\{availableDockPanels\}/);
  assert.match(canvasView, /onInstallSample=\{installSampleDockPanelPlugin\}/);
  assert.match(canvasView, /\/samples\/xiaoluo-dock-panel-demo\.zip/);
});

test("the plugins hub is a canvas screen whose state is owned by the shell", async () => {
  const [dock, hub, canvasView, appShell, styles, registry] = await Promise.all([
    source("app/components/brain-result-dock.tsx"),
    source("app/components/plugins-hub-panel.tsx"),
    source("app/components/canvas-view.tsx"),
    source("app/components/app-shell.tsx"),
    source("app/globals.css"),
    source("app/lib/dock-panel-registry.ts"),
  ]);

  // 顶部整条页签栏已移除：不再有「开发」页签，也没有右侧关闭按钮
  assert.doesNotMatch(dock, /const BUILTIN_TABS/);
  assert.doesNotMatch(dock, /\{ tab: "code", label: "开发"/);
  assert.doesNotMatch(dock, /\{ tab: "panel", label: "面板"/);
  assert.doesNotMatch(dock, /\{ tab: "runtime", label:/);
  assert.doesNotMatch(dock, /aria-label="关闭小逻工作台"/);
  assert.doesNotMatch(dock, /gridTemplateColumns: "1fr auto 1fr"/);
  assert.match(dock, /className="dock-panel-rail"/);
  assert.match(dock, /aria-label="面板：执行、上下文与产物"/);
  assert.match(dock, /PANEL_PANE_STORAGE_KEY = "xiaoluo\.dock-panel-pane"/);
  assert.match(dock, /className="dock-panel-toggle"/);
  assert.match(dock, /aria-label=\{panelCollapsed \? "显示面板" : "收起面板"\}/);
  assert.match(dock, /dock-workspace-split/);
  assert.match(dock, /const RAIL_GROUPS[\s\S]*?label: "执行"/);
  assert.match(dock, /const RAIL_GROUPS[\s\S]*?label: "上下文"/);
  assert.match(dock, /const RAIL_GROUPS[\s\S]*?label: "产物"/);
  assert.match(dock, /label: "Agent"/);
  assert.match(dock, /label: "技能"/);
  assert.match(dock, /label: "工具"/);
  assert.match(dock, /label: "记忆"/);
  assert.match(dock, /label: "引用"/);
  assert.match(registry, /title: "原型"/);
  assert.match(registry, /title: "导图"/);
  assert.match(dock, /label: "文档"/);
  assert.match(dock, /label: "截图"/);
  // 九项收进「面板」这一页，纵向分组，不再弹窗
  assert.match(dock, /aria-label="执行、上下文与产物"/);
  assert.match(dock, /mainTab === "panel"[\s\S]*?RAIL_GROUPS\.map/);
  assert.match(dock, /maxWidth: 880/);
  // 面板同屏在代码右侧：三栏分栏、窄栏滚动、可收起
  assert.match(styles, /\.dock-workspace-split \{/);
  assert.match(styles, /\.dock-workspace-main \{/);
  assert.match(styles, /\.dock-panel-rail \{/);
  assert.match(styles, /\.dock-workspace-split\.is-panel-collapsed > \.dock-panel-rail \{/);
  assert.match(styles, /\.dock-panel-divider \{/);
  assert.match(styles, /\.dock-panel-toggle \{/);
  // 面板内容左边缘与顶部页签文字对齐，不再整体居中
  assert.match(dock, /padding: "16px 24px 24px"/);
  assert.doesNotMatch(dock, /margin: "0 auto"/);
  assert.doesNotMatch(dock, /gridTemplateColumns: "repeat\(3, minmax\(0, 1fr\)\)"/, "旧的三列弹窗应已删除");
  assert.doesNotMatch(dock, /railMenuOpen/);
  // 服务台从运行页移进面板页；代码页右侧内嵌预览
  assert.match(dock, /暂无运行中的服务/);
  assert.match(dock, /启动后可直接点「预览」/);
  assert.doesNotMatch(dock, /服务台（\{services\.length\}）/, "旧的服务台顶栏应已移走");
  // 上下文走右侧抽屉，不再切走代码/运行主区
  assert.match(dock, /contextSection === "memory"/);
  // 记忆要读本地真相 + 服务端镜像，不能只读 localStorage 空壳
  assert.match(dock, /HybridMemoryStore/);
  assert.match(dock, /HttpMemoryMirror/);
  // 旧的浏览器/服务/原型/导图/记忆/MCP 页签不再作为独立入口
  assert.doesNotMatch(dock, /\{ tab: "(browser|prototype|mindmap|memory|mcp|services)"/);
  assert.doesNotMatch(dock, /创建工厂/);
  assert.doesNotMatch(dock, /SIDE_ENTRIES/);
  // 代码页恢复浏览器左 / 代码右的同屏布局；不再单独占一个运行页
  assert.match(dock, /className="dock-code-area"/);
  assert.match(dock, /<BrowserFrame[\s\S]{0,120}?preview=\{runtimePreview \?\? sandboxDoc \?\? undefined\}/);
  assert.doesNotMatch(dock, /workbench-pane-split/);
  assert.doesNotMatch(dock, /<header>沙箱预览<\/header>/);
  // 原型 / 导图已独立成应用，在插件台内运行
  assert.match(hub, /<PrototypeView/);
  assert.match(hub, /<MindmapView/);
  // 面板数据：Agent/技能/引用/文档/截图都来自画布同一份任务上下文
  assert.match(dock, /agentEntries/);
  assert.match(dock, /skillEntries/);
  assert.match(dock, /referenceEntries/);
  assert.match(dock, /documentArtifacts/);
  assert.match(dock, /imageArtifacts/);
  assert.match(canvasView, /plan=\{os\.plan\}/);
  assert.match(canvasView, /messages=\{os\.messages\}/);
  assert.match(canvasView, /nodes=\{os\.nodes\}/);
  assert.match(canvasView, /capabilities=\{os\.capabilities\}/);

  // 两块都是占满画布区的一屏，开一个就关另一个，不会叠在一起
  assert.match(hub, /position: "absolute",[\s\S]*?zIndex: 40,/);
  assert.match(canvasView, /\{pluginsHubOpen && \(/);
  // 开关状态在壳上：画布一卸载也不能把插件台状态带走
  assert.match(appShell, /const \[pluginsHubOpen, setPluginsHubOpen\] = useState\(false\);/);
  assert.match(appShell, /const \[hubRunningTabId, setHubRunningTabId\] = useState<string \| null>\(null\);/);
  assert.match(canvasView, /pluginsHubOpen,[\s\S]*?onPluginsHubOpenChange,[\s\S]*?hubRunningTabId,[\s\S]*?onHubRunningTabIdChange,\s*\}: CanvasViewProps/);
  // 画布自己负责打开插件台，壳只持有状态
  assert.match(canvasView, /onPluginsHubOpenChange\(true\)/);
  assert.match(appShell, /onPluginsHubOpenChange=\{setPluginsHubOpen\}/);
  assert.doesNotMatch(appShell, /<CanvasFloatBar/);
  // 导航条挂在 .app-shell 下而不是 .canvas-main-pane，整组只能从外壳用 :has() 判定
  assert.match(
    canvasView,
    /className=\{"canvas-main-pane" \+ \(pluginsHubOpen \? " is-plugins-hub-open" : ""\)\}/,
  );
  assert.match(
    styles,
    /\.app-shell:has\(\.canvas-main-pane\.is-plugins-hub-open\) \.canvas-toolbar,[\s\S]*?\.canvas-navigation-hint \{\s*display: none;/
  );
  assert.doesNotMatch(dock, /onTabChange/);
  assert.doesNotMatch(canvasView, /reportDockTab|\bdockTab\b/);
});

test("每个工作任务拥有独立的小逻对话与结果面板", async () => {
  const [panel, dock, intent, canvas, shell] = await Promise.all([
    source("app/components/xiaoluo-brain-panel.tsx"),
    source("app/components/brain-result-dock.tsx"),
    source("app/components/intent-console.tsx"),
    source("app/components/canvas-view.tsx"),
    source("app/components/app-shell.tsx"),
  ]);
  // 对话按任务会话 id 起，而不是按画布共用
  assert.match(panel, /taskId\?: string/);
  assert.match(panel, /useChatAgent\("brain-" \+ \(taskId \|\| canvasId\)/);
  assert.match(intent, /taskId=\{conversationId \|\| activeConversationId\}/);
  assert.match(intent, /key=\{\(conversationId \|\| activeConversationId \|\| canvasId\)\}/);
  // 代码/预览快照按任务分别保存，切换任务不拿上一个任务的快照
  assert.match(canvas, /Record<string, BrainResultSnapshot>/);
  assert.match(canvas, /const brainResultKey = os\.conversationId \|\| os\.activeCanvasId/);
  assert.match(canvas, /key=\{brainResultKey\}/);
  assert.match(canvas, /scopeId=\{brainResultKey\}/);
  // 右侧面板的分区与收起状态也按任务记忆
  assert.match(dock, /scopeId\?: string/);
  assert.match(dock, /RAIL_PANE_STORAGE_KEY \+ \(scopeId/);
  assert.match(dock, /PANEL_PANE_STORAGE_KEY \+ \(scopeId/);
  // 工作台/插件台的开合与视图也按任务对话记忆，不按项目共用
  assert.match(shell, /function currentTaskUiKey\(\)/);
  assert.match(shell, /return os\.conversationId \|\| os\.projectId/);
  assert.match(shell, /\[key\]: currentTaskWorkspaceUi\(\)/);
  assert.match(shell, /applyTaskWorkspaceUi\(task\.id, savedMap\)/);
});

test("满屏浏览器去掉圆角与边框，内容贴边铺满", async () => {
  const frame = await source("app/xiaoluo-brain/components/chat/code-preview.tsx");
  assert.match(frame, /maxWidth: "none",[\s\S]{0,80}?border: "none",[\s\S]{0,60}?borderRadius: 0/);
});

test("the bundled sample plugin is browser-ready and one click installable", async () => {
  const [sample, capabilityView] = await Promise.all([
    source("samples/dock-panel-demo/index.html"),
    source("app/components/capabilities-view.tsx"),
  ]);

  // staticRootOf() 会把引用源码脚本的压缩包判定为需要构建，示例必须自包含
  assert.doesNotMatch(
    sample,
    /(?:src|href)\s*=\s*["'][^"']*(?:\/?src\/|\.(?:tsx?|jsx?)(?:[?#]|["']))/i,
  );
  assert.match(sample, /xiaoluo:host-ready/);
  assert.match(sample, /xiaoluo:capability-request/);
  assert.match(sample, /<input type="file"/);

  assert.match(capabilityView, /\/samples\/xiaoluo-dock-panel-demo\.zip/);
  assert.match(capabilityView, /os\.installPackageArchive\(file, "personal"\)/);
});
