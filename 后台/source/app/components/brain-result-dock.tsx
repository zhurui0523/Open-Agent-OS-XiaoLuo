/**
 * 小逻大脑结果面板 —— 画布上的独立浮动窗口。
 * 展示最近一次 write_code 的「结果预览」与「代码」，与对话流解耦：
 * 对话滚动 / 切换不会丢结果，随时可从右下角工具条重新打开。
 */
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Brain,
  Check,
  ExternalLink,
  FileCode2,
  FileText,
  Image,
  PanelRight,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  RefreshCw,
  Server,
  Sparkles,
  Square,
  Users,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { CanvasNode, Capability, ChatMessage, IntentPlan } from "../types";
import type { CodeArtifact, ServiceRunInfo } from "../xiaoluo-brain/lib/brain/types";
import type { PreviewDocument } from "../xiaoluo-brain/lib/brain/preview";
import type { MemoryEntry } from "../xiaoluo-brain/lib/brain/memory-store";
import { HybridMemoryStore } from "../xiaoluo-brain/lib/brain/memory-store";
import { HttpMemoryMirror } from "../xiaoluo-brain/lib/brain/api";
import { CodeCard } from "../xiaoluo-brain/components/chat/code-card";
import { BrowserFrame, openExternalUrl } from "../xiaoluo-brain/components/chat/code-preview";
import { buildPreviewDocument, isPreviewable } from "../xiaoluo-brain/lib/brain/preview";
import { readStoredDockTab, writeStoredDockTab } from "../lib/dock-panel-registry";

/** 小逻大脑最近一次的代码产物 / 预览快照 */
export interface BrainResultSnapshot {
  artifact: CodeArtifact | null;
  preview: PreviewDocument | null;
  /** 本轮小逻真实使用画像：工作台“执行”分区按它计数，不再按画布节点估算 */
  runUsage?: {
    agents: number;
    skills: string[];
    tools: string[];
  };
  /** AUTO-SVC-SYNC：服务自动重启完成计数（浏览器页签据此强制重载） */
  syncNonce?: number;
}

interface BrainResultDockProps {
  snapshot: BrainResultSnapshot | null;
  /** 当前工作任务 id：右侧分区与收起状态按任务分别记忆 */
  scopeId?: string;
  onClose: () => void;
  /** 时间线事件跳转：指定打开的 Tab（nonce 用于连续同 Tab 跳转也能触发） */
  focus?: { tab: DockTab; nonce: number } | null;
  /** MCP 服务器列表（工作区 mcp.json；与输入条共享勾选） */
  mcpServers?: { name: string; ok: boolean; toolCount: number; error?: string }[];
  pickedMcps?: string[];
  onToggleMcp?: (name: string) => void;
  /** 本次任务的执行上下文：计划、消息、画布节点、能力表 */
  plan?: IntentPlan | null;
  messages?: ChatMessage[];
  nodes?: CanvasNode[];
  capabilities?: Capability[];
  /** 分享到能力中心回调 */
  onShareToCapability?: () => void;
}

type BuiltinDockTab = "code" | "runtime" | "panel" | "artifact" | "context";
type MainTab = "code" | "panel" | "artifact";
type RailPane = "panel" | "code";
type ContextSection = "agent" | "skill" | "tool" | "memory" | "reference";
type ArtifactView = "document" | "image";

/** 插件面板不在本栏渲染，固定状态只驱动插件台标题那一排页签 */
export type DockTab = BuiltinDockTab;

interface RailEntry {
  key: "agent" | "skill" | "tool" | "memory" | "reference" | ArtifactView;
  label: string;
  title: string;
  icon: LucideIcon;
  kind: "context" | "artifact";
  contextSection?: ContextSection;
  artifactView?: ArtifactView;
}

interface RailGroup {
  label: "执行" | "上下文" | "产物";
  entries: RailEntry[];
}

/** 右侧同屏区切换：面板 / 代码共用一块区域 */
const RAIL_PANE_STORAGE_KEY = "xiaoluo.dock-rail-pane";

/** 面板栏收起状态：1 = 收起（只留浏览器 + 代码），刷新后保持上次状态 */
const PANEL_PANE_STORAGE_KEY = "xiaoluo.dock-panel-pane";

/** 顶部只留代码 / 面板；代码页左侧改代码、右侧看运行结果 */
const RAIL_GROUPS: RailGroup[] = [
  {
    label: "执行",
    entries: [
      { key: "agent", label: "Agent", title: "本次参与执行的 Agent", icon: Users, kind: "context", contextSection: "agent" },
      { key: "skill", label: "技能", title: "本次调用的技能", icon: Sparkles, kind: "context", contextSection: "skill" },
      { key: "tool", label: "工具", title: "本次使用的 MCP 与外部工具", icon: Wrench, kind: "context", contextSection: "tool" },
    ],
  },
  {
    label: "上下文",
    entries: [
      { key: "memory", label: "记忆", title: "工作区里保存的长期记忆", icon: Brain, kind: "context", contextSection: "memory" },
      { key: "reference", label: "引用", title: "本次任务引用的文件、网页与素材", icon: Paperclip, kind: "context", contextSection: "reference" },
    ],
  },
  {
    label: "产物",
    entries: [
      { key: "document", label: "文档", title: "当前任务产出的文档", icon: FileText, kind: "artifact", artifactView: "document" },
      { key: "image", label: "截图", title: "当前任务产出的截图与图片", icon: Image, kind: "artifact", artifactView: "image" },
    ],
  },
];

