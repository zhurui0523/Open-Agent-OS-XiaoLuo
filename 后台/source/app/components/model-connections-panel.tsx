"use client";

import {
  Check,
  CircleAlert,
  FileInput,
  KeyRound,
  Pencil,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { IntentOSController } from "../hooks/use-intent-os";
import type {
  ModelConnection,
  ModelConnectionDraft,
  ModelProtocol,
  ModelProviderTemplate,
  NodeKind,
} from "../types";
import {
  builtInModelParameterSchema,
  DALL_E_3_ENDPOINT,
  DALL_E_3_MODEL,
  GEMINI_IMAGE_ENDPOINT,
  GEMINI_IMAGE_MODEL,
  RUNNINGHUB_MINIMAX_H3_ENDPOINT,
  RUNNINGHUB_MINIMAX_H3_MODEL,
  RUNNINGHUB_MUSE_VIDEO_ECONOMY_ENDPOINT,
  RUNNINGHUB_MUSE_VIDEO_ECONOMY_MODEL,
  RUNNINGHUB_NANO_BANANA_2_ENDPOINT,
  RUNNINGHUB_NANO_BANANA_2_MODEL,
  RUNNINGHUB_RH_IMAGE_2_ENDPOINT,
  RUNNINGHUB_RH_IMAGE_2_MODEL,
  RUNNINGHUB_SEEDANCE_ENDPOINT,
  RUNNINGHUB_SEEDANCE_MODEL,
  RUNNINGHUB_SPARKVIDEO_MINI_MULTIMODAL_ENDPOINT,
  RUNNINGHUB_SPARKVIDEO_MINI_MODEL,
  RUNNINGHUB_SPARKVIDEO_MODEL,
  RUNNINGHUB_SPARKVIDEO_MULTIMODAL_ENDPOINT,
  RUNNINGHUB_SUNO_V5_ENDPOINT,
  RUNNINGHUB_SUNO_V5_MODEL,
  RUNNINGHUB_WAN_3_PRIME_ENDPOINT,
  RUNNINGHUB_WAN_3_PRIME_MODEL,
  defaultProtocolForModelType,
  modelProtocolOptions,
  modelProtocolOptionsForType,
  protocolSupportsModelType,
} from "../lib/model-protocol-options";
import {
  defaultModelInputConstraints,
  MODEL_INPUT_ASSET_KINDS,
  normalizeModelInputConstraints,
} from "../lib/model-input-constraints";
import { useAppDialog } from "./app-dialog";
import { IconButton } from "./icon-button";

/** 面板的数据来源：默认走 os 控制器；后台管理「官方模型」传入自己的后端适配器 */
export interface ModelConnectionsBackend {
  models: ModelConnection[];
  modelProviders?: ModelProviderTemplate[];
  createModel: (draft: ModelConnectionDraft) => Promise<unknown>;
  updateModel: (id: string, draft: ModelConnectionDraft) => Promise<unknown>;
  deleteModel: (id: string) => Promise<unknown>;
  setModelEnabled: (id: string, enabled: boolean) => Promise<unknown>;
  testModel: (id: string) => Promise<{ ok: boolean; message?: string }>;
}

/** 「已使用」的 API Key 管理：从系统中心迁到模型库，负责增 / 改 / 停用 / 删 / 测试 */

const emptyDraft: ModelConnectionDraft = {
  name: "",
  protocol: "openai-compatible",
  baseUrl: "",
  modelName: "",
  modalities: ["text"],
  secretValue: "",
  secretName: "",
  priority: 100,
  fallbackModelId: null,
  maxConcurrency: 2,
  retryLimit: 3,
  circuitFailureThreshold: 5,
  circuitCooldownSeconds: 60,
  parameterSchema: { type: "object", properties: {} },
  uiSchema: {},
  inputConstraints: defaultModelInputConstraints("text", "openai-compatible"),
  capabilityTags: [],
  accessScope: "personal",
};

const protocolLabels = Object.fromEntries(
  modelProtocolOptions.map((item) => [item.value, item.label]),
) as Partial<Record<ModelProtocol, string>>;

function protocolPreset(
  protocol: ModelProtocol,
  modelType: NodeKind,
): Partial<ModelConnectionDraft> {
  if (modelType === "video") {
    if (protocol === "runninghub-sparkvideo-mini-multimodal") {
      return {
        name: `${RUNNINGHUB_SPARKVIDEO_MINI_MODEL} 多模态`,
        modelName: RUNNINGHUB_SPARKVIDEO_MINI_MODEL,
        baseUrl: RUNNINGHUB_SPARKVIDEO_MINI_MULTIMODAL_ENDPOINT,
      };
    }
    if (protocol === "runninghub-sparkvideo-multimodal") {
      return {
        name: `${RUNNINGHUB_SPARKVIDEO_MODEL} 多模态`,
        modelName: RUNNINGHUB_SPARKVIDEO_MODEL,
        baseUrl: RUNNINGHUB_SPARKVIDEO_MULTIMODAL_ENDPOINT,
      };
    }
    if (protocol === "runninghub-minimax-h3") {
      return {
        name: RUNNINGHUB_MINIMAX_H3_MODEL,
        modelName: RUNNINGHUB_MINIMAX_H3_MODEL,
        baseUrl: RUNNINGHUB_MINIMAX_H3_ENDPOINT,
      };
    }
    if (protocol === "runninghub-seedance") {
      return {
        name: "Seedance-2.5",
        modelName: RUNNINGHUB_SEEDANCE_MODEL,
        baseUrl: RUNNINGHUB_SEEDANCE_ENDPOINT,
      };
    }
    if (protocol === "runninghub-muse-video-economy") {
      return {
        name: "Meta Muse Video 经济版",
        modelName: RUNNINGHUB_MUSE_VIDEO_ECONOMY_MODEL,
        baseUrl: RUNNINGHUB_MUSE_VIDEO_ECONOMY_ENDPOINT,
      };
    }
    if (protocol === "runninghub-wan-3-prime") {
      return {
        name: "Wan 3.0 Prime 参考生视频",
        modelName: RUNNINGHUB_WAN_3_PRIME_MODEL,
        baseUrl: RUNNINGHUB_WAN_3_PRIME_ENDPOINT,
      };
    }
    return {};
  }
  if (modelType === "audio") {
    if (protocol === "runninghub-suno-v5") {
      return {
        name: "Suno v5.5",
        modelName: RUNNINGHUB_SUNO_V5_MODEL,
        baseUrl: RUNNINGHUB_SUNO_V5_ENDPOINT,
      };
    }
    return {};
  }
  if (modelType !== "image") return {};
  if (protocol === "runninghub-rh-image-2") {
    return {
      name: "RH-image-2",
      modelName: RUNNINGHUB_RH_IMAGE_2_MODEL,
      baseUrl: RUNNINGHUB_RH_IMAGE_2_ENDPOINT,
    };
  }
  if (protocol === "runninghub-nano-banana-2") {
    return {
      name: "RH-banana-2",
      modelName: RUNNINGHUB_NANO_BANANA_2_MODEL,
      baseUrl: RUNNINGHUB_NANO_BANANA_2_ENDPOINT,
    };
  }
  if (protocol === "dall-e-3") {
    return {
      name: DALL_E_3_MODEL,
      modelName: DALL_E_3_MODEL,
      baseUrl: DALL_E_3_ENDPOINT,
    };
  }
  if (protocol === "gemini") {
    return {
      name: GEMINI_IMAGE_MODEL,
      modelName: GEMINI_IMAGE_MODEL,
      baseUrl: GEMINI_IMAGE_ENDPOINT,
    };
  }
  return {};
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function ModelBuiltInOptions({
  schema,
  onChange,
}: {
  schema: Record<string, unknown>;
  onChange: (schema: Record<string, unknown>) => void;
}) {
  const properties = record(schema.properties);
  const entries = Object.entries(properties).flatMap(([key, value]) => {
    const property = record(value);
    const values = Array.isArray(property.enum) ? property.enum : [];
    if (!values.length) return [];
    return [{ key, property, values }];
  });

  if (!entries.length) return null;

  return (
    <section className="model-built-in-options">
      <header>
        <strong>模型内置选项</strong>
        <span>选项由当前模型类型与服务商提供，仅可选择默认值。</span>
      </header>
      <div className="model-built-in-options-grid">
        {entries.map(({ key, property, values }) => {
          const selected = property.default ?? values[0];
          return (
            <label key={key}>
              {typeof property.title === "string" ? property.title : key}
              <select
                value={String(selected)}
                onChange={(event) => {
                  const nextDefault =
                    values.find(
                      (value) => String(value) === event.target.value,
                    ) ?? event.target.value;
                  onChange({
                    ...schema,
                    properties: {
                      ...properties,
                      [key]: { ...property, default: nextDefault },
                    },
                  });
                }}
              >
                {values.map((value) => (
                  <option key={String(value)} value={String(value)}>
                    {String(value)}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
    </section>
  );
}

const inputAssetLabels = {
  image: "图片",
  video: "视频",
  audio: "音频",
  document: "文档",
} as const;

function ModelInputConstraintEditor({
  value,
  modelType,
  protocol,
  onChange,
}: {
  value: ModelConnectionDraft["inputConstraints"];
  modelType: NodeKind;
  protocol: ModelProtocol;
  onChange: (value: NonNullable<ModelConnectionDraft["inputConstraints"]>) => void;
}) {
  const constraints = normalizeModelInputConstraints(value, modelType, protocol);
  return (
    <section className="model-input-constraints">
      <header>
        <strong>输入素材能力</strong>
        <span>同时校验素材总数与各类型上限；填写 0 表示不支持该类型。</span>
      </header>
      <div className="model-input-constraints-grid">
        <label>
          素材总上限
          <input
            type="number"
            min={0}
            max={100}
            value={constraints.maxTotal}
            onChange={(event) =>
              onChange({
                ...constraints,
                maxTotal: Number(event.target.value),
              })
            }
          />
        </label>
        {MODEL_INPUT_ASSET_KINDS.map((assetKind) => (
          <label key={assetKind}>
            {inputAssetLabels[assetKind]}上限
            <input
              type="number"
              min={0}
              max={100}
              value={constraints.maxByType[assetKind]}
              onChange={(event) =>
                onChange({
                  ...constraints,
                  maxByType: {
                    ...constraints.maxByType,
                    [assetKind]: Number(event.target.value),
                  },
                })
              }
            />
          </label>
        ))}
      </div>
      <p>
        例如总上限 12、图片 9、视频 3、音频 3：三类素材分别不能超限，合计也不能超过 12。
      </p>
    </section>
  );
}

interface DocImportPreview {
  spec: Record<string, unknown>;
  endpoint: string;
  modelName: string;
  name: string;
  parameterSchema: Record<string, unknown>;
  parameters: Array<{
    key: string;
    title: string;
    enum?: string[];
    default?: string;
  }>;
  poll: { url: string; method: string; taskIdField: string } | null;
  warnings: string[];
}

function draftFromModel(model: ModelConnection): ModelConnectionDraft {
  const modelType = model.modalities[0] ?? "text";
  const savedProtocol =
    model.protocol === "generic-rest"
      ? "openai-compatible"
      : (model.protocol ?? "openai-compatible");
  const protocol = protocolSupportsModelType(savedProtocol, modelType)
    ? savedProtocol
    : defaultProtocolForModelType(modelType);
  const savedSchema = model.parameterSchema ?? {};
  const savedProperties =
    savedSchema.properties && typeof savedSchema.properties === "object"
      ? savedSchema.properties
      : {};
  const parameterSchema =
    protocol === savedProtocol && Object.keys(savedProperties).length
    ? savedSchema
    : builtInModelParameterSchema(protocol, modelType);
  const normalizedPreset =
    protocol !== savedProtocol ? protocolPreset(protocol, modelType) : {};
  return {
    name: model.name,
    protocol,
    baseUrl: model.baseUrl ?? "",
    modelName: model.modelName ?? "",
    modalities: model.modalities,
    credentialRef: model.credentialRef,
    secretRefId: model.secretRefId,
    secretValue: "",
    secretName: `${model.name} API Key`,
    priority: model.priority ?? 100,
    fallbackModelId: null,
    maxConcurrency: model.maxConcurrency ?? 2,
    retryLimit: model.retryLimit ?? 3,
    circuitFailureThreshold: model.circuitFailureThreshold ?? 5,
    circuitCooldownSeconds: model.circuitCooldownSeconds ?? 60,
    parameterSchema,
    uiSchema: model.uiSchema ?? {},
    inputConstraints:
      model.inputConstraints ?? defaultModelInputConstraints(modelType, protocol),
    capabilityTags: model.capabilityTags ?? [],
    accessScope: model.accessScope ?? "personal",
    ...normalizedPreset,
  };
}

function modelInputConstraintSummary(model: ModelConnection) {
  const kind = model.modalities[0] ?? "text";
  const constraints = normalizeModelInputConstraints(
    model.inputConstraints,
    kind,
    model.protocol,
  );
  if (!constraints.maxTotal) return "参考素材 0";
  const enabled = MODEL_INPUT_ASSET_KINDS.flatMap((assetKind) =>
    constraints.maxByType[assetKind] > 0
      ? [`${inputAssetLabels[assetKind]} ${constraints.maxByType[assetKind]}`]
      : [],
  );
  return [`素材 ${constraints.maxTotal}`, ...enabled].join(" · ");
}

function modelHost(model: ModelConnection) {
  try {
    return new URL(model.baseUrl ?? "").host;
  } catch {
    return model.baseUrl || "尚未配置地址";
  }
}

export function ModelConnectionsPanel({
  os,
  backend,
  scope = "custom",
  heading = "已使用的 API Key",
  intro,
  initialApiDoc,
  onDocSeedConsumed,
  editRequestId,
  onEditRequestConsumed,
  onEditorClose,
  createRequest,
  docImportRequest,
}: {
  os?: IntentOSController;
  backend?: ModelConnectionsBackend;
  /** custom=只看自定义连接；official=只看小逻官方模型；all=全部 */
  scope?: "custom" | "official" | "all";
  heading?: string;
  intro?: string;
  /** 对话器里识别到的接口文档正文：直接打开文档导入面板并填入 */
  initialApiDoc?: string;
  onDocSeedConsumed?: () => void;
  /** 从模型库卡片点「修改」进来：定位到该连接并直接打开编辑弹窗 */
  editRequestId?: string | null;
  onEditRequestConsumed?: () => void;
  /** 编辑表单关闭（保存成功 / 返回列表 / 取消）时回调 */
  onEditorClose?: () => void;
  /** 传入非 0 值时直接打开「新建 API」表单 */
  createRequest?: number;
  /** 传入非 0 值时直接打开「导入文档」面板 */
  docImportRequest?: number;
}) {
  const dialog = useAppDialog();
  const sourceModels = backend ? backend.models : (os?.models ?? []);
  const models = useMemo(
    () =>
      sourceModels.filter((model) =>
        scope === "official"
          ? model.official === true
          : scope === "custom"
            ? model.official !== true
            : true,
      ),
    [sourceModels, scope],
  );
  const modelProviders =
    backend?.modelProviders ?? os?.modelProviders ?? [];
  const actions = backend ?? os;
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ModelConnectionDraft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [modelFeedback, setModelFeedback] = useState<{
    modelId: string;
    message: string;
    tone: "success" | "error";
  } | null>(null);
  const [docImportOpen, setDocImportOpen] = useState(false);
  const [docImportText, setDocImportText] = useState("");
  const [docImportName, setDocImportName] = useState("");
  const [docImportKind, setDocImportKind] = useState<NodeKind>("image");
  const [docImportBusy, setDocImportBusy] = useState(false);
  const [docImportError, setDocImportError] = useState("");
  const [docImportResult, setDocImportResult] = useState<DocImportPreview | null>(
    null,
  );
  const connectedCount = useMemo(
    () =>
      models.filter(
        (model) => model.enabled !== false && model.state === "healthy",
      ).length,
    [models],
  );
  const selectedModelType = draft.modalities[0] ?? "text";
  const compatibleProtocols = useMemo(
    () => modelProtocolOptionsForType(selectedModelType),
    [selectedModelType],
  );
  const canManageModels = true;

  // 对话器带接口文档过来：直接打开文档导入并填好正文
  useEffect(() => {
    const text = initialApiDoc?.trim();
    if (!text) return;
    setEditorOpen(false);
    setDocImportOpen(true);
    setDocImportText(text);
    setDocImportName("");
    setDocImportResult(null);
    setDocImportError("");
    setError("");
    setNotice("");
    onDocSeedConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialApiDoc]);

  // 模型广场工具栏「新建 API」：打开新建表单
  useEffect(() => {
    if (createRequest) openCreate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createRequest]);

  // 模型广场工具栏「导入文档」：打开文档导入面板
  useEffect(() => {
    if (docImportRequest) openDocImport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docImportRequest]);

  // 模型库卡片点「修改」：打开对应连接的编辑弹窗
  useEffect(() => {
    if (!editRequestId) return;
    const target = models.find(
      (model) => model.id === editRequestId && model.official !== true,
    );
    if (!target) return;
    openEdit(target);
    onEditRequestConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequestId, models]);

  function openCreate() {
    setEditingId(null);
    setDraft({ ...emptyDraft });
    setError("");
    setNotice("");
    setEditorOpen(true);
  }

  function openDocImport() {
    setDocImportOpen(true);
    setDocImportError("");
    setDocImportResult(null);
    setDocImportName("");
    setError("");
    setNotice("");
  }

  async function parseDocImport() {
    setDocImportBusy(true);
    setDocImportError("");
    setDocImportResult(null);
    try {
      const response = await fetch("/api/v2/models/import-doc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ document: docImportText }),
      });
      const payload = (await response.json()) as DocImportPreview & {
        error?: string;
      };
      if (!response.ok) {
        throw new Error(payload.error ?? "没能解析这份文档");
      }
      setDocImportResult(payload);
      setDocImportName(payload.name);
    } catch (caught) {
      setDocImportError(
        caught instanceof Error ? caught.message : "解析接口文档失败",
      );
    } finally {
      setDocImportBusy(false);
    }
  }

  function applyDocImport() {
    if (!docImportResult) return;
    const hasAssetField = Boolean(
      (docImportResult.spec as { asset?: { field?: string } }).asset?.field,
    );
    setEditingId(null);
    setDraft({
      ...emptyDraft,
      name: docImportName.trim() || docImportResult.name,
      protocol: "doc-rest",
      baseUrl: docImportResult.endpoint,
      modelName: docImportResult.modelName,
      modalities: [docImportKind],
      parameterSchema: docImportResult.parameterSchema,
      uiSchema: { requestSpec: docImportResult.spec },
      // 文档里没有参考素材字段时，不允许在画布上连图片进来（连了也发不出去）
      inputConstraints: hasAssetField
        ? defaultModelInputConstraints(docImportKind, "doc-rest")
        : {
            maxTotal: 0,
            maxByType: { image: 0, video: 0, audio: 0, document: 0 },
          },
    });
    setDocImportOpen(false);
    setDocImportResult(null);
    setDocImportText("");
    setDocImportName("");
    setNotice("已按文档生成连接，补上 API Key 保存即可。");
    setEditorOpen(true);
  }

  function openEdit(model: ModelConnection) {
    setEditingId(model.id);
    setDraft(draftFromModel(model));
    setError("");
    setNotice("");
    setEditorOpen(true);
  }

  async function saveModel(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!draft.modalities.length) {
      setError("请至少选择一种模型能力。");
      return;
    }
    if (!compatibleProtocols.length) {
      setError("当前模型类型暂无可用服务商，请等待添加对应模型。");
      return;
    }
    setBusy(true);
    try {
      const modelDraft = { ...draft, fallbackModelId: null };
      if (editingId) {
        if (!actions) throw new Error("缺少模型配置来源"); await actions.updateModel(editingId, modelDraft);
        setNotice("API 连接已更新。");
      } else {
        if (!actions) throw new Error("缺少模型配置来源"); await actions.createModel(modelDraft);
        setNotice("API 连接已添加。");
      }
      setEditorOpen(false);
      onEditorClose?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function removeModel(model: ModelConnection) {
    if (!(await dialog.confirm(
      `删除“${model.name}”后，节点将不再能选择这个模型。`,
      {
        title: "删除模型连接",
        confirmText: "删除模型",
        tone: "danger",
      },
    ))) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (!actions) throw new Error("缺少模型配置来源"); await actions.deleteModel(model.id);
      setNotice(`已删除 ${model.name}。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "删除失败");
    } finally {
      setBusy(false);
    }
  }

  async function testConnection(model: ModelConnection) {
    setBusy(true);
    setError("");
    setNotice("");
    setModelFeedback(null);
    try {
      if (!actions) throw new Error("缺少模型配置来源"); const result = await actions.testModel(model.id);
      setModelFeedback({
        modelId: model.id,
        message: result.message || (result.ok ? "连接成功" : "连接失败"),
        tone: result.ok ? "success" : "error",
      });
    } catch (caught) {
      setModelFeedback({
        modelId: model.id,
        message: caught instanceof Error ? caught.message : "连接失败",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ml-used-panel">
      {error && (
        <div className="settings-alert is-error" role="alert">
          <CircleAlert size={15} />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="settings-alert is-success" role="status">
          <Check size={15} />
          <span>{notice}</span>
        </div>
      )}

      {!editorOpen && !docImportOpen && (
        <>
          <div className="settings-section-heading">
            <div>
              <h3>{heading}</h3>
              <p>
                {intro ? `${intro} ` : ""}已配置 {models.length} 个连接，
                {connectedCount} 个当前健康。
              </p>
            </div>
            <div className="settings-heading-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={!canManageModels}
                title="粘贴接口文档自动添加"
                onClick={openDocImport}
              >
                <FileInput size={16} /> 文档导入
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={!canManageModels}
                title="添加 API"
                onClick={openCreate}
              >
                <Plus size={16} /> 添加 API
              </button>
            </div>
          </div>
          <div className="api-connection-list">
            {models.map((model) => (
              <article
                key={model.id}
                className={`api-connection-card ${
                  model.enabled === false ? "is-disabled" : ""
                }`}
              >
                <div className="api-card-content">
                  <div className="api-card-title">
                    <strong>{model.name}</strong>
                    <span
                      className={`api-status-light ${
                        model.state === "healthy"
                          ? "is-healthy"
                          : "is-unhealthy"
                      }`}
                      role="status"
                      aria-label={
                        model.state === "healthy"
                          ? "连接正常"
                          : model.state === "checking"
                            ? "正在检测连接"
                            : "连接异常或尚未通过检测"
                      }
                      title={
                        model.state === "healthy"
                          ? "连接正常"
                          : model.state === "checking"
                            ? "正在检测连接"
                            : "连接异常或尚未通过检测"
                      }
                    />
                  </div>
                  <p>
                    {model.modelName || "未指定模型"} · {modelHost(model)}
                  </p>
                  <small>
                    {protocolLabels[model.protocol ?? "openai-compatible"] ??
                      "模型接口"}
                    {" · "}
                    {model.secretRefId
                      ? "密钥已加密"
                      : model.credentialRef
                        ? `环境变量 ${model.credentialRef}`
                        : "未保存密钥"}
                    {" · "}
                    {model.accessScope === "workspace"
                      ? "企业共享模型"
                      : "仅个人模型"}
                  </small>
                  <div className="api-policy-summary">
                    <span>重试 {model.retryLimit ?? 3}</span>
                    <span>
                      熔断{" "}
                      {model.circuitState === "open"
                        ? "已打开"
                        : model.circuitState === "half_open"
                          ? "恢复检测"
                          : "正常"}
                    </span>
                    <span>{modelInputConstraintSummary(model)}</span>
                  </div>
                </div>
                <div className="api-card-top-actions">
                  <button
                    type="button"
                    className={`switch-button api-card-switch ${
                      model.enabled !== false ? "is-on" : ""
                    }`}
                    aria-pressed={model.enabled !== false}
                    disabled={busy || !model.canManage}
                    onClick={async () => {
                      setBusy(true);
                      setError("");
                      setNotice("");
                      setModelFeedback(null);
                      try {
                        if (!actions) throw new Error("缺少模型配置来源"); await actions.setModelEnabled(
                          model.id,
                          model.enabled === false,
                        );
                        setModelFeedback({
                          modelId: model.id,
                          message: `${model.name} 已${
                            model.enabled === false ? "启用" : "停用"
                          }。`,
                          tone: "success",
                        });
                      } catch (caught) {
                        setModelFeedback({
                          modelId: model.id,
                          message: caught instanceof Error
                            ? caught.message
                            : "更新模型状态失败",
                          tone: "error",
                        });
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <i />
                    {model.enabled === false ? "已停用" : "已启用"}
                  </button>
                  <IconButton
                    label={`编辑 ${model.name}`}
                    disabled={
                      busy ||
                      !model.canManage ||
                      model.protocol === "generic-rest"
                    }
                    onClick={() => openEdit(model)}
                  >
                    <Pencil size={15} />
                  </IconButton>
                  <IconButton
                    label={`删除 ${model.name}`}
                    danger
                    disabled={busy || !model.canManage}
                    onClick={() => void removeModel(model)}
                  >
                    <Trash2 size={15} />
                  </IconButton>
                </div>
                {modelFeedback?.modelId === model.id && (
                  <div
                    className={`api-card-feedback is-${modelFeedback.tone}`}
                    role="status"
                  >
                    {modelFeedback.tone === "success" ? (
                      <Check size={13} />
                    ) : (
                      <CircleAlert size={13} />
                    )}
                    <span>{modelFeedback.message}</span>
                  </div>
                )}
                <div className="api-card-actions">
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={
                      busy ||
                      model.enabled === false ||
                      !model.canManage
                    }
                    onClick={() => void testConnection(model)}
                  >
                    测试
                  </button>
                </div>
              </article>
            ))}
            {!models.length && (
              <div className="settings-empty">
                <KeyRound size={25} />
                <strong>还没有 API 连接</strong>
                <span>添加模型服务后，节点即可选择并调用它。</span>
              </div>
            )}
          </div>
          <div className="settings-security-note ml-used-security-note">
            <ShieldCheck size={16} />
            <span>
              密钥由服务端加密保存，浏览器不会读取或回显已保存的明文。
            </span>
          </div>
        </>
      )}

      {docImportOpen && (
        <div className="api-doc-import">
          <div className="api-doc-import-header">
            <div>
              <span className="eyebrow">IMPORT FROM API DOCS</span>
              <h3>从接口文档导入</h3>
              <p>
                把厂商文档里的 curl 示例整段粘进来，按文档生成这条连接的字段和调用方式。
              </p>
            </div>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setDocImportOpen(false);
                setDocImportError("");
                setDocImportResult(null);
                onEditorClose?.();
              }}
            >
              返回列表
            </button>
          </div>

          <div className="api-doc-import-card">
            <div className="api-doc-import-grid">
              <label className="api-doc-import-field">
                <span>模型能力</span>
                <select
                  value={docImportKind}
                  onChange={(event) =>
                    setDocImportKind(event.target.value as NodeKind)
                  }
                >
                  <option value="image">图片 (Image)</option>
                  <option value="video">视频 (Video)</option>
                  <option value="audio">音乐 (Audio)</option>
                  <option value="text">文本 (Text)</option>
                </select>
              </label>
              <label className="api-doc-import-field">
                <span>连接名称</span>
                <input
                  value={docImportName}
                  onChange={(event) => setDocImportName(event.target.value)}
                  placeholder="解析后自动填，可改"
                />
              </label>
            </div>
            <label className="api-doc-import-field">
              <span>接口文档</span>
              <textarea
                rows={12}
                value={docImportText}
                onChange={(event) => setDocImportText(event.target.value)}
                placeholder={
                  "curl --location --request POST 'https://api.example.com/v1/xxx' \\\n--header \"Authorization: Bearer $KEY\" \\\n--data-raw '{\"prompt\": null, \"size\": \"auto\"}'"
                }
                spellCheck={false}
              />
              <small>
                需要 curl 里的请求地址和 JSON 请求体；文档参数表里的枚举值会变成下拉选项。
              </small>
            </label>
            <div className="api-doc-import-actions">
              <button
                type="button"
                className="primary-button"
                disabled={docImportBusy || !docImportText.trim()}
                onClick={() => void parseDocImport()}
              >
                {docImportBusy ? "解析中…" : "解析文档"}
              </button>
            </div>
          </div>

          {docImportError && (
            <div className="api-doc-import-error" role="alert">
              <CircleAlert size={14} />
              <span>{docImportError}</span>
            </div>
          )}

          {docImportResult && (
            <div className="api-doc-import-card is-preview">
              <div className="api-doc-import-preview-head">
                <div>
                  <strong>{docImportResult.name}</strong>
                  <span>{docImportResult.endpoint}</span>
                </div>
                <span className="api-doc-import-badge">已识别</span>
              </div>
              <dl className="api-doc-import-facts">
                <div>
                  <dt>模型 ID</dt>
                  <dd>{docImportResult.modelName || "未识别"}</dd>
                </div>
                <div>
                  <dt>参数项</dt>
                  <dd>{docImportResult.parameters.length} 项</dd>
                </div>
                <div>
                  <dt>结果查询</dt>
                  <dd>
                    {docImportResult.poll
                      ? `${docImportResult.poll.method} ${docImportResult.poll.url}`
                      : "同步返回"}
                  </dd>
                </div>
              </dl>
              {!!docImportResult.parameters.length && (
                <div className="api-doc-import-chips">
                  {docImportResult.parameters.map((parameter) => (
                    <span key={parameter.key}>
                      {parameter.title}
                      {parameter.enum
                        ? ` · ${parameter.enum.length} 项可选`
                        : ""}
                    </span>
                  ))}
                </div>
              )}
              {docImportResult.warnings.map((warning) => (
                <div className="api-doc-import-warning" key={warning}>
                  <CircleAlert size={13} />
                  <span>{warning}</span>
                </div>
              ))}
              <div className="api-doc-import-actions">
                <button
                  type="button"
                  className="primary-button"
                  onClick={applyDocImport}
                >
                  填入连接，去保存 API Key
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {editorOpen && (
        <form className="api-key-editor" onSubmit={saveModel}>
          <div className="settings-section-heading">
            <div>
              <span className="eyebrow">
                {editingId ? "EDIT CONNECTION" : "NEW CONNECTION"}
              </span>
              <h3>模型 API</h3>
              <p>
                {draft.protocol === "doc-rest"
                  ? "这条连接由接口文档生成，接口地址、字段与结果查询都写在文档规格里。"
                  : "添加标准模型服务地址、模型 ID 与 API Key。"}
              </p>
            </div>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setEditorOpen(false);
                onEditorClose?.();
              }}
            >
              返回列表
            </button>
          </div>

          {!!modelProviders.filter(
            (provider) => provider.protocol !== "generic-rest",
          ).length && (
            <label className="provider-template-picker">
              从已安装的模型 Provider 开始
              <select
                defaultValue=""
                onChange={(event) => {
                  const provider = modelProviders.find(
                    (item) => item.id === event.target.value,
                  );
                  if (!provider) return;
                  setDraft((current) => ({
                    ...current,
                    name: current.name || provider.title,
                    protocol: provider.protocol,
                    baseUrl: provider.baseUrl ?? current.baseUrl,
                    modalities: provider.modalities,
                    parameterSchema:
                      provider.parameterSchema ??
                      builtInModelParameterSchema(
                        provider.protocol,
                        provider.modalities[0] ?? "text",
                      ),
                      uiSchema: provider.uiSchema ?? {},
                      inputConstraints:
                        provider.inputConstraints ??
                        defaultModelInputConstraints(
                          provider.modalities[0] ?? "text",
                          provider.protocol,
                        ),
                    capabilityTags: provider.capabilityTags ?? [],
                  }));
                }}
              >
                <option value="">选择 Provider 模板（可选）</option>
                {modelProviders
                  .filter(
                    (provider) =>
                      provider.protocol !== "generic-rest",
                  )
                  .map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.title} · v{provider.packageVersion}
                    </option>
                  ))}
              </select>
            </label>
          )}

          <div className="settings-form-grid">
            <div className="settings-field">
              <span>模型类型</span>
              <select
                value={draft.modalities[0] ?? "text"}
                onChange={(event) =>
                  setDraft((current) => {
                    const kind = event.target.value as NodeKind;
                    const protocol = protocolSupportsModelType(
                      current.protocol,
                      kind,
                    )
                      ? current.protocol
                      : defaultProtocolForModelType(kind);
                    const hasProvider =
                      modelProtocolOptionsForType(kind).length > 0;
                    const keepDocSpec = current.protocol === "doc-rest";
                    return {
                      ...current,
                      ...(keepDocSpec
                        ? {}
                        : hasProvider
                          ? protocolPreset(protocol, kind)
                          : { name: "", modelName: "", baseUrl: "" }),
                      protocol,
                      modalities: [kind],
                      parameterSchema: keepDocSpec
                        ? current.parameterSchema
                        : hasProvider
                          ? builtInModelParameterSchema(protocol, kind)
                          : { type: "object", properties: {} },
                      uiSchema: keepDocSpec ? current.uiSchema : {},
                      inputConstraints: keepDocSpec
                        ? current.inputConstraints
                        : defaultModelInputConstraints(kind, protocol),
                    };
                  })
                }
              >
                <option value="text">文本 (Text)</option>
                <option value="image">图片 (Image)</option>
                <option value="video">视频 (Video)</option>
                <option value="audio">音乐 (Audio)</option>
              </select>
            </div>
            <label>
              调用协议 / 服务商
              <select
                value={
                  compatibleProtocols.some(
                    (item) => item.value === draft.protocol,
                  )
                    ? draft.protocol
                    : ""
                }
                disabled={!compatibleProtocols.length}
                onChange={(event) =>
                  setDraft((current) => {
                    const protocol = event.target.value as ModelProtocol;
                    return {
                      ...current,
                      ...protocolPreset(protocol, current.modalities[0] ?? "text"),
                      protocol,
                      parameterSchema: builtInModelParameterSchema(
                        protocol,
                        current.modalities[0] ?? "text",
                      ),
                      uiSchema: {},
                      inputConstraints: defaultModelInputConstraints(
                        current.modalities[0] ?? "text",
                        protocol,
                      ),
                    };
                  })
                }
              >
                {!compatibleProtocols.length && (
                  <option value="">暂无可用模型</option>
                )}
                {compatibleProtocols.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              模型名称 (MODEL)
              <input
                required
                value={draft.name}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    name: event.target.value,
                  }))
                }
                placeholder="例如：gemini-3.5-flash"
              />
            </label>
            <label className="settings-span-two">
              接口地址 (API ENDPOINT)
              <input
                required
                type="url"
                value={draft.baseUrl}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    baseUrl: event.target.value,
                  }))
                }
                placeholder="https://api.example.com/v1/chat/completions"
              />
              <small>
                请填写完整业务接口地址；系统将原样调用，不自动追加路径。
              </small>
            </label>
            <label>
              模型 ID
              <input
                required
                value={draft.modelName}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    modelName: event.target.value,
                  }))
                }
                placeholder="gpt-4.1 / doubao-..."
              />
            </label>
            <label>
              密钥 (API KEY)
              <input
                type="password"
                autoComplete="new-password"
                value={draft.secretValue ?? ""}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    secretValue: event.target.value,
                    secretName: `${current.name || "模型"} API Key`,
                  }))
                }
                placeholder={
                  editingId ? "留空则保留现有密钥" : "sk-••••••••"
                }
              />
            </label>
            <label>
              单连接重试次数
              <input
                type="number"
                min={1}
                max={5}
                value={draft.retryLimit ?? 3}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    retryLimit: Number(event.target.value),
                  }))
                }
              />
            </label>
            <label>
              连续失败熔断阈值
              <input
                type="number"
                min={2}
                max={20}
                value={draft.circuitFailureThreshold ?? 5}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    circuitFailureThreshold: Number(event.target.value),
                  }))
                }
              />
            </label>
            <label>
              熔断恢复等待（秒）
              <input
                type="number"
                min={10}
                max={600}
                value={draft.circuitCooldownSeconds ?? 60}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    circuitCooldownSeconds: Number(event.target.value),
                  }))
                }
              />
            </label>
          </div>

          {selectedModelType !== "text" && (
            <ModelBuiltInOptions
              key={`${editingId ?? "new"}-${selectedModelType}-${draft.protocol}`}
              schema={draft.parameterSchema ?? {}}
              onChange={(parameterSchema) =>
                setDraft((current) => ({
                  ...current,
                  parameterSchema,
                }))
              }
            />
          )}

          <ModelInputConstraintEditor
            value={draft.inputConstraints}
            modelType={selectedModelType}
            protocol={draft.protocol}
            onChange={(inputConstraints) =>
              setDraft((current) => ({ ...current, inputConstraints }))
            }
          />

          <div className="settings-form-grid settings-access-scope-row">
            <label>
              使用权限
              <select
                value={draft.accessScope ?? "personal"}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    accessScope: event.target.value as
                      | "personal"
                      | "workspace",
                  }))
                }
              >
                <option value="personal">仅个人</option>
                <option value="workspace">所在企业</option>
              </select>
            </label>
          </div>

          <footer className="settings-form-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setEditorOpen(false);
                onEditorClose?.();
              }}
            >
              取消
            </button>
            <button
              type="submit"
              className="primary-button"
              disabled={busy || !compatibleProtocols.length}
            >
              <Save size={15} />
              {busy ? "保存中…" : "保存连接"}
            </button>
          </footer>
        </form>
      )}
    </div>
  );
}