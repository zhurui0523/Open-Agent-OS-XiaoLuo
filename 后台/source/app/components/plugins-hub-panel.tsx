/**
 * 插件台 —— 独立运行插件的页面。
 * 左侧只做插件切换与环境状态，中间整块留给插件运行区；授权、安装等管理动作都收进弹层或空态。
 */
"use client";

import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronDown, ChevronRight, Download, PanelLeftClose, PanelLeftOpen, Puzzle } from "lucide-react";
import type { PluginAssetContext, PluginTextContext } from "../types";
import type { DockPanelDescriptor } from "../lib/dock-panel-registry";
import { PluginRuntimeFrame } from "./plugin-runtime-frame";
import { PrototypeView } from "./prototype-view";
import { MindmapView } from "./mindmap-view";

interface PluginsHubPanelProps {
  /** 候选：所有可渲染的插件面板，与画布右键「添加插件」同一谓词 */
  panels: DockPanelDescriptor[];
  pinnedTabIds: Set<string>;
  /** 本屏正在运行哪块面板，null = 回到空态。状态放在画布层，画布右键固定也能直接驱动它 */
  runningTabId: string | null;
  onRunningTabIdChange: (tabId: string | null) => void;
  onInstallSample?: () => Promise<string>;
  /** 就地运行面板要用到的工作区与引用上下文 */
  workspaceId?: string;
  assetContexts?: PluginAssetContext[];
  textContexts?: PluginTextContext[];
}

interface BridgeAdapter {
  id: string;
  name: string;
  description?: string;
  status: "available" | "unavailable";
  unavailableReason?: string;
  toolCount: number;
  tools: Array<{ name: string; description: string }>;
}

interface InstallerJob {
  id: string;
  appId: string;
  status: string;
  progress: number;
  message: string;
  error?: string;
  version?: string;
}

