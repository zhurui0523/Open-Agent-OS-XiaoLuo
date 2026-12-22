"use client";

import {
  AppWindow,
  ArrowRight,
  Blocks,
  Bot,
  Boxes,
  Check,
  Code2,
  FileStack,
  GitBranch,
  Layers3,
  PackageCheck,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { IntentOSController } from "../hooks/use-intent-os";
import type { AppView } from "../types";
import { AgentCenterPanel } from "./agent-center-panel";
import { AppCenterPanel } from "./app-center-panel";
import { FactoryCenterPanel } from "./factory-center-panel";

type SectionMode = "agents" | "apps" | "factory" | "developer";

const SECTION_COPY: Record<
  SectionMode,
  { eyebrow: string; title: string; description: string; action: string }
> = {
  agents: {
    eyebrow: "AGENT RUNTIME",
    title: "智能体",
    description: "管理专业智能体、角色分工与协作关系；需要新的智能体，直接在对话里描述需求或把当前任务沉淀为 Agent。",
    action: "从当前任务创建",
  },
  apps: {
    eyebrow: "AI NATIVE APP RUNTIME",
    title: "应用",
    description: "发现、安装和运行专业应用；应用可以独立使用，也可以被 Agent 通过标准接口调用。",
    action: "管理组件",
  },
  factory: {
    eyebrow: "CREATION FACTORY",
    title: "创建工厂",
    description: "把能力缺口变成可验证的新能力：生成、隔离构建、测试、审批、注册、回滚。",
    action: "从当前任务开始",
  },
  developer: {
    eyebrow: "DEVELOPER CENTER",
    title: "开发者中心",
    description: "查看 Manifest、注册表、测试基线与发布状态；第三方能力从这里接入 OS。",
    action: "打开 Skill 中心",
  },
};

export function OsSectionView({
  mode,
  os,
  onNavigate,
}: {
  mode: SectionMode;
  os: IntentOSController;
  onNavigate: (view: AppView) => void;
}) {
  const copy = SECTION_COPY[mode];
  const agents = os.capabilities.filter((item) => item.category === "Agent");
  const skills = os.capabilities.filter((item) => item.category === "SKILL");
  const workflows = os.capabilities.filter((item) => item.category === "Workflow");
  const pluginCapabilities = os.capabilities.filter((item) => item.category === "插件");
  const installed = os.packages;
  const enabled = installed.filter((item) => item.enabled);

  function primaryAction() {
    if (mode === "agents") onNavigate("factory");
    else if (mode === "apps") onNavigate("capabilities");
    else if (mode === "factory") onNavigate("canvas");
    else onNavigate("capabilities");
  }

  return (
    <section className={`os-section os-section-${mode}`} aria-label={copy.title}>
      {mode !== "factory" && (
        <header className="os-section-header">
          <div>
            <span className="eyebrow">{copy.eyebrow}</span>
            <h1>{copy.title}</h1>
            <p>{copy.description}</p>
          </div>
          {mode !== "agents" && (
            <button type="button" className="primary-button" onClick={primaryAction}>
              <Sparkles size={15} /> {copy.action}
            </button>
          )}
        </header>
      )}

      {mode === "agents" && (
        <AgentCenterPanel
          workspaceId={os.workspaceId}
          onNavigate={(view) => onNavigate(view as AppView)}
        />
      )}

      {mode === "apps" && (
        <AppCenterPanel workspaceId={os.workspaceId} />
      )}

      {mode === "factory" && (
        <>
          <FactoryCenterPanel
            workspaceId={os.workspaceId}
            onPublished={() => void os.refreshRegistry()}
          />

          <div className="os-card-grid os-factory-grid">
            {(
              [
                ["Agent Factory", "职责、Manifest、指令、能力绑定、测试与注册", Bot],
                ["Skill Factory", "专业方法、输入输出 Schema、执行规则与验收", Blocks],
                ["Plugin Factory", "Tool 节点、权限声明与 Package 安装", Boxes],
                ["App Factory", "App 协议、数据隔离、AppAPI、事件与启动", AppWindow],
                ["Workflow Factory", "步骤、检查点、重试与发布门禁", GitBranch],
              ] as Array<[string, string, typeof Bot]>
            ).map(([title, description, Icon]) => (
              <article className="os-factory-card" key={title as string}>
                <span className="os-card-icon"><Icon size={19} /></span>
                <b>{title as string}</b>
                <p>{description as string}</p>
                <footer><em className="is-good">已接入</em></footer>
              </article>
            ))}
          </div>

          <div className="os-note-card">
            <ShieldCheck size={17} />
            <div>
              <b>工厂产物统一进入 Registry</b>
              <p>五类工厂共用 Package 安装链路和能力注册表；失败构建隔离在独立目录与子进程，发布后可回滚。</p>
            </div>
            <button type="button" onClick={() => onNavigate("capabilities")}>查看 Skill 中心 <ArrowRight size={14} /></button>
          </div>
        </>
      )}

      {mode === "developer" && (
        <>
          <div className="os-metric-row">
            <Metric icon={Code2} label="Registry 能力" value={os.capabilities.length} hint="已注册" />
            <Metric icon={PackageCheck} label="组件包" value={installed.length} hint="已安装" />
            <Metric icon={FileStack} label="注册事件" value={os.registryEvents.length} hint="最近记录" />
            <Metric icon={Check} label="构建状态" value={os.registryStatus === "ready" ? "正常" : os.registryStatus || "—"} hint="Registry" />
          </div>

          <div className="os-dev-grid">
            <article className="os-dev-card">
              <header><span className="eyebrow">MANIFEST</span><h3>统一能力描述</h3></header>
              <p>Agent、Skill、Plugin、App 需要统一 Manifest：版本、能力、权限、依赖和生命周期。</p>
              <dl>
                <div><dt>Manifest v0.1</dt><dd className="is-good">已接入</dd></div>
                <div><dt>统一 Registry</dt><dd className="is-good">已运行</dd></div>
                <div><dt>权限声明</dt><dd>部分覆盖</dd></div>
              </dl>
            </article>

            <article className="os-dev-card">
              <header><span className="eyebrow">QUALITY GATE</span><h3>测试与发布</h3></header>
              <p>构建、测试、门禁、覆盖率与回归基线决定一个能力能否进入 Registry。</p>
              <dl>
                <div><dt>构建</dt><dd className="is-good">通过</dd></div>
                <div><dt>测试基线</dt><dd>持续补齐</dd></div>
                <div><dt>覆盖率门槛</dt><dd>待收口</dd></div>
              </dl>
              <button type="button" onClick={() => onNavigate("tasks")}>查看运行与日志 <ArrowRight size={14} /></button>
            </article>

            <article className="os-dev-card">
              <header><span className="eyebrow">SDK & PROTOCOL</span><h3>对外接入</h3></header>
              <p>第三方按协议接入，不改内核；能力可版本化、依赖检查、禁用和回滚。</p>
              <dl>
                <div><dt>Agent Protocol</dt><dd className="is-good">已接 Kernel Run</dd></div>
                <div><dt>Tool Protocol</dt><dd className="is-good">已接 Adapter</dd></div>
                <div><dt>App Protocol</dt><dd>部分</dd></div>
              </dl>
            </article>
          </div>

          <div className="os-note-card">
            <ShieldCheck size={17} />
            <div>
              <b>开发者下一步</b>
              <p>Manifest v0.1 与统一 Registry 已接入；下一步补齐 SDK 版本矩阵、权限审批和 App Protocol 的完整契约。</p>
            </div>
            <button type="button" onClick={() => onNavigate("capabilities")}>查看 Skill 中心 <ArrowRight size={14} /></button>
          </div>
        </>
      )}
    </section>
  );
}

function Metric({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Bot;
  label: string;
  value: number | string;
  hint: string;
}) {
  return (
    <article className="os-metric">
      <span><Icon size={17} /></span>
      <div><small>{label}</small><b>{value}</b><em>{hint}</em></div>
    </article>
  );
}
