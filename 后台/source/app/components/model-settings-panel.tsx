"use client";

import {
  AudioLines,
  Check,
  ChevronDown,
  CircleAlert,
  Clapperboard,
  Eye,
  Image as ImageIcon,
  ImagePlus,
  MessageSquareText,
  Mic,
  Settings2,
  Sparkles,
  Video,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { ModelConnection } from "../types";
import { isChatEndpointKind, modelEndpointKind } from "../lib/model-endpoints";

export type ModelSlotKey =
  | "chat"
  | "vision"
  | "video_understanding"
  | "image_text"
  | "image_image"
  | "video"
  | "asr"
  | "tts";

export interface ModelSlotBinding {
  modelId: string;
  modelName: string;
  provider?: string;
}

export type ModelBindingMap = Partial<Record<ModelSlotKey, ModelSlotBinding>>;

const STORAGE_KEY = "xiaoluo.modelBindings.v1";

type BindingStore = Record<string, ModelBindingMap>;

function normalizeBinding(value: unknown): ModelSlotBinding | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (typeof input.modelId !== "string" || !input.modelId.trim()) return null;
  return {
    modelId: input.modelId.trim(),
    modelName:
      typeof input.modelName === "string" && input.modelName.trim()
        ? input.modelName.trim()
        : input.modelId.trim(),
    provider:
      typeof input.provider === "string" && input.provider.trim()
        ? input.provider.trim()
        : undefined,
  };
}

function normalizeMap(value: unknown): ModelBindingMap {
  if (!value || typeof value !== "object") return {};
  const input = value as Record<string, unknown>;
  const out: ModelBindingMap = {};
  (
    [
      "chat",
      "vision",
      "video_understanding",
      "image_text",
      "image_image",
      "video",
      "asr",
      "tts",
    ] as ModelSlotKey[]
  ).forEach((key) => {
    const binding = normalizeBinding(input[key]);
    if (binding) out[key] = binding;
  });
  // 旧版只有一个「图片生成」槽：同时继承给文生图与图生图，避免升级后掉配置
  const legacyImage = normalizeBinding(input.image);
  if (legacyImage) {
    if (!out.image_text) out.image_text = legacyImage;
    if (!out.image_image) out.image_image = legacyImage;
  }
  return out;
}

function readStore(): BindingStore {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: BindingStore = {};
    Object.entries(parsed as Record<string, unknown>).forEach(([key, value]) => {
      const map = normalizeMap(value);
      if (Object.keys(map).length) out[key] = map;
    });
    return out;
  } catch {
    return {};
  }
}

function writeStore(store: BindingStore) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

export function readModelBindings(scopeId: string): ModelBindingMap {
  return readStore()[scopeId] ?? {};
}

export function resolveModelBindings(projectId?: string): ModelBindingMap {
  const store = readStore();
  const global = store.global ?? {};
  if (!projectId) return { ...global };
  return { ...global, ...(store[projectId] ?? {}) };
}

export function writeModelBindings(scopeId: string, bindings: ModelBindingMap) {
  const store = readStore();
  if (Object.keys(bindings).length) store[scopeId] = bindings;
  else delete store[scopeId];
  writeStore(store);
}

export function configuredModelCount(bindings: ModelBindingMap): number {
  return (
    [
      "chat",
      "vision",
      "video_understanding",
      "image_text",
      "image_image",
      "video",
      "asr",
      "tts",
    ] as ModelSlotKey[]
  ).filter((key) => Boolean(bindings[key]?.modelId)).length;
}

interface SlotDefinition {
  key: ModelSlotKey;
  title: string;
  hint: string;
  icon: typeof MessageSquareText;
  required?: boolean;
  capability:
    | "chat"
    | "vision"
    | "video_understanding"
    | "image"
    | "video"
    | "audio";
}

const SLOTS: SlotDefinition[] = [
  {
    key: "chat",
    title: "对话模型",
    hint: "理解需求、规划步骤、调用工具与写代码",
    icon: MessageSquareText,
    required: true,
    capability: "chat",
  },
  {
    key: "vision",
    title: "视觉理解",
    hint: "读图、截图、图表识别",
    icon: Eye,
    capability: "vision",
  },
  {
    key: "video_understanding",
    title: "视频理解",
    hint: "视频内容、镜头、动作与字幕分析",
    icon: Clapperboard,
    capability: "video_understanding",
  },
  {
    key: "image_text",
    title: "文生图",
    hint: "文字描述生成图片",
    icon: ImageIcon,
    capability: "image",
  },
  {
    key: "image_image",
    title: "图生图",
    hint: "参考图改图、图片编辑",
    icon: ImagePlus,
    capability: "image",
  },
  {
    key: "video",
    title: "视频生成",
    hint: "文生视频、图生视频",
    icon: Video,
    capability: "video",
  },
  {
    key: "asr",
    title: "语音识别",
    hint: "音频转文字、会议录音转写",
    icon: Mic,
    capability: "audio",
  },
  {
    key: "tts",
    title: "语音合成",
    hint: "文字转语音、旁白配音",
    icon: AudioLines,
    capability: "audio",
  },
];

