"use client";

import {
  Check,
  CircleAlert,
  Code2,
  Download,
  ExternalLink,
  FileArchive,
  FileText,
  Github,
  LoaderCircle,
  PackagePlus,
  Pin,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  SquarePen,
  Trash2,
  Upload,
  Workflow,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { IntentOSController } from "../hooks/use-intent-os";
import type {
  InstalledPackage,
  MarketplacePackage,
  MediaPluginType,
  NodeKind,
  WorkflowMarketplaceItem,
} from "../types";
import { skillManifestFromMarkdown } from "../lib/skill-markdown";
import { packageInstallStatus } from "../lib/package-install-status";
import { MEDIA_PLUGIN_TYPES, mediaPluginTypes } from "../lib/media-plugin";
import { openLocalFolder } from "../lib/desktop-save";
import {
  arePluginPanelsPinned,
  pluginDockPanels,
  setPluginPanelsPinned,
} from "../lib/dock-panel-registry";
import { useAppDialog } from "./app-dialog";
import { HubAvail, HubSpecs, HubStatusBox } from "./hub-card-parts";
import { EcosystemView } from "./ecosystem-view";
import {
  getSkillTypeLabels,
  isNewerVersion,
  mediaPluginTypeLabel,
  runtimeMeta,
  skillFileAction,
  skillMarkdownOf,
  skillTypeLabel,
} from "./capability-shared";

const MarketAdminDialog = lazy(() =>
  import("./market-admin-dialog").then((mod) => ({ default: mod.MarketAdminDialog })),
);
/**
 * 插件的三处存储落点：源码 / 运行程序 / 安装包。
 * 点击直接在资源管理器里打开对应目录；浏览器里没有桌面桥时退化成复制路径。
 */
function PluginStorageLinks({ item }: { item: InstalledPackage }) {
  const storage = item.storage;
  const [hint, setHint] = useState("");
  if (!storage) return null;

  async function openDir(target: string | undefined, label: string) {
    if (!target) return;
    const ok = await openLocalFolder(target);
    if (ok) {
      setHint("");
      return;
    }
    try {
      await navigator.clipboard.writeText(target);
      setHint(`已复制${label}路径`);
    } catch {
      setHint(`${label}：${target}`);
    }
  }

  const entries: Array<{ label: string; path?: string }> = [
    { label: "源码", path: storage.source },
    { label: "运行程序", path: storage.build },
    { label: "安装包", path: storage.artifact },
  ].filter((entry) => Boolean(entry.path));

  return (
    <div className="package-storage-links">
      <span className="package-storage-label">存储</span>
      {entries.map((entry) => (
        <button
          key={entry.label}
          type="button"
          title={entry.path}
          onClick={() => void openDir(entry.path, entry.label)}
        >
          {entry.label}
        </button>
      ))}
      {hint ? <span className="package-storage-hint">{hint}</span> : null}
    </div>
  );
}

function PluginCardQuickSettings({
  item,
  disabled,
  onSave,
}: {
  item: InstalledPackage;
  disabled: boolean;
  onSave: (settings: {
    assetTypes?: MediaPluginType[];
  }) => Promise<boolean>;
}) {
  const [assetTypes, setAssetTypes] = useState<MediaPluginType[]>(() =>
    mediaPluginTypes(item),
  );
  const [saving, setSaving] = useState(false);

  async function toggleAssetType(type: MediaPluginType) {
    const previousTypes = assetTypes;
    const nextTypes = assetTypes.includes(type)
      ? assetTypes.filter((value) => value !== type)
      : MEDIA_PLUGIN_TYPES.filter(
          (value) => value === type || assetTypes.includes(value),
        );
    setAssetTypes(nextTypes);
    setSaving(true);
    const saved = await onSave({ assetTypes: nextTypes });
    if (!saved) setAssetTypes(previousTypes);
    setSaving(false);
  }

  const isDisabled = disabled || saving;

  return (
    <div className="package-card-quick-settings">
      <div className="package-card-quick-types">
        <span>适用类型</span>
        <details className="package-card-quick-type-dropdown">
          <summary aria-label="选择适用类型">
            {assetTypes.length
              ? assetTypes.map((type) => mediaPluginTypeLabel[type]).join("、")
              : "未选择"}
          </summary>
          <div className="package-card-quick-type-options" aria-label="适用类型">
            {MEDIA_PLUGIN_TYPES.map((type) => {
              const selected = assetTypes.includes(type);
              return (
                <button
                  key={type}
                  type="button"
                  className={selected ? "is-active" : ""}
                  role="checkbox"
                  aria-checked={selected}
                  disabled={isDisabled}
                  onClick={() => void toggleAssetType(type)}
                >
                  <span>{selected ? <Check size={11} /> : null}</span>
                  {mediaPluginTypeLabel[type]}
                </button>
              );
            })}
          </div>
        </details>
      </div>
      {saving && <LoaderCircle className="spin" size={14} aria-label="保存中" />}
    </div>
  );
}

/** 技能市场条目（小逻工作区 SKILL.md 流通层；与 Package 契约不同） */
interface SkillMarketListing {
  name: string;
  description: string;
  publisherId: string;
  publisherName: string;
  publishedAt: string;
  localCopy: boolean;
}

function RegistryLoading({ label }: { label: string }) {
  return (
    <div className="registry-loading">
      <LoaderCircle size={20} className="spin" />
      <span>{label}</span>
    </div>
  );
}

export function MarketplacePanel({
  os,
  dialog,
  isSystemAdmin,
  userId,
  workflows,
  marketplacePackages,
  status,
  error,
  initialCategory = "skill",
  initialSource = "installed",
  hideTabs = false,
  excludeNames,
  onRefresh,
  onEditPackage,
  onEditSkill,
  onNotice,
}: {
  os: IntentOSController;
  dialog: ReturnType<typeof useAppDialog>;
  isSystemAdmin: boolean;
  userId: string;
  workflows: WorkflowMarketplaceItem[];
  marketplacePackages: MarketplacePackage[];
  status: "loading" | "ready" | "error";
  error: string;
  initialCategory?: "skill" | "plugin" | "workflow";
  initialSource?: "installed" | "private" | "shared" | "discover";
  /** 应用页由外层统一分类，不再渲染旧来源页签 */
  hideTabs?: boolean;
  /** 已在应用卡片中展示的应用名，避免插件卡片重复出现 */
  excludeNames?: string[];
  onRefresh: () => Promise<void>;
  onEditPackage: (item: InstalledPackage) => void;
  onEditSkill: (item: InstalledPackage) => void;
  onNotice: (
    text: string,
    tone?: "success" | "error" | "info",
  ) => void;
}) {
  const [category] = useState<"skill" | "plugin" | "workflow">(
    initialCategory,
  );
  const [source, setSource] = useState<
    "installed" | "private" | "shared" | "discover"
  >(initialSource);
  const [workspaceSkills, setWorkspaceSkills] = useState<
    Array<{
      name: string;
      description: string;
      source: string;
      body?: string;
      modality?: string;
    }>
  >([]);
  const [workspaceScanTick, setWorkspaceScanTick] = useState(0);

  useEffect(() => {
    const onRegistryChanged = () => setWorkspaceScanTick((tick) => tick + 1);
    window.addEventListener("xiaoluo:registry-changed", onRegistryChanged);
    return () =>
      window.removeEventListener("xiaoluo:registry-changed", onRegistryChanged);
  }, []);
  const [editingSkill, setEditingSkill] = useState<{
    name: string;
    content: string;
  } | null>(null);

  // 工作区技能扫描（工作区 skills/ + 插件自带技能）：能力中心显示便于管理，对话 /名字 引用
  useEffect(() => {
    if (category !== "skill") return;
    let live = true;
    type FsEntry = { path: string; isDir?: boolean };
    const fsAction = async (action: "list" | "read", path: string) => {
      const bridge = (
        window as unknown as {
          xiaoluoDesktop?: {
            fsAction?: (payload: unknown) => Promise<{
              error?: string;
              entries?: FsEntry[];
              content?: string;
            }>;
          };
        }
      ).xiaoluoDesktop;
      if (bridge && typeof bridge.fsAction === "function") {
        const res = await bridge.fsAction({ action, path, mode: "default" });
        if (res.error) throw new Error(res.error);
        return res;
      }
      const resp = await fetch("/api/v2/brain/fs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, path, mode: "default" }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        entries?: FsEntry[];
        content?: string;
      };
      if (!resp.ok) throw new Error(data.error ?? "读取失败");
      return data;
    };
    const readSkillFile = async (rel: string) => {
      try {
        const res = await fsAction("read", rel);
        const content = res.content ?? "";
        const matched = /description:\s*(.+)/.exec(content);
        const modMatched = /modality:\s*(.+)/.exec(content);
        const fmEnd = content.startsWith("---\n")
          ? content.indexOf("\n---", 4)
          : -1;
        return {
          description: matched ? matched[1].trim() : "",
          modality: modMatched ? modMatched[1].trim() : "text",
          body: fmEnd >= 0 ? content.slice(fmEnd + 4).trim() : content.trim(),
        };
      } catch {
        return { description: "", modality: "text", body: "" };
      }
    };
    void (async () => {
      try {
        const items: Array<{
          name: string;
          description: string;
          source: string;
          body?: string;
          modality?: string;
        }> = [];
        const dirs = ((await fsAction("list", "skills")).entries ?? [])
          .filter((entry) => entry.isDir)
          .slice(0, 50);
        for (const dir of dirs) {
          const name = String(dir.path).split("/").pop() ?? "";
          if (!name) continue;
          const file = await readSkillFile(`skills/${name}/SKILL.md`);
          items.push({
            name,
            description: file.description,
            source: "工作区",
            body: file.body,
            modality: file.modality,
          });
        }
        try {
          const pluginDirs = ((await fsAction("list", "plugins")).entries ?? [])
            .filter((entry) => entry.isDir)
            .slice(0, 5);
          for (const pluginDir of pluginDirs) {
            const pluginName = String(pluginDir.path).split("/").pop() ?? "";
            if (!pluginName) continue;
            try {
              const skillDirs = (
                (await fsAction("list", `plugins/${pluginName}/skills`))
                  .entries ?? []
              )
                .filter((entry) => entry.isDir)
                .slice(0, 20);
              for (const skillDir of skillDirs) {
                const skillName = String(skillDir.path).split("/").pop() ?? "";
                if (!skillName) continue;
                const pluginFile = await readSkillFile(
                  `plugins/${pluginName}/skills/${skillName}/SKILL.md`,
                );
                items.push({
                  name: skillName,
                  description: pluginFile.description,
                  source: `插件 ${pluginName}`,
                  body: pluginFile.body,
                  modality: pluginFile.modality,
                });
              }
            } catch {
              /* 插件无 skills 目录跳过 */
            }
          }
        } catch {
          /* plugins 目录不存在跳过 */
        }
        // 物种合一：尚未落进工作区的包技能物化为 SKILL.md（与面板同一逻辑，画布与对话同权）
        if (os.workspaceId) try {
          const regResp = await fetch("/api/v2/registry?workspaceId=" + encodeURIComponent(os.workspaceId));
          const reg = (await regResp.json().catch(() => ({}))) as {
            packages?: Array<{ id?: string; name?: string; packageType?: string; lifecycleState?: string; description?: string; ownerScope?: string; availabilitySource?: string }>;
            capabilities?: Array<{ packageId?: string; modality?: string; contributionType?: string; instructions?: string; enabled?: boolean }>;
          };
          const owned = new Set(items.map((it) => it.name));
          for (const pkg of reg.packages ?? []) {
            if (pkg.packageType !== "skill" || pkg.lifecycleState === "uninstalled" || !pkg.name || owned.has(pkg.name)) continue;
            // 物化口径与"可用 Skill"页签对齐：可用包全部物化（2026-09-22 裁决：斜杠菜单全量显示）
            const cap = (reg.capabilities ?? []).find(
              (c) => c.packageId === pkg.id && c.contributionType === "skill" && c.enabled !== false,
            );
            // 正文回退链：instructions → description → 名称，保证可用技能必进菜单
            const instructions =
              String(cap?.instructions ?? "").trim() ||
              String(pkg.description ?? "").trim() ||
              pkg.name;
            const md = skillMarkdownOf(pkg.name, String(pkg.description ?? "").trim() || pkg.name, cap?.modality || "text", instructions);
            const wrote = await skillFileAction("write", `skills/${pkg.name}/SKILL.md`, md);
            if (!wrote.ok) continue;
            owned.add(pkg.name);
            items.push({
              name: pkg.name,
              description: String(pkg.description ?? "").trim(),
              source: "工作区",
              body: instructions,
              modality: cap?.modality || "text",
            });
          }
        } catch { /* 注册表不可用时跳过物化 */ }
        if (live) setWorkspaceSkills(items);
        // 通知对话器面板重扫技能目录（物化结果同轮进斜杠菜单）
        if (live) window.dispatchEvent(new CustomEvent("xiaoluo:skills-changed"));
      } catch {
        /* 工作区不存在按空库处理 */
      }
    })();
    return () => {
      live = false;
    };
  }, [category, workspaceScanTick]);

  // 物种合一：工作区 SKILL.md 自动注册为注册表包（画布/设置/权限同权）；文件比注册表新时以文件为准刷新
  const skillSyncBusy = useRef(false);
  useEffect(() => {
    if (category !== "skill" || !workspaceSkills.length) return;
    if (skillSyncBusy.current) return;
    skillSyncBusy.current = true;
    void (async () => {
      try {
        const skillPackages = os.packages.filter(
          (item) =>
            item.packageType === "skill" && item.lifecycleState !== "uninstalled",
        );
        const byName = new Map(skillPackages.map((item) => [item.name, item]));
        let changed = false;
        for (const skill of workspaceSkills) {
          if (skill.source !== "工作区" || !skill.body) continue;
          const pkg = byName.get(skill.name);
          const capability = pkg
            ? os.capabilities.find(
                (c) => c.packageId === pkg.id && c.contributionType === "skill",
              )
            : undefined;
          const drifted =
            pkg && capability
              ? (capability.instructions ?? "").trim() !== (skill.body ?? "").trim() ||
                (pkg.description ?? "") !== skill.description ||
                capability.modality !== (skill.modality || "text")
              : false;
          if (pkg && !drifted) continue;
          try {
            const manifest = skillManifestFromMarkdown(
              skillMarkdownOf(
                skill.name,
                skill.description,
                skill.modality || "text",
                skill.body ?? "",
              ),
              skill.name + ".md",
            );
            manifest.name = skill.name;
            const skillEntry = manifest.contributes?.skills?.[0];
            if (skillEntry) skillEntry.title = skill.name;
            if (pkg) {
              manifest.id = pkg.packageKey ?? manifest.id;
              manifest.version = pkg.version ?? "1.0.0";
              manifest.access = {
                scope: (pkg.accessScope as "personal" | "marketplace") ?? "personal",
              };
            }
            const resp = await fetch("/api/v2/packages", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ manifest }),
            });
            if (resp.ok) changed = true;
          } catch { /* 单条失败跳过 */ }
        }
        if (changed) await onRefresh();
      } finally {
        skillSyncBusy.current = false;
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, workspaceSkills]);
  // ---- 共享技能库（小逻工作区 SKILL.md 流通层；listings 并入共享 Skill 页签统一展示） ----
  const [skillMarketListings, setSkillMarketListings] = useState<
    SkillMarketListing[]
  >([]);
  const [marketStatus, setMarketStatus] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [marketError, setMarketError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [marketAdminOpen, setMarketAdminOpen] = useState(false);
  const excludedPackageNames = new Set(excludeNames ?? []);
  const myPackageItems = os.packages.filter(
    (item) =>
      item.packageType === category &&
      item.lifecycleState !== "uninstalled" &&
      !(category === "plugin" && excludedPackageNames.has(item.name)),
  );

  async function loadSkillMarket() {
    setMarketStatus("loading");
    setMarketError("");
    try {
      const resp = await fetch("/api/v2/brain/skill-market");
      const payload = (await resp.json().catch(() => ({}))) as {
        listings?: SkillMarketListing[];
        error?: string;
      };
      if (!resp.ok) {
        throw new Error(payload.error ?? "读取技能市场失败 (" + resp.status + ")");
      }
      setSkillMarketListings(payload.listings ?? []);
      setMarketStatus("ready");
    } catch (reason) {
      setMarketError(reason instanceof Error ? reason.message : "读取技能市场失败");
      setMarketStatus("error");
    }
  }

  useEffect(() => {
    if (category === "skill") void loadSkillMarket();
  }, [category, source]);

  // 桌面通道探测：Electron 下工作区在本机磁盘，安装/发布必须走本地桥而非服务端工作区
  const hasDesktopFs =
    typeof (
      window as unknown as { xiaoluoDesktop?: { fsAction?: unknown } }
    ).xiaoluoDesktop?.fsAction === "function";
  async function desktopFsAction(
    action: "read" | "write" | "list" | "delete",
    path: string,
    content?: string,
  ): Promise<{ ok: boolean; error?: string; content?: string }> {
    const bridge = (
      window as unknown as {
        xiaoluoDesktop?: {
          fsAction?: (payload: unknown) => Promise<{
            error?: string;
            content?: string;
          }>;
        };
      }
    ).xiaoluoDesktop;
    if (!bridge || typeof bridge.fsAction !== "function") {
      return { ok: false, error: "无桌面通道" };
    }
    const res = await bridge.fsAction({ action, path, content, mode: "default" });
    if (res.error) return { ok: false, error: res.error };
    return { ok: true, content: res.content };
  }

  // 工作区文件双通道：Electron 走本地桥，浏览器模式走服务端 /api/v2/brain/fs（技能修改/删除统一入口）
  async function workspaceFs(
    action: "read" | "write" | "delete",
    path: string,
    content?: string,
  ): Promise<{ ok: boolean; error?: string; content?: string }> {
    if (hasDesktopFs) return desktopFsAction(action, path, content);
    try {
      const resp = await fetch("/api/v2/brain/fs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, path, content, mode: "default" }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        content?: string;
      };
      if (!resp.ok) return { ok: false, error: data.error ?? "文件操作失败" };
      return { ok: true, content: data.content };
    } catch (reason) {
      return {
        ok: false,
        error: reason instanceof Error ? reason.message : "文件操作失败",
      };
    }
  }

  async function openWorkspaceSkillEditor(skill: { name: string }) {
    setBusyId("edit:" + skill.name);
    try {
      const res = await workspaceFs("read", `skills/${skill.name}/SKILL.md`);
      if (!res.ok || res.content === undefined) {
        throw new Error(res.error ?? "读取 SKILL.md 失败");
      }
      setEditingSkill({ name: skill.name, content: res.content });
    } catch (reason) {
      onNotice(
        reason instanceof Error ? reason.message : "读取 SKILL.md 失败",
        "error",
      );
    } finally {
      setBusyId("");
    }
  }

  async function saveWorkspaceSkillEdit() {
    if (!editingSkill) return;
    setBusyId("edit-save:" + editingSkill.name);
    try {
      const res = await workspaceFs(
        "write",
        `skills/${editingSkill.name}/SKILL.md`,
        editingSkill.content,
      );
      if (!res.ok) throw new Error(res.error ?? "保存失败");
      onNotice(editingSkill.name + " 已保存，对话与斜杠引用即按新内容生效。");
      setEditingSkill(null);
      setWorkspaceScanTick((tick) => tick + 1);
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : "保存失败", "error");
    } finally {
      setBusyId("");
    }
  }

  async function deleteUnifiedSkill(skill: {
    name: string;
    pkg?: InstalledPackage;
  }) {
    const confirmed = await dialog.confirm(
      `删除 Skill“${skill.name}”？将同时移除工作区 SKILL.md 与注册表包：画布节点与对话/斜杠条目一并消失。`,
      { title: "删除 Skill", confirmText: "确认删除", tone: "danger" },
    );
    if (!confirmed) return;
    setBusyId("del:" + skill.name);
    try {
      if (skill.pkg) await os.uninstallPackage(skill.pkg.id);
      await skillFileAction("delete", `skills/${skill.name}`);
      onNotice(skill.name + " 已删除（画布与对话同步移除）。");
      setWorkspaceScanTick((tick) => tick + 1);
      await onRefresh();
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : "删除失败", "error");
    } finally {
      setBusyId("");
    }
  }

  async function marketAct(listing: SkillMarketListing) {
    setBusyId("market:" + listing.publisherId + "/" + listing.name);
    try {
      if (hasDesktopFs) {
        // 桌面模式：正文从服务端共享库取，落盘走本地桥；否则"已安装"只落在服务端工作区，本机看不见也用不了
        const probe = await desktopFsAction("read", `skills/${listing.name}/SKILL.md`);
        if (probe.ok) {
          throw new Error("本地工作区已有同名技能 skills/" + listing.name + "，请先删除后再安装。");
        }
        const src = await fetch("/api/v2/brain/skill-market", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "read",
            name: listing.name,
            publisherId: listing.publisherId,
          }),
        });
        const srcPayload = (await src.json().catch(() => ({}))) as {
          content?: string;
          error?: string;
        };
        if (!src.ok) throw new Error(srcPayload.error ?? "读取共享技能正文失败");
        const wrote = await desktopFsAction(
          "write",
          `skills/${listing.name}/SKILL.md`,
          srcPayload.content ?? "",
        );
        if (!wrote.ok) throw new Error(wrote.error ?? "写入本地工作区失败");
      } else {
        const resp = await fetch("/api/v2/brain/skill-market", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "install",
            name: listing.name,
            publisherId: listing.publisherId,
          }),
        });
        const payload = (await resp.json().catch(() => ({}))) as { error?: string };
        if (!resp.ok) {
          throw new Error(payload.error ?? "安装失败");
        }
      }
      onNotice(listing.name + " 已安装，可在对话或斜杠中直接使用。");
      setWorkspaceScanTick((tick) => tick + 1);
      await loadSkillMarket();
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : "操作失败", "error");
    } finally {
      setBusyId("");
    }
  }
  const publicPackageItems = marketplacePackages.filter(
    (item) => item.packageType === category,
  );
  // 可更新：本地已装版本落后于集市最新上架版本
  const updatablePackages = myPackageItems
    .map((item) => {
      const listing = marketplacePackages.find(
        (pkg) => Boolean(pkg.packageKey) && pkg.packageKey === item.packageKey,
      );
      return listing && isNewerVersion(listing.version, item.version)
        ? { item, listing }
        : null;
    })
    .filter((entry): entry is { item: InstalledPackage; listing: MarketplacePackage } =>
      Boolean(entry),
    );
  const privatePackageItems = myPackageItems.filter(
    (item) =>
      item.ownerScope === "personal" &&
      item.accessScope === "personal",
  );
  // 商城内容仅由系统管理员上架；普通用户的旧共享包不再在商城中展示（本地副本保留）
  const ownedSharedPackageItems = isSystemAdmin
    ? myPackageItems.filter(
        (item) =>
          item.ownerScope === "personal" &&
          item.accessScope !== "personal",
      )
    : [];
  const ownedSharedKeys = new Set(
    ownedSharedPackageItems.map((item) => item.packageKey).filter(Boolean),
  );
  const otherSharedPackageItems = publicPackageItems.filter(
    (item) => !ownedSharedKeys.has(item.packageKey),
  );
  const installedSkillNames = new Set(workspaceSkills.map((skill) => skill.name));
  const myPublishedSkillNames = new Set(
    skillMarketListings
      .filter((listing) => listing.publisherId === userId)
      .map((listing) => listing.name),
  );
  // 物种合一：一个技能一张卡（工作区文件 + 注册表包按名字合并）
  const skillPackageByName = new Map(
    myPackageItems
      .filter((item) => item.packageType === "skill")
      .map((item) => [item.name, item]),
  );
  const unifiedSkills: Array<{
    name: string;
    description: string;
    body?: string;
    modality?: string;
    pkg?: InstalledPackage;
  }> =
    category === "skill"
      ? [
          ...workspaceSkills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            body: skill.body,
            modality: skill.modality,
            pkg: skillPackageByName.get(skill.name),
          })),
          ...myPackageItems
            .filter(
              (item) =>
                item.packageType === "skill" &&
                !workspaceSkills.some((skill) => skill.name === item.name),
            )
            .map((item) => ({
              name: item.name,
              description: item.description ?? "",
              pkg: item,
            })),
        ]
      : [];

  async function install(item: WorkflowMarketplaceItem) {
    setBusyId(item.id);
    try {
      const query = new URLSearchParams(window.location.search);
      const result = await os.installWorkflow(
        item.id,
        item.version,
        query.get("token") ?? undefined,
      );
      const missing = [
        ...result.missing.skills.map((value) => `Skill：${value}`),
        ...result.missing.plugins.map((value) => `插件：${value}`),
        ...result.missing.models.map((value) => `模型：${value}`),
      ];
      onNotice(
        missing.length
          ? `Workflow 已安装，待补齐 ${missing.join("、")}`
          : "Workflow 已安装为独立画布，依赖已完成映射。",
        missing.length ? "info" : "success",
      );
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : "安装失败", "error");
    } finally {
      setBusyId("");
    }
  }

  async function deleteWorkflow(item: WorkflowMarketplaceItem) {
    const confirmed = await dialog.confirm(
      `确认删除共享画布“${item.title}”？它将从所有用户的 Workflow 列表中移除，但已经安装生成的独立画布会保留。`,
      {
        title: "删除共享画布",
        confirmText: "确认删除",
        tone: "danger",
      },
    );
    if (!confirmed) return;

    setBusyId(item.id);
    try {
      const response = await fetch(
        `/api/v2/workflows/marketplace?id=${encodeURIComponent(item.id)}`,
        { method: "DELETE" },
      );
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        throw new Error(payload.error ?? "删除共享画布失败");
      }
      await onRefresh();
      onNotice(`${item.title} 已从 Workflow 列表中删除。`);
    } catch (reason) {
      onNotice(
        reason instanceof Error ? reason.message : "删除共享画布失败",
        "error",
      );
    } finally {
      setBusyId("");
    }
  }

  async function addMarketplacePackage(item: MarketplacePackage) {
    setBusyId(item.id);
    try {
      if (item.packageType === "skill") {
        const result = await os.addPackageToAvailable(item.id);
        await onRefresh();
        onNotice(`${result.package.name} 已添加到可用 Skill。`);
        return;
      }
      const result = await os.installPackage(JSON.stringify(item.manifest));
      await onRefresh();
      onNotice(`${result.package.name} 已安装。`);
    } catch (reason) {
      onNotice(
        reason instanceof Error
          ? reason.message
          : item.packageType === "skill"
            ? "添加到可用 Skill 失败"
            : "安装失败",
        "error",
      );
    } finally {
      setBusyId("");
    }
  }

  /** 批量更新：把落后于集市的插件逐个装成最新版 */
  async function upgradeAllPackages() {
    if (!updatablePackages.length) return;
    setBusyId("upgrade-all");
    try {
      for (const { listing } of updatablePackages) {
        await os.installPackage(JSON.stringify(listing.manifest));
      }
      await onRefresh();
      onNotice(`${updatablePackages.length} 个插件已更新到最新版。`);
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : "更新失败", "error");
    } finally {
      setBusyId("");
    }
  }

  // 内置样例：让用户不用先自己打包，就能验证结果面板的插件页签链路
  async function installSamplePanelPlugin() {
    setBusyId("sample-panel-plugin");
    try {
      const response = await fetch("/samples/xiaoluo-dock-panel-demo.zip");
      if (!response.ok) {
        throw new Error(`示例插件包读取失败（${response.status}）`);
      }
      const file = new File([await response.blob()], "示例面板插件.zip", {
        type: "application/zip",
      });
      const result = await os.installPackageArchive(file, "personal");
      await onRefresh();
      onNotice(
        `${result.package.name} 已安装。在画布右键“添加插件”里选它并点“固定到插件台”。`,
      );
    } catch (reason) {
      onNotice(
        reason instanceof Error ? reason.message : "示例插件安装失败",
        "error",
      );
    } finally {
      setBusyId("");
    }
  }

  async function removeAvailableSkill(item: InstalledPackage) {
    const confirmed = await dialog.confirm(
      `从你的“可用 Skill”中移除“${item.name}”？Skill 本身不会被删除，也不会影响其他用户。`,
      {
        title: "移除可用 Skill",
        confirmText: "确认移除",
        tone: "danger",
      },
    );
    if (!confirmed) return;

    setBusyId(item.id);
    try {
      const result = await os.removePackageFromAvailable(item.id);
      await onRefresh();
      onNotice(`${result.package.name} 已从你的可用 Skill 中移除。`);
    } catch (reason) {
      onNotice(
        reason instanceof Error ? reason.message : "移除可用 Skill 失败",
        "error",
      );
    } finally {
      setBusyId("");
    }
  }

  async function savePluginSettings(
    item: InstalledPackage,
    settings: {
      assetTypes?: MediaPluginType[];
    },
  ) {
    setBusyId(item.id);
    try {
      await os.updatePackageSettings(item.id, settings);
      await onRefresh();
      onNotice(`${item.name} 的插件设置已保存。`);
      return true;
    } catch (reason) {
      onNotice(
        reason instanceof Error ? reason.message : "保存插件设置失败",
        "error",
      );
      return false;
    } finally {
      setBusyId("");
    }
  }

  async function deleteSharedSkill(
    item: Pick<InstalledPackage, "id" | "name" | "packageType">,
  ) {
    const confirmed = await dialog.confirm(
      `删除 Skill“${item.name}”后，它将从可用列表中移除。`,
      {
        title: "删除 Skill",
        confirmText: "确认删除",
        tone: "danger",
      },
    );
    if (!confirmed) return;
    setBusyId(item.id);
    try {
      await os.uninstallPackage(item.id);
      await onRefresh();
      onNotice(`${item.name} 已删除。`);
    } catch (reason) {
      onNotice(
        reason instanceof Error ? reason.message : "删除 Skill 失败",
        "error",
      );
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="workflow-marketplace">
      {isSystemAdmin && category !== "workflow" && source === "shared" && (
        <div className="market-admin-bar">
          <button
            type="button"
            className="market-admin-trigger"
            onClick={() => {
              setMarketAdminOpen(true);
            }}
          >
            <PackagePlus size={15} />
            {category === "skill" ? "添加 / 管理 Skill 商城" : "添加 / 管理应用商城"}
          </button>
        </div>
      )}
      <Suspense fallback={null}>
        <MarketAdminDialog
          open={marketAdminOpen}
          category={category}
          isSystemAdmin={isSystemAdmin}
          workspaceSkills={workspaceSkills}
          onClose={() => setMarketAdminOpen(false)}
          onRefresh={onRefresh}
          onRefreshSkillMarket={loadSkillMarket}
          onNotice={onNotice}
        />
      </Suspense>      {category === "skill" && !hideTabs && (
        <div className="marketplace-source-tabs" role="tablist" aria-label="技能来源">
          <button
            type="button"
            role="tab"
            aria-selected={source === "installed"}
            className={source === "installed" ? "is-active" : ""}
            onClick={() => setSource("installed")}
          >
            已安装
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === "shared"}
            className={source === "shared" ? "is-active" : ""}
            onClick={() => setSource("shared")}
          >
            Skill 商城
          </button>
        </div>
      )}

      {category === "plugin" && source === "installed" && updatablePackages.length > 0 ? (
        <div className="registry-banner" role="status">
          <RefreshCw size={16} />
          <span>
            有 {updatablePackages.length} 个插件可更新：
            {updatablePackages
              .map(({ item, listing }) => `${item.name} → v${listing.version}`)
              .join("；")}
          </span>
          <button
            type="button"
            disabled={busyId === "upgrade-all"}
            onClick={() => void upgradeAllPackages()}
          >
            {busyId === "upgrade-all" ? "更新中…" : "全部更新"}
          </button>
        </div>
      ) : null}

      {category === "plugin" && source === "discover" ? (
        <EcosystemView os={os} initialTab="marketplace" embedded />
      ) : category === "workflow" ? (
        status === "loading" ? (
          <RegistryLoading label="正在读取 Workflow 商城" />
        ) : status === "error" ? (
          <div className="registry-banner is-error">
            <CircleAlert size={16} />
            <span>{error}</span>
            <button type="button" onClick={() => void onRefresh()}>
              重试
            </button>
          </div>
        ) : workflows.length ? (
          <div className="workflow-market-grid">
            {workflows.map((item) => (
              <article className="workflow-market-card hub-ml-card" key={item.id}>
                <header className="hub-card-head">
                  <span className="hub-card-icon"><Workflow size={20} /></span>
                  <div className="hub-card-title">
                    <h3>{item.title}</h3>
                    <small>@{item.author.username} · v{item.version}</small>
                  </div>
                  <b className="hub-badge">{item.category}</b>
                </header>
                <HubStatusBox
                  rows={[
                    { label: "安装状态", value: "可安装", tone: "blue" },
                    {
                      label: "画布规模",
                      value: `${item.materialCount + item.pluginCount + item.executionCount + item.resultCount} 个节点`,
                      tone: "off",
                    },
                  ]}
                />
                <p className="hub-desc">{item.description || "暂无工作流说明"}</p>
                <div className="workflow-card-tags hub-tags">
                  {item.tags.map((tag) => <span key={tag}>#{tag}</span>)}
                  {!item.tags.length && <span>#通用</span>}
                </div>
                <HubSpecs
                  rows={[
                    ["素材位", `${item.materialCount}`],
                    ["插件", `${item.pluginCount}`],
                    ["执行节点", `${item.executionCount}`],
                    ["结果位", `${item.resultCount}`],
                    ["可见范围", item.visibility],
                    ["安装次数", `${item.installCount} 次`],
                  ]}
                />
                <footer className="hub-card-foot">
                  <HubAvail tone="blue" label="可安装" />
                  <div className="hub-card-actions">
                    {isSystemAdmin && (
                      <button
                        type="button"
                        className="workflow-admin-delete"
                        aria-label={`删除画布 ${item.title}`}
                        title="删除共享画布"
                        disabled={busyId === item.id}
                        onClick={() => void deleteWorkflow(item)}
                      >
                        {busyId === item.id ? (
                          <LoaderCircle size={13} className="spin" />
                        ) : (
                          <Trash2 size={13} />
                        )}
                        <span>删除画布</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="hub-action is-primary"
                      disabled={busyId === item.id}
                      onClick={() => void install(item)}
                    >
                      {busyId === item.id ? (
                        <LoaderCircle size={13} className="spin" />
                      ) : (
                        <Download size={13} />
                      )}
                      安装到当前项目
                    </button>
                  </div>
                </footer>
              </article>
            ))}
          </div>
        ) : (
          <div className="extension-empty">
            <span><Workflow size={24} /></span>
            <h3>还没有可用的 Workflow</h3>
            <p>回到画布点击“分享”，即可发布第一个可安装 Workflow。</p>
          </div>
        )
      ) : status === "loading" ? (
        <RegistryLoading label="正在读取 Skill / 插件商城" />
      ) : status === "error" ? (
        <div className="registry-banner is-error">
          <CircleAlert size={16} />
          <span>{error}</span>
          <button type="button" onClick={() => void onRefresh()}>
            重试
          </button>
        </div>
      ) : source === "installed" &&
        (myPackageItems.length ||
          (category === "skill" && workspaceSkills.length)) ? (
        <div className="workflow-market-grid">
          {unifiedSkills.map((skill) => {
            const pkg = skill.pkg;
            const modalityLabels = pkg
              ? getSkillTypeLabels(pkg, os.capabilities)
              : [
                  skillTypeLabel[(skill.modality as NodeKind) ?? "text"] ??
                    "未标注类型",
                ];
            return (
              <article
                className="workflow-market-card package-market-card hub-ml-card is-success"
                key={`uni/${skill.name}`}
              >
                <header className="hub-card-head">
                  <span className="hub-card-icon">
                    <Code2 size={20} />
                  </span>
                  <div className="hub-card-title">
                    <h3>{skill.name}</h3>
                    <small>
                      {pkg
                        ? `v${pkg.version} · ${runtimeMeta[pkg.runtimeType].label}`
                        : "工作区 · SKILL.md"}
                    </small>
                  </div>
                </header>
                <HubStatusBox
                  rows={[
                    { label: "安装状态", value: "已安装", tone: "ok" },
                    { label: "调用方式", value: "画布 / 对话", tone: "off" },
                  ]}
                />
                <p className="hub-desc">{skill.description || "未填写说明"}</p>
                <div className="workflow-card-tags hub-tags">
                  {modalityLabels.map((label) => (
                    <span key={label}>{label}</span>
                  ))}
                  <span>/{skill.name}</span>
                </div>
                <HubSpecs
                  rows={[
                    ["版本", pkg ? `v${pkg.version}` : "工作区"],
                    ["运行时", pkg ? runtimeMeta[pkg.runtimeType].label : "SKILL.md"],
                    ["能力类型", modalityLabels.join(" / ")],
                    ["引用名", `/${skill.name}`],
                  ]}
                />
                <footer className="hub-card-foot">
                  <HubAvail tone="ok" label="可用" />
                  <div className="package-manage-actions hub-card-actions">
                    <button
                      type="button"
                      className="hub-action"
                      disabled={busyId === "edit:" + skill.name}
                      onClick={() => {
                        if (pkg) {
                          onEditSkill(pkg);
                          return;
                        }
                        void openWorkspaceSkillEditor({ name: skill.name });
                      }}
                    >
                      <SquarePen size={13} />
                      修改 Skill
                    </button>
                    <button
                      type="button"
                      className="hub-action is-danger"
                      disabled={busyId === "del:" + skill.name}
                      onClick={() => void deleteUnifiedSkill(skill)}
                    >
                      <Trash2 size={13} />
                      删除
                    </button>
                  </div>
                </footer>
              </article>
            );
          })}
          {myPackageItems
            .filter(
              (item) =>
                !(category === "skill" && item.packageType === "skill"),
            )
            .map((item) => (
            <article className={`workflow-market-card package-market-card hub-ml-card is-${packageInstallStatus(item).kind}`} key={item.id}>
              <header className="hub-card-head">
                <span className="hub-card-icon">
                  {category === "skill" ? <Code2 size={20} /> : <PlugZap size={20} />}
                </span>
                <div className="hub-card-title">
                  <h3>{item.name}</h3>
                  <small>v{item.version} · {runtimeMeta[item.runtimeType].label}</small>
                </div>
                <b className="hub-badge">{packageInstallStatus(item).label}</b>
              </header>
              <HubStatusBox
                rows={[
                  {
                    label: "安装状态",
                    value: packageInstallStatus(item).label,
                    tone: packageInstallStatus(item).kind === "success" ? "ok" : "warn",
                  },
                  {
                    label: category === "skill" ? "能力类型" : "能力数量",
                    value:
                      category === "skill"
                        ? getSkillTypeLabels(item, os.capabilities).join(" / ")
                        : `${item.contributionCount} 项`,
                    tone: "off",
                  },
                ]}
              />
              <p className="hub-desc">{item.description || "未填写说明"}</p>
              <div className="workflow-card-tags hub-tags">
                {category === "skill" ? (
                  getSkillTypeLabels(item, os.capabilities).map((label) => (
                    <span key={label}>{label}</span>
                  ))
                ) : (
                  <>
                    <span>{item.contributionCount} 项能力</span>
                    <span>{item.trustState ?? "unverified"}</span>
                  </>
                )}
              </div>
              <HubSpecs
                rows={[
                  ["版本", `v${item.version}`],
                  ["运行时", runtimeMeta[item.runtimeType].label],
                  ["包类型", item.packageType === "skill" ? "Skill" : "Plugin"],
                  ["状态", packageInstallStatus(item).detail || packageInstallStatus(item).label],
                ]}
              />
              {item.packageType === "plugin" && <PluginStorageLinks item={item} />}
              <footer className="hub-card-foot">
                <HubAvail
                  tone={packageInstallStatus(item).kind === "success" ? "ok" : "warn"}
                  label={packageInstallStatus(item).detail || packageInstallStatus(item).label}
                />
                {(item.canManage ||
                  (item.packageType === "skill" &&
                    item.availabilitySource === "added")) && (
                  <div className="package-manage-actions">
                    {item.canManage && (
                      <button
                        type="button"
                        className="secondary-button compact"
                        disabled={busyId === item.id}
                        onClick={() =>
                          item.packageType === "skill"
                            ? onEditSkill(item)
                            : onEditPackage(item)
                        }
                      >
                        <SquarePen size={14} />
                        {item.packageType === "skill"
                          ? "修改 Skill"
                          : "修改插件"}
                      </button>
                    )}
                    {item.packageType === "plugin" &&
                    pluginDockPanels(item).length ? (
                      <button
                        type="button"
                        className="secondary-button compact"
                        disabled={busyId === item.id}
                        onClick={() => {
                          const pinned = setPluginPanelsPinned(
                            pluginDockPanels(item),
                            arePluginPanelsPinned(pluginDockPanels(item)),
                          );
                          onNotice(
                            pinned.includes(pluginDockPanels(item)[0].tabId)
                              ? `${item.name} 已固定到插件台页签。`
                              : `${item.name} 已从工作台页签取消固定。`,
                          );
                        }}
                      >
                        <Pin size={14} />
                        {arePluginPanelsPinned(pluginDockPanels(item))
                          ? "已固定面板"
                          : "固定到插件台"}
                      </button>
                    ) : null}
                    {item.canManage && item.packageType === "plugin" && (
                      <PluginCardQuickSettings
                        key={`${item.id}:${item.accessScope}:${mediaPluginTypes(item).join(",")}`}
                        item={item}
                        disabled={busyId === item.id}
                        onSave={(settings) =>
                          savePluginSettings(item, settings)
                        }
                      />
                    )}
                    {item.packageType === "skill" &&
                    item.availabilitySource === "added" ? (
                      <button
                        type="button"
                        className="danger-text-button"
                        disabled={busyId === item.id}
                        onClick={() => void removeAvailableSkill(item)}
                      >
                        <Trash2 size={14} />
                        移除
                      </button>
                    ) : item.canManage ? (
                      <button
                        type="button"
                        className="danger-text-button"
                        disabled={busyId === item.id}
                        onClick={async () => {
                          if (!(await dialog.confirm(
                            `删除“${item.name}”后，画布中的对应选项也会同步移除。`,
                            {
                              title: "删除扩展能力",
                              confirmText: "确认删除",
                              tone: "danger",
                            },
                          ))) return;
                          setBusyId(item.id);
                          try {
                            await os.uninstallPackage(item.id);
                            await onRefresh();
                            onNotice(`${item.name} 已删除。`);
                          } catch (reason) {
                            onNotice(
                              reason instanceof Error
                                ? reason.message
                                : "删除失败",
                              "error",
                            );
                          } finally {
                            setBusyId("");
                          }
                        }}
                      >
                        <Trash2 size={14} />
                        删除
                      </button>
                    ) : null}
                  </div>
                )}
              </footer>
            </article>
          ))}
        </div>
      ) : source === "private" && privatePackageItems.length ? (
        <div className="workflow-market-grid">
          {privatePackageItems.map((item) => (
            <article className="workflow-market-card package-market-card hub-ml-card" key={item.id}>
              <header className="hub-card-head">
                <span className="hub-card-icon">
                  {category === "skill" ? <Code2 size={20} /> : <PlugZap size={20} />}
                </span>
                <div className="hub-card-title">
                  <h3>{item.name}</h3>
                  <small>v{item.version} · {runtimeMeta[item.runtimeType].label}</small>
                </div>
                <b className="hub-badge">私有</b>
              </header>
              <HubStatusBox
                rows={[
                  { label: "可见范围", value: "仅自己可见", tone: "blue" },
                  {
                    label: category === "skill" ? "能力类型" : "能力数量",
                    value:
                      category === "skill"
                        ? getSkillTypeLabels(item, os.capabilities).join(" / ")
                        : `${item.contributionCount} 项`,
                    tone: "off",
                  },
                ]}
              />
              <p className="hub-desc">{item.description || "未填写说明"}</p>
              <div className="workflow-card-tags hub-tags">
                {category === "skill" ? (
                  getSkillTypeLabels(item, os.capabilities).map((label) => (
                    <span key={label}>{label}</span>
                  ))
                ) : (
                  <>
                    <span>{item.contributionCount} 项能力</span>
                    <span>仅自己可见</span>
                  </>
                )}
              </div>
              <HubSpecs
                rows={[
                  ["版本", `v${item.version}`],
                  ["运行时", runtimeMeta[item.runtimeType].label],
                  ["包类型", item.packageType === "skill" ? "Skill" : "Plugin"],
                  ["可见范围", "私有"],
                ]}
              />
              {item.packageType === "plugin" && <PluginStorageLinks item={item} />}
              {item.canManage && item.packageType === "plugin" && (
                <footer className="hub-card-foot">
                  <HubAvail tone="blue" label="私有可用" />
                  <div className="package-manage-actions">
                    <button
                      type="button"
                      className="secondary-button compact"
                      disabled={busyId === item.id}
                      onClick={() => onEditPackage(item)}
                    >
                      <SquarePen size={14} />
                      修改
                    </button>
                    <PluginCardQuickSettings
                      key={`${item.id}:${item.accessScope}:${mediaPluginTypes(item).join(",")}`}
                      item={item}
                      disabled={busyId === item.id}
                      onSave={(settings) =>
                        savePluginSettings(item, settings)
                      }
                    />
                  </div>
                </footer>
              )}
            </article>
          ))}
        </div>
      ) : source === "shared" &&
        (ownedSharedPackageItems.length ||
          otherSharedPackageItems.length ||
          (category === "skill" && skillMarketListings.length)) ? (
        <div className="workflow-market-grid">
          {ownedSharedPackageItems.map((item) => (
            <article
              className="workflow-market-card package-market-card hub-ml-card"
              key={item.id}
            >
              <header className="hub-card-head">
                <span className="hub-card-icon">
                  {category === "skill" ? (
                    <Code2 size={20} />
                  ) : (
                    <PlugZap size={20} />
                  )}
                </span>
                <div className="hub-card-title">
                  <h3>{item.name}</h3>
                  <small>
                    v{item.version} · {runtimeMeta[item.runtimeType].label}
                  </small>
                </div>
                <b className="hub-badge">已发布</b>
              </header>
              <HubStatusBox
                rows={[
                  {
                    label: "发布状态",
                    value: item.enabled
                      ? "已发布"
                      : item.trustState === "quarantined"
                        ? "已隔离"
                        : "等待安全审核",
                    tone: item.enabled ? "ok" : "warn",
                  },
                  {
                    label: category === "skill" ? "能力类型" : "能力数量",
                    value:
                      category === "skill"
                        ? getSkillTypeLabels(item, os.capabilities).join(" / ")
                        : `${item.contributionCount} 项`,
                    tone: "off",
                  },
                ]}
              />
              <p className="hub-desc">{item.description || "未填写说明"}</p>
              <div className="workflow-card-tags hub-tags">
                {category === "skill" ? (
                  getSkillTypeLabels(item, os.capabilities).map((label) => (
                    <span key={label}>{label}</span>
                  ))
                ) : (
                  <>
                    <span>{item.contributionCount} 项能力</span>
                    <span>
                      {item.enabled
                        ? "已发布"
                        : item.trustState === "quarantined"
                          ? "已隔离"
                          : "等待安全审核"}
                    </span>
                  </>
                )}
              </div>
              <HubSpecs
                rows={[
                  ["版本", `v${item.version}`],
                  ["运行时", runtimeMeta[item.runtimeType].label],
                  ["发布者", "我"],
                  ["包类型", item.packageType === "skill" ? "Skill" : "Plugin"],
                ]}
              />
              {item.packageType === "plugin" && <PluginStorageLinks item={item} />}
              {item.canManage && (
                <footer className="hub-card-foot">
                  <HubAvail tone={item.enabled ? "ok" : "warn"} label={item.enabled ? "已发布" : "待审核"} />
                  <div className="package-manage-actions">
                    <button
                      type="button"
                      className="secondary-button compact"
                      disabled={busyId === item.id}
                      onClick={() =>
                        item.packageType === "plugin"
                          ? onEditPackage(item)
                          : onEditSkill(item)
                      }
                    >
                      {busyId === item.id ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <SquarePen size={14} />
                      )}
                      修改
                    </button>
                    {item.packageType === "plugin" && (
                      <PluginCardQuickSettings
                        key={`${item.id}:${item.accessScope}:${mediaPluginTypes(item).join(",")}`}
                        item={item}
                        disabled={busyId === item.id}
                        onSave={(settings) =>
                          savePluginSettings(item, settings)
                        }
                      />
                    )}
                    {item.packageType === "skill" && (
                      <button
                        type="button"
                        className="danger-text-button"
                        disabled={busyId === item.id}
                        onClick={() => void deleteSharedSkill(item)}
                      >
                        <Trash2 size={14} />
                        删除
                      </button>
                    )}
                  </div>
                </footer>
              )}
            </article>
          ))}
          {otherSharedPackageItems.map((item) => (
            <article className="workflow-market-card package-market-card hub-ml-card" key={item.id}>
              <header className="hub-card-head">
                <span className="hub-card-icon">
                  {category === "skill" ? <Code2 size={20} /> : <PlugZap size={20} />}
                </span>
                <div className="hub-card-title">
                  <h3>{item.name}</h3>
                  <small>
                    @{item.publisher.username} · v{item.version}
                  </small>
                </div>
                <b className="hub-badge">已发布</b>
              </header>
              <HubStatusBox
                rows={[
                  {
                    label: "安装状态",
                    value: item.installed
                      ? item.packageType === "skill"
                        ? "已添加"
                        : "已安装"
                      : "可安装",
                    tone: item.installed ? "ok" : "blue",
                  },
                  {
                    label: category === "skill" ? "能力类型" : "权限范围",
                    value:
                      category === "skill"
                        ? getSkillTypeLabels(item, os.capabilities).join(" / ")
                        : item.permissions.length
                          ? `${item.permissions.length} 项权限`
                          : "零权限",
                    tone: "off",
                  },
                ]}
              />
              <p className="hub-desc">{item.description || "未填写说明"}</p>
              <div className="workflow-card-tags hub-tags">
                {category === "skill" ? (
                  getSkillTypeLabels(item, os.capabilities).map((label) => (
                    <span key={label}>{label}</span>
                  ))
                ) : item.permissions.length ? (
                  item.permissions.slice(0, 4).map((permission) => (
                    <span key={permission}>{permission}</span>
                  ))
                ) : (
                  <span>零权限</span>
                )}
              </div>
              <HubSpecs
                rows={[
                  ["作者", `@${item.publisher.username}`],
                  ["版本", `v${item.version}`],
                  ["运行时", runtimeMeta[item.runtimeType].label],
                  ["权限", item.permissions.length ? `${item.permissions.length} 项` : "零权限"],
                ]}
              />
              <footer className="hub-card-foot">
                <HubAvail
                  tone={item.installed ? "ok" : "blue"}
                  label={item.installed ? "已安装" : "可安装"}
                />
                <div className="hub-card-actions">
                <button
                  type="button"
                  className="primary-button compact"
                  disabled={item.installed || busyId === item.id}
                  onClick={() => void addMarketplacePackage(item)}
                >
                  {busyId === item.id ? (
                    <LoaderCircle size={14} className="spin" />
                  ) : (
                    item.packageType === "skill" ? (
                      <PackagePlus size={14} />
                    ) : (
                      <Download size={14} />
                    )
                  )}
                  {item.installed
                    ? item.packageType === "skill"
                      ? "已添加"
                      : "已安装"
                    : item.packageType === "skill"
                      ? "添加到可用 Skill"
                      : "安装"}
                </button>
                {isSystemAdmin && item.packageType === "skill" && (
                  <button
                    type="button"
                    className="danger-text-button"
                    disabled={busyId === item.id}
                    onClick={() => void deleteSharedSkill(item)}
                  >
                    <Trash2 size={14} />
                    删除
                  </button>
                )}
                </div>
              </footer>
            </article>
          ))}
          {category === "skill" &&
            skillMarketListings.map((item) => {
              const key = item.publisherId + "/" + item.name;
              const mine = item.publisherId === userId;
              const installed = hasDesktopFs
                ? installedSkillNames.has(item.name)
                : item.localCopy;
              return (
                <article className="workflow-market-card package-market-card hub-ml-card" key={key}>
                  <header className="hub-card-head">
                    <span className="hub-card-icon">
                      <Code2 size={20} />
                    </span>
                    <div className="hub-card-title">
                      <h3>{item.name}</h3>
                      <small>
                        @{item.publisherName || "匿名"} · {item.publishedAt.slice(0, 10)}
                      </small>
                    </div>
                    <b className="hub-badge">{mine ? "我发布的" : installed ? "已安装" : "可安装"}</b>
                  </header>
                  <HubStatusBox
                    rows={[
                      {
                        label: "安装状态",
                        value: installed ? "已安装" : "可安装",
                        tone: installed ? "ok" : "blue",
                      },
                      {
                        label: "技能来源",
                        value: "SKILL.md",
                        tone: "off",
                      },
                    ]}
                  />
                  <p className="hub-desc">{item.description || "未填写说明"}</p>
                  <div className="workflow-card-tags hub-tags">
                    <span>SKILL.md</span>
                    <span>装进小逻工作区</span>
                    {installed ? <span>本地已有</span> : null}
                  </div>
                  <HubSpecs
                    rows={[
                      ["发布者", `@${item.publisherName || "匿名"}`],
                      ["发布日期", item.publishedAt.slice(0, 10)],
                      ["格式", "SKILL.md"],
                      ["安装位置", "小逻工作区"],
                    ]}
                  />
                  <footer className="hub-card-foot">
                    <HubAvail tone={installed ? "ok" : "blue"} label={installed ? "已安装" : "可安装"} />
                    <div className="hub-card-actions">
                    <button
                      type="button"
                      className="primary-button compact"
                      disabled={installed || busyId === key}
                      onClick={() => void marketAct(item)}
                    >
                      {busyId === key ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <PackagePlus size={14} />
                      )}
                      {installed ? "已安装" : "安装"}
                    </button>
                    </div>
                  </footer>
                </article>
              );
            })}
          {category === "skill" && marketStatus === "error" && (
            <div
              className="registry-banner is-error"
              style={{ gridColumn: "1 / -1" }}
            >
              <CircleAlert size={16} />
              <span>技能商城读取失败：{marketError}</span>
              <button type="button" onClick={() => void loadSkillMarket()}>
                重试
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="extension-empty">
          <span>{category === "skill" ? <Code2 size={24} /> : <PlugZap size={24} />}</span>
          <h3>
            {source === "installed"
              ? `当前账号还没有可用${category === "skill" ? " Skill" : "插件"}`
              : `暂时没有可安装的${category === "skill" ? " Skill" : "插件"}`}
          </h3>
          <p>
            {source === "installed"
              ? "在对话框中描述需求或上传 Package，创建或导入后会同步到这里和画布。"
              : `系统发布的${category === "skill" ? " Skill" : "插件"}会显示在这里供安装。`}
            {category === "skill"
              ? "也可以直接对小逻说“安装 XX 技能”一步装好。"
              : ""}
          </p>
          {source === "installed" && category === "plugin" ? (
            <button
              type="button"
              className="secondary-button compact"
              disabled={busyId === "sample-panel-plugin"}
              onClick={() => void installSamplePanelPlugin()}
            >
              {busyId === "sample-panel-plugin" ? (
                <LoaderCircle size={14} className="spin" />
              ) : (
                <PlugZap size={14} />
              )}
              安装示例面板插件
            </button>
          ) : null}
        </div>
      )}
      {editingSkill && (
        <div
          className="extension-modal-backdrop"
          role="presentation"
          onMouseDown={() => setEditingSkill(null)}
        >
          <div
            className="extension-modal package-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`修改 Skill ${editingSkill.name}`}
            onMouseDown={(event) => event.stopPropagation()}
            style={{ width: "min(760px, 92vw)" }}
          >
            <div className="modal-heading">
              <div>
                <h2>修改 Skill：{editingSkill.name}</h2>
                <p>
                  直接编辑 SKILL.md 正文，保存后对话与斜杠引用即按新内容生效。
                </p>
              </div>
              <button type="button" onClick={() => setEditingSkill(null)}>
                <X size={18} />
              </button>
            </div>
            <textarea
              className="skill-editor-textarea"
              value={editingSkill.content}
              onChange={(event) =>
                setEditingSkill({
                  name: editingSkill.name,
                  content: event.target.value,
                })
              }
              rows={18}
              spellCheck={false}
            />
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setEditingSkill(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={busyId === "edit-save:" + editingSkill.name}
                onClick={() => void saveWorkspaceSkillEdit()}
              >
                {busyId === "edit-save:" + editingSkill.name ? (
                  <LoaderCircle size={14} className="spin" />
                ) : (
                  <Check size={14} />
                )}
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