export function PluginsHubPanel({
  panels,
  pinnedTabIds,
  runningTabId,
  onRunningTabIdChange,
  onInstallSample,
  workspaceId = "",
  assetContexts = [],
  textContexts = [],
}: PluginsHubPanelProps) {
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleNotice, setSampleNotice] = useState("");
  const [bridgeAdapters, setBridgeAdapters] = useState<BridgeAdapter[]>([]);
  const [bridgeError, setBridgeError] = useState("");
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [bridgeInstalling, setBridgeInstalling] = useState(false);
  const [bridgeInstallJob, setBridgeInstallJob] = useState<InstallerJob | null>(null);
  const [bridgeInstallError, setBridgeInstallError] = useState("");
  const [bridgeExpanded, setBridgeExpanded] = useState(false);
  const [asideWidth, setAsideWidth] = useState(216);
  const [asideResizing, setAsideResizing] = useState(false);
  const [asideVisible, setAsideVisible] = useState(true);

  useEffect(() => {
    const saved = Number(window.localStorage.getItem("xiaoluo.plugins.asideWidth"));
    if (Number.isFinite(saved) && saved >= 180 && saved <= 560) setAsideWidth(saved);
    setAsideVisible(window.localStorage.getItem("xiaoluo.plugins.asideVisible") !== "0");
  }, []);

  function toggleAside() {
    setAsideVisible((visible) => {
      const next = !visible;
      window.localStorage.setItem("xiaoluo.plugins.asideVisible", next ? "1" : "0");
      return next;
    });
  }

  function beginAsideResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = asideWidth;
    let latestWidth = startWidth;
    setAsideResizing(true);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    const move = (moveEvent: PointerEvent) => {
      const max = Math.max(220, Math.min(560, window.innerWidth - 320));
      const next = Math.max(180, Math.min(max, startWidth + moveEvent.clientX - startX));
      latestWidth = Math.round(next);
      setAsideWidth(latestWidth);
    };
    const finish = () => {
      setAsideResizing(false);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.localStorage.setItem("xiaoluo.plugins.asideWidth", String(latestWidth));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
  }

  async function loadBridgeAdapters() {
    setBridgeBusy(true);
    try {
      const response = await fetch("/api/v2/apps/adapters", { cache: "no-store" });
      if (!response.ok) throw new Error("读取软件适配器失败");
      const payload = (await response.json()) as { adapters?: BridgeAdapter[] };
      setBridgeAdapters(Array.isArray(payload.adapters) ? payload.adapters : []);
      setBridgeError("");
    } catch (reason) {
      setBridgeError(reason instanceof Error ? reason.message : "读取软件适配器失败");
    } finally {
      setBridgeBusy(false);
    }
  }

  useEffect(() => {
    void loadBridgeAdapters();
  }, []);

  async function installSample() {
    if (!onInstallSample) return;
    setSampleBusy(true);
    setSampleNotice("");
    try {
      setSampleNotice(`${await onInstallSample()} 已安装，现在可以直接打开。`);
    } catch (reason) {
      setSampleNotice(reason instanceof Error ? reason.message : "示例插件安装失败");
    } finally {
      setSampleBusy(false);
    }
  }

  async function installFreeCad() {
    if (bridgeInstalling) return;
    setBridgeInstalling(true);
    setBridgeInstallError("");
    try {
      const response = await fetch("/api/v2/apps/installer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId: "freecad" }),
      });
      const payload = (await response.json()) as { job?: InstallerJob; error?: string };
      if (!response.ok || !payload.job) throw new Error(payload.error || "启动安装失败");
      let job = payload.job;
      setBridgeInstallJob(job);
      for (let index = 0; index < 900; index += 1) {
        if (job.status === "succeeded" || job.status === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        const statusResponse = await fetch(
          `/api/v2/apps/installer?jobId=${encodeURIComponent(job.id)}`,
          { cache: "no-store" },
        );
        const statusPayload = (await statusResponse.json()) as { job?: InstallerJob; error?: string };
        if (!statusResponse.ok || !statusPayload.job) {
          throw new Error(statusPayload.error || "读取安装进度失败");
        }
        job = statusPayload.job;
        setBridgeInstallJob(job);
      }
      if (job.status !== "succeeded") throw new Error(job.error || "安装未完成");
      await loadBridgeAdapters();
    } catch (reason) {
      setBridgeInstallError(reason instanceof Error ? reason.message : "安装失败");
    } finally {
      setBridgeInstalling(false);
    }
  }

  /** 点击即运行，不再先固定再打开 */
  function runPanel(panel: DockPanelDescriptor) {
    onRunningTabIdChange(panel.tabId);
  }

  const runningPanel = panels.find((panel) => panel.tabId === runningTabId) ?? null;
  // 已固定的放前面，其余按注册表顺序；这里不再用“固定”来决定能不能运行
  const orderedPanels = [
    ...panels.filter((panel) => pinnedTabIds.has(panel.tabId)),
    ...panels.filter((panel) => !pinnedTabIds.has(panel.tabId)),
  ];
  const availableAdapters = bridgeAdapters.filter((item) => item.status === "available").length;

  return (
    <div
      className={`plugins-hub-panel${runningPanel ? " is-plugin-running" : ""}`}
      role="dialog"
      aria-label="插件台"
      style={{
        position: "absolute",
        zIndex: 40,
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        display: "flex",
        flexDirection: "column",
        background: "#fff",
        overflow: "hidden",
      }}
    >
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {asideVisible ? (
          <>
        <aside
          aria-label="插件列表"
          className="plugins-hub-aside"
          style={{
            width: asideWidth,
            flexShrink: 0,
            borderRight: "none",
            background: "#fafbfc",
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
          }}
        >
          <div style={{ padding: "10px 12px 6px", display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ color: "#726f80", fontSize: 11, fontWeight: 600, letterSpacing: 0.4 }}>
              插件
            </span>
            <span style={{ marginLeft: "auto", color: "#a2a0ae", fontSize: 10 }}>{panels.length}</span>
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "0 8px 10px" }}>
            {orderedPanels.map((panel) => {
              const running = panel.tabId === runningTabId;
              return (
                <button
                  key={panel.tabId}
                  type="button"
                  onClick={() => runPanel(panel)}
                  aria-pressed={running}
                  title={`${panel.packageName} 插件面板`}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "9px 10px",
                    marginTop: 4,
                    border: `1px solid ${running ? "#ded2fa" : "transparent"}`,
                    borderRadius: 8,
                    background: running ? "#f0ecfc" : "transparent",
                    color: running ? "#6130ce" : "#565463",
                    cursor: "pointer",
                    textAlign: "left",
                    font: "inherit",
                  }}
                >
                  <Puzzle size={14} style={{ flexShrink: 0, color: running ? "#733ee4" : "#a2a0ae" }} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span
                      style={{
                        display: "block",
                        fontSize: 12,
                        fontWeight: running ? 600 : 500,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {panel.title}
                    </span>
                    {panel.packageName !== panel.title ? (
                      <span
                        style={{
                          display: "block",
                          marginTop: 2,
                          color: "#a2a0ae",
                          fontSize: 10,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {panel.packageName}
                      </span>
                    ) : null}
                  </span>
                  {running ? (
                    <span style={{ flexShrink: 0, color: "#733ee4", fontSize: 10 }}>运行中</span>
                  ) : null}
                </button>
              );
            })}
            {!panels.length ? (
              <div style={{ color: "#a2a0ae", fontSize: 11, lineHeight: 1.6, padding: "8px 4px" }}>
                还没有带界面的插件。
              </div>
            ) : null}
          </div>
          <div style={{ borderTop: "1px solid #eef0f4", flexShrink: 0, background: "#f6f7f9" }}>
            <button
              type="button"
              aria-expanded={bridgeExpanded}
              onClick={() => setBridgeExpanded((open) => !open)}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "8px 12px",
                border: "none",
                background: "transparent",
                cursor: "pointer",
                color: "#726f80",
                fontSize: 11,
                textAlign: "left",
              }}
            >
              {bridgeExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              软件环境
              <span style={{ marginLeft: "auto", color: "#a2a0ae", fontSize: 10 }}>
                {bridgeBusy ? "读取中…" : `${availableAdapters}/${bridgeAdapters.length} 可用`}
              </span>
            </button>
            {bridgeExpanded ? (
              <div style={{ maxHeight: 240, overflowY: "auto", padding: "0 10px 10px" }}>
                {bridgeError ? (
                  <div style={{ color: "#b45309", fontSize: 10, lineHeight: 1.5 }}>{bridgeError}</div>
                ) : bridgeAdapters.length === 0 ? (
                  <div style={{ color: "#a2a0ae", fontSize: 10, lineHeight: 1.5 }}>
                    还没有注册软件适配器。
                  </div>
                ) : (
                  <div style={{ display: "grid", gap: 6 }}>
                    {bridgeAdapters.map((adapter) => (
                      <div
                        key={adapter.id}
                        style={{
                          border: "1px solid #efedf9",
                          borderRadius: 8,
                          background: "#fff",
                          padding: "7px 8px",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                          <span style={{ color: "#374151", fontSize: 11, fontWeight: 600 }}>
                            {adapter.name}
                          </span>
                          <span
                            style={{
                              borderRadius: 999,
                              fontSize: 9,
                              padding: "1px 5px",
                              color: adapter.status === "available" ? "#047857" : "#b45309",
                              background: adapter.status === "available" ? "#ecfdf5" : "#fffbeb",
                            }}
                          >
                            {adapter.status === "available" ? "可用" : "未安装"}
                          </span>
                          <span style={{ marginLeft: "auto", color: "#a2a0ae", fontSize: 9 }}>
                            {adapter.toolCount} 个工具
                          </span>
                        </div>
                        {adapter.id === "freecad" && adapter.status !== "available" ? (
                          <div style={{ marginTop: 5 }}>
                            <div style={{ color: "#b45309", fontSize: 10, lineHeight: 1.5 }}>
                              {adapter.unavailableReason || "未检测到 FreeCADCmd"}
                            </div>
                            <button
                              type="button"
                              disabled={bridgeInstalling}
                              onClick={() => void installFreeCad()}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 5,
                                marginTop: 6,
                                padding: "4px 9px",
                                border: "1px solid #d9d2ff",
                                borderRadius: 8,
                                background: bridgeInstalling ? "#f3f1ff" : "#f7f5ff",
                                color: "#4c3fb3",
                                fontSize: 10,
                                fontWeight: 600,
                                cursor: bridgeInstalling ? "not-allowed" : "pointer",
                              }}
                            >
                              {bridgeInstalling ? "正在安装…" : <><Download size={10} /> 一键安装</>}
                            </button>
                            {bridgeInstallJob ? (
                              <div style={{ marginTop: 6 }}>
                                <div style={{ height: 3, borderRadius: 999, background: "#efedf9", overflow: "hidden" }}>
                                  <div
                                    style={{
                                      width: `${Math.max(2, Math.min(100, bridgeInstallJob.progress))}%`,
                                      height: "100%",
                                      background: "#6d5bd0",
                                    }}
                                  />
                                </div>
                                <div style={{ color: "#726f80", fontSize: 9, marginTop: 3 }}>
                                  {bridgeInstallJob.message}
                                </div>
                              </div>
                            ) : null}
                            {bridgeInstallError ? (
                              <div style={{ color: "#b91c1c", fontSize: 9, marginTop: 3 }}>
                                {bridgeInstallError}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginTop: 5 }}>
                            {adapter.tools.map((tool) => (
                              <span
                                key={tool.name}
                                title={tool.description}
                                style={{
                                  border: "1px solid #eef0f4",
                                  borderRadius: 999,
                                  background: "#fafbfc",
                                  color: "#726f80",
                                  fontSize: 9,
                                  padding: "1px 6px",
                                }}
                              >
                                {tool.name}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </aside>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整插件列表宽度"
          title="拖动调整插件列表宽度，双击恢复默认"
          className="plugins-hub-aside-resizer"
          onPointerDown={beginAsideResize}
          onDoubleClick={() => {
            setAsideWidth(216);
            window.localStorage.setItem("xiaoluo.plugins.asideWidth", "216");
          }}
          style={{
            width: 7,
            flexShrink: 0,
            alignSelf: "stretch",
            cursor: "col-resize",
            borderLeft: `1px solid ${asideResizing ? "#c3aef7" : "#eef0f4"}`,
            background: asideResizing ? "#f0ecfc" : "transparent",
            touchAction: "none",
          }}
        />
          </>
        ) : null}

        <main
          aria-label="插件运行区"
          className="plugins-hub-runtime"
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            background: "#fff",
          }}
        >
          {runningPanel ? (
            <>
              <div
                style={{
                  height: 42,
                  flexShrink: 0,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "0 14px",
                  borderBottom: "1px solid #eef0f4",
                  background: "#fcfcfd",
                }}
              >
                <Puzzle size={13} style={{ flexShrink: 0, color: "#733ee4" }} />
                <span
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    minWidth: 0,
                    flex: 1,
                    overflow: "hidden",
                  }}
                >
                  <span
                    style={{
                      color: "#374151",
                      fontSize: 12,
                      fontWeight: 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {runningPanel.title}
                  </span>
                  {runningPanel.packageName !== runningPanel.title ? (
                    <span
                      style={{
                        color: "#a2a0ae",
                        fontSize: 10,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {runningPanel.packageName}
                    </span>
                  ) : null}
                  <span
                    style={{
                      flexShrink: 0,
                      borderRadius: 999,
                      background: "#ecfdf5",
                      color: "#047857",
                      fontSize: 10,
                      padding: "2px 7px",
                    }}
                  >
                    运行中
                  </span>
                </span>
                <button
                  type="button"
                  onClick={toggleAside}
                  aria-pressed={!asideVisible}
                  title={asideVisible ? "隐藏整个插件列表栏" : "显示插件列表栏"}
                  style={{
                    border: "1px solid #e9e9f0",
                    borderRadius: 999,
                    background: asideVisible ? "#fff" : "#f0ecfc",
                    color: asideVisible ? "#726f80" : "#6130ce",
                    cursor: "pointer",
                    fontSize: 11,
                    padding: "2px 8px",
                    flexShrink: 0,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    whiteSpace: "nowrap",
                  }}
                >
                  {asideVisible ? <PanelLeftClose size={12} /> : <PanelLeftOpen size={12} />}
                  {asideVisible ? "隐藏列表" : "显示列表"}
                </button>
                <button
                  type="button"
                  onClick={() => onRunningTabIdChange(null)}
                  style={{
                    border: "1px solid #e9e9f0",
                    borderRadius: 999,
                    background: "#fff",
                    color: "#726f80",
                    cursor: "pointer",
                    fontSize: 11,
                    padding: "2px 9px",
                    flexShrink: 0,
                    whiteSpace: "nowrap",
                  }}
                >
                  退出运行
                </button>
              </div>
              {runningPanel.kind === "builtin" ? (
                <div className="hub-builtin-runtime" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
                  {runningPanel.builtinId === "mindmap" ? (
                    <MindmapView />
                  ) : (
                    <PrototypeView baseUrl="" />
                  )}
                </div>
              ) : (
                <PluginRuntimeFrame
                  title={runningPanel.title}
                  url={runningPanel.runtimeUrl}
                  workspaceId={workspaceId}
                  packageId={runningPanel.packageId}
                  packageKey={runningPanel.packageKey}
                  assetContexts={assetContexts}
                  textContexts={textContexts}
                  className="plugin-runtime-content hub-plugin-runtime"
                />
              )}            </>
          ) : (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                padding: 24,
                textAlign: "center",
                color: "#a2a0ae",
              }}
            >
              {!asideVisible ? (
                <button
                  type="button"
                  onClick={toggleAside}
                  style={{
                    border: "1px solid #ded2fa",
                    borderRadius: 999,
                    background: "#f0ecfc",
                    color: "#6130ce",
                    fontSize: 11,
                    padding: "4px 10px",
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <PanelLeftOpen size={12} /> 显示插件列表
                </button>
              ) : null}
              <Puzzle size={30} style={{ color: "#ded2fa" }} />
              <div style={{ color: "#374151", fontSize: 14, fontWeight: 600 }}>
                {panels.length === 0 ? "还没有可运行的插件" : "从左侧选择一个插件"}
              </div>
              <div style={{ fontSize: 11, lineHeight: 1.6, maxWidth: 320 }}>
                {panels.length === 0
                  ? "装好一个带面板的插件后，它会出现在左侧列表里，运行区会显示在这里。"
                  : "点击插件名就会在这里运行，不需要先固定页签。"}
              </div>
              {panels.length === 0 && onInstallSample ? (
                <button
                  type="button"
                  disabled={sampleBusy}
                  onClick={() => void installSample()}
                  style={{
                    marginTop: 4,
                    padding: "5px 12px",
                    borderRadius: 999,
                    border: "1px solid #ded2fa",
                    background: "#f0ecfc",
                    color: "#733ee4",
                    fontSize: 12,
                    cursor: sampleBusy ? "default" : "pointer",
                  }}
                >
                  {sampleBusy ? "正在安装示例插件…" : "安装示例面板插件"}
                </button>
              ) : null}
              {sampleNotice ? (
                <div style={{ marginTop: 2, color: "#565463", fontSize: 11 }}>{sampleNotice}</div>
              ) : null}
            </div>
          )}
          <div
            style={{
              height: 26,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "0 14px",
              borderTop: "1px solid #f3f4f6",
              color: "#a2a0ae",
              fontSize: 10,
            }}
          >
            <span style={{ whiteSpace: "nowrap" }}>{runningPanel ? "运行中 1" : "未运行"}</span>
            <span>·</span>
            <span style={{ whiteSpace: "nowrap" }}>{panels.length} 个插件</span>
            <span style={{ flex: 1 }} />
            <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {availableAdapters} 个软件环境可用
            </span>
          </div>
        </main>
      </div>
    </div>
  );
}