function modelStateLabel(model?: ModelConnection) {
  if (!model) return "未配置";
  if (model.state === "healthy") return "连接正常";
  if (model.state === "checking") return "检测中";
  return "待检测";
}

function modelStateClass(model?: ModelConnection) {
  if (!model) return "is-empty";
  if (model.state === "healthy") return "is-healthy";
  if (model.state === "checking") return "is-checking";
  return "is-attention";
}

function hasTextChat(model: ModelConnection) {
  return (
    model.enabled !== false &&
    model.modalities.includes("text") &&
    isChatEndpointKind(model.baseUrl ?? "")
  );
}

function supportsVision(model: ModelConnection) {
  return (
    hasTextChat(model) &&
    (model.modalities.includes("image") ||
      (model.inputConstraints?.maxByType?.image ?? 0) > 0)
  );
}

function supportsVideoUnderstanding(model: ModelConnection) {
  return (
    hasTextChat(model) &&
    (model.modalities.includes("video") ||
      (model.inputConstraints?.maxByType?.video ?? 0) > 0)
  );
}

function candidatesFor(
  capability: SlotDefinition["capability"],
  models: ModelConnection[],
): ModelConnection[] {
  const enabled = models.filter((model) => model.enabled !== false);
  if (capability === "chat") return enabled.filter(hasTextChat);
  if (capability === "vision") return enabled.filter(supportsVision);
  if (capability === "video_understanding") {
    return enabled.filter(supportsVideoUnderstanding);
  }
  if (capability === "image") {
    return enabled.filter(
      (model) =>
        model.modalities.includes("image") &&
        (!isChatEndpointKind(model.baseUrl ?? "") ||
          modelEndpointKind(model.baseUrl ?? "") === "image-generations"),
    );
  }
  if (capability === "video") {
    return enabled.filter((model) => model.modalities.includes("video"));
  }
  return enabled.filter((model) => model.modalities.includes("audio"));
}

function fallbackCandidates(
  capability: SlotDefinition["capability"],
  models: ModelConnection[],
): ModelConnection[] {
  const enabled = models.filter((model) => model.enabled !== false);
  if (capability === "chat") return enabled.filter(hasTextChat);
  if (capability === "vision") return enabled.filter(supportsVision);
  if (capability === "video_understanding") {
    return enabled.filter(supportsVideoUnderstanding);
  }
  if (capability === "audio") {
    return enabled.filter((model) => model.modalities.includes("audio"));
  }
  return enabled.filter((model) => model.modalities.includes(capability));
}

function sortCandidates(models: ModelConnection[]) {
  return [...models].sort((left, right) => {
    const health =
      Number(right.state === "healthy") - Number(left.state === "healthy");
    return health || left.priority - right.priority;
  });
}

interface ModelSettingsPanelProps {
  open: boolean;
  models: ModelConnection[];
  projectId?: string;
  scopeLabel?: string;
  onClose: () => void;
  onSave: (scope: "project" | "global", bindings: ModelBindingMap) => void;
}

