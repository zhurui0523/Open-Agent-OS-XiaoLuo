"use client";

import {
  Boxes,
  Brain,
  Cpu,
  Library,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Settings,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AppView } from "../types";
import { useAppDialog } from "./app-dialog";

const RECENT_PIN_STORAGE_KEY = "xiaoluo.recent-pins";
/** 最近任务最多置顶数量 */
const MAX_PINNED_TASKS = 10;

export type RecentConversation = {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  canvasId?: string;
  canvasTitle?: string;
  projectId?: string;
  projectName?: string;
};

export type OsNavItem = {
  view: AppView;
  label: string;
  hint: string;
  icon: typeof Brain;
};

const CAPABILITY_VIEWS = new Set<AppView>([
  "agents",
  "capabilities",
  "apps",
  "workflows",
  "marketplace",
]);

/** 全局能力 / 模型 / 文件 / 回收站页面不展示任务级的「最近工作任务」 */
const GLOBAL_LIBRARY_VIEWS = new Set<AppView>([
  ...CAPABILITY_VIEWS,
  "models",
  "assets",
  "trash",
]);

export const OS_NAV_ITEMS: OsNavItem[] = [
  {
    view: "capabilities",
    label: "能力库",
    hint: "智能体 · 技能 · 应用 · 工作流",
    icon: Boxes,
  },
  { view: "models", label: "模型广场", hint: "图像 · 视频 · 文本 · 音频", icon: Cpu },
  { view: "assets", label: "文件存储", hint: "素材 · 文件 · 产出", icon: Library },
  { view: "trash", label: "回收站", hint: "已删除 · 30 天后清理", icon: Trash2 },
];

