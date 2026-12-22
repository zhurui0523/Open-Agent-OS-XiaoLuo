"use client";

import { PanelRightClose } from "lucide-react";

export type ConversationRailTab = "chat";

/**
 * 右侧对话器统一外壳：AI Brain 与画布使用同一套页签，避免两个入口出现两种“对话器”。
 */
export function ConversationRailTabs({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="brain-rail-collapse"
      onClick={onClose}
      title="收起右侧区域"
      aria-label="收起右侧区域"
    >
      <PanelRightClose size={14} />
    </button>
  );
}
