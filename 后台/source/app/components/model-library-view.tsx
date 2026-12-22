"use client";

import {
  AudioLines,
  Check,
  CircleAlert,
  Cpu,
  FileInput,
  Image as ImageIcon,
  LoaderCircle,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  Video,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ModelConnection } from "../types";
import type { IntentOSController } from "../hooks/use-intent-os";
import { modelProtocolOptions } from "../lib/model-protocol-options";
import { ModelConnectionsPanel } from "./model-connections-panel";
import { LocalAiSettings } from "./local-ai-settings";
import { useAppDialog } from "./app-dialog";

/** 模型广场独立页：参考「模型广场」——搜索 + 模态筛选 + 计费/状态筛选 + 按模态分组的模型卡片；「已使用」页管 API Key */

type ModalityKey = "text" | "image" | "video" | "audio";
type ModalityFilter = "all" | ModalityKey;
type SourceTab = "custom" | "platform" | "local";

const MODALITY_ORDER: ModalityKey[] = ["video", "image", "text", "audio"];

const MODALITY_META: Record<
  ModalityKey,
  { label: string; tab: string; icon: typeof Video }
> = {
  video: { label: "视频模型", tab: "视频", icon: Video },
  image: { label: "图像模型", tab: "图像", icon: ImageIcon },
  text: { label: "文本模型", tab: "文本", icon: MessageSquareText },
  audio: { label: "音频模型", tab: "音频", icon: AudioLines },
};

const PROTOCOL_LABELS = Object.fromEntries(
  modelProtocolOptions.map((item) => [item.value, item.label]),
) as Record<string, string>;

function protocolLabel(model: ModelConnection) {
  const key = model.protocol ?? model.provider ?? "";
  return PROTOCOL_LABELS[key] ?? "模型接口";
}

function endpointHost(model: ModelConnection) {
  if (!model.baseUrl) return "";
  try {
    return new URL(model.baseUrl).host;
  } catch {
    return model.baseUrl;
  }
}

function modelModalities(model: ModelConnection): ModalityKey[] {
  const list = (model.modalities ?? []).filter((item): item is ModalityKey =>
    MODALITY_ORDER.includes(item as ModalityKey),
  );
  return list.length ? list : ["text"];
}

/** 接口文档导入的连接会把解析出的参数挂在 uiSchema.requestSpec 上 */
function requestSpecParamCount(model: ModelConnection) {
  const spec = (model.uiSchema as { requestSpec?: { parameters?: unknown[] } } | undefined)
    ?.requestSpec;
  return Array.isArray(spec?.parameters) ? spec.parameters.length : 0;
}

function describeModel(model: ModelConnection) {
  const parts = [`通过 ${protocolLabel(model)} 接入，可直接在画布节点中选用并调用`];
  const paramCount = requestSpecParamCount(model);
  if (paramCount > 0) parts.push(`接口文档已解析 ${paramCount} 个可调参数`);
  return `${parts.join("，")}。`;
}

function availability(model: ModelConnection): {
  key: "disabled" | "healthy" | "checking" | "attention";
  label: string;
  stateLabel: string;
} {
  if (model.enabled === false) {
    return { key: "disabled", label: "已停用", stateLabel: "已停用" };
  }
  if (model.state === "healthy") {
    return { key: "healthy", label: "可用", stateLabel: "连接正常" };
  }
  if (model.state === "checking") {
    return { key: "checking", label: "检测中", stateLabel: "正在检测" };
  }
  return { key: "attention", label: "待检测", stateLabel: "待检测 / 连接异常" };
}

