"use client";

import {
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import type { AppView } from "../types";

export type OsArea = "brain" | "canvas" | "result" | "plugins";

const AREA_ITEMS: Array<{
  area: OsArea;
  label: string;
}> = [
  { area: "canvas", label: "画布" },
  { area: "result", label: "工作台" },
  { area: "plugins", label: "插件台" },
  { area: "brain", label: "AI Brain" },
];

export function OsTopbar({
  onNavigate,
  sidebarCollapsed,
  onToggleSidebar,
  activeArea,
  onSelectArea,
  areasHidden = false,
}: {
  onNavigate: (view: AppView) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  activeArea: OsArea | null;
  onSelectArea: (area: OsArea) => void;
  areasHidden?: boolean;
}) {

  return (
    <header className={"os-topbar" + (areasHidden ? " is-areas-hidden" : "")}>
      <button
        type="button"
        className="os-icon-button os-sidebar-toggle"
        onClick={onToggleSidebar}
        title={sidebarCollapsed ? "展开左侧导航" : "收起左侧导航"}
        aria-label={sidebarCollapsed ? "展开左侧导航" : "收起左侧导航"}
      >
        {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
      </button>

      {!areasHidden && (
        <nav className="os-area-nav" aria-label="工作区功能导航">
          {AREA_ITEMS.map((item) => {
            return (
              <button
                key={item.area}
                type="button"
                className={"os-area-nav-item" + (activeArea === item.area ? " is-active" : "")}
                onClick={() => onSelectArea(item.area)}
                aria-pressed={activeArea === item.area}
              >
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
}
