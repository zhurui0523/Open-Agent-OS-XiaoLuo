"use client";

import {
  Building2,
  Check,
  ChevronRight,
  CircleAlert,
  Code2,
  Globe,
  HardDrive,
  ListChecks,
  LogIn,
  LogOut,
  MonitorSmartphone,
  MousePointer2,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
  X,
} from "lucide-react";
import { useState } from "react";
import type { IntentOSController } from "../hooks/use-intent-os";
import type {
  AccountUser,
  GesturePreset,
  UserPreferences,
} from "../types";
import { AccountCenter } from "./account-center";
import { AdminCenter } from "./admin-center";
import { EcosystemView } from "./ecosystem-view";
import { IconButton } from "./icon-button";
import { PersonalSettings } from "./personal-settings";
import { RuntimeModeSettings } from "./runtime-mode-settings";
import { TaskCenter } from "./task-center";
import { UpdatePanel } from "./update-center";
import { AgentConfigPanel, McpSecretsPanel } from "./agent-config-panel";
import { PluginCapabilitiesPanel } from "./plugin-capabilities-panel";

type SettingsTab =
  | "account"
  | "interaction"
  | "agent-ops"
  | "runtime"
  | "developer"
  | "tasks"
  | "update"
  | "admin"
  | "account-org";

const gesturePresets: Array<{
  id: GesturePreset;
  title: string;
  description: string;
  mapping: string;
}> = [
  {
    id: "figma",
    title: "Figma 模式",
    description: "适合鼠标与触控板混合使用",
    mapping: "滚轮平移，Ctrl / ⌘ + 滚轮缩放",
  },
  {
    id: "trackpad",
    title: "触控板模式",
    description: "双指移动画布，捏合缩放",
    mapping: "双指平移，系统捏合缩放",
  },
  {
    id: "zoom-wheel",
    title: "滚轮缩放",
    description: "更接近传统流程图工具",
    mapping: "滚轮缩放，Shift + 滚轮横移",
  },
];

const shortcuts = [
  ["保存画布", "自动保存"],
  ["撤销", "Ctrl / ⌘ + Z"],
  ["复制 / 粘贴节点或截图", "Ctrl / ⌘ + C / V"],
  ["删除节点或连线", "Delete / Backspace"],
  ["创建文本 / 图片 / 视频节点", "1 / 2 / 3"],
  ["临时抓手", "Space + 拖动"],
  ["画布复位", "F 或 0"],
  ["显示 / 隐藏小地图", "H"],
  ["放大 / 缩小", "+ / −"],
  ["关闭菜单或取消连线", "Escape"],
  ["进入 / 退出多选", "Ctrl / ⌘ + M"],
];

interface SettingsCenterProps {
  os: IntentOSController;
  user: AccountUser;
  onUserUpdate: (user: AccountUser) => void;
  onLogout: () => void;
  onClose: () => void;
}

