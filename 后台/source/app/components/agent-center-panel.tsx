"use client";

import { Bot, LoaderCircle, Play, Power, Square, Trash2, WandSparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAppDialog } from "./app-dialog";
import { HubAvail, HubSpecs, HubStatusBox } from "./hub-card-parts";

interface AgentSummary {
  packageId: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  lifecycle: string;
  health: string;
  trust: string;
  capabilityId: string | null;
  capabilityKey: string | null;
  instructions: string;
  modelId: string | null;
  skillCapabilityId: string | null;
  createdAt?: string | null;
  updatedAt: string | null;
}

interface RunView {
  runId: string;
  status: string;
  tasks: Array<{ nodeId: string; status: string; error?: string | null }>;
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

export function AgentCenterPanel({
  workspaceId,
  onNavigate,
}: {
  workspaceId: string;
  onNavigate: (view: "canvas" | "capabilities" | "factory" | "developer") => void;
}) {
  const dialog = useAppDialog();
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [runByAgent, setRunByAgent] = useState<Record<string, RunView>>({});

  async function load() {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const workspaceQuery = encodeURIComponent(workspaceId);
      const payload = await jsonRequest<{ agents: AgentSummary[] }>(
        `/api/v2/agents?workspaceId=${workspaceQuery}`,
      );
      setAgents(payload.agents ?? []);
    } catch (error) {
      await dialog.alert(
        error instanceof Error ? error.message : "Agent 列表读取失败",
        { title: "Agent 中心", tone: "warning" },
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  useEffect(() => {
    const onRegistryChanged = () => void load();
    window.addEventListener("xiaoluo:registry-changed", onRegistryChanged);
    return () => window.removeEventListener("xiaoluo:registry-changed", onRegistryChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  async function toggle(agent: AgentSummary) {
    setBusy(agent.packageId);
    try {
      const payload = await jsonRequest<{ agent: AgentSummary }>(
        `/api/v2/agents/${encodeURIComponent(agent.packageId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            workspaceId,
            action: agent.enabled ? "stop" : "start",
          }),
        },
      );
      setAgents((current) =>
        current.map((item) =>
          item.packageId === agent.packageId ? payload.agent : item,
        ),
      );
    } catch (error) {
      await dialog.alert(
        error instanceof Error ? error.message : "Agent 状态切换失败",
        { title: "Agent 运行状态", tone: "danger" },
      );
    } finally {
      setBusy("");
    }
  }

  async function run(agent: AgentSummary) {
    const task = await dialog.prompt("这次要它做什么？", {
      title: `运行 ${agent.name}`,
      inputLabel: "任务",
      placeholder: "例如：为 40x30x20 的盒子生成参数化建模步骤",
      confirmText: "运行",
    });
    if (!task?.trim()) return;
    setBusy(`run:${agent.packageId}`);
    try {
      const payload = await jsonRequest<{ runId: string; status: string }>(
        `/api/v2/agents/${encodeURIComponent(agent.packageId)}/run`,
        {
          method: "POST",
          body: JSON.stringify({ workspaceId, task: task.trim() }),
        },
      );
      setRunByAgent((current) => ({
        ...current,
        [agent.packageId]: {
          runId: payload.runId,
          status: payload.status,
          tasks: [],
        },
      }));
    } catch (error) {
      await dialog.alert(
        error instanceof Error ? error.message : "Agent 启动失败",
        { title: "运行 Agent", tone: "danger" },
      );
    } finally {
      setBusy("");
    }
  }

  async function uninstallAgent(agent: AgentSummary) {
    const confirmed = await dialog.confirm(
      `确认卸载智能体“${agent.name}”？卸载后它会从已安装智能体列表中移除，相关能力也不再可用。`,
      { title: "卸载智能体", confirmText: "确认卸载", tone: "danger" },
    );
    if (!confirmed) return;
    setBusy(`remove:${agent.packageId}`);
    try {
      await jsonRequest(
        `/api/v2/packages?id=${encodeURIComponent(agent.packageId)}&workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" },
      );
      setAgents((current) =>
        current.filter((item) => item.packageId !== agent.packageId),
      );
    } catch (error) {
      await dialog.alert(
        error instanceof Error ? error.message : "智能体卸载失败",
        { title: "卸载智能体", tone: "danger" },
      );
    } finally {
      setBusy("");
    }
  }

  const activeRunIds = useMemo(
    () =>
      Object.values(runByAgent)
        .filter((run) =>
          ["queued", "running", "waiting", "paused"].includes(run.status),
        )
        .map((run) => run.runId),
    [runByAgent],
  );

  useEffect(() => {
    if (!activeRunIds.length) return;
    const timer = window.setInterval(async () => {
      const updates = await Promise.all(
        activeRunIds.map(async (runId) => {
          try {
            const payload = await jsonRequest<{
              run: { id: string; status: string };
              tasks: Array<{ nodeId: string; status: string; error?: string | null }>;
            }>(`/api/v2/kernel/runs?runId=${encodeURIComponent(runId)}`);
            return [runId, payload] as const;
          } catch {
            return null;
          }
        }),
      );
      setRunByAgent((current) => {
        const next = { ...current };
        for (const update of updates) {
          if (!update) continue;
          const [runId, payload] = update;
          const agentId = Object.keys(next).find(
            (key) => next[key].runId === runId,
          );
          if (!agentId) continue;
          next[agentId] = {
            runId,
            status: payload.run.status,
            tasks: payload.tasks,
          };
        }
        return next;
      });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [activeRunIds]);

  return (
    <div className="agent-center-panel">
      <div className="os-metric-row">
        <div className="os-metric">
          <span><Bot size={17} /></span>
          <div><small>注册 Agent</small><b>{agents.length}</b><em>Runtime</em></div>
        </div>
        <div className="os-metric">
          <span><Power size={17} /></span>
          <div><small>已启动</small><b>{agents.filter((agent) => agent.enabled).length}</b><em>Enabled</em></div>
        </div>
        <div className="os-metric">
          <span><Play size={17} /></span>
          <div><small>运行中</small><b>{activeRunIds.length}</b><em>Kernel Run</em></div>
        </div>
      </div>

      <div className="os-card-grid">
        {agents.map((agent) => {
          const runView = runByAgent[agent.packageId];
          const healthOk = agent.enabled && !/fail|error|unhealthy|down/i.test(agent.health || "");
          return (
            <article className="os-agent-card hub-ml-card" key={agent.packageId}>
              <header className="hub-card-head">
                <span className="hub-card-icon"><Bot size={20} /></span>
                <div className="hub-card-title">
                  <h3>{agent.name}</h3>
                  <small>Agent · v{agent.version}</small>
                </div>
              </header>
              <HubStatusBox
                rows={[
                  {
                    label: "运行状态",
                    value: agent.enabled ? "已启动" : "已停止",
                    tone: agent.enabled ? "ok" : "off",
                  },
                  {
                    label: "健康状态",
                    value: agent.health || "未知",
                    tone: healthOk ? "ok" : agent.enabled ? "warn" : "off",
                  },
                ]}
              />
              <p className="hub-desc">{agent.description || "暂无职责说明"}</p>
              <div className="workflow-card-tags hub-tags">
                <span>Agent Runtime</span>
                <span>{agent.trust || "unverified"}</span>
                {agent.modelId ? <span>{agent.modelId}</span> : null}
              </div>
              <HubSpecs
                rows={[
                  ["版本", `v${agent.version}`],
                  ["生命周期", agent.lifecycle || "未标注"],
                  ["模型", agent.modelId || "未绑定"],
                  ["技能", agent.skillCapabilityId ? "已绑定" : "未绑定"],
                ]}
              />
              {runView ? (
                <div className="hub-card-feedback">
                  运行 {runView.runId.slice(-8)} · {runView.status}
                  {runView.tasks[0]?.status ? ` · 节点 ${runView.tasks[0].status}` : ""}
                  {runView.tasks[0]?.error ? ` · ${runView.tasks[0].error}` : ""}
                </div>
              ) : null}
              <footer className="hub-card-foot">
                <HubAvail
                  tone={agent.enabled ? "ok" : "off"}
                  label={agent.enabled ? "可运行" : "已停止"}
                />
                <div className="hub-card-actions">
                  <button
                    type="button"
                    className={agent.enabled ? "hub-action is-danger" : "hub-action is-primary"}
                    onClick={() => void toggle(agent)}
                    disabled={busy === agent.packageId}
                  >
                    {busy === agent.packageId ? <LoaderCircle className="spin" size={13} /> : agent.enabled ? <Square size={13} /> : <Play size={13} />}
                    {agent.enabled ? "停止" : "启动"}
                  </button>
                  <button
                    type="button"
                    className="hub-action"
                    onClick={() => void run(agent)}
                    disabled={!agent.enabled || busy === `run:${agent.packageId}`}
                  >
                    <WandSparkles size={13} /> 运行任务
                  </button>
                  <button
                    type="button"
                    className="hub-action"
                    onClick={() => onNavigate("capabilities")}
                  >
                    能力详情
                  </button>
                  <button
                    type="button"
                    className="hub-action is-danger"
                    onClick={() => void uninstallAgent(agent)}
                    disabled={busy === `remove:${agent.packageId}`}
                  >
                    {busy === `remove:${agent.packageId}` ? (
                      <LoaderCircle className="spin" size={13} />
                    ) : (
                      <Trash2 size={13} />
                    )}
                    卸载
                  </button>
                </div>
              </footer>
            </article>
          );
        })}
        {!agents.length && loading ? (
          <div className="os-empty-card">
            <LoaderCircle className="spin" size={22} />
            <b>正在读取 Agent Runtime</b>
            <p>Registry 与运行状态加载中。</p>
          </div>
        ) : null}
        {!agents.length && !loading ? (
          <div className="os-empty-card">
            <Bot size={22} />
            <b>还没有安装智能体</b>
            <p>在对话框中描述职责，或说“把当前任务沉淀成 Agent”，创建后会自动出现在这里。</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
