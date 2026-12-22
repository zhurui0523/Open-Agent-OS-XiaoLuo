"use client";

import {
  AppWindow,
  ArrowRight,
  Blocks,
  Bot,
  Check,
  ChevronLeft,
  CircleAlert,
  CirclePlay,
  LoaderCircle,
  MessageSquare,
  Sparkles,
} from "lucide-react";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { IntentOSController } from "../hooks/use-intent-os";
import type { CanvasEdge, CanvasNode } from "../types";
import { IntentConsole } from "./intent-console";
import { DceGapCard } from "./dce-gap-card";
import type { BrainRunSnapshot } from "../lib/brain-run-projection";

type BrainTab = "execution" | "detail" | "logs" | "outputs";

const STATUS_LABEL: Record<string, string> = {
  draft: "待规划",
  waiting: "待执行",
  queued: "排队中",
  running: "运行中",
  paused: "已暂停",
  succeeded: "已完成",
  failed: "失败",
  canceled: "已取消",
  skipped: "已跳过",
};

const KIND_ICON: Record<string, typeof Bot> = {
  text: Bot,
  image: AppWindow,
  video: CirclePlay,
  audio: CirclePlay,
  document: Blocks,
};

function computeLevels(nodes: CanvasNode[], edges: CanvasEdge[]) {
  const level = new Map<string, number>();
  nodes.forEach((node) => level.set(node.id, 0));
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let changed = false;
    edges.forEach((edge) => {
      if (!level.has(edge.source) || !level.has(edge.target)) return;
      const next = (level.get(edge.source) ?? 0) + 1;
      if (next > (level.get(edge.target) ?? 0) && next < 8) {
        level.set(edge.target, next);
        changed = true;
      }
    });
    if (!changed) break;
  }
  const columns: CanvasNode[][] = [];
  nodes.forEach((node) => {
    const index = Math.min(level.get(node.id) ?? 0, 5);
    (columns[index] ??= []).push(node);
  });
  return columns.filter(Boolean);
}

function stepToNodeStatus(status: "pending" | "running" | "complete" | "failed"): CanvasNode["status"] {
  if (status === "complete") return "succeeded";
  if (status === "running") return "running";
  if (status === "failed") return "failed";
  return "waiting";
}

interface BrainGraphCard {
  id: string;
  title: string;
  subtitle: string;
  status: CanvasNode["status"];
  kind: CanvasNode["kind"];
  onClick?: () => void;
}