export function ModelSettingsPanel({
  open,
  models,
  projectId,
  scopeLabel,
  onClose,
  onSave,
}: ModelSettingsPanelProps) {
  const canScopeProject = Boolean(projectId);
  const [scope, setScope] = useState<"project" | "global">(
    canScopeProject ? "project" : "global",
  );
  const [draft, setDraft] = useState<ModelBindingMap>({});

  useEffect(() => {
    if (!open) return;
    setScope(canScopeProject ? "project" : "global");
  }, [open, canScopeProject, projectId]);

  useEffect(() => {
    if (!open) return;
    if (scope === "project" && projectId) {
      setDraft(resolveModelBindings(projectId));
    } else {
      setDraft(readModelBindings("global"));
    }
  }, [open, scope, projectId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const candidates = useMemo(() => {
    const out = {} as Record<SlotDefinition["capability"], ModelConnection[]>;
    (["chat", "vision", "video_understanding", "image", "video", "audio"] as const).forEach(
      (capability) => {
        const direct = sortCandidates(candidatesFor(capability, models));
        const fallback = sortCandidates(fallbackCandidates(capability, models));
        out[capability] = direct.length ? direct : fallback;
      },
    );
    return out;
  }, [models]);

  if (!open) return null;

  const configuredCount = configuredModelCount(draft);
  const missingRequired = !draft.chat?.modelId;

  const updateSlot = (key: ModelSlotKey, modelId: string) => {
    setDraft((current) => {
      const next: ModelBindingMap = { ...current };
      if (!modelId) {
        delete next[key];
        return next;
      }
      const model = models.find((item) => item.id === modelId);
      next[key] = {
        modelId,
        modelName: model?.name ?? modelId,
        provider: model?.provider,
      };
      return next;
    });
  };

  const autoFill = () => {
    const next: ModelBindingMap = { ...draft };
    SLOTS.forEach((slot) => {
      if (slot.key === "chat" && next.chat?.modelId) return;
      const list = candidates[slot.capability];
      if (!list.length) return;
      if (next[slot.key]?.modelId) return;
      const model = list[0];
      next[slot.key] = {
        modelId: model.id,
        modelName: model.name,
        provider: model.provider,
      };
    });
    setDraft(next);
  };

  const save = () => {
    const scopeId = scope === "project" && projectId ? projectId : "global";
    writeModelBindings(scopeId, draft);
    onSave(scope === "project" && projectId ? "project" : "global", draft);
    onClose();
  };

  return createPortal(
    <div className="model-config-backdrop" onMouseDown={onClose}>
      <section
        className="model-config-panel"
        role="dialog"
        aria-modal="true"
        aria-label="模型配置"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="model-config-header">
          <div className="model-config-title">
            <span className="model-config-mark">
              <Settings2 size={17} />
            </span>
            <div>
              <strong>模型配置</strong>
              <small>按能力配置模型，服务端按任务统一路由</small>
            </div>
          </div>
          <button
            type="button"
            className="model-config-close"
            aria-label="关闭模型配置"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        <div className="model-config-toolbar">
          <div className="model-config-scope" role="tablist" aria-label="作用范围">
            <button
              type="button"
              role="tab"
              aria-selected={scope === "project"}
              disabled={!canScopeProject}
              className={scope === "project" ? "is-active" : ""}
              onClick={() => setScope("project")}
            >
              当前任务
              <small>{scopeLabel || "当前任务"}</small>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "global"}
              className={scope === "global" ? "is-active" : ""}
              onClick={() => setScope("global")}
            >
              全部任务
              <small>作为默认继承</small>
            </button>
          </div>
          <div className="model-config-preset">
            <button type="button" onClick={autoFill}>
              <Sparkles size={13} /> 智能填充
            </button>
          </div>
        </div>

        <div className="model-config-summary">
          <span className={missingRequired ? "is-warning" : "is-ready"}>
            {missingRequired ? <CircleAlert size={12} /> : <Check size={12} />}
            已配置 {configuredCount} / {SLOTS.length} 个能力
          </span>
          {missingRequired && <em>对话模型是必需项</em>}
        </div>

        <div className="model-config-grid">
          {SLOTS.map((slot) => {
            const Icon = slot.icon;
            const selectedId = draft[slot.key]?.modelId ?? "";
            const selected = selectedId
              ? models.find((model) => model.id === selectedId)
              : undefined;
            const list = candidates[slot.capability];
            const isMissing = Boolean(selectedId && !selected);
            return (
              <article
                key={slot.key}
                className={"model-slot-card" + (selectedId ? " is-configured" : "")}
              >
                <header>
                  <span className="model-slot-icon">
                    <Icon size={16} />
                  </span>
                  <div>
                    <strong>{slot.title}</strong>
                    <small>{slot.hint}</small>
                  </div>
                  {slot.required ? (
                    <em className="model-slot-required">必需</em>
                  ) : null}
                </header>

                <label className="model-slot-select" aria-label={`${slot.title}模型`}>
                  <span
                    className={`model-slot-state ${modelStateClass(selected)}`}
                    aria-hidden="true"
                  />
                  <select
                    value={selectedId}
                    onChange={(event) => updateSlot(slot.key, event.target.value)}
                  >
                    <option value="">
                      {list.length ? "继承默认 / 不单独指定" : "暂无可用模型"}
                    </option>
                    {selectedId && !selected ? (
                      <option value={selectedId}>
                        {draft[slot.key]?.modelName ?? selectedId}（当前不可用）
                      </option>
                    ) : null}
                    {list.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.name}
                        {model.provider ? ` · ${model.provider}` : ""}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={13} />
                </label>

                <footer>
                  <span className={modelStateClass(selected)}>
                    {modelStateLabel(selected)}
                  </span>
                  {isMissing ? (
                    <em>模型已被停用，请重新选择</em>
                  ) : selected ? (
                    <small>{selected.provider || selected.name}</small>
                  ) : (
                    <small>未指定</small>
                  )}
                </footer>
              </article>
            );
          })}
        </div>

        <footer className="model-config-footer">
          <span className="model-config-note">
            对话、视觉与视频理解槽位直接进入消息路由；图片、视频生成、语音槽位供生成任务调用。
          </span>
          <div>
            <button
              type="button"
              className="model-config-reset"
              onClick={() => setDraft({})}
            >
              清空本范围
            </button>
            <button type="button" className="model-config-cancel" onClick={onClose}>
              取消
            </button>
            <button type="button" className="model-config-save" onClick={save}>
              保存并应用
            </button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