function checkedLabel(value?: string | null) {
  if (!value) return "尚未检测";
  const date = new Date(
    value.includes("T") || value.includes("-") ? value : value.replace(" ", "T"),
  );
  if (Number.isNaN(date.getTime())) return "尚未检测";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function circuitLabel(model: ModelConnection) {
  if (model.circuitState === "open") return "已打开";
  if (model.circuitState === "half_open") return "恢复检测";
  return "正常";
}

export function ModelLibraryView({
  os,
  onUseModel,
  initialUsedDoc,
  onUsedDocConsumed,
}: {
  os: IntentOSController;
  onUseModel: (model: ModelConnection) => void;
  /** 对话器识别的接口文档：自动切到「已使用」并打开文档导入 */
  initialUsedDoc?: string;
  onUsedDocConsumed?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<SourceTab>("custom");
  const [modality, setModality] = useState<ModalityFilter>("all");
    const [busyId, setBusyId] = useState("");
  const [feedback, setFeedback] = useState<{
    modelId: string;
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editRequestId, setEditRequestId] = useState<string | null>(null);
  const [panelMode, setPanelMode] = useState<"create" | "doc" | null>(null);
  const dialog = useAppDialog();

  const models = os.models;

  function requestEdit(model: ModelConnection) {
    setPanelMode(null);
    setEditRequestId(model.id);
  }

  async function removeCustomModel(model: ModelConnection) {
    const ok = await dialog.confirm(
      `删除“${model.name}”后，节点将不再能选择这个模型。`,
      { title: "删除模型连接", confirmText: "删除模型", tone: "danger" },
    );
    if (!ok) return;
    try {
      await os.deleteModel(model.id);
      setFeedback({
        modelId: "__all__",
        tone: "success",
        message: `已删除 ${model.name}。`,
      });
    } catch (error) {
      setFeedback({
        modelId: "__all__",
        tone: "error",
        message: error instanceof Error ? error.message : "删除模型失败",
      });
    }
  }

  // 对话器带来接口文档：由面板打开文档导入
  useEffect(() => {
    if (initialUsedDoc?.trim()) {
      setEditRequestId(null);
      setPanelMode("doc");
    }
  }, [initialUsedDoc]);

  const counts = useMemo(() => {
    const byModality: Record<"all" | ModalityKey, number> = {
      all: models.length,
      text: 0,
      image: 0,
      video: 0,
      audio: 0,
    };
    let disabled = 0;
    for (const model of models) {
      const list = modelModalities(model);
      for (const key of list) byModality[key] += 1;
      if (model.enabled === false) disabled += 1;
    }
    return { byModality, disabled };
  }, [models]);

  const keyword = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    if (source === "local") return [];
    return models.filter((model) => {
      const list = modelModalities(model);
      if (source === "custom" && model.official === true) return false;
      if (source === "platform" && model.official !== true) return false;
      // 模态是「自定义 / 平台模型」下的二级分类
      if (modality !== "all" && !list.includes(modality)) return false;
      if (!keyword) return true;
      const haystack = [
        model.name,
        model.modelName ?? "",
        model.id,
        protocolLabel(model),
        endpointHost(model),
        ...(model.capabilityTags ?? []),
        ...list.map((key) => `${MODALITY_META[key].label} ${MODALITY_META[key].tab}`),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [models, source, modality, keyword]);

  const officialCount = useMemo(
    () => models.filter((model) => model.official === true).length,
    [models],
  );
  const customCount = models.length - officialCount;

  // 「自定义 / 平台模型」下二级模态分类的数量（按当前来源统计）
  const subCounts = useMemo(() => {
    const scoped = models.filter((model) =>
      source === "platform"
        ? model.official === true
        : model.official !== true,
    );
    const byModality: Record<ModalityFilter, number> = {
      all: scoped.length,
      text: 0,
      image: 0,
      video: 0,
      audio: 0,
    };
    for (const model of scoped) {
      for (const key of modelModalities(model)) byModality[key] += 1;
    }
    return byModality;
  }, [models, source]);

  // 统一按模态分组展示（分类由顶部「自定义 / 平台模型」tab 控制）
  const sections = useMemo(() => {
    const groups: Array<{ key: ModalityKey; items: ModelConnection[] }> = [];
    for (const key of MODALITY_ORDER) {
      const items = filtered.filter((model) =>
        modelModalities(model).includes(key),
      );
      if (items.length) groups.push({ key, items });
    }
    return groups;
  }, [filtered]);

  async function refresh() {
    setRefreshing(true);
    try {
      await os.refreshRegistry();
    } catch (error) {
      setFeedback({
        modelId: "__all__",
        tone: "error",
        message: error instanceof Error ? error.message : "刷新模型广场失败",
      });
    } finally {
      setRefreshing(false);
    }
  }

  async function testConnection(model: ModelConnection) {
    setBusyId(model.id);
    setFeedback(null);
    try {
      const result = await os.testModel(model.id);
      setFeedback({
        modelId: model.id,
        tone: "success",
        message: `${model.name}：${result.message || "连接正常"}`,
      });
    } catch (error) {
      setFeedback({
        modelId: model.id,
        tone: "error",
        message: error instanceof Error ? error.message : "连接测试失败",
      });
    } finally {
      setBusyId("");
    }
  }

  const loading = os.registryStatus === "loading" && models.length === 0;
  const registryError = os.registryError;

  return (
    <section className="content-view model-library-view" aria-label="模型广场">
      <header className="ml-header">
        <div className="ml-heading">
          <h1>模型广场</h1>
          <p>
            本站当前已启用模型，总计 {models.length} 个
            {counts.disabled > 0 ? `（其中 ${counts.disabled} 个已停用）` : ""}
          </p>
        </div>
        <div className="ml-head-right">
          <label className="ml-search">
            <Search size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索模型名称 / 标签"
              aria-label="搜索模型名称或标签"
            />
            {query && (
              <button
                type="button"
                className="ml-search-clear"
                aria-label="清空搜索"
                onClick={() => setQuery("")}
              >
                <X size={13} />
              </button>
            )}
          </label>
          <button
            type="button"
            className="ml-refresh"
            onClick={() => void refresh()}
            disabled={refreshing}
            title="刷新模型广场"
          >
            {refreshing ? (
              <LoaderCircle className="spin" size={14} />
            ) : (
              <RefreshCw size={14} />
            )}
          </button>
        </div>
      </header>

      <div className="ml-toolbar">
        <div
          className="ml-modes"
          role="tablist"
          aria-label="按来源筛选"
        >
          <button
            type="button"
            role="tab"
            aria-selected={source === "custom"}
            className={source === "custom" ? "is-active" : ""}
            onClick={() => {
              setSource("custom");
              setModality("all");
            }}
          >
            自定义 {customCount}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === "platform"}
            className={source === "platform" ? "is-active" : ""}
            onClick={() => {
              setSource("platform");
              setModality("all");
            }}
          >
            平台模型 {officialCount}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === "local"}
            className={source === "local" ? "is-active" : ""}
            onClick={() => {
              setSource("local");
              setModality("all");
            }}
          >
            本地 AI
          </button>
          </div>
        {source !== "local" && (
          <span className="ml-count">{filtered.length} 个模型</span>
        )}
      </div>

      {!(editRequestId || panelMode) && source !== "local" && (
        <div className="ml-subrow">
          <div
            className="ml-modes ml-submodes"
            role="tablist"
            aria-label="按模态筛选"
          >
            <button
              type="button"
              role="tab"
              aria-selected={modality === "all"}
              className={modality === "all" ? "is-active" : ""}
              onClick={() => setModality("all")}
            >
              全部 {subCounts.all}
            </button>
            {MODALITY_ORDER.map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={modality === key}
                className={modality === key ? "is-active" : ""}
                onClick={() => setModality(key)}
              >
                {MODALITY_META[key].tab} {subCounts[key]}
              </button>
            ))}
          </div>
          {source === "custom" && (
            <div className="ml-subrow-actions">
              <button
                type="button"
                className="ml-add-api"
                onClick={() => {
                  setEditRequestId(null);
                  setPanelMode("create");
                }}
              >
                <Plus size={14} /> 新建 API
              </button>
              <button
                type="button"
                className="ml-import-doc"
                onClick={() => {
                  setEditRequestId(null);
                  setPanelMode("doc");
                }}
              >
                <FileInput size={14} /> 导入文档
              </button>
            </div>
          )}
        </div>
      )}

      {source === "local" ? (
        <LocalAiSettings
          workspaceId={os.workspaceId}
          onModelsChanged={() => void os.refreshRegistry()}
        />
      ) : editRequestId || panelMode ? (
        <ModelConnectionsPanel
          os={os}
          scope="custom"
          heading="模型 API"
          initialApiDoc={panelMode === "doc" ? initialUsedDoc : undefined}
          createRequest={panelMode === "create" ? 1 : 0}
          docImportRequest={panelMode === "doc" ? 1 : 0}
          onDocSeedConsumed={onUsedDocConsumed}
          editRequestId={editRequestId}
          onEditRequestConsumed={() => {}}
          onEditorClose={() => {
            setEditRequestId(null);
            setPanelMode(null);
            void os.refreshRegistry();
          }}
        />
      ) : (
        <>
      {registryError && (
        <div className="ml-banner is-error" role="alert">
          <CircleAlert size={15} />
          <span>模型广场读取失败：{registryError}</span>
        </div>
      )}
      {/* 单个模型的测试结果只在卡片内显示，页面顶部只显示全局提示（刷新/删除等） */}
      {feedback && feedback.modelId === "__all__" && (
        <div
          className={`ml-banner is-${feedback.tone}`}
          role="status"
          aria-live="polite"
        >
          {feedback.tone === "success" ? (
            <Check size={15} />
          ) : (
            <CircleAlert size={15} />
          )}
          <span>{feedback.message}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setFeedback(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {loading ? (
        <div className="ml-empty">
          <LoaderCircle className="spin" size={26} />
          <b>正在读取模型广场</b>
          <small>加载当前工作区已接入的模型</small>
        </div>
      ) : models.length === 0 ? (
        <div className="ml-empty">
          <Cpu size={28} />
          <b>模型广场还是空的</b>
          <small>添加 API Key 连接后，模型会出现在这里</small>
          <div className="ml-empty-actions">
            <button
              type="button"
              className="primary-button"
              onClick={() => setPanelMode("create")}
            >
              <Plus size={15} /> 添加 API Key
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void refresh()}
              disabled={refreshing}
            >
              <RefreshCw size={14} /> 刷新
            </button>
          </div>
        </div>
      ) : sections.length === 0 ? (
        <div className="ml-empty">
          <Search size={26} />
          <b>
            {source === "platform" && officialCount === 0
              ? "还没有平台模型"
              : "没有匹配的模型"}
          </b>
          <small>
            {source === "platform" && officialCount === 0
              ? "由管理员在后台管理 → 平台模型中添加，所有用户可见可用"
              : "换个关键词，或切回「全部」看看"}
          </small>
          {!(source === "platform" && officialCount === 0) && (
            <div className="ml-empty-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setQuery("");
                  setModality("all");
                  if (source === "custom") setSource("platform");
                }}
              >
                清空筛选
              </button>
            </div>
          )}
        </div>
      ) : (
        sections.map((section) => {
          const meta = MODALITY_META[section.key];
          return (
            <div className="ml-section" key={section.key}>
              <div className="ml-section-title">
                <h2>{meta.label}</h2>
                <span>{section.items.length}</span>
              </div>
              <div className="ml-grid">
                {section.items.map((model) => (
                  <ModelCard
                    key={`${section.key}-${model.id}`}
                    model={model}
                    busy={busyId === model.id}
                    feedback={
                      feedback?.modelId === model.id ? feedback : null
                    }
                    onTest={() => void testConnection(model)}
                    onUse={() => onUseModel(model)}
                    onEdit={() => requestEdit(model)}
                    onDelete={() => void removeCustomModel(model)}
                  />
                ))}
              </div>
            </div>
          );
        })
      )}
        </>
      )}
    </section>
  );
}

