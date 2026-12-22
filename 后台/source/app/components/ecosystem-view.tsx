"use client";

import {
  Activity,
  ArrowRight,
  BadgeCheck,
  BookOpen,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Cloud,
  Code2,
  Copy,
  KeyRound,
  Layers3,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Store,
  Terminal,
  Trash2,
  Wrench,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { IntentOSController } from "../hooks/use-intent-os";
import { useAppDialog } from "./app-dialog";

type EcosystemTab =
  | "overview"
  | "protocols"
  | "sdk"
  | "marketplace"
  | "hybrid"
  | "compat";

type ProtocolItem = {
  slug: string;
  name: string;
  version: string;
  status: string;
  description: string;
  compatibility?: Record<string, unknown>;
};

type ApiKeyItem = {
  id: string;
  name: string;
  prefix: string;
  scopes?: string[];
  status?: string;
  createdAt?: string;
  expiresAt?: string | null;
  lastUsedAt?: string | null;
};

type PublisherItem = {
  id: string;
  slug: string;
  displayName: string;
  status: string;
  website?: string | null;
};

type PublisherKeyItem = {
  id: string;
  publisherId: string;
  algorithm: string;
  fingerprintSha256: string;
  status: string;
};

type DeveloperOverview = {
  workspaceId: string;
  user: { displayName: string; username: string };
  protocolVersion: string;
  protocolCount: number;
  protocols: ProtocolItem[];
  apiKeys: ApiKeyItem[];
  components: {
    total: number;
    enabled: number;
    byType: Record<string, number>;
  };
  marketplace: Record<string, unknown>;
  hybrid: Record<string, unknown> & { endpoints?: HybridEndpoint[] };
  templates: Array<{
    id: string;
    name: string;
    command: string;
    description: string;
  }>;
  endpoints: Record<string, string>;
  docs: Array<{ title: string; body: string }>;
};

type MarketplaceItem = {
  packageKey: string;
  packageId?: string;
  name: string;
  description: string;
  category: string;
  version: string;
  versions: Array<{
    version: string;
    packageId?: string;
    dependencies?: Array<{ id: string; version: string }>;
    publishedAt?: string;
    capabilityKeys?: string[];
  }>;
  dependencies: Array<{ id: string; version: string; optional?: boolean }>;
  permissions: string[];
  publisher?: { displayName?: string; username?: string };
  rating: number;
  reviewCount: number;
  installCount: number;
  listingStatus?: string;
  updatedAt?: string;
};

type HybridEndpoint = {
  id: string;
  name: string;
  url: string;
  kind?: string;
  mode?: string;
  localFallback?: string;
  critical?: boolean;
  status?: string;
  workspaceId?: string;
};

type HybridQueue = {
  total: number;
  pending: number;
  synced?: number;
  items?: Array<Record<string, unknown>>;
};

const TABS: Array<{ id: EcosystemTab; label: string; icon: typeof Store }> = [
  { id: "overview", label: "概览", icon: Layers3 },
  { id: "protocols", label: "十类协议", icon: Braces },
  { id: "sdk", label: "SDK / CLI", icon: Terminal },
  { id: "marketplace", label: "生态集市", icon: Store },
  { id: "hybrid", label: "混合运行", icon: Cloud },
  { id: "compat", label: "兼容迁移", icon: RotateCcw },
];

/** 嵌入模式的空概览：只为了让集市列表渲染，不显示任何统计数字 */
const EMPTY_OVERVIEW = {
  workspaceId: "",
  user: { displayName: "", username: "" },
  protocolVersion: "",
  protocolCount: 0,
  protocols: [],
  apiKeys: [],
  components: { total: 0, enabled: 0, byType: {} },
  marketplace: {},
  hybrid: {},
  templates: [],
  endpoints: {},
  docs: [],
} as unknown as DeveloperOverview;

async function readApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error ?? `请求失败（${response.status}）`);
  return payload as T;
}

function starText(rating: number) {
  const rounded = Math.round(rating * 2) / 2;
  return "★".repeat(Math.floor(rounded)) + (rounded % 1 ? "☆" : "");
}

function categoryLabel(category: string) {
  const map: Record<string, string> = {
    skill: "Skill",
    agent: "Agent",
    plugin: "插件",
    workflow: "Workflow",
    app: "App",
    tool: "Tool",
  };
  return map[category] ?? category;
}