export function OsSidebar({
  currentView,
  runningCount,
  systemActive,
  onNavigate,
  onOpenSettings,
  recentConversations = [],
  activeConversationId,
  historyCanvasId,
  onFetchHistory,
  onSelectConversation,
  onRenameConversation,
  onDeleteTask,
  onNewTask,
}: {
  currentView: AppView;
  runningCount: number;
  systemActive: boolean;
  onNavigate: (view: AppView) => void;
  onOpenSettings: () => void;
  recentConversations?: RecentConversation[];
  activeConversationId?: string;
  historyCanvasId?: string;
  onFetchHistory?: () => Promise<void>;
  onSelectConversation?: (conversation: RecentConversation) => void;
  onRenameConversation?: (id: string, title: string) => void | Promise<void>;
  onDeleteTask?: (conversation: RecentConversation) => void | Promise<void>;
  onNewTask?: () => void | Promise<void>;
}) {
  const dialog = useAppDialog();
  const [recentLoading, setRecentLoading] = useState(true);
  const [recentFailed, setRecentFailed] = useState(false);
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(RECENT_PIN_STORAGE_KEY) || "[]");
      const ids = Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : [];
      return new Set(ids.slice(0, MAX_PINNED_TASKS));
    } catch {
      return new Set();
    }
  });
  const [menu, setMenu] = useState<{ id: string; left: number; top: number } | null>(null);
  const [renamingId, setRenamingId] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);

  // 等画布准备好再拉历史，避免首屏 activeCanvasId 还是空值时白白失败
  useEffect(() => {
    if (!historyCanvasId || !onFetchHistory) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setRecentLoading(true);
    setRecentFailed(false);
    async function load(attempt: number) {
      try {
        await onFetchHistory?.();
        if (!cancelled) {
          setRecentLoading(false);
          setRecentFailed(false);
        }
      } catch {
        if (cancelled) return;
        if (attempt < 1) {
          retryTimer = setTimeout(() => void load(attempt + 1), 1200);
          return;
        }
        setRecentLoading(false);
        setRecentFailed(true);
      }
    }
    void load(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyCanvasId]);

  // 三点菜单：点空白、滚动或缩放都关掉，别浮在别处
  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        menuRef.current?.contains(target) ||
        (target as HTMLElement).closest?.(".os-recent-more")
      ) {
        return;
      }
      setMenu(null);
    };
    const closeOnMove = () => setMenu(null);
    document.addEventListener("mousedown", close);
    window.addEventListener("scroll", closeOnMove, true);
    window.addEventListener("resize", closeOnMove);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", closeOnMove, true);
      window.removeEventListener("resize", closeOnMove);
    };
  }, [menu]);

  const orderedConversations = useMemo(() => {
    const pinned = recentConversations.filter((conversation) => pinnedIds.has(conversation.id));
    const rest = recentConversations.filter((conversation) => !pinnedIds.has(conversation.id));
    return [...pinned, ...rest];
  }, [recentConversations, pinnedIds]);

  function savePinnedIds(next: Set<string>) {
    setPinnedIds(next);
    try {
      window.localStorage.setItem(RECENT_PIN_STORAGE_KEY, JSON.stringify([...next]));
    } catch (error) {
      // 隐私模式写不进去也不影响本次排序，只记录一下
      console.warn("最近对话置顶状态保存失败", error);
    }
  }

  async function togglePinned(id: string) {
    setMenu(null);
    const next = new Set(pinnedIds);
    if (next.has(id)) {
      next.delete(id);
      savePinnedIds(next);
      return;
    }
    const activePinned = recentConversations.filter((item) => next.has(item.id)).length;
    if (activePinned >= MAX_PINNED_TASKS) {
      await dialog.alert(
        `最多只能置顶 ${MAX_PINNED_TASKS} 个任务。请先取消一个已置顶任务的置顶，再置顶新的任务。`,
        { title: "置顶数量已达上限", tone: "warning", confirmText: "知道了" },
      );
      return;
    }
    next.add(id);
    savePinnedIds(next);
  }

  function startRename(conversation: RecentConversation) {
    setRenamingId(conversation.id);
    setRenameValue(conversation.title);
    setMenu(null);
  }

  function commitRename(id: string) {
    const title = renameValue.trim();
    if (title) void onRenameConversation?.(id, title);
    setRenamingId("");
    setRenameValue("");
  }

  async function handleDelete(conversation: RecentConversation) {
    setMenu(null);
    const confirmed = await dialog.confirm(
      `删除工作任务「${conversation.title}」？删除后 30 天内可恢复。`,
      {
        title: "删除工作任务",
        tone: "danger",
        confirmText: "删除",
        cancelText: "取消",
      },
    );
    if (!confirmed) return;
    try {
      await onDeleteTask?.(conversation);
    } catch (error) {
      await dialog.alert(
        error instanceof Error ? error.message : "删除工作任务失败",
        { title: "删除失败", tone: "warning" },
      );
    }
  }

  return (
    <aside className="os-sidebar" aria-label="open AI agent OS 主导航">
      {onNewTask && (
        <button
          type="button"
          className="os-new-task os-nav-item"
          title="新建工作任务"
          aria-label="新建工作任务"
          onClick={() => void onNewTask()}
        >
          <span className="os-nav-icon">
            <Plus size={18} />
          </span>
          <span className="os-nav-copy">
            <b>新建工作任务</b>
            <small>任务 · 画布 · 对话</small>
          </span>
        </button>
      )}

      <nav className="os-nav">
        {OS_NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active =
            item.view === "capabilities"
              ? CAPABILITY_VIEWS.has(currentView)
              : currentView === item.view;
          return (
            <button
              key={item.view}
              type="button"
              className={"os-nav-item" + (active ? " is-active" : "")}
              onClick={() => onNavigate(item.view)}
              title={item.label}
            >
              <span className="os-nav-icon">
                <Icon size={18} />
              </span>
              <span className="os-nav-copy">
                <b>{item.label}</b>
                <small>{item.hint}</small>
              </span>
              {item.view === "tasks" && runningCount > 0 && (
                <span className="os-nav-badge">{runningCount}</span>
              )}
            </button>
          );
        })}
      </nav>

      <section className="os-recent" aria-label="最近对话">
          <header className="os-recent-header">
            <span>最近</span>
          </header>
          <div className="os-recent-list">
            {recentLoading ? (
              <div className="os-recent-skeleton" aria-hidden="true">
                {[0, 1, 2, 3].map((item) => (
                  <span key={item} />
                ))}
              </div>
            ) : recentFailed && recentConversations.length === 0 ? (
              <p className="os-recent-empty">历史加载失败</p>
            ) : recentConversations.length === 0 ? (
              <p className="os-recent-empty">暂无最近对话</p>
            ) : (
              orderedConversations.map((conversation) => {
                const pinned = pinnedIds.has(conversation.id);
                const isRenaming = renamingId === conversation.id;
                return (
                  <div
                    key={conversation.id}
                    className={
                      "os-recent-row" +
                      (!GLOBAL_LIBRARY_VIEWS.has(currentView) &&
                      conversation.id === activeConversationId
                        ? " is-active"
                        : "")
                    }
                  >
                    {isRenaming ? (
                      <input
                        className="os-recent-rename"
                        value={renameValue}
                        autoFocus
                        aria-label="对话名称"
                        onChange={(event) => setRenameValue(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitRename(conversation.id);
                          if (event.key === "Escape") setRenamingId("");
                        }}
                        onBlur={() => commitRename(conversation.id)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="os-recent-item"
                        onClick={() => onSelectConversation?.(conversation)}
                        title={conversation.title}
                      >
                        <MessageCircle size={14} />
                        <span>{conversation.title}</span>
                        {pinned && <Pin size={11} className="os-recent-pin" />}
                      </button>
                    )}
                    {!isRenaming && (
                      <button
                        type="button"
                        className={"os-recent-more" + (menu?.id === conversation.id ? " is-open" : "")}
                        aria-label={`管理工作任务：${conversation.title}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (menu?.id === conversation.id) {
                            setMenu(null);
                            return;
                          }
                          const rect = event.currentTarget.getBoundingClientRect();
                          const width = 132;
                          setMenu({
                            id: conversation.id,
                            left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
                            top: Math.min(rect.bottom + 4, window.innerHeight - 128),
                          });
                        }}
                      >
                        <MoreHorizontal size={14} />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>

      <div className="os-sidebar-footer">
        <button
          type="button"
          className={"os-nav-item os-system-entry" + (systemActive ? " is-active" : "")}
          onClick={onOpenSettings}
        >
          <span className="os-nav-icon">
            <Settings size={18} />
          </span>
          <span className="os-nav-copy">
            <b>系统中心</b>
            <small>权限 · 设置 · 日志</small>
          </span>
        </button>
      </div>

      {menu && (
        <div
          ref={menuRef}
          className="os-recent-menu"
          role="menu"
          style={{ left: menu.left, top: menu.top }}
        >
          {(() => {
            const conversation = recentConversations.find((item) => item.id === menu.id);
            if (!conversation) return null;
            return (
              <>
                <button type="button" role="menuitem" onClick={() => togglePinned(menu.id)}>
                  <Pin size={13} />
                  {pinnedIds.has(menu.id) ? "取消置顶" : "置顶"}
                </button>
                <button type="button" role="menuitem" onClick={() => startRename(conversation)}>
                  <Pencil size={13} />
                  重命名
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="is-danger"
                  onClick={() => handleDelete(conversation)}
                >
                  <Trash2 size={13} />
                  删除
                </button>
              </>
            );
          })()}
        </div>
      )}
    </aside>
  );
}