function ModelCard({
  model,
  busy,
  feedback,
  onTest,
  onUse,
  onEdit,
  onDelete,
}: {
  model: ModelConnection;
  busy: boolean;
  feedback: { tone: "success" | "error"; message: string } | null;
  onTest: () => void;
  onUse: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const primary = modelModalities(model)[0];
  const meta = MODALITY_META[primary];
  const Icon = meta.icon;
  const avail = availability(model);
  const tags = (model.capabilityTags ?? []).filter(Boolean);
  const paramCount = requestSpecParamCount(model);
  const canUse = model.enabled !== false;

  return (
    <article className={`ml-card is-${avail.key}`}>
      <header className="ml-card-head">
        <span className={`ml-logo is-${primary}`}>
          <Icon size={17} />
        </span>
        <div className="ml-card-title">
          <h3 title={model.name}>{model.name}</h3>
          <div className="ml-badges">
            <span>{meta.label}</span>
            {tags.slice(0, 2).map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
          </div>
        </div>
      </header>

      <div className="ml-status-box">
        <div>
          <span>连接状态</span>
          <b className={`is-${avail.key}`}>{avail.stateLabel}</b>
        </div>
        <div>
          <span>最近延迟</span>
          <b>{model.latency || "尚未检测"}</b>
        </div>
      </div>

      <p className="ml-desc">{describeModel(model)}</p>

      <div className="ml-tags">
        <span className="is-protocol">{protocolLabel(model)}</span>
        <span className={`is-scope ${model.official ? "is-official" : ""}`}>
          {model.official
            ? "平台模型"
            : model.accessScope === "workspace"
              ? "自定义 · 企业共享"
              : "自定义"}
        </span>
      </div>

      <dl className="ml-specs">
        <div>
          <dt>模型 ID</dt>
          <dd title={model.modelName || "-"}>{model.modelName || "-"}</dd>
        </div>
        <div>
          <dt>接入端点</dt>
          <dd title={model.baseUrl || "-"}>{endpointHost(model) || "-"}</dd>
        </div>
        <div>
          <dt>最大并发</dt>
          <dd>{model.maxConcurrency ?? "-"}</dd>
        </div>
        <div>
          <dt>失败重试</dt>
          <dd>{model.retryLimit ?? "-"} 次</dd>
        </div>
        <div>
          <dt>熔断状态</dt>
          <dd>{circuitLabel(model)}</dd>
        </div>
        <div>
          <dt>{paramCount > 0 ? "可调参数" : "优先级"}</dt>
          <dd>{paramCount > 0 ? `${paramCount} 个` : (model.priority ?? "-")}</dd>
        </div>
        <div>
          <dt>访问范围</dt>
          <dd>
            {model.official
              ? "所有人可见"
              : model.accessScope === "workspace"
                ? "企业共享"
                : "仅个人"}
          </dd>
        </div>
        <div>
          <dt>最近检测</dt>
          <dd>{checkedLabel(model.lastCheckedAt)}</dd>
        </div>
      </dl>

      {feedback && (
        <div className={`ml-card-feedback is-${feedback.tone}`} role="status">
          {feedback.tone === "success" ? (
            <Check size={13} />
          ) : (
            <CircleAlert size={13} />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      <footer className="ml-card-foot">
        <span className={`ml-avail is-${avail.key}`}>
          <i />
          {avail.label}
        </span>
        <div className="ml-card-actions">
          {onEdit && onDelete ? (
            <>
              <button
                type="button"
                className="ml-test"
                disabled={busy || !canUse}
                title={canUse ? "测试连接" : "已停用的模型不能测试"}
                onClick={onTest}
              >
                {busy ? <LoaderCircle className="spin" size={13} /> : "测试"}
              </button>
              <button
                type="button"
                className="ml-test"
                disabled={busy}
                title="修改这个模型连接"
                onClick={onEdit}
              >
                修改
              </button>
              <button
                type="button"
                className="ml-delete"
                disabled={busy}
                title="删除这个模型连接"
                onClick={onDelete}
              >
                删除
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="ml-test"
                disabled={busy || !canUse || (!model.official && model.canManage === false)}
                title={
                  !canUse
                    ? "已停用的模型不能测试"
                    : !model.official && model.canManage === false
                      ? "只有模型创建者或管理员可以测试"
                      : "测试连接"
                }
                onClick={onTest}
              >
                {busy ? <LoaderCircle className="spin" size={13} /> : "测试"}
              </button>
              <button
                type="button"
                className="ml-use"
                disabled={!canUse}
                title={canUse ? "用这个模型在画布上新建一个节点" : "已停用的模型不能调用"}
                onClick={onUse}
              >
                调用
              </button>
            </>
          )}
        </div>
      </footer>
    </article>
  );
}