const CONTEXT_TITLES: Record<ContextSection, string> = {
  agent: "本次 Agent",
  skill: "本次技能",
  tool: "本次工具",
  memory: "工作区记忆",
  reference: "本次引用",
};

export function normalizeDockTab(tab: string | null | undefined): "code" | "panel" | "artifact" | "context" | null {
  if (!tab) return null;
  // 「预览 / 运行」并入代码；旧的浏览器/服务/原型/导图/MCP/记忆记录映射到新的入口
  const legacy: Record<string, DockTab> = {
    preview: "code",
    runtime: "code",
    browser: "code",
    services: "code",
    prototype: "artifact",
    mindmap: "artifact",
    mcp: "context",
    memory: "code",
  };
  const mapped = legacy[tab] ?? tab;
  return mapped === "code" || mapped === "panel" || mapped === "artifact" || mapped === "context"
    ? mapped
    : null;
}

export function BrainResultDock({
  snapshot,
  scopeId,
  focus,
  mcpServers = [],
  pickedMcps = [],
  onToggleMcp,
  plan = null,
  messages = [],
  nodes = [],
  capabilities = [],
  onShareToCapability,
}: BrainResultDockProps) {
  const [mainTab, setMainTab] = useState<MainTab>("code");
  const [contextSection, setContextSection] = useState<ContextSection | null>(null);
  const mainTabRef = useRef<MainTab>(mainTab);
  mainTabRef.current = mainTab;
  // 右侧分区状态按工作任务隔离：任务 A 停在代码页，任务 B 仍可停在面板页
  const railStoreKey = RAIL_PANE_STORAGE_KEY + (scopeId ? ":" + scopeId : "");
  const panelStoreKey = PANEL_PANE_STORAGE_KEY + (scopeId ? ":" + scopeId : "");

  // 右侧同屏区：代码与面板共用一块位置，刷新后记住上次停在哪个
  const [railPane, setRailPane] = useState<RailPane>(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(railStoreKey) === "code"
        ? "code"
        : "panel";
    } catch {
      return "panel";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(railStoreKey, railPane);
    } catch {
      // 隐私模式写不进去，也不能挡住切换
    }
  }, [railPane, railStoreKey]);

  // 右侧面板同屏：窄窗口默认收起，宽屏默认展开；手动切换后刷新仍记得
  const [panelCollapsed, setPanelCollapsed] = useState(() => {
    try {
      const saved = window.localStorage.getItem(panelStoreKey);
      if (saved === "1") return true;
      if (saved === "0") return false;
      return window.innerWidth < 1100;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(panelStoreKey, panelCollapsed ? "1" : "0");
    } catch {
      // 隐私模式写不进去，也不能挡住开关
    }
  }, [panelCollapsed, panelStoreKey]);

  // 记住上次停留的主页签；上下文抽屉不落到 localStorage，避免下次打开自动弹层
  useEffect(() => {
    const stored = normalizeDockTab(readStoredDockTab());
    if (stored && mainTabRef.current === "code") {
      if (stored === "context") setContextSection("tool");
      else if (stored === "artifact") setMainTab("artifact");
      else if (stored === "panel") {
        // 面板已从独立页签收进右侧同屏栏：旧存档落到代码页并展开面板
        setMainTab("code");
        setPanelCollapsed(false);
      }
    }
    writeStoredDockTab(mainTabRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    writeStoredDockTab(mainTab);
  }, [mainTab]);

  // 用户代码编辑覆盖：本面板同步重建预览；同时发事件回写对话代理产物（EDIT-SYNC）
  const [fileOverrides, setFileOverrides] = useState<Record<string, string>>({});
  useEffect(() => {
    setFileOverrides({});
  }, [snapshot?.artifact]);
  const effectiveArtifact = useMemo(() => {
    if (!snapshot?.artifact) return null;
    if (Object.keys(fileOverrides).length === 0) return snapshot.artifact;
    return {
      ...snapshot.artifact,
      files: snapshot.artifact.files.map((f) =>
        fileOverrides[f.path] != null ? { ...f, content: fileOverrides[f.path] } : f,
      ),
    };
  }, [snapshot, fileOverrides]);

  // 本次执行上下文：只从任务计划、已执行节点、消息附件和能力表聚合，不读全局配置
  const agentEntries = useMemo(() => {
    const names = new Set<string>();
    for (const task of plan?.tasks ?? []) {
      if (task.agentName?.trim()) names.add(task.agentName.trim());
      else if (task.routing?.createdKind === "agent" && task.capability?.trim()) names.add(task.capability.trim());
    }
    for (const node of nodes) {
      const parameters = node.parameters ?? {};
      const name = typeof parameters.agentName === "string" ? parameters.agentName : "";
      if (name.trim()) names.add(name.trim());
    }
    return [
      { name: "小逻", role: "主 Agent", detail: "当前任务执行" },
      ...[...names].filter((name) => name !== "小逻").map((name) => ({ name, role: "子 Agent", detail: "任务路由" })),
    ];
  }, [plan, nodes]);

  const skillEntries = useMemo(() => {
    const byId = new Map(capabilities.map((capability) => [capability.id, capability]));
    const counts = new Map<string, number>();
    const add = (name: string) => {
      if (!name.trim()) return;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    };
    const executed = nodes.filter((node) => node.capabilityId && node.capabilityId !== "none");
    if (executed.length) {
      for (const node of executed) {
        const capability = byId.get(node.capabilityId);
        if (capability?.category === "SKILL") add(capability.title);
      }
    } else {
      for (const task of plan?.tasks ?? []) {
        const capability =
          byId.get(task.capabilityId ?? "") ??
          capabilities.find((item) => item.title === task.capability);
        if (capability?.category === "SKILL") add(capability.title);
      }
    }
    // 聊天式执行不写画布节点；优先读本轮快照里的真实 load_skill 画像。
    const known = new Set(counts.keys());
    for (const name of snapshot?.runUsage?.skills ?? []) {
      if (!name.trim() || known.has(name)) continue;
      known.add(name);
      add(name);
    }
    // 兼容旧快照 / 纯画布任务：再从原始消息的 toolCalls 兜底。
    for (const message of messages) {
      const toolCalls = (
        message as ChatMessage & {
          toolCalls?: Array<{ name: string; arguments?: Record<string, unknown> }>;
        }
      ).toolCalls;
      for (const call of toolCalls ?? []) {
        if (call.name !== "load_skill") continue;
        const args = (call.arguments ?? {}) as { name?: unknown; skill?: unknown };
        const name =
          typeof args.name === "string"
            ? args.name
            : typeof args.skill === "string"
              ? args.skill
              : "";
        if (!name.trim() || known.has(name)) continue;
        known.add(name);
        add(name);
      }
    }
    return [...counts].map(([name, count]) => ({ name, count }));
  }, [capabilities, messages, nodes, plan, snapshot]);

  const referenceEntries = useMemo(() => {
    const entries = new Map<string, { name: string; detail: string }>();
    for (const message of messages) {
      for (const attachment of message.attachments ?? []) {
        entries.set(attachment.uri || attachment.id, {
          name: attachment.name,
          detail: attachment.kind,
        });
      }
    }
    for (const node of nodes.filter((item) => item.role === "material")) {
      entries.set(node.id, { name: node.title, detail: node.kind });
    }
    return [...entries.values()];
  }, [messages, nodes]);

  const documentArtifacts = useMemo(
    () => nodes.filter((node) => node.role === "result" && node.kind === "document"),
    [nodes],
  );
  const imageArtifacts = useMemo(
    () => nodes.filter((node) => node.role === "result" && node.kind === "image"),
    [nodes],
  );

  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const memoryStore = useMemo(
    () => new HybridMemoryStore(new HttpMemoryMirror({ base: "" })),
    [],
  );
  useEffect(() => {
    let live = true;
    void memoryStore.list().then((items) => {
      if (!live) return;
      setMemories(
        [...items].sort(
          (a, b) => (b.lastUsedAt ?? b.updatedAt) - (a.lastUsedAt ?? a.updatedAt),
        ),
      );
    });
    return () => {
      live = false;
    };
  }, [contextSection, memoryStore]);

  // 服务台：小逻起的长驻服务在「面板」里可见/可停，选中后切到「运行」预览
  const [services, setServices] = useState<ServiceRunInfo[]>([]);
  const [svcNonce, setSvcNonce] = useState(0);
  const [svcBusy, setSvcBusy] = useState(false);
  async function fetchServices(): Promise<ServiceRunInfo[]> {
    const desktop = (
      window as unknown as {
        xiaoluoDesktop?: {
          manageService?: (payload: {
            action: string;
            id?: string;
          }) => Promise<{ error?: string; services?: ServiceRunInfo[] }>;
        };
      }
    ).xiaoluoDesktop;
    if (desktop?.manageService) {
      const res = await desktop.manageService({ action: "status" });
      if (res.error) throw new Error(res.error);
      return res.services ?? [];
    }
    const resp = await fetch("/api/v2/brain/services", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "status" }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      services?: ServiceRunInfo[];
      error?: string;
    };
    if (!resp.ok) throw new Error(data.error ?? "服务查询失败 (" + resp.status + ")");
    return data.services ?? [];
  }
  async function refreshServices() {
    setSvcBusy(true);
    try {
      setServices(await fetchServices());
    } catch {
      /* 查询失败不打断：列表保持旧值 */
    } finally {
      setSvcBusy(false);
    }
  }
  useEffect(() => {
    if (mainTab !== "panel") return;
    void refreshServices();
    const t = window.setInterval(() => void refreshServices(), 5000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mainTab, svcNonce]);
  async function stopService(id: string) {
    const desktop = (
      window as unknown as {
        xiaoluoDesktop?: {
          manageService?: (payload: {
            action: string;
            id?: string;
          }) => Promise<{ error?: string }>;
        };
      }
    ).xiaoluoDesktop;
    try {
      if (desktop?.manageService) {
        const res = await desktop.manageService({ action: "stop", id });
        if (res.error) throw new Error(res.error);
      } else {
        const resp = await fetch("/api/v2/brain/services", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop", id }),
        });
        const data = (await resp.json().catch(() => ({}))) as { error?: string };
        if (!resp.ok) throw new Error(data.error ?? "服务停止失败 (" + resp.status + ")");
      }
    } catch (e) {
      window.alert("停止失败：" + (e instanceof Error ? e.message : String(e)));
    }
    setSvcNonce((v) => v + 1);
  }

  // 运行页：服务列表与内嵌预览共用一块屏幕。选中服务优先，否则回退到当前代码产物的沙箱预览。
  const sandboxDoc = useMemo(() => {
    if (effectiveArtifact && isPreviewable(effectiveArtifact)) {
      return buildPreviewDocument(effectiveArtifact);
    }
    return null;
  }, [effectiveArtifact]);
  // 预览持久化 scope：按任务 + 入口文件隔离；同一任务重新运行/刷新沿用同一份存储快照
  const previewStorageScope =
    scopeId && sandboxDoc ? `${scopeId}:${sandboxDoc.title}` : undefined;
  const [runtimeUrl, setRuntimeUrl] = useState("");
  const [artifactView, setArtifactView] = useState<ArtifactView>("document");
  const browserUrl = snapshot?.preview?.url ?? "";
  useEffect(() => {
    setRuntimeUrl("");
  }, [browserUrl]);
  const activeRuntimeUrl = runtimeUrl || browserUrl;
  const runtimePreview = useMemo(
    () =>
      activeRuntimeUrl
        ? { srcDoc: "", sandbox: "", title: "本地服务 " + activeRuntimeUrl, url: activeRuntimeUrl }
        : undefined,
    [activeRuntimeUrl],
  );

  // 跳转指令（focus）优先于数据默认值
  useEffect(() => {
    if (focus) {
      const target = normalizeDockTab(focus.tab);
      if (target === "context") {
        setContextSection("tool");
        return;
      }
      if (target === "artifact") {
        setMainTab("artifact");
        return;
      }
      if (target === "code" || target === "panel") setMainTab(target);
      return;
    }
    // 无显式跳转指令时不随数据变化重置页签：老板手动选的页签必须保留
  }, [focus]);
  // NAV-EVENT：小逻 navigate_browser 派发导航 → 结果面板切到运行页签
  useEffect(() => {
    const onNav = () => {
      setMainTab("code");
      setContextSection(null);
    };
    window.addEventListener('xiaoluo:navigate-browser', onNav);
    return () => window.removeEventListener('xiaoluo:navigate-browser', onNav);
  }, []);

  function railCount(entry: RailEntry): number | null {
    if (entry.key === "agent") return agentEntries.length;
    if (entry.key === "skill") return skillEntries.length;
    if (entry.key === "tool") return pickedMcps.length;
    if (entry.key === "memory") return memories.length;
    if (entry.key === "reference") return referenceEntries.length;
    if (entry.key === "document") return documentArtifacts.length;
    if (entry.key === "image") return imageArtifacts.length;
    return null;
  }

  return (
    <div
      className="brain-result-dock"
      role="dialog"
      aria-label="小逻工作台"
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
      {/* 开发页 = 浏览器 / 代码 / 面板 三栏同屏；面板可收起，只留浏览器和代码 */}
      <div
        className={"dock-workspace-split" + (panelCollapsed ? " is-panel-collapsed" : "")}
        style={{ flex: 1, minHeight: 0, display: "flex", position: "relative" }}
      >
        <div
          className="dock-workspace-main"
          style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}
        >
      {mainTab === "artifact" ? (
        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "7px 12px",
              borderBottom: "1px solid #f0f1f5",
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              onClick={() => {
                setMainTab("code");
                setContextSection(null);
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                border: "none",
                background: "none",
                padding: 0,
                cursor: "pointer",
                fontSize: 12,
                color: "#726f80",
              }}
            >
              <ArrowLeft size={13} />
              浏览器
            </button>
          </div>
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              overflowY: "auto",
            }}
          >
            {artifactView === "document" ? (
              documentArtifacts.length ? (
                <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                  {documentArtifacts.map((node) => (
                    <div
                      key={node.id}
                      style={{
                        display: "flex",
                        gap: 10,
                        padding: 10,
                        border: "1px solid #eef0f4",
                        borderRadius: 8,
                        background: "#fff",
                      }}
                    >
                      <FileText size={16} style={{ color: "#733ee4", flexShrink: 0 }} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: "#17161c" }}>{node.title}</div>
                        <div style={{ fontSize: 11, color: "#726f80", marginTop: 2 }}>
                          {node.status} · {node.kind}
                        </div>
                        {node.result ? (
                          <div style={{ fontSize: 11, color: "#726f80", marginTop: 6, lineHeight: 1.6 }}>
                            {node.result.slice(0, 180)}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    height: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "#a2a0ae",
                    fontSize: 12,
                    padding: 24,
                    textAlign: "center",
                  }}
                >
                  本次任务还没有产出文档。
                </div>
              )
            ) : imageArtifacts.length ? (
              <div style={{ padding: 12, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 8 }}>
                {imageArtifacts.map((node) => {
                  const message = messages.find((item) => item.resultNodeId === node.id && item.resultAssetUrl);
                  const src =
                    message?.resultAssetUrl ??
                    (node.result && (node.result.startsWith("http") || node.result.startsWith("data:"))
                      ? node.result
                      : undefined);
                  return (
                    <div key={node.id} style={{ border: "1px solid #eef0f4", borderRadius: 8, overflow: "hidden", background: "#fff" }}>
                      {src ? (
                        <img src={src} alt={node.title} style={{ width: "100%", height: 92, objectFit: "cover", display: "block" }} />
                      ) : (
                        <div style={{ height: 92, display: "flex", alignItems: "center", justifyContent: "center", color: "#ded2fa", background: "#f8faff" }}>
                          <Image size={20} />
                        </div>
                      )}
                      <div style={{ padding: "5px 7px", fontSize: 11, color: "#726f80", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {node.title}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                style={{
                  height: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "#a2a0ae",
                  fontSize: 12,
                  padding: 24,
                  textAlign: "center",
                }}
              >
                本次任务还没有截图或图片产物。
              </div>
            )}
          </div>
        </div>
      ) : mainTab === "panel" ? (
        <div
          aria-label="执行、上下文与产物"
          style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "16px 24px 24px" }}
        >
          <div style={{ maxWidth: 880, width: "100%", display: "flex", flexDirection: "column", gap: 18 }}>
            <section>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  marginBottom: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: "#726f80" }}>服务</span>
                  <span style={{ fontSize: 11, color: "#a2a0ae" }}>{services.length}</span>
                  <button
                    type="button"
                    onClick={() => void refreshServices()}
                    disabled={svcBusy}
                    title="刷新服务"
                    style={{
                      border: "none",
                      background: "none",
                      cursor: "pointer",
                      color: "#a2a0ae",
                      display: "inline-flex",
                      alignItems: "center",
                      padding: 2,
                    }}
                  >
                    <RefreshCw size={12} className={svcBusy ? "spin" : undefined} />
                  </button>
                </div>
              </div>
              <div
                style={{
                  border: "1px solid #eef0f4",
                  borderRadius: 10,
                  background: "#fff",
                  overflow: "hidden",
                }}
              >
                {services.length === 0 ? (
                  <div style={{ padding: "12px", fontSize: 12, color: "#a2a0ae", lineHeight: 1.6 }}>
                    暂无运行中的服务。小逻起服务后会出现在这里，启动后可直接点「预览」。
                  </div>
                ) : (
                  services.map((sv, index) => {
                    const live = sv.status === "running";
                    const active = Boolean(sv.url && sv.url === activeRuntimeUrl);
                    return (
                      <div
                        key={sv.id}
                        style={{
                          padding: "10px 12px",
                          borderTop: index === 0 ? "none" : "1px solid #f3f4f6",
                          background: active ? "#f8faff" : "#fff",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 999,
                              flexShrink: 0,
                              background: live ? "#16a34a" : "#a2a0ae",
                            }}
                          />
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span
                              style={{
                                display: "block",
                                fontSize: 12,
                                color: "#17161c",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {sv.command}
                            </span>
                            <span
                              style={{
                                display: "block",
                                fontSize: 10,
                                color: "#a2a0ae",
                                marginTop: 2,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {sv.url || "未分配地址"} · {live ? "运行中" : sv.status}
                            </span>
                          </span>
                          {sv.url ? (
                            <button
                              type="button"
                              onClick={() => {
                                setRuntimeUrl(sv.url as string);
                                setMainTab("code");
                              }}
                              style={{
                                border: "1px solid #ded2fa",
                                borderRadius: 999,
                                background: "#f0ecfc",
                                color: "#6130ce",
                                cursor: "pointer",
                                fontSize: 11,
                                padding: "3px 8px",
                                flexShrink: 0,
                              }}
                            >
                              预览
                            </button>
                          ) : null}
                          {sv.url ? (
                            <button
                              type="button"
                              title={sv.url + "（在外部浏览器打开）"}
                              onClick={() => openExternalUrl(sv.url as string)}
                              style={{
                                border: "none",
                                background: "none",
                                cursor: "pointer",
                                color: "#733ee4",
                                display: "inline-flex",
                                alignItems: "center",
                                flexShrink: 0,
                                padding: 2,
                              }}
                            >
                              <ExternalLink size={12} />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            title="停止服务"
                            onClick={() => void stopService(sv.id)}
                            style={{
                              border: "none",
                              background: "none",
                              cursor: "pointer",
                              color: "#dc2626",
                              display: "inline-flex",
                              alignItems: "center",
                              flexShrink: 0,
                              padding: 2,
                            }}
                          >
                            <Square size={11} />
                          </button>
                        </div>
                        {sv.logTail ? (
                          <div
                            style={{
                              marginTop: 6,
                              padding: "6px 8px",
                              borderRadius: 6,
                              background: "#fafafc",
                              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                              fontSize: 10,
                              color: "#a2a0ae",
                              whiteSpace: "pre-wrap",
                              maxHeight: 44,
                              overflow: "hidden",
                            }}
                          >
                            {sv.logTail}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {RAIL_GROUPS.map((group) => (
              <section key={group.label}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#726f80", marginBottom: 6 }}>
                  {group.label}
                </div>
                <div
                  style={{
                    border: "1px solid #eef0f4",
                    borderRadius: 10,
                    background: "#fff",
                    overflow: "hidden",
                  }}
                >
                  {group.entries.map((entry, index) => {
                    const count = railCount(entry);
                    return (
                      <button
                        key={entry.key}
                        type="button"
                        title={entry.title}
                        onClick={() => {
                          if (entry.kind === "context" && entry.contextSection) {
                            setContextSection(entry.contextSection);
                            return;
                          }
                          if (entry.artifactView) {
                            setMainTab("artifact");
                            setArtifactView(entry.artifactView);
                            setContextSection(null);
                          }
                        }}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          width: "100%",
                          padding: "11px 12px",
                          border: "none",
                          borderTop: index === 0 ? "none" : "1px solid #f3f4f6",
                          background: "#fff",
                          color: "#374151",
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        <span
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 8,
                            background: "#f5f7fb",
                            color: "#726f80",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <entry.icon size={15} />
                        </span>
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ display: "block", fontSize: 13, color: "#17161c" }}>{entry.label}</span>
                          <span style={{ display: "block", fontSize: 11, color: "#a2a0ae", marginTop: 2 }}>{entry.title}</span>
                        </span>
                        {count == null ? null : (
                          <span style={{ fontSize: 12, color: "#726f80", flexShrink: 0 }}>{count}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      ) : (
        // 浏览器独占左侧主区；代码与面板收进右侧同一块区域，用顶部的「面板 / 代码」切换
        <div className="dock-code-area">
          <section className="dock-code-pane dock-code-pane-preview">
            <div className="dock-code-pane-body">
              <BrowserFrame
                preview={runtimePreview ?? sandboxDoc ?? undefined}
                fill
                reloadKey={snapshot?.syncNonce ?? 0}
                storageScope={previewStorageScope}
              />
            </div>
          </section>
        </div>
      )}
        </div>

        <div className="dock-panel-divider">
          <button
            type="button"
            className="dock-panel-toggle"
            aria-expanded={!panelCollapsed}
            aria-label={panelCollapsed ? "显示面板" : "收起面板"}
            title={panelCollapsed ? "显示面板：执行、上下文与产物" : "收起面板，让浏览器和代码铺满"}
            onClick={() => setPanelCollapsed((collapsed) => !collapsed)}
          >
            {panelCollapsed ? <PanelRightOpen size={14} /> : <PanelRightClose size={14} />}
          </button>
        </div>

        {/* 面板同屏在代码右侧：服务 / 执行 / 上下文 / 产物，窄栏里纵向滚动 */}
        <aside className="dock-panel-rail" aria-label="面板：执行、上下文与产物">
          <div className="dock-panel-rail-head">
            <div className="dock-rail-tabs" role="tablist" aria-label="右侧区域切换">
              <button
                type="button"
                role="tab"
                aria-selected={railPane === "panel"}
                className={"dock-rail-tab" + (railPane === "panel" ? " is-active" : "")}
                onClick={() => setRailPane("panel")}
              >
                <PanelRight size={12} />
                面板
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={railPane === "code"}
                className={"dock-rail-tab" + (railPane === "code" ? " is-active" : "")}
                onClick={() => setRailPane("code")}
              >
                <FileCode2 size={12} />
                代码
              </button>
            </div>
            <span className="dock-panel-rail-hint">
              {railPane === "panel" ? "执行 · 上下文 · 产物" : "当前代码产物"}
            </span>
          </div>
          {railPane === "code" ? (
            <div className="dock-rail-code">
              {effectiveArtifact ? (
                <CodeCard
                  artifact={effectiveArtifact}
                  fill
                  onFileChange={(path, content) => {
                    setFileOverrides((m) => ({ ...m, [path]: content }));
                    // EDIT-SYNC：手改回写对话代理产物，下一轮小逻基于最新代码修改
                    window.dispatchEvent(
                      new CustomEvent("xiaoluo-artifact-edit", { detail: { files: [{ path, content }] } }),
                    );
                  }}
                  onShareToCapability={onShareToCapability}
                />
              ) : (
                <p className="dock-code-pane-empty">
                  暂无代码产物。让小逻写代码后，代码会出现在这里。
                </p>
              )}
            </div>
          ) : (
          <div className="dock-panel-scroll">
            <section className="dock-panel-group">
              <div className="dock-panel-group-head">
                <span>服务</span>
                <span className="dock-panel-count">{services.length}</span>
                <button
                  type="button"
                  className="dock-panel-refresh"
                  onClick={() => void refreshServices()}
                  disabled={svcBusy}
                  title="刷新服务"
                  aria-label="刷新服务"
                >
                  <RefreshCw size={11} className={svcBusy ? "spin" : undefined} />
                </button>
              </div>
              <div className="dock-panel-card">
                {services.length === 0 ? (
                  <div className="dock-panel-empty">暂无运行中的服务。小逻起服务后会出现在这里。</div>
                ) : (
                  services.map((sv) => {
                    const live = sv.status === "running";
                    return (
                      <div className="dock-panel-service" key={sv.id}>
                        <span className={"dock-panel-dot" + (live ? " is-live" : "")} />
                        <span className="dock-panel-service-copy">
                          <span className="dock-panel-service-command" title={sv.command}>
                            {sv.command}
                          </span>
                          <span className="dock-panel-service-url">
                            {sv.url || "未分配地址"} · {live ? "运行中" : sv.status}
                          </span>
                        </span>
                        {sv.url ? (
                          <button
                            type="button"
                            className="dock-panel-preview"
                            onClick={() => {
                              setRuntimeUrl(sv.url as string);
                              setMainTab("code");
                            }}
                          >
                            预览
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="dock-panel-stop"
                          title="停止服务"
                          aria-label="停止服务"
                          onClick={() => void stopService(sv.id)}
                        >
                          <Square size={10} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {RAIL_GROUPS.map((group) => (
              <section className="dock-panel-group" key={group.label}>
                <div className="dock-panel-group-head">
                  <span>{group.label}</span>
                </div>
                <div className="dock-panel-card">
                  {group.entries.map((entry) => {
                    const count = railCount(entry);
                    return (
                      <button
                        key={entry.key}
                        type="button"
                        className="dock-panel-entry"
                        title={entry.title}
                        onClick={() => {
                          if (entry.kind === "context" && entry.contextSection) {
                            setContextSection(entry.contextSection);
                            return;
                          }
                          if (entry.artifactView) {
                            setMainTab("artifact");
                            setArtifactView(entry.artifactView);
                            setContextSection(null);
                          }
                        }}
                      >
                        <span className="dock-panel-entry-icon">
                          <entry.icon size={13} />
                        </span>
                        <span className="dock-panel-entry-copy">
                          <span className="dock-panel-entry-label">{entry.label}</span>
                          <span className="dock-panel-entry-title">{entry.title}</span>
                        </span>
                        {count == null ? null : <span className="dock-panel-entry-count">{count}</span>}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
          )}
        </aside>

        {contextSection ? (
          <div
            style={{
              position: "absolute",
              right: 0,
              top: 0,
              bottom: 0,
              width: "min(320px, 100%)",
              background: "#fff",
              borderLeft: "1px solid #e9e9f0",
              boxShadow: "-12px 0 24px rgba(23, 22, 28, 0.08)",
              zIndex: 40,
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "9px 12px",
                borderBottom: "1px solid #f3f4f6",
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 600, color: "#374151" }}>
                {CONTEXT_TITLES[contextSection]}
              </span>
              <button
                type="button"
                aria-label="关闭上下文详情"
                onClick={() => setContextSection(null)}
                style={{
                  border: "none",
                  background: "transparent",
                  cursor: "pointer",
                  color: "#a2a0ae",
                  fontSize: 15,
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 12, fontSize: 12, color: "#726f80" }}>
              {contextSection === "agent" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ color: "#a2a0ae", lineHeight: 1.6 }}>
                    本次任务实际参与执行的 Agent。
                  </div>
                  {agentEntries.map((agent) => (
                    <div
                      key={agent.name}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "7px 8px",
                        border: "1px solid #eef0f4",
                        borderRadius: 8,
                      }}
                    >
                      <span
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 999,
                          background: "#f0ecfc",
                          color: "#733ee4",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 11,
                          fontWeight: 600,
                          flexShrink: 0,
                        }}
                      >
                        {agent.name.slice(0, 1)}
                      </span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: "block", color: "#17161c", fontWeight: 500 }}>{agent.name}</span>
                        <span style={{ display: "block", color: "#a2a0ae", fontSize: 10 }}>{agent.detail}</span>
                      </span>
                      <span style={{ color: "#726f80", fontSize: 10, whiteSpace: "nowrap" }}>{agent.role}</span>
                    </div>
                  ))}
                </div>
              ) : contextSection === "skill" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ color: "#a2a0ae", lineHeight: 1.6 }}>
                    本次任务调用的技能，按调用次数计数。
                  </div>
                  {skillEntries.length === 0 ? (
                    <div style={{ color: "#a2a0ae" }}>本次没有调用技能，任务由 Agent 直接执行。</div>
                  ) : (
                    skillEntries.map((skill) => (
                      <div
                        key={skill.name}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 7,
                          padding: "7px 8px",
                          border: "1px solid #eef0f4",
                          borderRadius: 8,
                        }}
                      >
                        <Sparkles size={14} style={{ color: "#733ee4", flexShrink: 0 }} />
                        <span style={{ flex: 1, minWidth: 0, color: "#17161c", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {skill.name}
                        </span>
                        <span style={{ color: "#726f80", fontSize: 10, whiteSpace: "nowrap" }}>×{skill.count}</span>
                      </div>
                    ))
                  )}
                </div>
              ) : contextSection === "tool" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ color: "#a2a0ae", lineHeight: 1.6 }}>
                    已接入 {mcpServers.length} 个 MCP，本次引用 {pickedMcps.length} 个。
                  </div>
                  {mcpServers.length === 0 ? (
                    <div style={{ color: "#a2a0ae" }}>工作区还没有配置 MCP 服务器。</div>
                  ) : (
                    mcpServers.map((server) => {
                      const picked = pickedMcps.includes(server.name);
                      return (
                        <button
                          key={server.name}
                          type="button"
                          title={server.ok ? "勾选后随消息引用" : server.error || "连接失败"}
                          disabled={!server.ok}
                          onClick={() => onToggleMcp?.(server.name)}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 7,
                            width: "100%",
                            padding: "7px 8px",
                            border: `1px solid ${picked ? "#ded2fa" : "#eef0f4"}`,
                            borderRadius: 8,
                            background: picked ? "#f0ecfc" : "#fff",
                            color: "#17161c",
                            cursor: server.ok ? "pointer" : "not-allowed",
                            opacity: server.ok ? 1 : 0.55,
                            textAlign: "left",
                          }}
                        >
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              width: 14,
                              height: 14,
                              border: "1px solid #c7d2e4",
                              borderRadius: 4,
                              color: "#733ee4",
                              flexShrink: 0,
                            }}
                          >
                            {picked && <Check size={10} />}
                          </span>
                          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {server.name}
                          </span>
                          <span style={{ color: "#726f80", fontSize: 10, whiteSpace: "nowrap" }}>
                            {server.ok ? `${server.toolCount} 工具` : "连接失败"}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              ) : contextSection === "memory" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ color: "#a2a0ae", lineHeight: 1.6 }}>
                    工作区长期记忆 {memories.length} 条，只读展示；新增和删除在设置里管理。
                  </div>
                  {memories.length === 0 ? (
                    <div style={{ color: "#a2a0ae" }}>还没有保存任何记忆。</div>
                  ) : (
                    memories.slice(0, 30).map((memory) => (
                      <div
                        key={memory.id}
                        style={{
                          padding: "7px 8px",
                          border: "1px solid #eef0f4",
                          borderRadius: 8,
                          lineHeight: 1.6,
                        }}
                      >
                        <div style={{ color: "#17161c" }}>{memory.text}</div>
                        <div style={{ color: "#a2a0ae", fontSize: 10, marginTop: 3 }}>
                          {memory.source} · 引用 {memory.usageCount ?? 0} 次
                        </div>
                      </div>
                    ))
                  )}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ color: "#a2a0ae", lineHeight: 1.6 }}>
                    本次任务随消息带入的文件、图片与素材。
                  </div>
                  {referenceEntries.length === 0 ? (
                    <div style={{ color: "#a2a0ae" }}>本次没有引用素材。</div>
                  ) : (
                    referenceEntries.map((reference, index) => (
                      <div
                        key={`${reference.name}-${index}`}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 7,
                          padding: "7px 8px",
                          border: "1px solid #eef0f4",
                          borderRadius: 8,
                        }}
                      >
                        <Paperclip size={13} style={{ color: "#726f80", flexShrink: 0 }} />
                        <span style={{ flex: 1, minWidth: 0, color: "#17161c", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {reference.name}
                        </span>
                        <span style={{ color: "#a2a0ae", fontSize: 10, whiteSpace: "nowrap" }}>{reference.detail}</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
