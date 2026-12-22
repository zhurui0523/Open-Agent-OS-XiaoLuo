"use client";

import {
  AppWindow,
  ArrowRight,
  Blocks,
  Bot,
  LoaderCircle,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import type { IntentOSController } from "../hooks/use-intent-os";
import type { AppView } from "../types";

interface AgentItem {
  packageId: string;
  name: string;
  version?: string;
  description?: string;
  enabled?: boolean;
  lifecycle?: string;
}

interface SkillItem {
  name: string;
  description: string;
  version?: string;
}

interface AppItem {
  id: string;
  name: string;
  version?: string;
  description?: string;
  installed?: boolean;
  status?: string;
  source?: string;
}

interface RegistryPackage {
  id?: string;
  name?: string;
  description?: string;
  version?: string;
  packageType?: string;
  lifecycleState?: string;
  enabled?: boolean;
  accessScope?: string;
}

interface WorkspaceFsEntry {
  path?: string;
  isDir?: boolean;
}

const APP_STATUS_LABELS: Record<string, string> = {
  installed: "已安装",
  starting: "启动中",
  running: "运行中",
  stopped: "已停止",
  crashed: "已崩溃",
  updating: "更新中",
  not_installed: "未安装",
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  const payload = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  return payload;
}

export function AbilityCollectionView({
  os,
  onNavigate,
}: {
  os: IntentOSController;
  onNavigate: (view: AppView) => void;
}) {
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [apps, setApps] = useState<AppItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!os.workspaceId) return;
    setLoading(true);
    setError("");
    const workspaceQuery = `workspaceId=${encodeURIComponent(os.workspaceId)}`;

    const results = await Promise.allSettled([
      fetchJson<{ agents?: AgentItem[] }>(`/api/v2/agents?${workspaceQuery}`),
      fetchJson<{ packages?: RegistryPackage[] }>(
        `/api/v2/registry?${workspaceQuery}`,
      ),
      fetchJson<{ apps?: AppItem[] }>(`/api/v2/apps?${workspaceQuery}`),
      fetchJson<{ entries?: WorkspaceFsEntry[] }>("/api/v2/brain/fs", {
        method: "POST",
        body: JSON.stringify({ action: "list", path: "skills", mode: "default" }),
      }),
    ]);

    const [agentsResult, registryResult, appsResult, fsResult] = results;
    if (results.every((result) => result.status === "rejected")) {
      const first = results[0];
      setError(
        first.status === "rejected" && first.reason instanceof Error
          ? first.reason.message
          : "已安装能力读取失败",
      );
      setLoading(false);
      return;
    }

    setAgents(
      agentsResult.status === "fulfilled"
        ? (agentsResult.value.agents ?? []).filter((item) => Boolean(item?.name))
        : [],
    );

    const skillMap = new Map<string, SkillItem>();
    if (registryResult.status === "fulfilled") {
      for (const pkg of registryResult.value.packages ?? []) {
        if (
          pkg.packageType !== "skill" ||
          !pkg.name ||
          pkg.lifecycleState === "uninstalled"
        ) {
          continue;
        }
        skillMap.set(pkg.name, {
          name: pkg.name,
          description: pkg.description ?? "",
          version: pkg.version,
        });
      }
    }
    if (fsResult.status === "fulfilled") {
      for (const entry of fsResult.value.entries ?? []) {
        if (!entry.isDir) continue;
        const name = String(entry.path ?? "").split("/").pop()?.trim();
        if (!name || skillMap.has(name)) continue;
        skillMap.set(name, {
          name,
          description: "",
        });
      }
    }
    setSkills(
      [...skillMap.values()].sort((left, right) =>
        left.name.localeCompare(right.name, "zh-CN"),
      ),
    );

    setApps(
      appsResult.status === "fulfilled"
        ? (appsResult.value.apps ?? []).filter(
            (item) => Boolean(item?.name) && item.installed !== false,
          )
        : [],
    );
    setLoading(false);
  }, [os.workspaceId]);

  useEffect(() => {
    void load();
    const onRegistryChanged = () => void load();
    window.addEventListener("xiaoluo:registry-changed", onRegistryChanged);
    return () => {
      window.removeEventListener("xiaoluo:registry-changed", onRegistryChanged);
    };
  }, [load]);

  return (
    <section className="os-section ability-collection" aria-label="能力">
      <div className="ability-metric-row" aria-label="已安装能力统计">
        <AbilityMetric
          icon={Bot}
          label="智能体"
          value={loading ? "…" : agents.length}
        />
        <AbilityMetric
          icon={Blocks}
          label="技能"
          value={loading ? "…" : skills.length}
        />
        <AbilityMetric
          icon={AppWindow}
          label="应用"
          value={loading ? "…" : apps.length}
        />
      </div>

      {error ? (
        <div className="registry-banner is-error" role="status">
          <span>{error}</span>
          <button type="button" onClick={() => void load()}>
            重试
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="ability-loading">
          <LoaderCircle size={18} className="spin" />
          正在读取已安装能力…
        </div>
      ) : (
        <div className="ability-groups">
          <AbilityGroup
            icon={Bot}
            title="智能体"
            count={agents.length}
            actionLabel="管理智能体"
            onAction={() => onNavigate("agents")}
          >
            {agents.length ? (
              <ul className="ability-list">
                {agents.map((agent) => (
                  <li className="ability-row" key={agent.packageId || agent.name}>
                    <div className="ability-row-main">
                      <div className="ability-row-title">
                        <b>{agent.name}</b>
                        {agent.version ? (
                          <span className="eyebrow">v{agent.version}</span>
                        ) : null}
                        <em className={agent.enabled === false ? "" : "is-on"}>
                          {agent.enabled === false ? "已停用" : "已启用"}
                        </em>
                      </div>
                      <p>{agent.description || "暂无描述"}</p>
                    </div>
                    {agent.lifecycle ? (
                      <span className="ability-row-meta">{agent.lifecycle}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ability-empty">还没有已安装的智能体。</p>
            )}
          </AbilityGroup>

          <AbilityGroup
            icon={Blocks}
            title="技能"
            count={skills.length}
            actionLabel="管理技能"
            onAction={() => onNavigate("capabilities")}
          >
            {skills.length ? (
              <ul className="ability-list">
                {skills.map((skill) => (
                  <li className="ability-row" key={skill.name}>
                    <div className="ability-row-main">
                      <div className="ability-row-title">
                        <b>{skill.name}</b>
                        {skill.version ? (
                          <span className="eyebrow">v{skill.version}</span>
                        ) : null}
                      </div>
                      <p>{skill.description || "暂无描述"}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ability-empty">还没有已安装的技能。</p>
            )}
          </AbilityGroup>

          <AbilityGroup
            icon={AppWindow}
            title="应用"
            count={apps.length}
            actionLabel="管理应用"
            onAction={() => onNavigate("apps")}
          >
            {apps.length ? (
              <ul className="ability-list">
                {apps.map((app) => (
                  <li className="ability-row" key={app.id || app.name}>
                    <div className="ability-row-main">
                      <div className="ability-row-title">
                        <b>{app.name}</b>
                        {app.version ? (
                          <span className="eyebrow">v{app.version}</span>
                        ) : null}
                        <em className={app.status === "running" ? "is-on" : ""}>
                          {APP_STATUS_LABELS[app.status ?? ""] ?? "已安装"}
                        </em>
                      </div>
                      <p>{app.description || "暂无描述"}</p>
                    </div>
                    <span className="ability-row-meta">
                      {app.source === "builtin" ? "内置" : "Package"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ability-empty">还没有已安装的应用。</p>
            )}
          </AbilityGroup>
        </div>
      )}
    </section>
  );
}

function AbilityMetric({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon;
  label: string;
  value: number | string;
}) {
  return (
    <article className="os-metric">
      <span>
        <Icon size={17} />
      </span>
      <div>
        <small>{label}</small>
        <b>{value}</b>
        <em>已安装</em>
      </div>
    </article>
  );
}

function AbilityGroup({
  icon: Icon,
  title,
  count,
  actionLabel,
  onAction,
  children,
}: {
  icon: LucideIcon;
  title: string;
  count: number;
  actionLabel: string;
  onAction: () => void;
  children: ReactNode;
}) {
  return (
    <section className="ability-group" aria-label={title}>
      <header className="ability-group-header">
        <div className="ability-group-title">
          <span className="ability-group-icon">
            <Icon size={16} />
          </span>
          <h2>{title}</h2>
          <span className="ability-count">{count}</span>
        </div>
        <button type="button" className="ability-group-action" onClick={onAction}>
          {actionLabel}
          <ArrowRight size={13} />
        </button>
      </header>
      {children}
    </section>
  );
}