export function BrainWorkspaceView({
  os,
  onNavigate,
  railWidth,
  onRailResize,
  onRailCollapsedChange,
  railCollapsed = false,
  onOpenRuns,
}: {
  os: IntentOSController;
  onNavigate: (view: "canvas" | "capabilities" | "factory" | "developer") => void;
  railWidth: number;
  onRailResize: (width: number) => void;
  onRailCollapsedChange?: (collapsed: boolean) => void;
  railCollapsed?: boolean;
  onOpenRuns: () => void;
}) {
  const [tab, setTab] = useState<BrainTab>("execution");
  const [railHidden, setRailHidden] = useState(railCollapsed);
  const collapsed = onRailCollapsedChange ? railCollapsed : railHidden;
  const toggleRail = () => {
    const next = !collapsed;
    if (onRailCollapsedChange) onRailCollapsedChange(next);
    else setRailHidden(next);
  };
  const railDrag = useRef<{ startX: number; startWidth: number } | null>(null);

  function startRailResize(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    railDrag.current = { startX: event.clientX, startWidth: railWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveRailResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (!railDrag.current) return;
    const next = railDrag.current.startWidth + railDrag.current.startX - event.clientX;
    onRailResize(next);
  }

  function endRailResize(event: ReactPointerEvent<HTMLDivElement>) {
    railDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  const [brainRun, setBrainRun] = useState<BrainRunSnapshot | null>(null);
  const handleRunSnapshot = useCallback(
    (snapshot: BrainRunSnapshot | null) => setBrainRun(snapshot),
    [],
  );

  const activeCanvas = os.canvases.find((canvas) => canvas.id === os.activeCanvasId);
  const brainRunActive = Boolean(brainRun?.hasTask);
  const brainSteps = brainRun?.steps ?? [];
  const realNodes = os.nodes.slice(0, 16);
  const graphColumns: BrainGraphCard[][] = useMemo(() => {
    if (brainRunActive) {
      return brainSteps.map((step) => [
        {
          id: step.id,
          title: step.title,
          subtitle: step.status === "running" ? "小逻正在执行" : "小逻",
          status: stepToNodeStatus(step.status),
          kind: "text",
        },
      ]);
    }
    if (!realNodes.length) return [];
    return computeLevels(realNodes, os.edges).map((column) =>
      column.map((node) => ({
        id: node.id,
        title: node.title,
        subtitle: node.role || node.kind,
        status: node.status,
        kind: node.kind,
        onClick: () => {
          os.setSelectedNodeId(node.id);
          onNavigate("canvas");
        },
      })),
    );
  }, [brainRunActive, brainSteps, os.edges, os, onNavigate, realNodes]);

  const total = brainRunActive ? brainSteps.length : os.nodes.length;
  const succeeded = brainRunActive
    ? brainRun?.done ?? 0
    : os.nodes.filter((node) => node.status === "succeeded").length;
  const running = brainRunActive
    ? brainSteps.filter((step) => step.status === "running").length
    : os.nodes.filter((node) => node.status === "running").length;
  const failed = brainRunActive
    ? brainSteps.filter((step) => step.status === "failed").length
    : os.nodes.filter((node) => node.status === "failed").length;
  const current = os.nodes.find((node) => node.status === "running") ?? os.nodes[0];

  const runHeadline = brainRunActive
    ? brainRun?.status === "running"
      ? "小逻执行中"
      : brainRun?.status === "completed"
        ? "任务已完成"
        : brainRun?.status === "waiting"
          ? "等待回答"
          : brainRun?.status === "budget"
            ? "任务未完成 · 预算中断"
            : brainRun?.status === "interrupted"
              ? "任务已中断"
              : "任务未完成"
    : running
      ? "任务执行中"
      : os.nodes.length
        ? "任务已就绪"
        : "等待任务";
  const runDetail = brainRunActive
    ? `${succeeded}/${total} 个步骤完成 · ${brainRun?.artifacts.length ?? 0} 个产物`
    : os.nodes.length
      ? `${succeeded}/${os.nodes.length} 个节点完成`
      : "当前任务没有执行步骤";

  const agents = os.capabilities.filter((item) => item.category === "Agent");
  const skills = os.capabilities.filter((item) => item.category === "SKILL");
  // 这里只统计真正启用且在用的插件；注册表快照里还包含 Skill、Agent、适配器、已停用包
  const plugins = os.packages.filter(
    (item) =>
      item.packageType === "plugin" &&
      item.enabled !== false &&
      !["uninstalled", "deprecated"].includes(item.lifecycleState ?? "active"),
  ).length;

  const runEvents = brainRunActive ? brainRun?.events ?? [] : [];
  const runArtifacts = brainRunActive ? brainRun?.artifacts ?? [] : [];
  const runSummary = brainRunActive ? brainRun?.summary : undefined;
  // 能力库是全库库存；这里再单列本次真实用到的 Skill，避免 41 被误读成本任务用了 41 个。
  const usedSkillNames = new Set(
    runEvents
      .filter((event) => event.tool === "load_skill")
      .map((event) => event.target || event.label)
      .filter(Boolean),
  );
  const usedSkillCount = usedSkillNames.size;
  const outputCount = brainRunActive
    ? runArtifacts.length + (runSummary ? 1 : 0)
    : os.nodes.filter((node) => node.result).length;

  return (
    <section
      className={"brain-workspace" + (collapsed ? " is-rail-collapsed" : "")}
      aria-label="AI Brain 任务执行"
    >
      <header className="brain-header">
        <div className="brain-heading">
          <button
            type="button"
            className="brain-back"
            onClick={() => onNavigate("canvas")}
            title="返回画布"
          >
            <ChevronLeft size={17} />
          </button>
          <div>
            <div className="brain-title-row">
              <h1>{activeCanvas?.title || "新的 AI 任务"}</h1>
              <span className="brain-task-badge">复杂任务</span>
            </div>
            <p>结合意图规划、能力调用与多 Agent 协作，把目标拆成可执行、可恢复的任务图。</p>
          </div>
        </div>
      </header>

      <nav className="brain-tabs" aria-label="AI Brain 视图">
        {(
          [
            ["execution", "任务执行"],
            ["detail", "任务详情"],
            ["logs", "执行日志"],
            ["outputs", "产出结果"],
          ] as Array<[BrainTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={tab === key ? "is-active" : ""}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="brain-body">
        <div className="brain-main">
          {tab === "execution" && (
            <div className="brain-execution">
              <div className="brain-execution-toolbar">
                <span className="brain-live-dot" />
                <b>{runHeadline}</b>
                <small>{runDetail}</small>
                <div className="brain-execution-meta">
                  <span>
                    当前执行者：<b>{brainRunActive ? "小逻" : current ? current.title : "未开始"}</b>
                  </span>
                  <span>
                    待审批：<b>{os.runState === "awaiting_confirmation" ? 1 : 0}</b>
                  </span>
                  <button type="button" onClick={onOpenRuns}>
                    运行与日志 →
                  </button>
                </div>
              </div>

              <div className="brain-graph" role="list" aria-label="任务图">
                {graphColumns.length ? (
                  graphColumns.map((column, columnIndex) => (
                    <div className="brain-graph-column" key={`column-${columnIndex}`}>
                      {column.map((node) => {
                        const Icon = KIND_ICON[node.kind] ?? Bot;
                        const state = node.status;
                        return (
                          <button
                            type="button"
                            role="listitem"
                            key={node.id}
                            className={`brain-node is-${state}`}
                            onClick={node.onClick}
                            disabled={!node.onClick}
                            style={node.onClick ? undefined : { cursor: "default" }}
                          >
                            <span className="brain-node-icon">
                              {state === "running" ? (
                                <LoaderCircle className="spin" size={17} />
                              ) : state === "succeeded" ? (
                                <Check size={17} />
                              ) : state === "failed" ? (
                                <CircleAlert size={17} />
                              ) : (
                                <Icon size={17} />
                              )}
                            </span>
                            <span className="brain-node-copy">
                              <b>{node.title}</b>
                              <small>{node.subtitle}</small>
                            </span>
                            <span className={`brain-node-state is-${state}`}>
                              {STATUS_LABEL[state] ?? state}
                            </span>
                          </button>
                        );
                      })}
                      {columnIndex < graphColumns.length - 1 && (
                        <span className="brain-graph-link" aria-hidden="true">
                          <ArrowRight size={15} />
                        </span>
                      )}
                    </div>
                  ))
                ) : (
                  <div
                    role="listitem"
                    style={{
                      width: "100%",
                      minHeight: 150,
                      display: "grid",
                      placeItems: "center",
                      border: "1px dashed #e9e9f0",
                      borderRadius: 12,
                      background: "#fafafb",
                      color: "#8a8f98",
                      fontSize: 13,
                      textAlign: "center",
                      padding: 20,
                    }}
                  >
                    <span>
                      <b style={{ display: "block", color: "#726f80", marginBottom: 4 }}>
                        暂无任务图
                      </b>
                      当前任务还没有产生可展示的执行步骤。
                    </span>
                  </div>
                )}
              </div>

              <div className="brain-bottom-cards">
                <DceGapCard
                  defaultTask={
                    (brainRunActive ? brainRun?.goal : os.plan?.goal) ||
                    os.nodes.find((node) => node.prompt)?.prompt ||
                    ""
                  }
                  onNavigate={onNavigate}
                />

                <section className="brain-library-card">
                  <header>
                    <div>
                      <span className="eyebrow">CAPABILITY LIBRARY</span>
                      <h3>我的能力库</h3>
                    </div>
                    <button type="button" onClick={() => onNavigate("capabilities")}>
                      管理全部 <ArrowRight size={14} />
                    </button>
                  </header>
                  <div className="brain-library-stats">
                    <span><b>{agents.length}</b> Agent</span>
                    <span><b>{skills.length}</b> Skill</span>
                    <span><b>{plugins}</b> Plugin</span>
                  </div>
                  <div className="brain-library-list">
                    {os.capabilities.slice(0, 3).map((capability) => (
                      <button
                        type="button"
                        key={capability.id}
                        onClick={() => onNavigate("capabilities")}
                      >
                        <span className="brain-library-icon">
                          {capability.category === "Agent" ? (
                            <Bot size={16} />
                          ) : capability.category === "插件" ? (
                            <AppWindow size={16} />
                          ) : (
                            <Blocks size={16} />
                          )}
                        </span>
                        <span>
                          <b>{capability.title}</b>
                          <small>{capability.category} · v{capability.packageVersion || "1.0"}</small>
                        </span>
                        <em className={capability.enabled ? "is-on" : ""}>
                          {capability.enabled ? "可用" : "停用"}
                        </em>
                      </button>
                    ))}
                    {!os.capabilities.length && <p className="brain-empty">还没有已注册能力。</p>}
                  </div>
                </section>
              </div>
            </div>
          )}

          {tab === "detail" && (
            <div className="brain-detail-grid">
              <article>
                <span>当前任务</span>
                <b>{activeCanvas?.title || "未选择任务"}</b>
                <small>
                  {brainRunActive
                    ? `${brainSteps.length} 个步骤 · ${runArtifacts.length} 个产物`
                    : `${os.nodes.length} 个节点 · ${os.edges.length} 条依赖`}
                </small>
              </article>
              <article>
                <span>执行状态</span>
                <b>{brainRunActive ? brainRun?.statusLabel : running ? "执行中" : succeeded ? "已就绪" : "待开始"}</b>
                <small>{succeeded} 完成 / {running} 运行 / {failed} 失败</small>
              </article>
              <article>
                <span>能力库总量</span>
                <b>{os.capabilities.length} 项能力</b>
                <small>全库 {agents.length} Agent · {skills.length} Skill</small>
                <small>本次使用 {brainRunActive ? 1 : 0} Agent · {usedSkillCount} Skill</small>
              </article>
              <article>
                <span>数据来源</span>
                <b>{brainRunActive ? "小逻运行记录" : "画布任务图"}</b>
                <small>{brainRunActive ? "与右侧对话同源" : `项目 ${os.projectName || "默认项目"}`}</small>
              </article>
            </div>
          )}

          {tab === "logs" && (
            <div className="brain-log-list">
              {runEvents.map((event) => (
                <article key={event.id}>
                  <span className="brain-log-dot" />
                  <div>
                    <b>{event.label}</b>
                    <small>
                      {event.tool || "执行事件"}
                      {event.target ? ` · ${event.target}` : ""}
                    </small>
                  </div>
                  <time>
                    {new Date(event.createdAt).toLocaleTimeString("zh-CN", {
                      hour12: false,
                    })}
                  </time>
                </article>
              ))}
              {!runEvents.length && (
                <div className="brain-empty-state">
                  <Blocks size={20} />
                  <b>{brainRunActive ? "本次任务暂无执行日志" : "还没有执行日志"}</b>
                  <p>任务开始运行后，小逻的技能、写入、审查、预览和交付事件会显示在这里。</p>
                </div>
              )}
            </div>
          )}

          {tab === "outputs" && (
            <div className="brain-output-grid">
              {brainRunActive ? (
                <>
                  {runArtifacts.map((artifact) => (
                    <article key={artifact.id}>
                      <header>
                        <b>{artifact.title}</b>
                        <small>
                          {artifact.kind === "delivery"
                            ? "交付"
                            : artifact.kind === "code"
                              ? "代码"
                              : artifact.kind === "preview"
                                ? "预览"
                                : "媒体"}
                        </small>
                      </header>
                      {artifact.detail ? <p>{artifact.detail}</p> : null}
                      {artifact.path ? (
                        <code
                          style={{
                            display: "block",
                            marginTop: 8,
                            padding: "5px 8px",
                            borderRadius: 6,
                            background: "#fffbeb",
                            color: "#b45309",
                            fontSize: 11,
                            wordBreak: "break-all",
                          }}
                        >
                          {artifact.path}
                        </code>
                      ) : null}
                    </article>
                  ))}
                  {runSummary ? (
                    <article>
                      <header>
                        <b>最终答复</b>
                        <small>小逻</small>
                      </header>
                      <p style={{ whiteSpace: "pre-wrap" }}>{runSummary}</p>
                    </article>
                  ) : null}
                  {!outputCount ? (
                    <div className="brain-empty-state">
                      <AppWindow size={20} />
                      <b>本次任务没有登记产物</b>
                      <p>只有对话里的文字，没有可归档的代码、预览或交付包。</p>
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  {os.nodes.filter((node) => node.result).slice(0, 8).map((node) => (
                    <article key={node.id}>
                      <header><b>{node.title}</b><small>{STATUS_LABEL[node.status]}</small></header>
                      <p>{node.result}</p>
                    </article>
                  ))}
                  {!os.nodes.some((node) => node.result) && (
                    <div className="brain-empty-state">
                      <AppWindow size={20} />
                      <b>还没有产出结果</b>
                      <p>节点执行完成后，文本、图片和文件会汇总到这里。</p>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <aside className={"brain-rail" + (collapsed ? " is-collapsed" : "")}>
          <button
            type="button"
            className="brain-rail-collapse"
            onClick={toggleRail}
            aria-label="收起对话器"
            title="收起对话器"
          >
            <MessageSquare size={14} />
          </button>
          <div
            className="brain-rail-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖拽调整右侧区域宽度"
            title="拖拽调整右侧区域宽度"
            onPointerDown={startRailResize}
            onPointerMove={moveRailResize}
            onPointerUp={endRailResize}
            onPointerCancel={endRailResize}
            onDoubleClick={() => onRailResize(400)}
          />
          <IntentConsole
              messages={os.messages}
              plan={os.plan}
              isPlanning={os.isPlanning}
              isQuickAnswering={os.isQuickAnswering}
              runState={os.runState}
              planApplied={os.planApplied}
              capabilities={os.capabilities}
              models={os.models}
              canvasAssets={[]}
              nodes={os.nodes}
              canvasId={os.activeCanvasId}
              conversationId={os.conversationId}
              workspaceId={os.workspaceId}
              projectId={os.projectId}
              projectName={os.projectName}
              onSubmit={os.submitIntent}
              onQuickAnswer={os.submitQuickAnswer}
              onGenerate={os.generateDirectly}
              onGenerateMedia={os.generateForBrain}
              onRunSnapshot={handleRunSnapshot}
              onUploadAttachments={os.uploadIntentAttachments}
              onConfirmPlan={os.confirmPlan}
              onUpdatePlan={os.updatePlan}
              onRejectPlan={os.rejectPlan}
              onStart={os.startRun}
              onPause={os.pauseRun}
              onCancel={os.cancelRun}
              onDeleteConversation={os.deleteConversation}
              activeConversationId={os.conversationId}
              conversationHistory={os.conversationHistory}
              onFetchHistory={os.fetchConversationHistory}
              onRestoreConversation={os.restoreConversation}
              onRenameConversation={os.renameConversation}
            />
        </aside>

        {collapsed ? (
          <button
            type="button"
            className="brain-rail-expand"
            onClick={toggleRail}
            aria-label="展开对话器"
            title="展开对话器"
          >
            <MessageSquare size={15} />
          </button>
        ) : null}
      </div>
    </section>
  );
}