export function EcosystemView({
  os,
  initialTab,
  hideMarketplace = false,
  embedded = false,
}: {
  os: IntentOSController;
  initialTab: "developer" | "marketplace";
  /** 集市只在「能力库 → 应用 → 发现」保留入口，其它位置的开发者中心不再重复展示 */
  hideMarketplace?: boolean;
  /** 嵌进「应用 → 发现」：只渲染集市列表，不重复页头和生态控制台页签 */
  embedded?: boolean;
}) {
  const workspaceId = os.workspaceId;
  const dialog = useAppDialog();
  const [tab, setTab] = useState<EcosystemTab>(
    embedded || initialTab === "marketplace" ? "marketplace" : "overview",
  );
  const [overviewState, setOverview] = useState<DeveloperOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [publishers, setPublishers] = useState<PublisherItem[]>([]);
  const [publisherKeys, setPublisherKeys] = useState<PublisherKeyItem[]>([]);
  const [busy, setBusy] = useState("");

  const [marketItems, setMarketItems] = useState<MarketplaceItem[]>([]);
  const [marketStatus, setMarketStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [marketError, setMarketError] = useState("");
  const [marketQuery, setMarketQuery] = useState("");
  const [marketCategory, setMarketCategory] = useState("all");
  const [expandedKey, setExpandedKey] = useState("");
  const [expandedProtocol, setExpandedProtocol] = useState("");

  const [queue, setQueue] = useState<HybridQueue | null>(null);
  const [endpointName, setEndpointName] = useState("本地优先端点");
  const [endpointUrl, setEndpointUrl] = useState("http://127.0.0.1:8787/invoke");
  const [endpointFallback, setEndpointFallback] = useState("echo");
  const [endpointMode, setEndpointMode] = useState("local-first");
  const [invokeTarget, setInvokeTarget] = useState("");
  const [invokeInput, setInvokeInput] = useState('{"text":"你好"}');
  const [invokeResult, setInvokeResult] = useState<string>("");

  const visibleTabs = hideMarketplace
    ? TABS.filter((item) => item.id !== "marketplace")
    : TABS;

  const [migrateSource, setMigrateSource] = useState(
    '{\n  "id": "legacy.skill.demo",\n  "name": "旧版 Skill",\n  "version": "0.1.0",\n  "type": "skill",\n  "contributes": { "skills": [{ "id": "legacy.skill.demo.main", "title": "旧版" }] }\n}',
  );
  const [migrateResult, setMigrateResult] = useState("");

  const loadOverview = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError("");
    try {
      const data = await readApi<DeveloperOverview>(
        `/api/v2/developer/overview?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      setOverview(data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "读取开发者概览失败");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  const loadMarketplace = useCallback(async () => {
    if (!workspaceId) return;
    setMarketStatus("loading");
    setMarketError("");
    try {
      const data = await readApi<{ items: MarketplaceItem[]; total: number }>(
        `/api/v2/marketplace?workspaceId=${encodeURIComponent(workspaceId)}&limit=100`,
      );
      setMarketItems(data.items ?? []);
      setMarketStatus("ready");
    } catch (reason) {
      setMarketError(
        reason instanceof Error ? reason.message : "读取生态集市失败",
      );
      setMarketStatus("error");
    }
  }, [workspaceId]);

  const loadPublishers = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const data = await readApi<{
        publishers: PublisherItem[];
        keys: PublisherKeyItem[];
      }>(
        `/api/v2/developer/publishers?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      setPublishers(data.publishers ?? []);
      setPublisherKeys(data.keys ?? []);
    } catch {
      setPublishers([]);
      setPublisherKeys([]);
    }
  }, [workspaceId]);

  const loadQueue = useCallback(async () => {    if (!workspaceId) return;
    try {
      const data = await readApi<HybridQueue>(
        `/api/v2/hybrid/queue?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      setQueue(data);
    } catch {
      setQueue(null);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (embedded) return;
    void loadOverview();
  }, [embedded, loadOverview]);

  useEffect(() => {
    if (embedded) return;
    void loadPublishers();
  }, [embedded, loadPublishers]);

  useEffect(() => {
    void loadMarketplace();
  }, [loadMarketplace]);

  useEffect(() => {
    if (tab === "hybrid") void loadQueue();
  }, [tab, loadQueue]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const filteredMarket = useMemo(() => {
    const keyword = marketQuery.trim().toLowerCase();
    return marketItems.filter((item) => {
      if (marketCategory !== "all" && categoryLabel(item.category) !== marketCategory) {
        return false;
      }
      if (!keyword) return true;
      return [item.name, item.packageKey, item.description, categoryLabel(item.category)]
        .join(" ")
        .toLowerCase()
        .includes(keyword);
    });
  }, [marketItems, marketQuery, marketCategory]);

  async function createKey() {
    const name = await dialog.prompt("给这个开发者 API Key 起一个名称。", {
      title: "创建 API Key",
      inputLabel: "Key 名称",
      defaultValue: "CLI 本机",
      placeholder: "例如：CI 发布密钥",
      confirmText: "创建",
    });
    if (!name) return;
    setBusy("create-key");
    try {
      const data = await readApi<{
        key: ApiKeyItem;
        token: string;
        warning: string;
      }>("/api/v2/developer/keys", {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          name,
          scopes: [
            "protocol:read",
            "manifest:validate",
            "component:publish",
            "component:install",
            "marketplace:read",
            "marketplace:review",
            "hybrid:invoke",
          ],
          expiresDays: 90,
        }),
      });
      await loadOverview();
      await dialog.alert(
        `${data.warning}\n\n${data.token}\n\nKey 前缀：${data.key.prefix}`,
        { title: "API Key 已创建", tone: "success", confirmText: "我已保存" },
      );
    } catch (reason) {
      await dialog.alert(reason instanceof Error ? reason.message : "创建失败", {
        title: "创建 API Key 失败",
        tone: "danger",
      });
    } finally {
      setBusy("");
    }
  }

  async function revokeKey(item: ApiKeyItem) {
    const confirmed = await dialog.confirm(
      `停用 API Key“${item.name}”？停用后使用该 Key 的 CLI 会立即失效。`,
      { title: "停用 API Key", confirmText: "停用", tone: "danger" },
    );
    if (!confirmed) return;
    setBusy(`revoke-${item.id}`);
    try {
      await readApi(`/api/v2/developer/keys?workspaceId=${encodeURIComponent(workspaceId)}&keyId=${encodeURIComponent(item.id)}`, {
        method: "DELETE",
      });
      await loadOverview();
      setNotice("API Key 已停用");
    } catch (reason) {
      await dialog.alert(reason instanceof Error ? reason.message : "停用失败", {
        title: "停用失败",
        tone: "danger",
      });
    } finally {
      setBusy("");
    }
  }

  async function installPackage(item: MarketplaceItem, version?: string) {
    setBusy(`install-${item.packageKey}`);
    try {
      const data = await readApi<{ action: string; package?: { name?: string; version?: string } }>(
        `/api/v2/marketplace/${encodeURIComponent(item.packageKey)}/install`,
        {
          method: "POST",
          body: JSON.stringify({ workspaceId, version: version ?? item.version }),
        },
      );
      await Promise.all([loadMarketplace(), os.refreshRegistry()]);
      setNotice(
        `${data.package?.name ?? item.name} 已${
          data.action === "updated" ? "更新到" : "安装"
        } ${data.package?.version ?? version ?? item.version}`,
      );
    } catch (reason) {
      await dialog.alert(reason instanceof Error ? reason.message : "安装失败", {
        title: "安装失败",
        tone: "danger",
      });
    } finally {
      setBusy("");
    }
  }

  async function reviewPackage(item: MarketplaceItem) {
    const ratingInput = await dialog.prompt(
      `给“${item.name}”评分：1 - 5 星。`,
      {
        title: "评价组件",
        inputLabel: "评分",
        defaultValue: "5",
        placeholder: "1-5",
        confirmText: "下一步",
      },
    );
    if (!ratingInput) return;
    const rating = Number(ratingInput);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      await dialog.alert("评分必须是 1 到 5 的整数。", { tone: "warning" });
      return;
    }
    const comment = await dialog.prompt("写一句使用感受（可留空）。", {
      title: "评价组件",
      inputLabel: "评价",
      defaultValue: "",
      placeholder: "可选",
      confirmText: "提交评价",
    });
    if (comment === null) return;
    setBusy(`review-${item.packageKey}`);
    try {
      await readApi(`/api/v2/marketplace/${encodeURIComponent(item.packageKey)}/review`, {
        method: "POST",
        body: JSON.stringify({ rating, comment }),
      });
      await loadMarketplace();
      setNotice(`已评价 ${item.name}：${rating} 星`);
    } catch (reason) {
      await dialog.alert(reason instanceof Error ? reason.message : "评价失败", {
        title: "评价失败",
        tone: "danger",
      });
    } finally {
      setBusy("");
    }
  }

  async function rollbackPackage(item: MarketplaceItem) {
    const previous = item.versions.find((version) => version.version !== item.version);
    const target = await dialog.prompt(
      `把“${item.name}”回滚到哪个版本？`,
      {
        title: "版本回滚",
        inputLabel: "目标版本",
        defaultValue: previous?.version ?? "",
        placeholder: "例如 0.9.0",
        confirmText: "回滚",
      },
    );
    if (!target) return;
    setBusy(`rollback-${item.packageKey}`);
    try {
      const data = await readApi<{
        rollback?: { fromVersion?: string; toVersion?: string };
      }>(`/api/v2/marketplace/${encodeURIComponent(item.packageKey)}/rollback`, {
        method: "POST",
        body: JSON.stringify({ workspaceId, targetVersion: target }),
      });
      await Promise.all([loadMarketplace(), os.refreshRegistry()]);
      setNotice(
        `${item.name} 已从 ${data.rollback?.fromVersion ?? item.version} 回滚到 ${
          data.rollback?.toVersion ?? target
        }`,
      );
    } catch (reason) {
      await dialog.alert(reason instanceof Error ? reason.message : "回滚失败", {
        title: "回滚失败",
        tone: "danger",
      });
    } finally {
      setBusy("");
    }
  }

  async function createEndpoint() {
    if (!endpointName.trim() || !endpointUrl.trim()) return;
    setBusy("create-endpoint");
    try {
      await readApi("/api/v2/hybrid/endpoints", {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          name: endpointName.trim(),
          url: endpointUrl.trim(),
          kind: "tool",
          localFallback: endpointFallback,
          mode: endpointMode,
          localFirst: endpointMode !== "remote-first",
          critical: true,
        }),
      });
      await loadOverview();
      setNotice("混合运行端点已添加");
    } catch (reason) {
      await dialog.alert(reason instanceof Error ? reason.message : "添加失败", {
        title: "添加端点失败",
        tone: "danger",
      });
    } finally {
      setBusy("");
    }
  }

  async function removeEndpoint(item: HybridEndpoint) {
    const confirmed = await dialog.confirm(`删除端点“${item.name}”？`, {
      title: "删除端点",
      confirmText: "删除",
      tone: "danger",
    });
    if (!confirmed) return;
    setBusy(`remove-${item.id}`);
    try {
      await readApi(
        `/api/v2/hybrid/endpoints?workspaceId=${encodeURIComponent(workspaceId)}&endpointId=${encodeURIComponent(item.id)}`,
        { method: "DELETE" },
      );
      await loadOverview();
      setNotice("端点已删除");
    } catch (reason) {
      await dialog.alert(reason instanceof Error ? reason.message : "删除失败", {
        title: "删除失败",
        tone: "danger",
      });
    } finally {
      setBusy("");
    }
  }

  async function invokeEndpoint() {
    if (!invokeTarget) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(invokeInput) as Record<string, unknown>;
    } catch {
      await dialog.alert("调用输入必须是 JSON。", { tone: "warning" });
      return;
    }
    setBusy("invoke");
    setInvokeResult("");
    try {
      const data = await readApi<Record<string, unknown>>("/api/v2/hybrid/invoke", {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          endpointId: invokeTarget,
          mode: endpointMode,
          input: parsed,
        }),
      });
      setInvokeResult(JSON.stringify(data, null, 2));
      await loadQueue();
    } catch (reason) {
      setInvokeResult(reason instanceof Error ? reason.message : "调用失败");
    } finally {
      setBusy("");
    }
  }

  async function syncQueue() {
    setBusy("sync");
    try {
      const data = await readApi<{ synced?: number }>("/api/v2/hybrid/queue/sync", {
        method: "POST",
        body: JSON.stringify({ workspaceId }),
      });
      await loadQueue();
      setNotice(`队列已同步：${data.synced ?? 0} 条`);
    } catch (reason) {
      await dialog.alert(reason instanceof Error ? reason.message : "同步失败", {
        title: "同步失败",
        tone: "danger",
      });
    } finally {
      setBusy("");
    }
  }

  async function migrateManifest() {
    let parsed: unknown;
    try {
      parsed = JSON.parse(migrateSource);
    } catch {
      await dialog.alert("Manifest 必须是合法 JSON。", { tone: "warning" });
      return;
    }
    setBusy("migrate");
    setMigrateResult("");
    try {
      const data = await readApi<{
        migration: { manifest: unknown; warnings: string[]; changed: boolean };
      }>("/api/v2/compat/migrate", {
        method: "POST",
        body: JSON.stringify({ manifest: parsed }),
      });
      setMigrateResult(JSON.stringify(data.migration, null, 2));
    } catch (reason) {
      setMigrateResult(reason instanceof Error ? reason.message : "迁移失败");
    } finally {
      setBusy("");
    }
  }

  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value).then(
      () => setNotice("已复制到剪贴板"),
      () => setNotice("复制失败，请手动选择"),
    );
  };

  // 嵌进「应用 → 发现」时只要集市列表：给一个空概览占位，避免为它额外拉开发者概览接口
  const overview = overviewState ?? (embedded ? EMPTY_OVERVIEW : null);

  return (
    <section className={"os-section eco-view" + (embedded ? " is-embedded" : "")} aria-label="生态控制台">
      {!embedded && (
      <header className="os-section-header eco-header">
        <div>
          <span className="eyebrow">ECOSYSTEM</span>
          <h1>{tab === "marketplace" ? "生态集市" : "开发者中心"}</h1>
          <p>
            十类协议、双语言 SDK、agentos CLI、Marketplace 与混合运行；第三方不修改 Kernel，
            通过协议进入 Registry。
          </p>
        </div>
        <div className="header-button-group">
          <button
            type="button"
            className="secondary-button"
            onClick={() => void Promise.all([loadOverview(), loadMarketplace(), loadPublishers(), loadQueue()])}
          >
            <RefreshCw size={14} /> 刷新
          </button>
          <button type="button" className="primary-button" onClick={() => void createKey()}>
            <KeyRound size={14} /> 新建 Key
          </button>
        </div>
      </header>
      )}

      {notice && (
        <div className="eco-notice" role="status">
          <Check size={15} /> {notice}
        </div>
      )}

      {!embedded && loading && !overview && (
        <div className="eco-loading"><Loader2 size={17} className="spin" /> 读取生态状态…</div>
      )}
      {error && (
        <div className="eco-error"><CircleAlert size={16} /> {error}</div>
      )}

      {overview && (
        <>
          {!embedded && (
          <>
          <div className="eco-metrics">
            <Metric label="公共协议" value={`${overview.protocolVersion} / ${overview.protocolCount}`} hint="十类协议已版本化" icon={Braces} />
            <Metric label="组件包" value={overview.components.total} hint={`${overview.components.enabled} 个启用`} icon={Package} />
            <Metric label="API Key" value={overview.apiKeys.length} hint="当前工作区" icon={KeyRound} />
            <Metric label="Marketplace" value={marketItems.length || "—"} hint="已上架组件" icon={Store} />
          </div>

          <div className="eco-tabs" role="tablist" aria-label="生态能力">
            {visibleTabs.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  className={tab === item.id ? "is-active" : ""}
                  onClick={() => setTab(item.id)}
                >
                  <Icon size={14} /> {item.label}
                </button>
              );
            })}
          </div>
          </>
          )}

          {tab === "overview" && (
            <>
              <div className="eco-grid two">
                <article className="eco-card">
                  <header className="eco-card-head">
                    <span className="eco-icon"><Code2 size={18} /></span>
                    <div><small>WORKSPACE</small><h2>开发者身份</h2></div>
                    <em className="eco-status is-good">在线</em>
                  </header>
                  <dl className="eco-kv">
                    <div><dt>用户</dt><dd>{overview.user.displayName}</dd></div>
                    <div><dt>工作区</dt><dd className="mono">{overview.workspaceId.slice(0, 8)}…</dd></div>
                    <div><dt>协议版本</dt><dd className="mono">{overview.protocolVersion}</dd></div>
                    <div><dt>组件分布</dt><dd>{Object.entries(overview.components.byType).map(([key, value]) => `${key} ${value}`).join(" · ") || "—"}</dd></div>
                  </dl>
                </article>

                <article className="eco-card">
                  <header className="eco-card-head">
                    <span className="eco-icon"><KeyRound size={18} /></span>
                    <div><small>DEVELOPER KEYS</small><h2>API Key</h2></div>
                    <button type="button" className="eco-inline-button" onClick={() => void createKey()}>
                      <Plus size={13} /> 新建
                    </button>
                  </header>
                  {overview.apiKeys.length === 0 ? (
                    <div className="eco-empty">还没有 API Key。创建后只显示一次明文，请立即保存。</div>
                  ) : (
                    <div className="eco-list">
                      {overview.apiKeys.slice(0, 5).map((key) => (
                        <div className="eco-list-row" key={key.id}>
                          <div>
                            <b>{key.name}</b>
                            <small className="mono">{key.prefix}… · {key.scopes?.length ?? 0} scopes</small>
                          </div>
                          <span className={"eco-status " + (key.status === "revoked" ? "" : "is-good")}>
                            {key.status ?? "active"}
                          </span>
                          <button
                            type="button"
                            className="eco-icon-button"
                            title="停用 Key"
                            disabled={busy === `revoke-${key.id}`}
                            onClick={() => void revokeKey(key)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              </div>

              <div className="eco-card">
                <header className="eco-card-head">
                  <span className="eco-icon"><BadgeCheck size={18} /></span>
                  <div><small>PUBLISHER TRUST</small><h2>可信发布者</h2></div>
                  <em className="eco-status">
                    {publishers.length ? `${publishers.length} 位` : "未登记"}
                  </em>
                </header>
                {publishers.length === 0 ? (
                  <div className="eco-empty">
                    CLI 先在项目目录运行 <code>agentos publisher init</code> 生成 ECDSA P-256
                    密钥，再运行 <code>agentos publisher register</code> 登记；系统管理员审核为
                    approved 后，签名发布才会被接受。
                  </div>
                ) : (
                  <div className="eco-list">
                    {publishers.map((publisher) => {
                      const key = publisherKeys.find(
                        (item) => item.publisherId === publisher.id,
                      );
                      return (
                        <div className="eco-list-row" key={publisher.id}>
                          <div>
                            <b>{publisher.displayName}</b>
                            <small className="mono">
                              {publisher.slug} · {key ? key.fingerprintSha256.slice(0, 12) : "无密钥"}
                            </small>
                          </div>
                          <span
                            className={
                              "eco-status " +
                              (publisher.status === "approved" ? "is-good" : "")
                            }
                          >
                            {publisher.status}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="eco-grid three">
                {[
                  ["协议目录", "十类公共协议，带 JSON Schema、示例与兼容说明。", `${overview.protocolCount} 类`, Braces],
                  ["开发者门户", "API Key、发布、校验、混合运行与兼容迁移集中在这里。", "已接入", Code2],
                  ...(hideMarketplace
                    ? []
                    : [["生态集市", "版本、依赖、评价、安装与回滚，全部走真实安装链路。", "可安装", Store] as [string, string, string, typeof Store]]),
                ].map(([title, text, badge, Icon]) => {
                  const ItemIcon = Icon as typeof Braces;
                  return (
                    <article className="eco-card eco-mini-card" key={title as string}>
                      <span className="eco-icon"><ItemIcon size={17} /></span>
                      <div><h3>{title as string}</h3><p>{text as string}</p></div>
                      <em className="eco-status is-good">{badge as string}</em>
                    </article>
                  );
                })}
              </div>

              <div className="eco-note">
                <ShieldCheck size={17} />
                <div>
                  <b>当前边界</b>
                  <p>协议与 SDK 已落地，Marketplace 元数据当前落在工作区文件存储；Kernel 和 App Runtime 仍共用原安装与注册链路。</p>
                </div>
                <button type="button" className="eco-inline-button" onClick={() => setTab("sdk")}>
                  查看 SDK <ArrowRight size={13} />
                </button>
              </div>
            </>
          )}

          {tab === "protocols" && (
            <div className="eco-card">
              <header className="eco-card-head">
                <span className="eco-icon"><Braces size={18} /></span>
                <div><small>PUBLIC CONTRACT</small><h2>十类协议目录</h2></div>
                <em className="eco-status is-good">{overview.protocolVersion}</em>
              </header>
              <p className="eco-lead">
                对外协议版本与内部 Package 2.0 分离；校验、发布、Marketplace 和 SDK 都以此为契约。
              </p>
              <div className="eco-protocol-list">
                {overview.protocols.map((protocol) => {
                  const expanded = expandedProtocol === protocol.slug;
                  return (
                    <article className={"eco-protocol" + (expanded ? " is-open" : "")} key={protocol.slug}>
                      <button type="button" className="eco-protocol-head" onClick={() => setExpandedProtocol(expanded ? "" : protocol.slug)}>
                        <span className="eco-protocol-slug mono">{protocol.slug}</span>
                        <b>{protocol.name}</b>
                        <span className="eco-status">{protocol.status}</span>
                        <ChevronDown size={15} />
                      </button>
                      {expanded && (
                        <div className="eco-protocol-body">
                          <p>{protocol.description}</p>
                          <pre className="eco-code">{JSON.stringify(protocol.compatibility ?? {}, null, 2)}</pre>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {tab === "sdk" && (
            <>
              <div className="eco-grid two">
                <article className="eco-card">
                  <header className="eco-card-head">
                    <span className="eco-icon"><Terminal size={18} /></span>
                    <div><small>TYPESCRIPT / PYTHON</small><h2>两套 SDK</h2></div>
                  </header>
                  <p className="eco-lead">定义器与 Client 都在 SDK 内，第三方不修改 Kernel。</p>
                  <dl className="eco-kv">
                    <div><dt>TypeScript</dt><dd className="mono">@xiaoluo/agentos-sdk</dd></div>
                    <div><dt>Python</dt><dd className="mono">agentos-sdk</dd></div>
                    <div><dt>定义器</dt><dd>Skill / Agent / Plugin / App / Workflow / Tool</dd></div>
                  </dl>
                  <p className="eco-hint">构建产物：后台/sdk/typescript/dist；Python 示例可直接运行。</p>
                </article>

                <article className="eco-card">
                  <header className="eco-card-head">
                    <span className="eco-icon"><Sparkles size={18} /></span>
                    <div><small>DEVELOPER LOOP</small><h2>四步发布</h2></div>
                  </header>
                  <ol className="eco-steps">
                    <li><b>init</b><span>生成合规 Manifest 与 README。</span></li>
                    <li><b>test</b><span>本地契约 + 服务端协议与安全扫描。</span></li>
                    <li><b>pack</b><span>打包 Manifest、README 与构建产物。</span></li>
                    <li><b>publish</b><span>进入 Registry 与 Marketplace，可回滚。</span></li>
                  </ol>
                </article>
              </div>

              <div className="eco-card">
                <header className="eco-card-head">
                  <span className="eco-icon"><Terminal size={18} /></span>
                  <div><small>AGENTOS CLI</small><h2>命令与模板</h2></div>
                  <button type="button" className="eco-inline-button" onClick={() => copy(overview.templates.map((item) => item.command).join("\n"))}>
                    <Copy size={13} /> 复制命令
                  </button>
                </header>
                <div className="eco-code-block">
                  <pre className="eco-code">{`agentos init skill dev.skill.example
agentos test
agentos build
agentos pack
agentos publish --changelog "首个版本"
agentos install dev.skill.example
agentos run <endpointId> --input '{"text":"你好"}'
agentos migrate`}</pre>
                </div>
                <div className="eco-template-grid">
                  {overview.templates.map((template) => (
                    <article className="eco-template" key={template.id}>
                      <b>{template.name}</b>
                      <p>{template.description}</p>
                      <code>{template.command}</code>
                    </article>
                  ))}
                </div>
              </div>

              <div className="eco-grid two">
                {overview.docs.map((doc) => (
                  <article className="eco-card eco-doc" key={doc.title}>
                    <BookOpen size={17} />
                    <div><h3>{doc.title}</h3><p>{doc.body}</p></div>
                  </article>
                ))}
              </div>
            </>
          )}

          {tab === "marketplace" && (
            <>
              <div className="eco-market-toolbar">
                <label className="eco-search">
                  <Search size={15} />
                  <input
                    value={marketQuery}
                    placeholder="搜索名称、包唯一标识、描述"
                    onChange={(event) => setMarketQuery(event.target.value)}
                  />
                </label>
                <div className="eco-category-tabs">
                  {["all", "Skill", "Agent", "插件", "Workflow", "App"].map((category) => (
                    <button
                      key={category}
                      type="button"
                      className={marketCategory === category ? "is-active" : ""}
                      onClick={() => setMarketCategory(category)}
                    >
                      {category === "all" ? "全部" : category}
                    </button>
                  ))}
                </div>
                <span className="eco-count">{filteredMarket.length} 个组件</span>
              </div>

              {marketStatus === "loading" && (
                <div className="eco-loading"><Loader2 size={16} className="spin" /> 读取生态集市…</div>
              )}
              {marketStatus === "error" && (
                <div className="eco-error"><CircleAlert size={16} /> {marketError}</div>
              )}
              {marketStatus === "ready" && filteredMarket.length === 0 && (
                <div className="eco-empty">没有匹配组件。发布后这里会显示版本、依赖、评价和安装数。</div>
              )}

              <div className="eco-market-grid">
                {filteredMarket.map((item) => {
                  const expanded = expandedKey === item.packageKey;
                  const busyInstall = busy === `install-${item.packageKey}`;
                  return (
                    <article className={"eco-market-card" + (expanded ? " is-open" : "")} key={item.packageKey}>
                      <header>
                        <span className="eco-market-category">{categoryLabel(item.category)}</span>
                        <span className="eco-status is-good">{item.listingStatus ?? "listed"}</span>
                        <span className="eco-rating" title={`${item.rating} 星`}>
                          <Star size={13} /> {item.rating.toFixed(1)} <small>({item.reviewCount})</small>
                        </span>
                      </header>
                      <h3>{item.name}</h3>
                      <p>{item.description || "暂无描述"}</p>
                      <div className="eco-market-meta">
                        <code>{item.packageKey}@{item.version}</code>
                        <span>{item.installCount} 次安装</span>
                      </div>
                      <div className="eco-market-deps">
                        {item.dependencies.length > 0 ? (
                          item.dependencies.map((dep) => (
                            <span key={dep.id}>{dep.id}@{dep.version}</span>
                          ))
                        ) : (
                          <span className="is-muted">无依赖</span>
                        )}
                      </div>
                      <footer>
                        <button
                          type="button"
                          className="primary-button compact"
                          disabled={busyInstall}
                          onClick={() => void installPackage(item)}
                        >
                          {busyInstall ? <Loader2 size={13} className="spin" /> : <Package size={13} />}
                          {busyInstall ? "安装中" : "安装"}
                        </button>
                        <button type="button" className="secondary-button compact" onClick={() => void reviewPackage(item)}>
                          <Star size={13} /> 评价
                        </button>
                        <button type="button" className="secondary-button compact" onClick={() => void rollbackPackage(item)}>
                          <RotateCcw size={13} /> 回滚
                        </button>
                        <button
                          type="button"
                          className="eco-inline-button"
                          onClick={() => setExpandedKey(expanded ? "" : item.packageKey)}
                        >
                          版本 {item.versions.length} <ChevronRight size={13} />
                        </button>
                      </footer>
                      {expanded && (
                        <div className="eco-market-detail">
                          <div className="eco-version-list">
                            {item.versions.map((version) => (
                              <div className="eco-version-row" key={version.version}>
                                <span className="mono">v{version.version}</span>
                                <span>{version.publishedAt ? new Date(version.publishedAt).toLocaleDateString("zh-CN") : "—"}</span>
                                <span>{version.dependencies?.length ?? 0} 依赖</span>
                                {version.version === item.version ? (
                                  <em className="eco-status is-good">当前</em>
                                ) : (
                                  <button type="button" className="eco-inline-button" onClick={() => void installPackage(item, version.version)}>
                                    安装此版本
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                          <div className="eco-permission-list">
                            {(item.permissions.length ? item.permissions : ["无声明权限"]).map((permission) => (
                              <span key={permission}><ShieldCheck size={12} /> {permission}</span>
                            ))}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </>
          )}

          {tab === "hybrid" && (
            <>
              <div className="eco-grid two">
                <article className="eco-card">
                  <header className="eco-card-head">
                    <span className="eco-icon"><Cloud size={18} /></span>
                    <div><small>HYBRID ENDPOINT</small><h2>添加远程端点</h2></div>
                  </header>
                  <div className="eco-form">
                    <label><span>名称</span><input value={endpointName} onChange={(event) => setEndpointName(event.target.value)} /></label>
                    <label><span>URL</span><input value={endpointUrl} onChange={(event) => setEndpointUrl(event.target.value)} /></label>
                    <label>
                      <span>本地回退</span>
                      <select value={endpointFallback} onChange={(event) => setEndpointFallback(event.target.value)}>
                        <option value="echo">echo</option>
                        <option value="manifest-validate">manifest-validate</option>
                        <option value="skill-summary">skill-summary</option>
                      </select>
                    </label>
                    <label>
                      <span>默认模式</span>
                      <select value={endpointMode} onChange={(event) => setEndpointMode(event.target.value)}>
                        <option value="local-first">local-first</option>
                        <option value="remote-first">remote-first</option>
                        <option value="local-only">local-only</option>
                      </select>
                    </label>
                    <button type="button" className="primary-button" disabled={busy === "create-endpoint"} onClick={() => void createEndpoint()}>
                      <Plus size={13} /> 添加端点
                    </button>
                  </div>
                  <p className="eco-hint">远程不可达时立即执行本地回退，并把请求写入待同步队列。</p>
                </article>

                <article className="eco-card">
                  <header className="eco-card-head">
                    <span className="eco-icon"><Activity size={18} /></span>
                    <div><small>QUEUE</small><h2>本地优先队列</h2></div>
                    <button type="button" className="eco-inline-button" disabled={busy === "sync"} onClick={() => void syncQueue()}>
                      <RefreshCw size={13} /> 同步
                    </button>
                  </header>
                  <dl className="eco-kv">
                    <div><dt>待同步</dt><dd>{queue?.pending ?? 0}</dd></div>
                    <div><dt>总数</dt><dd>{queue?.total ?? 0}</dd></div>
                    <div><dt>已完成</dt><dd>{queue?.synced ?? 0}</dd></div>
                  </dl>
                  <div className="eco-queue-list">
                    {(queue?.items ?? []).slice(0, 5).map((item, index) => (
                      <div className="eco-queue-row" key={String(item.id ?? index)}>
                        <span className="mono">{String(item.id ?? `#${index + 1}`)}</span>
                        <span>{String(item.endpointName ?? item.endpointId ?? "—")}</span>
                        <em>{String(item.status ?? "pending")}</em>
                      </div>
                    ))}
                    {(queue?.items ?? []).length === 0 && <div className="eco-empty">队列为空，断网回退时会自动记录。</div>}
                  </div>
                </article>
              </div>

              <div className="eco-card">
                <header className="eco-card-head">
                  <span className="eco-icon"><Wrench size={18} /></span>
                  <div><small>ENDPOINTS</small><h2>端点与调用</h2></div>
                </header>
                <div className="eco-endpoint-list">
                  {(overview.hybrid.endpoints ?? []).map((item) => (
                    <div className="eco-endpoint-row" key={item.id}>
                      <div>
                        <b>{item.name}</b>
                        <small className="mono">{item.url}</small>
                      </div>
                      <span className="eco-status">{item.mode ?? "local-first"}</span>
                      <span className="eco-status">{item.localFallback ?? "echo"}</span>
                      <button type="button" className="eco-inline-button" onClick={() => { setInvokeTarget(item.id); setTab("hybrid"); }}>
                        <Zap size={13} /> 测试
                      </button>
                      <button type="button" className="eco-icon-button" onClick={() => void removeEndpoint(item)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  {(overview.hybrid.endpoints ?? []).length === 0 && (
                    <div className="eco-empty">还没有端点。先添加一个，再测试本地优先调用。</div>
                  )}
                </div>

                <div className="eco-invoke">
                  <label>
                    <span>调用端点</span>
                    <select value={invokeTarget} onChange={(event) => setInvokeTarget(event.target.value)}>
                      <option value="">选择端点</option>
                      {(overview.hybrid.endpoints ?? []).map((item) => (
                        <option key={item.id} value={item.id}>{item.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>调用模式</span>
                    <select value={endpointMode} onChange={(event) => setEndpointMode(event.target.value)}>
                      <option value="local-first">local-first</option>
                      <option value="remote-first">remote-first</option>
                      <option value="local-only">local-only</option>
                    </select>
                  </label>
                  <label className="eco-invoke-input">
                    <span>输入 JSON</span>
                    <textarea value={invokeInput} onChange={(event) => setInvokeInput(event.target.value)} rows={4} />
                  </label>
                  <button type="button" className="primary-button" disabled={!invokeTarget || busy === "invoke"} onClick={() => void invokeEndpoint()}>
                    {busy === "invoke" ? <Loader2 size={13} className="spin" /> : <Zap size={13} />} 执行
                  </button>
                </div>
                {invokeResult && <pre className="eco-code">{invokeResult}</pre>}
              </div>
            </>
          )}

          {tab === "compat" && (
            <>
              <div className="eco-grid two">
                <article className="eco-card">
                  <header className="eco-card-head">
                    <span className="eco-icon"><RotateCcw size={18} /></span>
                    <div><small>LEGACY MANIFEST</small><h2>v0 → 公共协议</h2></div>
                  </header>
                  <p className="eco-lead">
                    旧 Manifest 不直接改用户库；校验与发布前先迁移到 Package 2.0，并保留警告。
                  </p>
                  <textarea className="eco-textarea" rows={12} value={migrateSource} onChange={(event) => setMigrateSource(event.target.value)} />
                  <button type="button" className="primary-button" disabled={busy === "migrate"} onClick={() => void migrateManifest()}>
                    {busy === "migrate" ? <Loader2 size={13} className="spin" /> : <ArrowRight size={13} />} 执行迁移
                  </button>
                </article>

                <article className="eco-card">
                  <header className="eco-card-head">
                    <span className="eco-icon"><BadgeCheck size={18} /></span>
                    <div><small>RESULT</small><h2>迁移结果</h2></div>
                    {migrateResult && (
                      <button type="button" className="eco-inline-button" onClick={() => copy(migrateResult)}>
                        <Copy size={13} /> 复制
                      </button>
                    )}
                  </header>
                  {migrateResult ? (
                    <pre className="eco-code">{migrateResult}</pre>
                  ) : (
                    <div className="eco-empty">左侧输入旧 Manifest，执行后在这里查看迁移后的 Package 2.0。</div>
                  )}
                </article>
              </div>

              <div className="eco-note">
                <ShieldCheck size={17} />
                <div>
                  <b>兼容策略</b>
                  <p>旧版无 schemaVersion 或 0.x Manifest 只做纯转换；无法识别的字段保留并给出警告，不静默丢弃。</p>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

function Metric({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string;
  value: number | string;
  hint: string;
  icon: typeof Braces;
}) {
  return (
    <article className="eco-metric">
      <span><Icon size={17} /></span>
      <div><small>{label}</small><b>{value}</b><em>{hint}</em></div>
    </article>
  );
}