export function SettingsCenter({
  os,
  user,
  onUserUpdate,
  onLogout,
  onClose,
}: SettingsCenterProps) {
  const [tab, setTab] = useState<SettingsTab>("account");
  const [preferences, setPreferences] = useState<UserPreferences>(
    os.preferences,
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  async function savePreferences(next = preferences) {
    setBusy(true);
    setError("");
    try {
      const saved = await os.updatePreferences(next);
      setPreferences(saved);
      setNotice("操作偏好已保存。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "设置保存失败");
    } finally {
      setBusy(false);
    }
  }

  function selectTab(next: SettingsTab) {
    setTab(next);
    setError("");
    setNotice("");
  }

  return (
    <div
      className="settings-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="settings-center"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header>
          <div>
            <span className="eyebrow">SYSTEM PREFERENCES</span>
            <h2 id="settings-title">设置</h2>
          </div>
          <IconButton label="关闭设置" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </header>

        <div className="settings-layout">
          <aside className="settings-sidebar" aria-label="设置分类">
            <button
              type="button"
              className={tab === "account" ? "active" : ""}
              onClick={() => selectTab("account")}
            >
              <UserRound size={17} />
              <span>个人中心</span>
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className={tab === "interaction" ? "active" : ""}
              onClick={() => selectTab("interaction")}
            >
              <MousePointer2 size={17} />
              <span>手势与快捷键</span>
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className={tab === "agent-ops" ? "active" : ""}
              onClick={() => selectTab("agent-ops")}
            >
              <SlidersHorizontal size={17} />
              <span>Agent 与权限</span>
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className={tab === "runtime" ? "active" : ""}
              onClick={() => selectTab("runtime")}
            >
              <Globe size={17} />
              <span>运行模式</span>
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className={"settings-developer-entry" + (tab === "developer" ? " active" : "")}
              onClick={() => selectTab("developer")}
            >
              <Code2 size={17} />
              <span>开发者中心</span>
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className={"settings-tasks-entry" + (tab === "tasks" ? " active" : "")}
              onClick={() => selectTab("tasks")}
            >
              <ListChecks size={17} />
              <span>运行与日志</span>
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className={"settings-update-entry" + (tab === "update" ? " active" : "")}
              onClick={() => selectTab("update")}
            >
              <RefreshCw size={17} />
              <span>系统更新</span>
              <ChevronRight size={14} />
            </button>
            {user.platformRole === "system_admin" && (
              <button
                type="button"
                className={"settings-admin-entry" + (tab === "admin" ? " active" : "")}
                onClick={() => selectTab("admin")}
              >
                <ShieldCheck size={17} />
                <span>后台管理</span>
                <ChevronRight size={14} />
              </button>
            )}
            <button
              type="button"
              className={
                (user.platformRole === "system_admin"
                  ? "settings-account-entry"
                  : "settings-account-entry settings-account-entry-first") +
                (tab === "account-org" ? " active" : "")
              }
              onClick={() => selectTab("account-org")}
            >
              <Building2 size={17} />
              <span>账号与企业</span>
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="settings-logout-entry"
              style={{ marginTop: 12, color: "#dc2626" }}
              onClick={onLogout}
            >
              <LogOut size={17} />
              <span>退出登录</span>
              <ChevronRight size={14} />
            </button>
            </aside>

          <main className="settings-content">
            {tab !== "account" && error && (
              <div className="settings-alert is-error">
                <CircleAlert size={15} />
                <span>{error}</span>
              </div>
            )}
            {tab !== "account" && notice && (
              <div className="settings-alert is-success">
                <Check size={15} />
                <span>{notice}</span>
              </div>
            )}


            {tab === "account" && (
              <PersonalSettings
                user={user}
                onUserUpdate={onUserUpdate}
              />
            )}
            {tab === "runtime" && <RuntimeModeSettings />}
            {tab === "developer" && (
              <div className="settings-embedded-view">
                <EcosystemView os={os} initialTab="developer" hideMarketplace />
              </div>
            )}
            {tab === "tasks" && (
              <div className="settings-embedded-view">
                <TaskCenter
                  workspaceId={os.workspaceId}
                  inline
                  onClose={() => selectTab("account")}
                />
              </div>
            )}
            {tab === "update" && (
              <div className="settings-embedded-view">
                <UpdatePanel user={user} />
              </div>
            )}
            {tab === "admin" && user.platformRole === "system_admin" && (
              <div className="settings-embedded-view">
                <AdminCenter
                  user={user}
                  modelProviders={os.modelProviders}
                  embedded
                  onClose={() => selectTab("account")}
                />
              </div>
            )}
            {tab === "account-org" && (
              <div className="settings-embedded-view">
                <AccountCenter
                  user={user}
                  embedded
                  onClose={() => selectTab("account")}
                />
              </div>
            )}
            {tab === "agent-ops" && (
              <div className="settings-merged-page">
                <div className="settings-merged-block">
                  <AgentConfigPanel />
                </div>
                <div className="settings-merged-block">
                  <McpSecretsPanel />
                </div>
                <div className="settings-merged-block">
                  <PluginCapabilitiesPanel />
                </div>
              </div>
            )}
            {tab === "interaction" && (
              <div className="settings-merged-page">
                <div className="settings-merged-block">
                <div className="settings-section-heading">
                  <div>
                    <h3>画布手势</h3>
                    <p>选择最符合你设备和操作习惯的画布导航方式。</p>
                  </div>
                </div>
                <div className="gesture-preset-grid">
                  {gesturePresets.map((preset) => (
                    <button
                      type="button"
                      key={preset.id}
                      className={
                        preferences.gesturePreset === preset.id ? "active" : ""
                      }
                      onClick={() =>
                        setPreferences((current) => ({
                          ...current,
                          gesturePreset: preset.id,
                        }))
                      }
                    >
                      <span>
                        <MousePointer2 size={18} />
                        {preferences.gesturePreset === preset.id && (
                          <Check size={16} />
                        )}
                      </span>
                      <strong>{preset.title}</strong>
                      <small>{preset.description}</small>
                      <em>{preset.mapping}</em>
                    </button>
                  ))}
                </div>
                <section className="gesture-detail-card">
                  <h4>当前手势映射</h4>
                  <dl>
                    <div>
                      <dt>左键拖动空白区域</dt>
                      <dd>移动画布</dd>
                    </div>
                    <div>
                      <dt>右键</dt>
                      <dd>打开画布菜单</dd>
                    </div>
                    <div>
                      <dt>中键 / Space + 左键</dt>
                      <dd>临时抓手</dd>
                    </div>
                    <div>
                      <dt>Shift + 点击</dt>
                      <dd>追加多选</dd>
                    </div>
                  </dl>
                </section>
                <section className="settings-options-card">
                  <label>
                    <span>
                      <strong>缩放方向反转</strong>
                      <small>反转滚轮或捏合缩放的方向</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={preferences.invertZoom}
                      onChange={(event) =>
                        setPreferences((current) => ({
                          ...current,
                          invertZoom: event.target.checked,
                        }))
                      }
                    />
                  </label>
                  <label>
                    <span>
                      <strong>缩放灵敏度</strong>
                      <small>仅影响画布缩放速度</small>
                    </span>
                    <select
                      value={preferences.zoomSensitivity}
                      onChange={(event) =>
                        setPreferences((current) => ({
                          ...current,
                          zoomSensitivity: event.target
                            .value as UserPreferences["zoomSensitivity"],
                        }))
                      }
                    >
                      <option value="slow">慢</option>
                      <option value="normal">标准</option>
                      <option value="fast">快</option>
                    </select>
                  </label>
                </section>
                <footer className="settings-form-actions">
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy}
                    onClick={() => void savePreferences()}
                  >
                    <Save size={15} /> 保存手势设置
                  </button>
                </footer>
                </div>

                <div className="settings-merged-block">
                <div className="settings-section-heading">
                  <div>
                    <h3>快捷键</h3>
                    <p>快捷键只在画布未输入文字时生效。</p>
                  </div>
                  <label className="shortcut-master-switch">
                    <span>启用</span>
                    <input
                      type="checkbox"
                      checked={preferences.keyboardShortcuts}
                      onChange={(event) => {
                        const next = {
                          ...preferences,
                          keyboardShortcuts: event.target.checked,
                        };
                        setPreferences(next);
                        void savePreferences(next);
                      }}
                    />
                  </label>
                </div>
                <div
                  className={`shortcut-list ${
                    preferences.keyboardShortcuts ? "" : "is-disabled"
                  }`}
                >
                  {shortcuts.map(([label, keys]) => (
                    <div key={label}>
                      <span>{label}</span>
                      <kbd>{keys}</kbd>
                    </div>
                  ))}
                </div>
                </div>
              </div>
            )}
          </main>
        </div>
      </section>
    </div>
  );
}
