"use client";

import {
  AppWindow,
  Blocks,
  Bot,
  Boxes,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import type { AppView, AccountUser } from "../types";
import type { IntentOSController } from "../hooks/use-intent-os";
import { AbilityCollectionView } from "./ability-collection-view";
import { CapabilitiesView } from "./capabilities-view";
import { OsSearchBox } from "./os-search-box";
import { OsSectionView } from "./os-section-view";

/** 集市并入「应用 → 发现」：同一批组件包不再分两个入口 */
type HubTab = "abilities" | "agents" | "skill" | "apps" | "workflows";

interface CapabilityHubViewProps {
  os: IntentOSController;
  user: AccountUser;
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  /** 内置应用（原型 / 导图）在插件台运行 */
  onRunBuiltinApp?: (tabId: string) => void;
}

const TABS: Array<{ key: HubTab; view: AppView; label: string; icon: LucideIcon }> = [
  { key: "abilities", view: "abilities", label: "能力", icon: Boxes },
  { key: "agents", view: "agents", label: "智能体", icon: Bot },
  { key: "skill", view: "capabilities", label: "技能", icon: Blocks },
  { key: "apps", view: "apps", label: "应用", icon: AppWindow },
  { key: "workflows", view: "workflows", label: "工作流", icon: Workflow },
];

function activeTab(view: AppView): HubTab {
  // 旧「集市」路由仍可用，落点是应用页的「发现」
  if (view === "marketplace") return "apps";
  if (view === "abilities") return "abilities";
  if (view === "agents" || view === "apps" || view === "workflows") {
    return view;
  }
  return "skill";
}

export function CapabilityHubView({
  os,
  user,
  activeView,
  onNavigate,
  onRunBuiltinApp,
}: CapabilityHubViewProps) {
  const active = activeTab(activeView);

  return (
    <div className="capability-hub">
      <div className="capability-hub-header">
        <nav className="capability-hub-tabs" aria-label="能力类型">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = tab.key === active;
            return (
              <button
                key={tab.key}
                type="button"
                className={isActive ? "is-active" : ""}
                aria-current={isActive ? "page" : undefined}
                onClick={() => onNavigate(tab.view)}
              >
                <Icon size={14} />
                {tab.label}
              </button>
            );
          })}
        </nav>
        <div className="capability-hub-search">
          <OsSearchBox workspaceId={os.workspaceId} />
        </div>
      </div>
      <div className="capability-hub-body">
        {active === "abilities" && (
          <AbilityCollectionView os={os} onNavigate={onNavigate} />
        )}
        {active === "agents" && (
          <OsSectionView mode="agents" os={os} onNavigate={onNavigate} />
        )}
        {active === "skill" && <CapabilitiesView os={os} user={user} />}
        {active === "apps" && (
          <CapabilitiesView
            key={activeView === "marketplace" ? "apps-discover" : "apps-installed"}
            os={os}
            user={user}
            initialCategory="plugin"
            initialSource={activeView === "marketplace" ? "discover" : "installed"}
            pluginOnly
            onRunBuiltinApp={onRunBuiltinApp}
          />
        )}
        {active === "workflows" && (
          <CapabilitiesView os={os} user={user} initialCategory="workflow" />
        )}
      </div>
    </div>
  );
}