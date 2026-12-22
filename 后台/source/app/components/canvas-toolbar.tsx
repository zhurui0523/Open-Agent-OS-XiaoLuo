"use client";

import {
  ListChecks,
  MousePointer2,
  Share2,
} from "lucide-react";
import type { AppView } from "../types";
import { IconButton } from "./icon-button";

interface CanvasToolbarProps {
  currentView: AppView;
  activeTool: string;
  onToolChange: (tool: string) => void;
  onToggleMultiSelect: () => void;
  onNavigate: (view: AppView) => void;
}

export function CanvasToolbar({
  currentView,
  activeTool,
  onToolChange,
  onToggleMultiSelect,
  onNavigate,
}: CanvasToolbarProps) {
  function chooseCanvasTool(tool: string) {
    onToolChange(tool);
    onNavigate("canvas");
  }

  function toggleMultiSelect() {
    onToggleMultiSelect();
    onNavigate("canvas");
  }

  return (
    <nav className="canvas-toolbar" aria-label="主导航">
      <IconButton
        label="选择工具"
        active={currentView === "canvas" && activeTool === "select"}
        onClick={() => chooseCanvasTool("select")}
      >
        <MousePointer2 size={18} />
      </IconButton>
      <IconButton
        label={activeTool === "multi-select" ? "退出多选" : "多选"}
        active={currentView === "canvas" && activeTool === "multi-select"}
        onClick={toggleMultiSelect}
      >
        <ListChecks size={18} />
      </IconButton>
      <span className="tool-separator" />
      <IconButton
        label="共享画布"
        onClick={() =>
          window.dispatchEvent(new CustomEvent("xiaoluo:share-canvas"))
        }
      >
        <Share2 size={18} />
      </IconButton>
    </nav>
  );
}
