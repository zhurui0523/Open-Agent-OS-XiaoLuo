"use client";

import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronDown,
  CircleStop,
  Clock,
  Copy,
  Cpu,
  ChevronUp,
  ListChecks,
  MessageSquareText,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plug,
  Quote,
  RotateCcw,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  X,
  Square,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { copyTextToClipboard } from "../xiaoluo-brain/components/chat/clipboard";
import { LocalStorageMemoryStore } from "../xiaoluo-brain/lib/brain/memory-store";
import { createPortal } from "react-dom";
import { MediaViewer } from "./media-viewer";
import { ModelSettingsPanel } from "./model-settings-panel";
import {
  configuredModelCount,
  resolveModelBindings,
  type ModelBindingMap,
} from "./model-settings-panel";
import type { GenerateMediaArgs } from "../xiaoluo-brain/lib/brain/chat-tools";
import { SelectMenu } from "./select-menu";
import { SchemaFields } from "./schema-fields";
import type {
  CanvasAssetReference,
  CanvasNode,
  ChatAttachment,
  ChatMessage,
  Capability,
  IntentPlan,
  ModelConnection,
  ModelInputAssetKind,
  ModelInputConstraints,
  NodeKind,
  RunState,
  WishAcceptanceItem,
  WishTeam,
} from "../types";
import { AudioPlayer } from "./audio-player";
import { IconButton } from "./icon-button";
import { VideoPlayer } from "./video-player";
import { InputAssetPreview, NodePromptEditor, useChipReorderDrag } from "./node-card";
import { resolveAssetContentUrl } from "./asset-content-preview";
import {
  normalizeModelInputConstraints,
  validateModelInputAssets,
} from "../lib/model-input-constraints";
import { XiaoluoBrainPanel } from "./xiaoluo-brain-panel";
import type { BrainPanelHandle } from "./xiaoluo-brain-panel";
import type { BrainResultSnapshot } from "./brain-result-dock";
import type { BrainRunSnapshot } from "../lib/brain-run-projection";
import type { ChatAdapters } from "../xiaoluo-brain/hooks/use-chat-agent";
import { resolveProfessionalGeneratorRules } from "../lib/professional-generator-rules";
import { buildWorkGoalContractContext } from "../lib/work-goal-contract";

type ComposerMode = "brain" | "quick" | "text" | "image" | "video" | "audio";

const RUN_STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "执行中",
  waiting: "等待中",
  paused: "已暂停",
  failed: "执行失败",
  succeeded: "已完成",
  canceled: "已取消",
};

const WISH_SLOT_LABEL: Record<string, string> = {
  goal: "目标",
  deliverable: "交付物",
  audience: "受众",
  platform: "平台",
  duration: "时长",
  format: "画幅",
  constraints: "约束",
  acceptance: "验收",
};

const WISH_SLOT_SOURCE: Record<string, { label: string; bg: string; color: string }> = {
  user: { label: "用户明说", bg: "#e8f7ee", color: "#0e8a5b" },
  inferred: { label: "模型推断", bg: "#fff2e0", color: "#b45309" },
  default: { label: "默认值", bg: "#eef0f4", color: "#5b6472" },
};

/** 对话器「最近验收」卡片数据：读取当前画布最近一次运行的真实验收结果与返工记录 */
type LatestAcceptance = {
  runId: string;
  status: string;
  error?: string | null;
  evaluation?: {
    passed?: boolean;
    score?: number;
    checks?: Array<{ name: string; passed: boolean; detail?: string }>;
    issues?: Array<{ code: string; message: string; severity: string }>;
    wish?: {
      goal?: string;
      total: number;
      passed: number;
      failed: Array<{ id: string; text: string; reason: string }>;
      verdict?: string;
    };
  } | null;
  reworkCount: number;
  reworkHistory?: Array<{ round?: number; type?: string; at?: string }>;
  tasks?: Array<{
    id: string;
    nodeId: string;
    status: string;
    attempt: number;
    error?: string | null;
  }>;
};

/** 对话器「目标合同」统计面板数据 */
type GoalContractStats = {
  totalPlans: number;
  withContract: number;
  avgDeliverableCoverage: number;
  avgAcceptanceCoverage: number;
  avgTaskCoverage: number;
  avgVerifiableRate: number;
  quantTargetPlans: number;
  repairedPlans: number;
  workContracts: number;
  quantTargetWorkContracts: number;
  recentWork: Array<{
    id: string;
    text: string;
    goal: string;
    deliverables: string[];
    constraints: string[];
    acceptance: string[];
    quantTargets: string[];
    createdAt: string;
  }>;
  recent: Array<{
    id: string;
    goal: string;
    createdAt: string;
    deliverables: number;
    acceptance: number;
    quantTargets: string[];
    deliverableCoverage: number;
    acceptanceCoverage: number;
    verifiableRate: number;
    issues: string[];
  }>;
};

/** 对话器「历史偏好」管理条目 */
type WishPreferenceItem = {
  id: string;
  key: string;
  label: string;
  value: string;
  confidence: number;
  updatedAt: string;
};

/** 合并入口后的自动分流：明显是「做一整套成品/方案/团队」的愿望才走许愿式计划与组队，其余都交小逻直接干活 */
function shouldRouteToWish(raw: string): boolean {
  const t = raw.replace(/\s+/g, "");
  if (t.length < 12) return false;
  // 写代码/做插件/改文件类，一律走小逻直接干
  if (/插件|代码|html|css|javascript|脚本|程序|网页|预览|bug|函数|组件|接口|数据库|部署|报错/.test(t)) return false;
  if (/帮我创建一家|做一家|开一家|品牌策划|策划案|咨询报告|调研报告|商业计划|运营方案|创业|组建.{0,8}团队|愿望单/.test(t)) return true;
  const hasMulti = /(、|以及|并且|同时|分.{0,3}(个|步))/.test(t);
  const hasDeliverable = /(策划|方案|文案|设计|团队|计划|报告|落地|推广|招商|手册|全案)/.test(t);
  return t.length >= 24 && hasMulti && hasDeliverable;
}

const XIAOLUO_INPUT_CONSTRAINTS: ModelInputConstraints = {
  maxTotal: 8,
  maxByType: { image: 8, video: 8, audio: 8, document: 8 },
};

const QUICK_ANSWER_INPUT_CONSTRAINTS: ModelInputConstraints = {
  maxTotal: 0,
  maxByType: { image: 0, video: 0, audio: 0, document: 0 },
};

function attachmentInputKind(attachment: ChatAttachment): ModelInputAssetKind {
  return attachment.kind === "image" ||
    attachment.kind === "video" ||
    attachment.kind === "audio"
    ? attachment.kind
    : "document";
}

const ATTACHMENT_UUID_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 附件展示名：系统生成的 UUID 文件名翻译为「图片/视频/音频/文件 · 扩展名」
function attachmentLabel(attachment: ChatAttachment): string {
  const dot = attachment.name.lastIndexOf(".");
  const base = dot > 0 ? attachment.name.slice(0, dot) : attachment.name;
  const ext = dot > 0 ? attachment.name.slice(dot + 1).toUpperCase() : "";
  if (!ATTACHMENT_UUID_NAME.test(base)) return attachment.name;
  const kindLabel =
    attachment.kind === "image"
      ? "图片"
      : attachment.kind === "video"
        ? "视频"
        : attachment.kind === "audio"
          ? "音频"
          : "文件";
  return ext ? kindLabel + " · " + ext : kindLabel;
}

interface IntentConsoleProps {
  messages: ChatMessage[];
  plan: IntentPlan | null;
  isPlanning: boolean;
  isQuickAnswering: boolean;
  runState: RunState;
  planApplied?: boolean;
  capabilities: Capability[];
  models: ModelConnection[];
  canvasAssets: CanvasAssetReference[];
  nodes: CanvasNode[];
  canvasId?: string;
  /** 当前工作任务会话 id：小逻对话与结果面板按任务隔离 */
  conversationId?: string;
  /** 工作区 id：转传大脑面板做注册表包技能物化 */
  workspaceId?: string;
  /** 项目 id：模型配置按任务（项目）隔离 */
  projectId?: string;
  /** 模型配置弹窗里的当前任务名称 */
  projectName?: string;
  /** 注册表可用技能包（能力中心"可用 Skill"页签同谓词）：并入斜杠菜单，防文件扫描时序漏项（2026-09-22 根治） */
  registrySkills?: { name: string; description: string }[];
  /** 做同款请求：画布节点的提示词与输入素材同步进输入条（seq 去重防重复应用） */
  makeSame?: { seq: number; prompt: string; sourceNodeIds: string[] } | null;
  /** 小逻大脑 generate_media 直派口（来自 useIntentOs.generateForBrain） */
  onGenerateMedia?: ChatAdapters["generateMedia"];
  /** 小逻大脑最新代码产物/预览上报（画布独立结果面板消费） */
  onBrainResult?: (snapshot: BrainResultSnapshot) => void;
  /** 小逻本轮运行投影上报：AI Brain 四页签消费，与右侧对话同源 */
  onRunSnapshot?: (snapshot: BrainRunSnapshot | null) => void;
  /** MCP 服务器列表（工作区 mcp.json；画布统一加载，结果面板 MCP 页签同源） */
  mcpServers?: { name: string; ok: boolean; toolCount: number; error?: string }[];
  /** 已勾选引用的 MCP 服务器（与结果面板 MCP 页签共享） */
  pickedMcps?: string[];
  onToggleMcp?: (name: string) => void;
  onClearMcps?: () => void;
  /** 程序库一键上画布（画布⇄代码）：透传给画布建节点 */
  onPinProgram?: (p: { name: string; entry: string; artifact: NonNullable<BrainResultSnapshot["artifact"]> }) => void;
  /** 打开“小逻结果”面板（代码与沙箱预览同屏对照） */
  onOpenResult?: () => void;
  onFocusNode?: (nodeId: string) => void;
  onSubmit: (
    value: string,
    attachments?: ChatAttachment[],
    preferredCapabilityId?: string,
    preferredModelId?: string,
  ) => void;
  onQuickAnswer: (value: string, preferredModelId: string) => void;
  onGenerate: (
    value: string,
    kind: Extract<NodeKind, "text" | "image" | "video" | "audio">,
    capabilityId?: string,
    modelId?: string,
    attachments?: ChatAttachment[],
    modelParameters?: Record<string, unknown>,
  ) => void;
  onUploadAttachments: (files: File[]) => Promise<ChatAttachment[]>;
  onConfirmPlan: (wish?: {
    deliverables?: string[];
    constraints?: string[];
    acceptance?: WishAcceptanceItem[];
  }) => void | Promise<void>;
  onUpdatePlan: (plan: IntentPlan) => void | Promise<void>;
  onRejectPlan: () => void | Promise<void>;
  onStart: () => void;
  onPause: () => void;
  onCancel: () => void;
  onDeleteConversation?: (id: string) => void | Promise<void>;
  activeConversationId?: string;
  conversationHistory?: Array<{
    id: string;
    title: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  }>;
  onFetchHistory?: () => void | Promise<void>;
  onRestoreConversation?: (id: string) => void | Promise<void>;
  onRenameConversation?: (id: string, title: string) => void | Promise<void>;
}

export function IntentConsole({
  messages,
  plan,
  isPlanning,
  isQuickAnswering,
  runState,
  planApplied = false,
  capabilities,
  models,
  canvasAssets,
  nodes,
  canvasId,
  conversationId,
  workspaceId = "",
  projectId,
  projectName,
  registrySkills = [],
  makeSame = null,
  onGenerateMedia,
  onBrainResult,
  onRunSnapshot,
  mcpServers = [],
  pickedMcps = [],
  onToggleMcp,
  onClearMcps,
  onOpenResult,
  onPinProgram,
  onFocusNode,
  onSubmit,
  onQuickAnswer,
  onGenerate,
  onUploadAttachments,
  onConfirmPlan,
  onUpdatePlan,
  onRejectPlan,
  onStart,
  onPause,
  onCancel,
  onDeleteConversation,
  activeConversationId,
  conversationHistory = [],
  onFetchHistory,
  onRestoreConversation,
  onRenameConversation,
}: IntentConsoleProps) {
  const [draft, setDraft] = useState("");
  // 愿望单编辑：确认计划前可改交付物 / 约束 / 验收标准（只影响本次确认下发的 wish，不改计划任务）
  const [wishEditing, setWishEditing] = useState(false);
  const [wishDraft, setWishDraft] = useState<{
    deliverables: string[];
    constraints: string[];
    acceptance: WishAcceptanceItem[];
  }>({ deliverables: [], constraints: [], acceptance: [] });
  useEffect(() => {
    setWishEditing(false);
    setWishDraft({
      deliverables: [...(plan?.deliverables ?? [])],
      constraints: [...(plan?.constraints ?? [])],
      acceptance: (plan?.acceptance ?? []).map((item) => ({ ...item })),
    });
  }, [plan]);
  const [latestAcceptance, setLatestAcceptance] = useState<LatestAcceptance | null>(null);
  // ---- 历史偏好管理：查看 / 手动记住 / 删除，后续规划自动继承 ----
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [wishPreferences, setWishPreferences] = useState<WishPreferenceItem[]>([]);
  const [preferencesLoading, setPreferencesLoading] = useState(false);
  const [preferencesError, setPreferencesError] = useState("");
  const [preferenceDraft, setPreferenceDraft] = useState("");
  const [preferenceBusy, setPreferenceBusy] = useState(false);
  // ---- 目标合同统计面板 ----
  const [goalContractOpen, setGoalContractOpen] = useState(false);
  const [goalContractStats, setGoalContractStats] = useState<GoalContractStats | null>(null);
  const [goalContractLoading, setGoalContractLoading] = useState(false);
  const [goalContractError, setGoalContractError] = useState("");
  useEffect(() => {
    if (!goalContractOpen || !workspaceId) return;
    let cancelled = false;
    setGoalContractLoading(true);
    setGoalContractError("");
    fetch(`/api/v2/intent/goal-contract/stats?workspaceId=${encodeURIComponent(workspaceId)}`, {
      signal: AbortSignal.timeout(10000),
    })
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as {
          stats?: GoalContractStats;
          error?: string;
        };
        if (!response.ok) throw new Error(data.error || "加载目标合同统计失败");
        return data.stats ?? null;
      })
      .then((stats) => {
        if (!cancelled) setGoalContractStats(stats);
      })
      .catch((error: unknown) => {
        if (!cancelled) setGoalContractError(error instanceof Error ? error.message : "加载目标合同统计失败");
      })
      .finally(() => {
        if (!cancelled) setGoalContractLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [goalContractOpen, workspaceId]);
  useEffect(() => {
    if (!preferencesOpen || !workspaceId) return;
    let cancelled = false;
    setPreferencesLoading(true);
    setPreferencesError("");
    fetch(`/api/v2/intent/preferences?workspaceId=${encodeURIComponent(workspaceId)}`, {
      signal: AbortSignal.timeout(10000),
    })
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as {
          preferences?: WishPreferenceItem[];
          error?: string;
        };
        if (!response.ok) throw new Error(data.error || "加载历史偏好失败");
        return data.preferences ?? [];
      })
      .then((items) => {
        if (!cancelled) setWishPreferences(items);
      })
      .catch((error: unknown) => {
        if (!cancelled) setPreferencesError(error instanceof Error ? error.message : "加载历史偏好失败");
      })
      .finally(() => {
        if (!cancelled) setPreferencesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [preferencesOpen, workspaceId]);
  async function rememberPreference() {
    const text = preferenceDraft.trim();
    if (!text || !workspaceId || preferenceBusy) return;
    setPreferenceBusy(true);
    setPreferencesError("");
    try {
      const response = await fetch("/api/v2/intent/preferences", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, text }),
        signal: AbortSignal.timeout(12000),
      });
      const data = (await response.json().catch(() => ({}))) as {
        preferences?: WishPreferenceItem[];
        error?: string;
      };
      if (!response.ok) throw new Error(data.error || "保存历史偏好失败");
      setWishPreferences(data.preferences ?? []);
      setPreferenceDraft("");
    } catch (error: unknown) {
      setPreferencesError(error instanceof Error ? error.message : "保存历史偏好失败");
    } finally {
      setPreferenceBusy(false);
    }
  }
  async function removePreference(id: string) {
    if (!workspaceId || preferenceBusy) return;
    setPreferenceBusy(true);
    setPreferencesError("");
    try {
      const response = await fetch(
        `/api/v2/intent/preferences?workspaceId=${encodeURIComponent(workspaceId)}&id=${encodeURIComponent(id)}`,
        { method: "DELETE", signal: AbortSignal.timeout(10000) },
      );
      const data = (await response.json().catch(() => ({}))) as {
        preferences?: WishPreferenceItem[];
        error?: string;
      };
      if (!response.ok) throw new Error(data.error || "删除失败");
      setWishPreferences(data.preferences ?? []);
    } catch (error: unknown) {
      setPreferencesError(error instanceof Error ? error.message : "删除失败");
    } finally {
      setPreferenceBusy(false);
    }
  }
  const [runActionBusy, setRunActionBusy] = useState(false);
  const [runActionError, setRunActionError] = useState("");
  const [rollbackNodeId, setRollbackNodeId] = useState("");
  async function performRunAction(
    action: "pause" | "resume" | "cancel" | "retry" | "rollback",
    extra?: { nodeId?: string },
  ) {
    if (!latestAcceptance?.runId || runActionBusy) return;
    if (action === "rollback" && !extra?.nodeId) {
      setRunActionError("请先选择要回滚到的节点");
      return;
    }
    setRunActionBusy(true);
    setRunActionError("");
    try {
      const response = await fetch("/api/v2/kernel/runs", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: latestAcceptance.runId, action, ...extra }),
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setRunActionError(data.error || `操作失败（${response.status}）`);
      } else if (action === "resume" || action === "retry" || action === "rollback") {
        // 恢复 / 重试 / 回滚后需要重新派发 worker；失败也不影响已写入的状态
        await fetch("/api/v2/kernel/dispatch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ runId: latestAcceptance.runId }),
          signal: AbortSignal.timeout(15000),
        }).catch(() => undefined);
      }
    } catch {
      setRunActionError("运行控制请求失败，请稍后重试");
    } finally {
      setRunActionBusy(false);
      if (canvasId) {
        try {
          const response = await fetch(
            `/api/v2/kernel/runs/latest?canvasId=${encodeURIComponent(canvasId)}`,
            { signal: AbortSignal.timeout(8000) },
          );
          if (response.ok) {
            const data = (await response.json()) as { latest?: LatestAcceptance | null };
            setLatestAcceptance(data.latest ?? null);
          }
        } catch {
          /* 状态稍后轮询补齐 */
        }
      }
    }
  }
  useEffect(() => {
    const tasks = latestAcceptance?.tasks ?? [];
    if (!tasks.length) return;
    if (rollbackNodeId && tasks.some((task) => task.nodeId === rollbackNodeId)) return;
    const preferred =
      tasks.find((task) => task.status === "failed") ??
      tasks.find((task) => task.status === "running") ??
      tasks[0];
    if (preferred?.nodeId) setRollbackNodeId(preferred.nodeId);
  }, [latestAcceptance?.runId, latestAcceptance?.tasks]);
  useEffect(() => {
    if (!canvasId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(
          `/api/v2/kernel/runs/latest?canvasId=${encodeURIComponent(canvasId)}`,
          { signal: AbortSignal.timeout(8000) },
        );
        if (!response.ok) return;
        const data = (await response.json()) as { latest?: LatestAcceptance | null };
        if (!cancelled) setLatestAcceptance(data.latest ?? null);
      } catch {
        /* 读取失败不打断对话 */
      }
    };
    void load();
    const timer = window.setInterval(load, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [canvasId, runState]);
  function updateWishDraftItem(
    key: "deliverables" | "constraints",
    index: number,
    value: string,
  ) {
    setWishDraft((current) => ({
      ...current,
      [key]: current[key].map((item, i) => (i === index ? value : item)),
    }));
  }
  function addWishDraftItem(key: "deliverables" | "constraints") {
    setWishDraft((current) => ({
      ...current,
      [key]: [...current[key], ""],
    }));
  }
  function removeWishDraftItem(key: "deliverables" | "constraints", index: number) {
    setWishDraft((current) => ({
      ...current,
      [key]: current[key].filter((_, i) => i !== index),
    }));
  }
  function updateWishDraftAcceptance(
    index: number,
    patch: Partial<WishAcceptanceItem>,
  ) {
    setWishDraft((current) => ({
      ...current,
      acceptance: current.acceptance.map((item, i) =>
        i === index ? { ...item, ...patch } : item,
      ),
    }));
  }
  function addWishDraftAcceptance() {
    setWishDraft((current) => ({
      ...current,
      acceptance: [
        ...current.acceptance,
        {
          id: `crit_user_${current.acceptance.length + 1}_${Date.now().toString(36)}`,
          text: "",
          kind: "content",
        },
      ],
    }));
  }
  function removeWishDraftAcceptance(index: number) {
    setWishDraft((current) => ({
      ...current,
      acceptance: current.acceptance.filter((_, i) => i !== index),
    }));
  }
  function confirmWithWishDraft() {
    if (!wishEditing) {
      void onConfirmPlan();
      return;
    }
    const cleaned = {
      deliverables: wishDraft.deliverables.map((item) => item.trim()).filter(Boolean),
      constraints: wishDraft.constraints.map((item) => item.trim()).filter(Boolean),
      acceptance: wishDraft.acceptance
        .map((item) => ({ ...item, text: item.text.trim() }))
        .filter((item) => item.text),
    };
    setWishEditing(false);
    void onConfirmPlan(cleaned);
  }
  // 对话器里粘了一段 curl 接口文档：给一个直接导入成模型连接的入口
  const apiDocDraft = useMemo(
    () =>
      draft.length >= 80 &&
      /curl\s/i.test(draft) &&
      /https?:\/\//.test(draft)
        ? draft
        : "",
    [draft],
  );
  /** 小逻大脑忙态：输入条发送按钮切"停止" */
  const [brainBusy, setBrainBusy] = useState(false);
  /** QUEUE-TURN：小逻执行中排队的新任务（大脑面板上报） */
  const [brainQueue, setBrainQueue] = useState<Array<{ id: number; text: string }>>([]);
  /** 大脑面板上报的技能目录：输入条 / 斜杠补全 + 发送期显式引用指令 */
  const [brainSkillCatalog, setBrainSkillCatalog] = useState<
    Array<{ name: string; description: string }>
  >([]);
  /** 斜杠菜单 = 脑面板扫描目录 ∪ 注册表可用包：扫描迟到/漏触发也与"可用 Skill"对齐（2026-09-22 根治） */
  const slashSkillCatalog = useMemo(() => {
    const seen = new Set(brainSkillCatalog.map((skill) => skill.name));
    const merged = [...brainSkillCatalog];
    for (const skill of registrySkills) {
      if (seen.has(skill.name)) continue;
      seen.add(skill.name);
      merged.push(skill);
    }
    return merged;
  }, [brainSkillCatalog, registrySkills]);
  /** 权限模式：default 仅工作区 / auto 越界只读自动放行 / full 本机任意读写（高风险命令仍确认） */
  const [permissionMode, setPermissionMode] = useState<"default" | "auto" | "full">(() => {
    try {
      const v = localStorage.getItem("xiaoluo-permission-mode");
      return v === "auto" || v === "full" ? v : "default";
    } catch {
      return "default";
    }
  });
  function changePermissionMode(next: string) {
    const mode = next === "auto" || next === "full" ? next : "default";
    setPermissionMode(mode);
    try {
      localStorage.setItem("xiaoluo-permission-mode", mode);
    } catch { /* 忽略 */ }
  }
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historySelectingId, setHistorySelectingId] = useState("");
  const [renamingId, setRenamingId] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [quotedId, setQuotedId] = useState<string | null>(null);
  // 点击图片附件后的全屏放大预览（与画布素材同一组件：可关闭、滚轮缩放）
  const [viewerImage, setViewerImage] = useState<{
    url: string;
    label: string;
  } | null>(null);
  const [quotedMessage, setQuotedMessage] = useState<{
    id: string;
    role: string;
    content: string;
    attachments?: ChatAttachment[];
    resultNodeId?: string;
  } | null>(null);

  function copyMessage(content: string, id: string) {
    void copyTextToClipboard(content).then((ok) => {
      if (!ok) return;
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    });
  }

  // 引用消息：输入框下方显示引用条（缩略展示），发送时以引用格式并入正文
  function quoteMessage(message: ChatMessage) {
    setQuotedMessage({
      id: message.id,
      role: message.role,
      content: message.content,
      ...(message.attachments?.length
        ? { attachments: message.attachments }
        : {}),
      ...(message.resultNodeId ? { resultNodeId: message.resultNodeId } : {}),
    });
    setQuotedId(message.id);
    setTimeout(() => setQuotedId(null), 1500);
  }

  function focusComposer() {
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(".intent-composer-editor .node-prompt-rich-input")
        ?.focus();
    });
  }

  function followUpMessage(message: ChatMessage) {
    quoteMessage(message);
    focusComposer();
  }

  // 引用条按类型展示：文本保留文本，图片附件与生成结果显示真实缩略图
  const quotedPreviews: Array<{ key: string; url: string; label: string }> =
    (() => {
      if (!quotedMessage) return [];
      const items: Array<{ key: string; url: string; label: string }> = [];
      for (const attachment of quotedMessage.attachments ?? []) {
        if (attachment.kind === "image") {
          items.push({
            key: attachment.id,
            url: resolveAssetContentUrl(
              attachment.previewUrl ?? attachment.uri,
            ),
            label: attachment.name,
          });
        }
      }
      if (quotedMessage.resultNodeId) {
        const node = nodes.find(
          (item) => item.id === quotedMessage.resultNodeId,
        );
        const kernelOutput = node?.parameters?.kernelOutput as
          | { assetUrl?: string }
          | undefined;
        const assetUrl = kernelOutput?.assetUrl?.trim();
        if (
          node &&
          assetUrl &&
          (node.kind === "image" || node.kind === "video")
        ) {
          items.push({
            key: `result:${node.id}`,
            url: resolveAssetContentUrl(assetUrl),
            label: node.title,
          });
        }
      }
      return items.slice(0, 4);
    })();
  const quotedFiles = (quotedMessage?.attachments ?? []).filter(
    (attachment) => attachment.kind !== "image",
  );

  async function loadConversationHistory() {
    if (!onFetchHistory) return;
    setHistoryError("");
    setHistoryLoading(true);
    try {
      await onFetchHistory();
    } catch (error) {
      setHistoryError(
        error instanceof Error ? error.message : "历史记录加载失败，请稍后重试。",
      );
    } finally {
      setHistoryLoading(false);
    }
  }

  function toggleHistory() {
    const opening = !showHistory;
    setShowHistory(opening);
    if (opening) void loadConversationHistory();
  }

  async function selectConversation(id: string) {
    if (id === activeConversationId) {
      setShowHistory(false);
      return;
    }
    if (!onRestoreConversation || historySelectingId) return;
    setHistoryError("");
    setHistorySelectingId(id);
    try {
      await onRestoreConversation(id);
      setShowHistory(false);
    } catch (error) {
      setHistoryError(
        error instanceof Error ? error.message : "对话切换失败，请稍后重试。",
      );
    } finally {
      setHistorySelectingId("");
    }
  }
  const [composerMode, setComposerMode] =
    useState<ComposerMode>("brain");
  const [preferredCapabilityId, setPreferredCapabilityId] = useState("none");
  const [preferredModelId, setPreferredModelId] = useState("");
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [modelBindings, setModelBindings] = useState<ModelBindingMap>({});
  const [modelParameters, setModelParameters] = useState<Record<string, unknown>>({});
  const [showAdvancedComposerOptions, setShowAdvancedComposerOptions] =
    useState(false);
  const attachmentRef = useRef<HTMLInputElement>(null);
  const brainSendRef = useRef<BrainPanelHandle | null>(null);
  // ---- MCP 引用：服务器列表与勾选状态由画布统一下发（结果面板 MCP 页签同源勾选） ----
  const [mcpPickerOpen, setMcpPickerOpen] = useState(false);
  // ---- 记忆引用：输入条弹窗勾选，随正文注入 ----
  const [memoryItems, setMemoryItems] = useState<
    { id: string; text: string; source: string }[]
  >([]);
  const [pickedMemoryIds, setPickedMemoryIds] = useState<string[]>([]);
  const memoryStore = useMemo(() => new LocalStorageMemoryStore(), []);
  useEffect(() => {
    const bindings = resolveModelBindings(projectId);
    setModelBindings(bindings);
    setPreferredModelId(bindings.chat?.modelId ?? "");
  }, [projectId]);
  useEffect(() => {
    if (!mcpPickerOpen) return;
    let live = true;
    memoryStore.list().then((items) => {
      if (live)
        setMemoryItems(
          items.map((e) => ({ id: e.id, text: e.text, source: e.source })),
        );
    });
    return () => {
      live = false;
    };
  }, [mcpPickerOpen, memoryStore]);
  function toggleMemoryPick(id: string) {
    setPickedMemoryIds((current) =>
      current.includes(id)
        ? current.filter((m) => m !== id)
        : [...current, id],
    );
  }
  const professionalMode =
    composerMode === "text" ||
    composerMode === "image" ||
    composerMode === "video" ||
    composerMode === "audio"
      ? composerMode
      : null;
  const quickAnswerModels = [...models]
    .filter(
      (model) => model.enabled !== false && model.modalities.includes("text"),
    )
    .sort((left, right) => {
      const health =
        Number(right.state === "healthy") - Number(left.state === "healthy");
      return health || left.priority - right.priority;
    });
  const quickAnswerModel =
    quickAnswerModels.find((model) => model.id === preferredModelId) ??
    quickAnswerModels[0];
  const configuredBindingCount = configuredModelCount(modelBindings);
  const configuredChatBinding = modelBindings.chat;
  const configuredChatModel =
    models.find((model) => model.id === configuredChatBinding?.modelId) ??
    quickAnswerModel;
  const modelConfigTitle = configuredBindingCount
    ? [
        configuredChatModel?.name ? `对话：${configuredChatModel.name}` : "",
        ...(["vision", "video_understanding", "image_text", "image_image", "video", "asr", "tts"] as const)
          .map((key) => (modelBindings[key] ? modelBindings[key]?.modelName : ""))
          .filter(Boolean),
      ]
        .filter(Boolean)
        .join(" · ")
    : "为当前任务配置对话、视觉、图片、视频与语音模型";
  const slotAwareGenerateMedia = useMemo(() => {
    if (!onGenerateMedia) return undefined;
    return (args: GenerateMediaArgs) => {
      if (args.modelId) return onGenerateMedia(args);
      const slot =
        args.modality === "image"
          ? args.referenceAssets?.length
            ? modelBindings.image_image
            : modelBindings.image_text
          : args.modality === "video"
            ? modelBindings.video
            : args.modality === "audio"
              ? modelBindings.tts
              : undefined;
      return onGenerateMedia(
        slot?.modelId ? { ...args, modelId: slot.modelId } : args,
      );
    };
  }, [modelBindings, onGenerateMedia]);
  const professionalRules = professionalMode
    ? resolveProfessionalGeneratorRules({
        capabilities,
        models,
        kind: professionalMode,
        requestedCapabilityId: preferredCapabilityId,
        requestedModelId: preferredModelId || undefined,
      })
    : null;
  const inputConstraints =
    composerMode === "quick"
      ? QUICK_ANSWER_INPUT_CONSTRAINTS
      : professionalMode
        ? normalizeModelInputConstraints(
            professionalRules?.model?.inputConstraints,
            professionalMode,
            professionalRules?.model?.protocol,
            professionalRules?.model?.modelName ?? professionalRules?.model?.id,
          )
        : XIAOLUO_INPUT_CONSTRAINTS;
  const attachmentValidation = validateModelInputAssets(
    inputConstraints,
    attachments.map((attachment) => ({
      kind: attachmentInputKind(attachment),
    })),
  );
  const generatorReady =
    composerMode === "quick"
      ? Boolean(quickAnswerModel)
      : professionalMode
        ? Boolean(professionalRules?.model || professionalRules?.usesSkillRuntime)
        : true;
  // 选中任意 Skill（含模型驱动型）即免提示词，素材为必填
  const skillMode = Boolean(professionalMode && professionalRules?.capability);
  const composerModelParameterEntries = professionalRules?.model?.parameterSchema
    ? Object.entries(
        professionalRules.model.parameterSchema.properties ?? {},
      ).filter(([, paramSchema]) => {
        const schema = paramSchema as { enum?: string[] };
        return Boolean(schema.enum?.length);
      })
    : [];
  // 非枚举模型参数（如 Suno 的歌曲标题 / 风格标签）：用 SchemaFields 渲染完整交互
  const composerModelExtraSchema = (() => {
    const schema = professionalRules?.model?.parameterSchema;
    if (!schema) return null;
    const properties = Object.fromEntries(
      Object.entries(
        (schema as { properties?: Record<string, unknown> }).properties ?? {},
      ).filter(
        ([, field]) =>
          !Boolean((field as { enum?: string[] }).enum?.length),
      ),
    );
    if (!Object.keys(properties).length) return null;
    return { ...(schema as Record<string, unknown>), properties };
  })();
  const canAddInputAsset =
    inputConstraints.maxTotal > 0 &&
    attachments.length < inputConstraints.maxTotal;
  // 粘贴/选择文件 → 统一走上传链路（剩余名额受当前模型输入约束限制）
  function addFilesAsAttachments(files: File[]) {
    const remaining = Math.max(
      0,
      inputConstraints.maxTotal - attachments.length,
    );
    const picked = files.slice(0, remaining);
    if (!picked.length) return;
    setUploading(true);
    void onUploadAttachments(picked)
      .then((uploaded) =>
        setAttachments((current) =>
          [...current, ...uploaded].slice(0, inputConstraints.maxTotal),
        ),
      )
      .finally(() => setUploading(false));
  }
  // 同一对话的所有消息统一展示：切换分类（小逻/快速问答/各节点）不拆分对话流
  const visibleMessages = messages;

  const attachmentAssets: CanvasAssetReference[] = attachments.map((attachment) => ({
    sourceNodeId: attachment.sourceNodeId ?? `attachment:${attachment.id}`,
    assetId: attachment.id,
    title: attachment.name,
    kind:
      attachment.kind === "image" ||
      attachment.kind === "video" ||
      attachment.kind === "audio"
        ? attachment.kind
        : "document",
    url: resolveAssetContentUrl(attachment.previewUrl ?? attachment.uri),
    mimeType: attachment.mimeType,
    status: "succeeded" as const,
  }));
  const mentionAssets = [
    ...attachmentAssets,
    ...canvasAssets.filter(
      (asset) =>
        !attachmentAssets.some(
          (attachment) => attachment.sourceNodeId === asset.sourceNodeId,
        ),
    ),
  ];
  const attachedSourceIds = new Set(
    attachmentAssets.map((asset) => asset.sourceNodeId),
  );

  function attachCanvasAsset(sourceNodeId: string) {
    const asset = canvasAssets.find(
      (candidate) => candidate.sourceNodeId === sourceNodeId,
    );
    if (!asset?.assetId || !asset.url) return;
    const assetId = asset.assetId;
    const assetUrl = asset.url;
    setAttachments((current) => {
      if (
        current.some(
          (attachment) =>
            attachment.id === assetId ||
            attachment.sourceNodeId === sourceNodeId,
        ) ||
        current.length >= inputConstraints.maxTotal
      ) {
        return current;
      }
      return [
        ...current,
        {
          id: assetId,
          uri: assetUrl,
          name: asset.title,
          kind: asset.kind,
          mimeType:
            asset.mimeType ??
            (asset.kind === "image"
              ? "image/*"
              : asset.kind === "video"
                ? "video/*"
                : asset.kind === "audio"
                  ? "audio/*"
                  : "application/octet-stream"),
          previewUrl: assetUrl,
          sourceNodeId,
        },
      ];
    });
  }

  // 输入素材拖拽排序：附件数组实时换位，[图N] 引用编号随之（2026-09-27）
  const { dragIndex: chipDragIndex, chipDragProps } = useChipReorderDrag(
    (from, to) =>
      setAttachments((current) => {
        const next = [...current];
        const [moved] = next.splice(from, 1);
        if (!moved) return current;
        next.splice(to, 0, moved);
        return next;
      }),
  );

  // 做同款：画布节点的提示词与输入素材同步进输入条（2026-09-23 裁决：做同款=送对话器，非复制节点）
  const makeSameSeqRef = useRef(0);
  useEffect(() => {
    if (!makeSame || makeSame.seq === makeSameSeqRef.current) return;
    makeSameSeqRef.current = makeSame.seq;
    setComposerMode("brain");
    setDraft(makeSame.prompt);
    for (const sourceNodeId of makeSame.sourceNodeIds) {
      attachCanvasAsset(sourceNodeId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [makeSame]);

  function submit() {
    // 本地模型：通知嵌入式引擎"有活动"，重置空闲自动停止计时
    {
      const activeModel =
        quickAnswerModels.find((model) => model.id === preferredModelId) ??
        professionalRules?.model ??
        null;
      if (activeModel && (activeModel.capabilityTags ?? []).includes("local")) {
        const bridge = (
          window as unknown as {
            xiaoluoDesktop?: { localAi?: (payload: { action: string }) => unknown };
          }
        ).xiaoluoDesktop;
        void bridge?.localAi?.({ action: "notify-activity" });
      }
    }
    // 有引用条时：引用内容按行加前缀并入正文
    const quoteBlock = quotedMessage
      ? quotedMessage.content
          .split("\n")
          .map((line) => (line ? "> " + line : ">"))
          .join("\n") +
        "\n\n"
      : "";
    // MCP 引用：勾选的外部服务器注入正文，提示大脑优先使用其 mcp__<server>__ 工具
    const mcpBlock =
      composerMode === "brain" && pickedMcps.length
        ? "【外部工具引用】本次任务优先使用 MCP 服务器：" +
          pickedMcps.join("、") +
          "（工具前缀 " +
          pickedMcps.map((name) => "mcp__" + name + "__").join(" / ") +
          "）\n\n"
        : "";
    // 记忆引用：勾选的记忆条目注入正文，供大脑本次任务参考
    const pickedMemoryTexts = memoryItems
      .filter((m) => pickedMemoryIds.includes(m.id))
      .map((m) => m.text);
    const memoryBlock =
      composerMode === "brain" && pickedMemoryTexts.length
        ? "【记忆引用】以下是老板确认过的偏好/约定，供本次任务参考：\n" +
          pickedMemoryTexts.map((t) => "- " + t).join("\n") +
          "\n\n"
        : "";
    const outgoing = mcpBlock + memoryBlock + quoteBlock + draft;
    // 合并入口：默认都是「工作任务」；只有明显是整套成品/方案/团队的愿望，才自动走许愿式的计划+愿望单+团队执行
    const autoWish = composerMode === "brain" && shouldRouteToWish(draft);
    if (composerMode === "brain" && !autoWish) {
      // brain 模式：底部输入条驱动小逻大脑面板发送
      if (!draft.trim()) return;
      // /技能名 显式引用：前置 load_skill 指令，大脑按技能正文执行
      const referenced = Array.from(
        new Set(
          (draft.match(/(?:^|\s)\/([^\s/]+)(?=\s|$)/g) ?? [])
            .map((token) => token.trim().slice(1))
            .filter((name) =>
              slashSkillCatalog.some((skill) => skill.name === name),
            ),
        ),
      );
      const directive = referenced.length
        ? referenced
            .map(
              (name) =>
                `【明确引用技能：/${name}】请先 load_skill("${name}") 并严格按其正文执行下述任务。`,
            )
            .join("\n") + "\n"
        : "";
      // 普通工作任务也统一带轻量目标合同：交付物 / 约束 / 验收标准随请求前置注入，
// 同时把同一份合同交给大脑内核，由正式 Result Evaluator 做确定性+语义验收与返工；
// 并异步落库，供「目标合同统计」面板统计普通任务（失败不影响任务执行）
      const workContractCtx = buildWorkGoalContractContext(draft);
      const workContractPrompt = workContractCtx?.prompt ?? "";
      if (workContractCtx && workspaceId) {
        void fetch("/api/v2/intent/work-contracts", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspaceId, text: draft }),
          signal: AbortSignal.timeout(10000),
        }).catch(() => null);
      }
      // 附件随正文交给大脑面板：面板负责物化进工作区 uploads/ 并注入【附件】段（二进制不塞正文）
      brainSendRef.current?.send(
        directive + (workContractPrompt ? `${workContractPrompt}\n\n` : "") + outgoing,
        attachments,
        workContractCtx?.contract,
      );
    } else if (professionalMode) {
      // Skill 模式：提示词可留空，素材为必填
      if (!draft.trim() && !skillMode) return;
      if (skillMode && attachments.length === 0) return;
      if (!generatorReady || !attachmentValidation.valid) return;
      onGenerate(
        outgoing,
        professionalMode,
        preferredCapabilityId,
        professionalRules?.model?.id,
        attachments,
        modelParameters,
      );
    } else {
      if (!draft.trim()) return;
      // 小逻模式：显式选定的大模型随请求下发（未选则由服务端按健康度自动选）
      onSubmit(
        outgoing,
        attachments,
        undefined,
        quickAnswerModels.some((model) => model.id === preferredModelId)
          ? preferredModelId
          : undefined,
      );
    }
    setDraft("");
    setAttachments([]);
    setQuotedMessage(null);
    onClearMcps?.();
    setPickedMemoryIds([]);
  }

  /** 单条 intent 消息渲染（统一对话流与回退区共用） */
  // 统一对话流样式：intent 消息与大脑消息共用一套视觉（图2风格）——
  // 用户消息右侧深色气泡，小逻消息左侧头像+纯文本，素材在文字上方，hover 显示 引用/复制
  /** 最近一次许愿式组队得到的团队：用于计划确认卡标注每个任务的执行者 */
  const latestTeam = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const team = messages[index].team;
      if (team) return team;
    }
    return null;
  }, [messages]);
  /** 最后一条消息是小逻的冲突确认：在输入区上方给出明确二选一 */
  const pendingConflict = useMemo(() => {
    const last = messages[messages.length - 1];
    return (
      !!last &&
      last.role === "assistant" &&
      typeof last.content === "string" &&
      last.content.includes("检测到与上一版计划有冲突")
    );
  }, [messages]);
  function findTaskExecutor(task: {
    title?: string;
    agentName?: string;
    capability?: string;
  }) {
    if (!latestTeam) return null;
    return (
      latestTeam.members.find((member) => {
        if (task.agentName && (member.name === task.agentName || member.position === task.agentName)) {
          return true;
        }
        if (task.capability && (member.position === task.capability || member.name === task.capability)) {
          return true;
        }
        if (
          task.title &&
          (task.title.includes(member.position) ||
            (member.responsibility ? member.responsibility.includes(task.title) : false))
        ) {
          return true;
        }
        return false;
      }) ?? null
    );
  }
  const renderTeamCard = (team: WishTeam) => {
    const roleLabel: Record<string, string> = {
      planning: "统筹",
      execution: "执行",
      review: "质检",
    };
    return (
      <div className="team-card" aria-label="团队">
        <div className="team-card-head">
          <div className="team-card-title">
            <Users size={13} />
            <strong>团队 · {team.company || "项目团队"}</strong>
          </div>
          <span className="team-card-stats">
            新造 {team.created} · 复用 {team.reused}
          </span>
        </div>
        <div className="team-card-members">
          {team.members.map((member, index) => (
            <div
              className={`team-member ${member.origin === "failed" ? "is-failed" : ""}`}
              key={`${member.name}-${member.position}-${index}`}
            >
              <span className="team-member-role">
                {roleLabel[member.role ?? ""] ?? "成员"}
              </span>
              <div className="team-member-main">
                <div className="team-member-line">
                  <strong>{member.position || member.name}</strong>
                  {member.name && member.name !== member.position ? (
                    <span className="team-member-agent">{member.name}</span>
                  ) : null}
                  <span className={`team-member-tag is-${member.origin ?? "unknown"}`}>
                    {member.origin === "reused"
                      ? "复用"
                      : member.origin === "created"
                        ? "新建"
                        : member.origin === "failed"
                          ? "失败"
                          : member.origin === "missing"
                            ? "待补"
                            : "成员"}
                  </span>
                  {member.kind ? (
                    <span className="team-member-kind">
                      {member.kind === "agent" ? "Agent" : "Skill"}
                    </span>
                  ) : null}
                  {member.authoring?.mode === "llm" ? (
                    <span className="team-member-kind">LLM 撰写</span>
                  ) : null}
                </div>
                {member.responsibility ? (
                  <small>{member.responsibility}</small>
                ) : null}
                {member.error ? <small className="is-error">{member.error}</small> : null}
              </div>
            </div>
          ))}
        </div>
        {team.workflow?.length ? (
          <div className="team-card-flow">
            <span className="team-card-section-label">工作流</span>
            <div className="team-flow-steps">
              {team.workflow.map((step, index) => (
                <span className="team-flow-step" key={index}>
                  {index > 0 ? <span className="team-flow-arrow">→</span> : null}
                  <span>{step}</span>
                </span>
              ))}
            </div>
          </div>
        ) : null}
        {team.completionCriteria?.length ? (
          <div className="team-card-criteria">
            <span className="team-card-section-label">完工标准</span>
            <ul>
              {team.completionCriteria.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    );
  };
  const renderIntentMessage = (message: ChatMessage) => {
    const isUser = message.role === "user";
    const attachmentNodes = (message.attachments ?? []).map((attachment) => {
      const url = resolveAssetContentUrl(attachment.previewUrl ?? attachment.uri);
      const label = attachmentLabel(attachment);
      if (attachment.kind === "image") {
        return (
          <button
            key={attachment.id}
            type="button"
            title={label}
            onClick={() => setViewerImage({ url, label })}
            style={{ border: "none", background: "none", padding: 0, cursor: "zoom-in", display: "block", maxWidth: "100%" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={url}
              alt={label}
              draggable={false}
              style={{ maxWidth: "100%", maxHeight: 180, borderRadius: 8, display: "block" }}
            />
          </button>
        );
      }
      if (attachment.kind === "video") {
        return (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video key={attachment.id} src={url} controls style={{ maxWidth: "100%", maxHeight: 200, borderRadius: 8, display: "block" }} />
        );
      }
      if (attachment.kind === "audio") {
        return <audio key={attachment.id} src={url} controls style={{ width: "100%" }} />;
      }
      return (
        <span
          key={attachment.id}
          title={attachment.name}
          style={{ fontSize: 12, color: isUser ? "rgba(255,255,255,0.75)" : "#726f80", display: "inline-flex", alignItems: "center", gap: 4 }}
        >
          <Paperclip size={11} /> {label}
        </span>
      );
    });
    const materials = (
      <>
        {attachmentNodes.length ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>{attachmentNodes}</div>
        ) : null}
        {message.resultNodeId ? (
          <MessageResultPreview
            node={nodes.find((item) => item.id === message.resultNodeId)}
            kind={message.resultKind}
            snapshotUrl={message.resultAssetUrl}
            onFocus={onFocusNode}
          />
        ) : null}
      </>
    );
    const actions = (
      <div className="brain-msg-actions" style={{ display: "flex", gap: 4, justifyContent: isUser ? "flex-end" : "flex-start" }}>
        <button type="button" className="message-copy-btn" title="复制内容" onClick={() => copyMessage(message.content, message.id)}>
          {copiedId === message.id ? (
            <>
              <Check size={12} />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy size={12} />
              <span>复制</span>
            </>
          )}
        </button>
        {!isUser ? (
          <button type="button" className="message-copy-btn" title="就这条回答继续追问" onClick={() => followUpMessage(message)}>
            <Quote size={12} />
            <span>追问</span>
          </button>
        ) : null}
      </div>
    );
    if (isUser) {
      return (
        <div key={message.id} className="brain-turn" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
          <div style={{ background: "#333338", color: "#fff", borderRadius: 14, padding: "10px 14px", maxWidth: "94%" }}>
            {materials}
            {message.content ? (
              <div style={{ fontSize: 13, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{message.content}</div>
            ) : null}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, paddingRight: 2 }}>
            {actions}
            <span style={{ fontSize: 11, color: "#a2a0ae" }}>{message.time}</span>
          </div>
        </div>
      );
    }
    return (
      <div key={message.id} className="brain-turn" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="message-avatar" src="/xiaoluo-mascot.jpg" alt="小逻" width={27} height={27} draggable={false} />
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2 }}>
          {/* 一条完整消息：素材在上、文字在下，整体包在一个块里（与用户黑气泡同构） */}
          <div className="brain-bubble" style={{ background: "#f0eff4", borderRadius: 14, padding: "10px 14px", maxWidth: "94%" }}>
            {materials}
            {message.content ? (
              <div style={{ fontSize: 13, whiteSpace: "pre-wrap", wordBreak: "break-word", color: "#374151" }}>{message.content}</div>
            ) : null}
          </div>
          {message.team ? renderTeamCard(message.team) : null}
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {actions}
            <span style={{ fontSize: 11, color: "#a2a0ae" }}>{message.time}</span>
          </div>
        </div>
      </div>
    );
  };

  // 统一对话流：intent 消息（快速问答/专业生成）注入小逻面板，按时间戳与大脑回合严格混排
  const intentExternalItems = visibleMessages.map((message) => ({
    id: message.id,
    createdAt: message.createdAt ?? 0,
    node: renderIntentMessage(message),
  }));
  const quickWelcomeItems =
    composerMode === "quick" && intentExternalItems.length === 0
      ? [
          {
            id: "quick-welcome",
            createdAt: 0,
            node: (
              <div className="brain-turn" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="message-avatar" src="/xiaoluo-mascot.jpg" alt="小逻" width={27} height={27} draggable={false} />
                <div className="brain-bubble" style={{ background: "#f0eff4", borderRadius: 14, padding: "10px 14px", fontSize: 13, color: "#374151" }}>这里有许愿模式：直接说出你想要的成品，我会先理解愿望、给出可编辑的计划与愿望单，再组建团队去完成。</div>
              </div>
            ),
          },
        ]
      : [];
  const externalItems = [...quickWelcomeItems, ...intentExternalItems];
  const planCounts = plan
    ? {
        matched: plan.tasks.filter((task) => task.routing?.status === "matched")
          .length,
        created: plan.tasks.filter((task) => task.routing?.status === "created")
          .length,
        unmatched: plan.tasks.filter(
          (task) => task.routing?.status === "unmatched",
        ).length,
      }
    : null;
  const externalFooter =
    composerMode === "quick" && isQuickAnswering ? (
      <div className="planning-state" aria-label="快速问答生成中">
        <span className="planning-orbit" />
        <div>
          <strong>正在回答…</strong>
          <small>{quickAnswerModel?.name ?? "通用文本模型"}</small>
        </div>
      </div>
    ) : null;

  return (
    <>
      <aside className="intent-console" aria-label="Intent Console">
      <div className="console-header">
        <div className="console-title">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="console-logo"
            src="/xiaoluo-mascot.jpg"
            alt="小逻"
            width={33}
            height={33}
            draggable={false}
          />
          <div>
            <strong>小逻</strong>
            <small>工作任务在线</small>
          </div>
        </div>
        <div className="console-header-actions">
          {showHistory && (
            <div
              id="intent-history-panel"
              className="intent-history-panel"
              role="dialog"
              aria-label="最近对话"
            >
              <div className="intent-history-header">
                <span>最近对话</span>
                <button
                  type="button"
                  className="intent-history-close"
                  aria-label="关闭最近对话"
                  onClick={() => setShowHistory(false)}
                >
                  <X size={14} />
                </button>
              </div>
              <div className="intent-history-list" aria-busy={historyLoading}>
                {historyLoading ? (
                  <div className="intent-history-state">
                    <span className="intent-history-loading" aria-hidden="true" />
                    <strong>正在加载最近对话</strong>
                    <small>请稍候…</small>
                  </div>
                ) : historyError ? (
                  <div className="intent-history-state is-error" role="alert">
                    <AlertTriangle size={20} />
                    <strong>最近对话加载失败</strong>
                    <small>{historyError}</small>
                    <button type="button" onClick={() => void loadConversationHistory()}>
                      重新加载
                    </button>
                  </div>
                ) : conversationHistory.length === 0 ? (
                  <div className="intent-history-state">
                    <Clock size={20} />
                    <strong>暂无最近对话</strong>
                    <small>新建的对话会显示在这里。</small>
                  </div>
                ) : (
                  conversationHistory.map((conv) => {
                    const isCurrent = conv.id === activeConversationId;
                    const isSelecting = conv.id === historySelectingId;
                    const isRenaming = conv.id === renamingId;
                    return (
                      <div
                        key={conv.id}
                        className={`intent-history-item${isCurrent ? " is-active" : ""}`}
                        aria-current={isCurrent ? "true" : undefined}
                      >
                        {isRenaming ? (
                          <input
                            className="intent-history-rename-input"
                            value={renameValue}
                            autoFocus
                            aria-label="对话名称"
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) => setRenameValue(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                const nextTitle = renameValue.trim();
                                if (nextTitle && onRenameConversation) {
                                  void onRenameConversation(conv.id, nextTitle);
                                }
                                setRenamingId("");
                              } else if (event.key === "Escape") {
                                setRenamingId("");
                              }
                            }}
                            onBlur={() => {
                              const nextTitle = renameValue.trim();
                              if (nextTitle && nextTitle !== conv.title && onRenameConversation) {
                                void onRenameConversation(conv.id, nextTitle);
                              }
                              setRenamingId("");
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="intent-history-item-main"
                            aria-busy={isSelecting}
                            disabled={Boolean(historySelectingId)}
                            onClick={() => void selectConversation(conv.id)}
                          >
                            <span className="intent-history-title">{conv.title}</span>
                          </button>
                        )}
                        <div className="intent-history-item-actions">
                          <button
                            type="button"
                            className="intent-history-action"
                            title="重命名对话"
                            aria-label="重命名对话"
                            onClick={(event) => {
                              event.stopPropagation();
                              setRenamingId(conv.id);
                              setRenameValue(conv.title);
                            }}
                          >
                            <Pencil size={13} />
                          </button>
                          {onDeleteConversation && (
                            <button
                              type="button"
                              className="intent-history-action is-danger"
                              title="删除对话"
                              aria-label="删除对话"
                              onClick={(event) => {
                                event.stopPropagation();
                                void onDeleteConversation(conv.id);
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {canvasId && (
        <div style={{ flex: 1, minHeight: 0 }}>
          <XiaoluoBrainPanel
            key={(conversationId || activeConversationId || canvasId)}
            canvasId={canvasId}
            taskId={conversationId || activeConversationId}
            models={models}
            onGenerateMedia={slotAwareGenerateMedia}
            onBrainResult={onBrainResult}
            onRunSnapshot={onRunSnapshot}
            onOpenResult={onOpenResult}
            onPinProgram={onPinProgram}
            selectedModelId={preferredModelId || undefined}
            sendRef={brainSendRef}
            onBusyChange={setBrainBusy}
            onQueueChange={setBrainQueue}
            onSkillCatalogChange={setBrainSkillCatalog}
            workspaceId={workspaceId}
            permissionMode={permissionMode}
            externalItems={externalItems}
            externalFooter={externalFooter}
            onZoomMedia={(url, label) => setViewerImage({ url, label: label || "素材" })}
            onQuoteText={(content, id, role) => {
              setQuotedMessage({ id, role, content });
              setQuotedId(id);
              setTimeout(() => setQuotedId(null), 1500);
              focusComposer();
            }}
          />
        </div>
      )}
      <div
        className="console-messages"
        aria-live="polite"
        style={canvasId ? { display: "none" } : undefined}
      >
        {composerMode === "quick" && visibleMessages.length === 0 && (
          <div className="brain-turn" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="message-avatar" src="/xiaoluo-mascot.jpg" alt="小逻" width={27} height={27} draggable={false} />
            <div className="brain-bubble" style={{ background: "#f0eff4", borderRadius: 14, padding: "10px 14px", fontSize: 13, color: "#374151" }}>这里有许愿模式：直接说出你想要的成品，我会先理解愿望、给出可编辑的计划与愿望单，再组建团队去完成。</div>
          </div>
        )}
        {visibleMessages.map((message) => renderIntentMessage(message))}

        {composerMode === "quick" && isQuickAnswering && (
          <div className="planning-state" aria-label="快速问答生成中">
            <span className="planning-orbit" />
            <div>
              <strong>正在回答…</strong>
              <small>{quickAnswerModel?.name ?? "通用文本模型"}</small>
            </div>
          </div>
        )}
      </div>

      <div className="composer-wrap">
        {plan && pendingConflict && (
          <div
            aria-label="冲突处理"
            style={{
              margin: "0 12px 8px",
              padding: "8px 10px",
              borderRadius: 12,
              border: "1px solid #f2d2a9",
              background: "#fff8ee",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              fontSize: 12,
              color: "#8a4b0f",
            }}
          >
            <span style={{ minWidth: 0 }}>与上一版计划有冲突，怎么处理？</span>
            <span style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => onSubmit("按新的来")}
                style={{
                  border: "none",
                  background: "#17181c",
                  color: "#fff",
                  borderRadius: 999,
                  padding: "3px 10px",
                  fontSize: 11.5,
                  cursor: "pointer",
                }}
              >
                按新的来
              </button>
              <button
                type="button"
                onClick={() => onSubmit("保留原方案，不改了")}
                style={{
                  border: "1px solid #e4c9a5",
                  background: "#fff",
                  color: "#8a4b0f",
                  borderRadius: 999,
                  padding: "3px 10px",
                  fontSize: 11.5,
                  cursor: "pointer",
                }}
              >
                保留原方案
              </button>
            </span>
          </div>
        )}
        {workspaceId && (
          <div style={{ margin: "0 12px 6px", display: "flex", justifyContent: "flex-end", gap: 6 }}>
            <button
              type="button"
              onClick={() => setPreferencesOpen((value) => !value)}
              aria-expanded={preferencesOpen}
              title="查看或删除小逻记住的长期偏好"
              style={{
                border: "1px solid #e6e6ee",
                background: preferencesOpen ? "#f3f2f8" : "#fff",
                color: "#5b6472",
                borderRadius: 999,
                padding: "3px 9px",
                fontSize: 11.5,
                lineHeight: 1.4,
                cursor: "pointer",
              }}
            >
              历史偏好 {preferencesOpen ? "▾" : "▸"}
            </button>
            <button
              type="button"
              onClick={() => setGoalContractOpen((value) => !value)}
              aria-expanded={goalContractOpen}
              title="查看最近计划的目标合同质量统计"
              style={{
                border: "1px solid #e6e6ee",
                background: goalContractOpen ? "#f3f2f8" : "#fff",
                color: "#5b6472",
                borderRadius: 999,
                padding: "3px 9px",
                fontSize: 11.5,
                lineHeight: 1.4,
                cursor: "pointer",
              }}
            >
              目标合同 {goalContractOpen ? "▾" : "▸"}
            </button>
          </div>
        )}
        {goalContractOpen && workspaceId && (
          <section
            aria-label="目标合同统计"
            style={{
              margin: "0 12px 8px",
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid #e9e9f0",
              background: "#fff",
              fontSize: 12,
              lineHeight: 1.55,
            }}
          >
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
              <strong style={{ fontSize: 12.5, color: "#17181c" }}>目标合同统计</strong>
              <span style={{ color: "#8b93a1", fontSize: 11 }}>最近 80 份计划</span>
            </div>
            {goalContractError && (
              <div style={{ marginTop: 6, color: "#b45309" }}>{goalContractError}</div>
            )}
            {goalContractLoading ? (
              <div style={{ marginTop: 8, color: "#8b93a1" }}>正在统计…</div>
            ) : !goalContractStats ? (
              <div style={{ marginTop: 8, color: "#8b93a1" }}>暂无数据</div>
            ) : (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 6, marginTop: 8 }}>
                  {[
                    ["交付物覆盖", `${goalContractStats.avgDeliverableCoverage}%`],
                    ["验收映射", `${goalContractStats.avgAcceptanceCoverage}%`],
                    ["任务映射", `${goalContractStats.avgTaskCoverage}%`],
                    ["可判定", `${goalContractStats.avgVerifiableRate}%`],
                  ].map(([label, value]) => (
                    <div key={label} style={{ background: "#f7f7fb", borderRadius: 8, padding: "6px 8px" }}>
                      <div style={{ color: "#8b93a1", fontSize: 10.5 }}>{label}</div>
                      <strong style={{ color: "#17181c", fontSize: 14 }}>{value}</strong>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 6, color: "#6b7280", fontSize: 11.5 }}>
                  含合同计划 {goalContractStats.withContract}/{goalContractStats.totalPlans} · 量化目标{" "}
                  {goalContractStats.quantTargetPlans} 份 · 自动修复 {goalContractStats.repairedPlans} 份 ·
                  普通任务合同 {goalContractStats.workContracts ?? 0} 份（含量化{" "}
                  {goalContractStats.quantTargetWorkContracts ?? 0}）
                </div>
                {goalContractStats.recent.length === 0 && (goalContractStats.recentWork?.length ?? 0) === 0 ? (
                  <div style={{ marginTop: 8, color: "#8b93a1" }}>
                    还没有带目标合同的计划或普通任务。生成一次任务后这里会自动出现统计。
                  </div>
                ) : (
                  <>
                    {goalContractStats.recent.length > 0 && (
                      <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0", display: "flex", flexDirection: "column", gap: 6 }}>
                        {goalContractStats.recent.map((item) => (
                          <li
                            key={item.id}
                            style={{ padding: "6px 8px", borderRadius: 8, background: "#f7f7fb" }}
                            title={item.issues.join("；")}
                          >
                            <div style={{ color: "#33343a", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {item.goal}
                            </div>
                            <div style={{ color: "#6b7280", fontSize: 11 }}>
                              交付物 {item.deliverables} · 验收 {item.acceptance} · 交付物覆盖{" "}
                              {item.deliverableCoverage}% · 验收映射 {item.acceptanceCoverage}% · 可判定{" "}
                              {item.verifiableRate}%
                              {item.quantTargets.length ? ` · 量化 ${item.quantTargets.join("、")}` : ""}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                    {(goalContractStats.recentWork?.length ?? 0) > 0 && (
                      <>
                        <div style={{ marginTop: 8, color: "#8b93a1", fontSize: 11 }}>最近普通任务合同</div>
                        <ul style={{ listStyle: "none", padding: 0, margin: "4px 0 0", display: "flex", flexDirection: "column", gap: 6 }}>
                          {goalContractStats.recentWork.map((item) => (
                            <li
                              key={item.id}
                              style={{ padding: "6px 8px", borderRadius: 8, background: "#f7f7fb" }}
                              title={`${item.deliverables.join("；")} | 验收：${item.acceptance.join("；")}`}
                            >
                              <div style={{ color: "#33343a", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {item.goal}
                              </div>
                              <div style={{ color: "#6b7280", fontSize: 11 }}>
                                交付物 {item.deliverables.length} · 约束 {item.constraints.length} · 验收{" "}
                                {item.acceptance.length}
                                {item.quantTargets.length ? ` · 量化 ${item.quantTargets.join("、")}` : ""}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        )}
        {preferencesOpen && workspaceId && (
          <section
            aria-label="历史偏好管理"
            style={{
              margin: "0 12px 8px",
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid #e9e9f0",
              background: "#fff",
              fontSize: 12,
              lineHeight: 1.55,
            }}
          >
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
              <strong style={{ fontSize: 12.5, color: "#17181c" }}>历史偏好</strong>
              <span style={{ color: "#8b93a1", fontSize: 11 }}>后续计划自动继承，可随时删除</span>
            </div>
            <div style={{ display: "flex", gap: 6, marginTop: 7 }}>
              <input
                value={preferenceDraft}
                onChange={(event) => setPreferenceDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void rememberPreference();
                  }
                }}
                placeholder="例如：以后风格要克制 / 默认禁用词：最便宜"
                aria-label="新增历史偏好"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 30,
                  borderRadius: 8,
                  border: "1px solid #e2e4ea",
                  padding: "0 9px",
                  fontSize: 12,
                  color: "#17181c",
                  outline: "none",
                }}
              />
              <button
                type="button"
                onClick={() => void rememberPreference()}
                disabled={preferenceBusy || !preferenceDraft.trim()}
                style={{
                  height: 30,
                  borderRadius: 8,
                  border: "none",
                  background: preferenceBusy || !preferenceDraft.trim() ? "#c9ccd4" : "#17181c",
                  color: "#fff",
                  padding: "0 11px",
                  fontSize: 12,
                  cursor: preferenceBusy || !preferenceDraft.trim() ? "default" : "pointer",
                }}
              >
                记住
              </button>
            </div>
            {preferencesError && (
              <div style={{ marginTop: 6, color: "#b45309" }}>{preferencesError}</div>
            )}
            {preferencesLoading ? (
              <div style={{ marginTop: 8, color: "#8b93a1" }}>正在读取…</div>
            ) : wishPreferences.length === 0 ? (
              <div style={{ marginTop: 8, color: "#8b93a1" }}>
                还没有记住的偏好。在对话里说「记住：以后风格要克制」也会自动出现在这里。
              </div>
            ) : (
              <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0", display: "flex", flexDirection: "column", gap: 6 }}>
                {wishPreferences.map((item) => (
                  <li
                    key={item.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "5px 8px",
                      borderRadius: 8,
                      background: "#f7f7fb",
                    }}
                  >
                    <span style={{ minWidth: 0, color: "#33343a" }}>
                      <strong style={{ fontWeight: 600 }}>{item.label}</strong>：{item.value}
                    </span>
                    <button
                      type="button"
                      onClick={() => void removePreference(item.id)}
                      disabled={preferenceBusy}
                      aria-label={`删除偏好 ${item.label}：${item.value}`}
                      style={{
                        flexShrink: 0,
                        border: "none",
                        background: "transparent",
                        color: "#b45309",
                        fontSize: 11.5,
                        cursor: preferenceBusy ? "default" : "pointer",
                        padding: "2px 4px",
                      }}
                    >
                      删除
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {latestAcceptance &&
        (latestAcceptance.evaluation ||
          latestAcceptance.reworkCount > 0 ||
          (latestAcceptance.tasks?.length ?? 0) > 0 ||
          !["succeeded"].includes(latestAcceptance.status)) ? (
          <section
            aria-label="最近验收结果"
            style={{
              margin: "0 12px 8px",
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid #e9e9f0",
              background: "#fff",
              fontSize: 12,
              lineHeight: 1.55,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <strong style={{ fontSize: 12.5, color: "#17181c" }}>最近验收</strong>
              <span
                style={{
                  fontWeight: 600,
                  color: latestAcceptance.evaluation?.passed ? "#0e8a5b" : "#b45309",
                }}
              >
                {latestAcceptance.evaluation ? (
                <>
                  {latestAcceptance.evaluation.passed ? "通过" : "未通过"}
                  {typeof latestAcceptance.evaluation.score === "number"
                    ? ` · 得分 ${latestAcceptance.evaluation.score}`
                    : ""}
                </>
              ) : (
                RUN_STATUS_LABEL[latestAcceptance.status] ?? latestAcceptance.status
              )}
                {latestAcceptance.reworkCount > 0
                  ? ` · 返工 ${latestAcceptance.reworkCount} 轮`
                  : " · 0 返工"}
              </span>
            </div>
            {latestAcceptance.evaluation?.wish ? (
              <div style={{ marginTop: 4, color: "#6b7280" }}>
                验收标准 {latestAcceptance.evaluation.wish.passed}/{latestAcceptance.evaluation.wish.total} 通过
                {latestAcceptance.evaluation.wish.verdict
                  ? ` · ${latestAcceptance.evaluation.wish.verdict}`
                  : ""}
              </div>
            ) : latestAcceptance.evaluation?.checks?.length ? (
              <div style={{ marginTop: 4, color: "#6b7280" }}>
                结构验收{" "}
                {latestAcceptance.evaluation.checks.filter((check) => check.passed).length}/
                {latestAcceptance.evaluation.checks.length} 项通过
              </div>
            ) : null}
            {latestAcceptance.evaluation?.wish?.failed?.length ? (
              <ul style={{ margin: "6px 0 0", paddingLeft: 16, color: "#b45309" }}>
                {latestAcceptance.evaluation.wish.failed.slice(0, 4).map((item) => (
                  <li key={item.id}>
                    {item.text}
                    {item.reason ? `（${item.reason}）` : ""}
                  </li>
                ))}
              </ul>
            ) : null}
            {latestAcceptance.error ? (
              <div style={{ marginTop: 4, color: "#b45309" }}>{latestAcceptance.error}</div>
            ) : null}
            {(latestAcceptance.tasks?.length ?? 0) > 0 ? (
              <div
                aria-label="运行控制"
                style={{
                  marginTop: 8,
                  paddingTop: 8,
                  borderTop: "1px solid #f0f0f4",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  {["queued", "running", "waiting"].includes(latestAcceptance.status) ? (
                    <>
                      <button
                        type="button"
                        disabled={runActionBusy}
                        onClick={() => void performRunAction("pause")}
                        style={{ padding: "3px 10px", borderRadius: 8, border: "1px solid #e2e2ea", background: "#fff", fontSize: 12, cursor: "pointer" }}
                      >
                        暂停
                      </button>
                      <button
                        type="button"
                        disabled={runActionBusy}
                        onClick={() => void performRunAction("cancel")}
                        style={{ padding: "3px 10px", borderRadius: 8, border: "1px solid #f1c4bd", color: "#b42318", background: "#fff", fontSize: 12, cursor: "pointer" }}
                      >
                        取消运行
                      </button>
                    </>
                  ) : null}
                  {latestAcceptance.status === "paused" ? (
                    <>
                      <button
                        type="button"
                        disabled={runActionBusy}
                        onClick={() => void performRunAction("resume")}
                        style={{ padding: "3px 10px", borderRadius: 8, border: "1px solid #bfe3cf", color: "#0e8a5b", background: "#fff", fontSize: 12, cursor: "pointer" }}
                      >
                        继续运行
                      </button>
                      <button
                        type="button"
                        disabled={runActionBusy}
                        onClick={() => void performRunAction("cancel")}
                        style={{ padding: "3px 10px", borderRadius: 8, border: "1px solid #f1c4bd", color: "#b42318", background: "#fff", fontSize: 12, cursor: "pointer" }}
                      >
                        取消运行
                      </button>
                    </>
                  ) : null}
                  {latestAcceptance.status === "failed" ? (
                    <button
                      type="button"
                      disabled={runActionBusy}
                      onClick={() => void performRunAction("retry")}
                      style={{ padding: "3px 10px", borderRadius: 8, border: "1px solid #f0d39a", color: "#b45309", background: "#fff", fontSize: 12, cursor: "pointer" }}
                    >
                      重试失败节点
                    </button>
                  ) : null}
                  <span style={{ color: "#8a8f99", fontSize: 11 }}>
                    人工介入：可随时暂停 / 取消，或回滚到指定节点重跑
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <select
                    aria-label="选择回滚节点"
                    value={rollbackNodeId}
                    onChange={(event) => setRollbackNodeId(event.target.value)}
                    style={{ fontSize: 12, padding: "3px 6px", borderRadius: 8, border: "1px solid #e2e2ea", background: "#fff", maxWidth: 220 }}
                  >
                    {latestAcceptance.tasks!.map((task) => {
                      const node = nodes.find((item) => item.id === task.nodeId);
                      const statusLabel = RUN_STATUS_LABEL[task.status] ?? task.status;
                      return (
                        <option key={task.nodeId} value={task.nodeId}>
                          {(node?.title || task.nodeId).slice(0, 18)}（{statusLabel}）
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    disabled={runActionBusy || !rollbackNodeId}
                    onClick={() =>
                      void performRunAction("rollback", { nodeId: rollbackNodeId })
                    }
                    style={{ padding: "3px 10px", borderRadius: 8, border: "1px solid #d6d6e2", background: "#fff", fontSize: 12, cursor: "pointer" }}
                  >
                    回滚到该节点重跑
                  </button>
                  {runActionBusy ? (
                    <span style={{ color: "#8a8f99", fontSize: 11 }}>处理中…</span>
                  ) : null}
                </div>
                {runActionError ? (
                  <div style={{ color: "#b42318", fontSize: 11 }}>{runActionError}</div>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
        {plan && planCounts ? (
          <section className="plan-confirm-card" aria-label="待确认计划">
            <header className="plan-confirm-head">
              <div>
                <span className="plan-confirm-eyebrow">待确认计划</span>
                <strong>{plan.goal}</strong>
              </div>
              <div className="plan-confirm-meta">
                {typeof plan.confidence === "number" && (
                  <span
                    className={`plan-confirm-confidence ${
                      plan.confidence >= 0.75
                        ? "is-high"
                        : plan.confidence >= 0.5
                          ? "is-mid"
                          : "is-low"
                    }`}
                    title={
                      plan.confidenceNotes?.length
                        ? `AI 对愿望理解的把握程度（${plan.confidenceNotes.join("；")}）`
                        : "AI 对愿望理解的把握程度"
                    }
                  >
                    理解度 {Math.round(plan.confidence * 100)}%
                  </span>
                )}
                <span className="plan-confirm-count">{plan.tasks.length} 个任务</span>
              </div>
            </header>
            <div className="plan-confirm-summary">
              <span>复用 {planCounts.matched}</span>
              <span>自动补能力 {planCounts.created}</span>
              <span className={planCounts.unmatched ? "is-warn" : ""}>
                待定 {planCounts.unmatched}
              </span>
              {plan.goalContract && (
                <span
                  title={(plan.goalContract.issues ?? []).join("；") || "目标合同已校验"}
                >
                  目标合同：交付物 {Math.round(plan.goalContract.deliverableCoverage * 100)}% · 验收映射{" "}
                  {Math.round(plan.goalContract.acceptanceCoverage * 100)}% · 可判定{" "}
                  {Math.round(plan.goalContract.verifiableRate * 100)}%
                </span>
              )}
              {(plan.quantTargets?.length ?? 0) > 0 && (
                <span title={plan.quantTargets!.join("；")}>
                  量化目标 {plan.quantTargets!.length} 项
                </span>
              )}
            </div>
            {plan.revision &&
            ((plan.revision.changes?.length ?? 0) > 0 ||
              (plan.revision.conflicts?.length ?? 0) > 0) ? (
              <div
                className="plan-revision"
                aria-label="本次修改"
                style={{
                  margin: "8px 12px 0",
                  padding: "8px 10px",
                  borderRadius: 10,
                  border: "1px solid #e9e9f0",
                  background: "#fafafc",
                  fontSize: 12,
                  lineHeight: 1.55,
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4, color: "#17181c" }}>
                  本次修改（对比上一版）
                </div>
                {(plan.revision.changes?.length ?? 0) > 0 ? (
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 3 }}>
                    {plan.revision.changes!.map((change) => (
                      <li key={change.field}>
                        <strong>{change.label}</strong>：
                        <span style={{ textDecoration: "line-through", color: "#8a8f99" }}>
                          {change.before}
                        </span>{" "}
                        → <span style={{ color: "#17181c", fontWeight: 600 }}>{change.after}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {(plan.revision.conflicts?.length ?? 0) > 0 ? (
                  <p style={{ margin: "6px 0 0", color: "#b45309" }}>
                    冲突项：
                    {plan.revision.conflicts!
                      .map((conflict) => `${conflict.label} ${conflict.before} → ${conflict.after}`)
                      .join("；")}
                    （已按本次要求更新，如需保留原值直接回复说明）
                  </p>
                ) : null}
              </div>
            ) : null}
            {(plan.corrections?.length ?? 0) > 0 ? (
              <div
                className="plan-corrections"
                aria-label="最新改口"
                style={{
                  margin: "8px 12px 0",
                  padding: "8px 10px",
                  borderRadius: 10,
                  border: "1px solid #ece8fb",
                  background: "#f7f5ff",
                  fontSize: 12,
                  lineHeight: 1.55,
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4, color: "#17181c" }}>
                  已按最新改口更新
                </div>
                <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 3 }}>
                  {plan.corrections!.map((correction) => (
                    <li key={correction.field}>
                      <strong>{correction.label}</strong>：
                      <span style={{ textDecoration: "line-through", color: "#8a8f99" }}>
                        {correction.before}
                      </span>{" "}
                      → <span style={{ color: "#17181c", fontWeight: 600 }}>{correction.after}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {((plan.assumptions?.length ?? 0) > 0 ||
              (plan.deliverables?.length ?? 0) > 0 ||
              (plan.constraints?.length ?? 0) > 0 ||
              (plan.acceptance?.length ?? 0) > 0 ||
              wishEditing) && (
              <div className="plan-wish" aria-label="愿望单">
                <div className="plan-wish-head">
                  <span className="plan-wish-title">愿望单</span>
                  <button
                    type="button"
                    className={`plan-wish-edit ${wishEditing ? "is-active" : ""}`}
                    onClick={() => setWishEditing((value) => !value)}
                  >
                    {wishEditing ? "完成编辑" : "编辑"}
                  </button>
                </div>
                {(plan.slots?.length ?? 0) > 0 && (
                  <div className="plan-wish-row">
                    <span className="plan-wish-label">理解要点</span>
                    <ul className="plan-wish-list is-slots">
                      {plan.slots!.map((slot) => {
                        const source = WISH_SLOT_SOURCE[slot.source] ?? WISH_SLOT_SOURCE.inferred;
                        return (
                          <li key={slot.field}>
                            <span style={{ marginRight: 6 }}>
                              {WISH_SLOT_LABEL[slot.field] ?? slot.field}：{slot.value}
                            </span>
                            <span
                              style={{
                                display: "inline-block",
                                padding: "0 6px",
                                borderRadius: 8,
                                fontSize: 10,
                                lineHeight: "16px",
                                background: source.bg,
                                color: source.color,
                                verticalAlign: "middle",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {source.label} · {Math.round((slot.confidence ?? 0) * 100)}%
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
                {(plan.assumptions?.length ?? 0) > 0 && (
                  <div className="plan-wish-row">
                    <span className="plan-wish-label">AI 推测前提</span>
                    <ul className="plan-wish-list is-assumptions">
                      {plan.assumptions!.map((item, index) => (
                        <li key={index}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {wishEditing ? (
                  <>
                    <div className="plan-wish-row">
                      <span className="plan-wish-label">交付物</span>
                      <div className="plan-wish-edit-list">
                        {wishDraft.deliverables.map((item, index) => (
                          <div className="plan-wish-edit-item" key={index}>
                            <input
                              value={item}
                              aria-label={`交付物 ${index + 1}`}
                              onChange={(event) =>
                                updateWishDraftItem("deliverables", index, event.target.value)
                              }
                            />
                            <button
                              type="button"
                              aria-label="删除交付物"
                              onClick={() => removeWishDraftItem("deliverables", index)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="plan-wish-add"
                          onClick={() => addWishDraftItem("deliverables")}
                        >
                          ＋ 添加交付物
                        </button>
                      </div>
                    </div>
                    <div className="plan-wish-row">
                      <span className="plan-wish-label">约束</span>
                      <div className="plan-wish-edit-list">
                        {wishDraft.constraints.map((item, index) => (
                          <div className="plan-wish-edit-item" key={index}>
                            <input
                              value={item}
                              aria-label={`约束 ${index + 1}`}
                              onChange={(event) =>
                                updateWishDraftItem("constraints", index, event.target.value)
                              }
                            />
                            <button
                              type="button"
                              aria-label="删除约束"
                              onClick={() => removeWishDraftItem("constraints", index)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="plan-wish-add"
                          onClick={() => addWishDraftItem("constraints")}
                        >
                          ＋ 添加约束
                        </button>
                      </div>
                    </div>
                    <div className="plan-wish-row">
                      <span className="plan-wish-label">验收标准</span>
                      <div className="plan-wish-edit-list">
                        {wishDraft.acceptance.map((item, index) => (
                          <div className="plan-wish-edit-item is-acceptance" key={item.id}>
                            <select
                              value={item.kind}
                              aria-label={`验收类型 ${index + 1}`}
                              onChange={(event) =>
                                updateWishDraftAcceptance(index, {
                                  kind: event.target.value as WishAcceptanceItem["kind"],
                                })
                              }
                            >
                              <option value="content">内容</option>
                              <option value="format">格式</option>
                              <option value="constraint">约束</option>
                            </select>
                            <input
                              value={item.text}
                              aria-label={`验收标准 ${index + 1}`}
                              onChange={(event) =>
                                updateWishDraftAcceptance(index, { text: event.target.value })
                              }
                            />
                            <button
                              type="button"
                              aria-label="删除验收标准"
                              onClick={() => removeWishDraftAcceptance(index)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="plan-wish-add"
                          onClick={addWishDraftAcceptance}
                        >
                          ＋ 添加验收标准
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    {(wishDraft.deliverables.length > 0) && (
                      <div className="plan-wish-row">
                        <span className="plan-wish-label">交付物</span>
                        <ul className="plan-wish-list">
                          {wishDraft.deliverables.map((item, index) => (
                            <li key={index}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {(wishDraft.constraints.length > 0) && (
                      <div className="plan-wish-row">
                        <span className="plan-wish-label">约束</span>
                        <ul className="plan-wish-list is-constraints">
                          {wishDraft.constraints.map((item, index) => (
                            <li key={index}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {(wishDraft.acceptance.length > 0) && (
                      <div className="plan-wish-row">
                        <span className="plan-wish-label">验收标准</span>
                        <ol className="plan-wish-list is-acceptance">
                          {wishDraft.acceptance.map((item) => (
                            <li key={item.id}>{item.text}</li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
            {(plan.preferenceNotes?.length ?? 0) > 0 && (
              <div className="plan-preferences" aria-label="继承历史偏好">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span className="plan-experience-label">继承历史偏好</span>
                  <button
                    type="button"
                    onClick={() => onSubmit("本次不继承历史偏好，请按我本轮明确要求重新生成计划")}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: "#5b6472",
                      fontSize: 11.5,
                      textDecoration: "underline",
                      cursor: "pointer",
                      padding: 0,
                    }}
                  >
                    取消本次继承
                  </button>
                </div>
                <ul className="plan-experience-list">
                  {plan.preferenceNotes!.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              </div>
            )}
            {(plan.experienceNotes?.length ?? 0) > 0 && (
              <div className="plan-experience" aria-label="参考历史经验">
                <span className="plan-experience-label">参考历史经验</span>
                <ul className="plan-experience-list">
                  {plan.experienceNotes!.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="plan-confirm-tasks">
              {plan.tasks.map((task) => {
                const status = task.routing?.status ?? "unmatched";
                return (
                  <div className="plan-confirm-task" key={task.id}>
                    <span className={`plan-task-status is-${status}`}>
                      {status === "matched"
                        ? "复用"
                        : status === "created"
                          ? "新建"
                          : "待定"}
                    </span>
                    <div className="plan-confirm-task-copy">
                      <strong>{task.title}</strong>
                      <small
                        title={(task.routing?.reasons ?? []).join(" · ")}
                      >
                        {task.agentName || task.capability}
                        {task.routing?.score
                          ? ` · 匹配分 ${task.routing.score}`
                          : ""}
                        {task.routing?.createdKind
                          ? ` · ${task.routing.createdKind === "agent" ? "Agent" : "Skill"}`
                          : ""}
                      </small>
                      {(() => {
                        const executor = findTaskExecutor(task);
                        return executor ? (
                          <span className="plan-task-executor">
                            执行者：{executor.position || executor.name} ·{" "}
                            {executor.origin === "created" ? "新建" : "复用"}
                          </span>
                        ) : null;
                      })()}
                      {((task.deliverableRefs?.length ?? 0) > 0 ||
                        (task.acceptanceRefs?.length ?? 0) > 0) && (
                        <span
                          style={{ display: "block", fontSize: 11, color: "#6b7280", marginTop: 1 }}
                        >
                          {task.deliverableRefs?.length
                            ? `产出交付物 ${task.deliverableRefs.join("、")}`
                            : ""}
                          {task.deliverableRefs?.length && task.acceptanceRefs?.length ? " · " : ""}
                          {task.acceptanceRefs?.length
                            ? `承接验收 ${task.acceptanceRefs.join("、")}`
                            : ""}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <footer className="plan-confirm-actions">
              <button
                type="button"
                className="plan-confirm-secondary"
                onClick={() => void onRejectPlan()}
              >
                <RotateCcw size={13} />
                重新规划
              </button>
              <button
                type="button"
                className="plan-confirm-primary"
                onClick={() => confirmWithWishDraft()}
              >
                <Check size={14} />
                确认并写入画布
              </button>
            </footer>
          </section>
        ) : null}
        {(!!attachments.length || Boolean(professionalMode)) && (
          <section
            className={`composer-input-assets ${attachmentValidation.valid ? "" : "has-error"}`}
            aria-label="输入素材"
          >
            <div className="composer-input-assets-heading">
              <strong>输入素材</strong>
              <span>
                {attachmentValidation.total} / {inputConstraints.maxTotal}
              </span>
            </div>
            {inputConstraints.maxTotal <= 0 ? (
              <p className="composer-input-assets-empty">
                当前模型未开放参考素材
              </p>
            ) : (
            <div className="composer-input-asset-grid">
            {attachments.map((attachment, index) => (
              <div
                className={`composer-input-asset-card ${chipDragIndex === index ? "is-chip-drag" : ""}`}
                key={attachment.id}
                title={attachment.name}
                {...chipDragProps(index)}
              >
                <InputAssetPreview
                  asset={{
                    sourceNodeId:
                      attachment.sourceNodeId ?? `attachment:${attachment.id}`,
                    assetId: attachment.id,
                    title: attachment.name,
                    kind:
                      attachment.kind === "image" ||
                      attachment.kind === "video" ||
                      attachment.kind === "audio"
                        ? attachment.kind
                        : "document",
                    url: resolveAssetContentUrl(
                      attachment.previewUrl ?? attachment.uri,
                    ),
                    mimeType: attachment.mimeType,
                    status: "succeeded",
                  }}
                />
                <button
                  type="button"
                  aria-label={`移除附件 ${attachment.name}`}
                  onClick={() =>
                    setAttachments((current) =>
                      current.filter((item) => item.id !== attachment.id),
                    )
                  }
                >
                  ×
                </button>
              </div>
            ))}
              {canAddInputAsset && (
                <button
                  type="button"
                  className="composer-input-asset-add"
                  aria-label={uploading ? "正在上传附件" : "添加输入素材"}
                  disabled={uploading}
                  onClick={() => attachmentRef.current?.click()}
                >
                  <span aria-hidden="true">＋</span>
                </button>
              )}
            </div>
            )}
            {!attachmentValidation.valid && (
              <div className="composer-input-assets-errors" role="alert">
                {attachmentValidation.errors.map((error) => (
                  <span key={error}>{error}</span>
                ))}
              </div>
            )}
          </section>
        )}
        {/* QUEUE-TURN：执行中排队的任务（当前任务结束后按序发；↑ 立即插话，⋯ 编辑 / 切引导） */}
        {composerMode === "brain" && brainQueue.length ? (
          <div className="composer-queue" aria-label="排队中的任务">
            {brainQueue.map((q, qi) => (
              <div className="composer-queue-item" key={q.id}>
                <span
                  className="composer-queue-mark"
                  title="排队中，当前任务结束后按序发送"
                  aria-hidden="true"
                >
                  <ListChecks size={12} />
                </span>
                <span className="composer-queue-text" title={q.text}>
                  {q.text}
                </span>
                <div className="composer-queue-actions">
                  <button
                    type="button"
                    className="composer-queue-action"
                    aria-label="提前一位"
                    title="提前一位"
                    disabled={qi === 0}
                    onClick={() => brainSendRef.current?.moveQueued?.(q.id, -1)}
                  >
                    <ChevronUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="composer-queue-action"
                    aria-label="推后一位"
                    title="推后一位"
                    disabled={qi === brainQueue.length - 1}
                    onClick={() => brainSendRef.current?.moveQueued?.(q.id, 1)}
                  >
                    <ChevronDown size={13} />
                  </button>
                  <button
                    type="button"
                    className="composer-queue-action"
                    aria-label="立即插话"
                    title="立即插话：不打断当前任务，下一步执行前生效"
                    onClick={() => {
                      brainSendRef.current?.steer?.(q.text);
                      brainSendRef.current?.removeQueued?.(q.id);
                    }}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="composer-queue-action"
                    aria-label="移除排队任务"
                    title="移除这条排队任务"
                    onClick={() => brainSendRef.current?.removeQueued?.(q.id)}
                  >
                    <X size={13} />
                  </button>
                  <button
                    type="button"
                    className="composer-queue-action composer-queue-edit"
                    aria-label="编辑排队任务"
                    title="编辑这条排队任务"
                    onClick={() => {
                      setDraft(q.text);
                      brainSendRef.current?.removeQueued?.(q.id);
                      focusComposer();
                    }}
                  >
                    <Pencil size={13} />
                    编辑
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
        <div className="composer">
          {apiDocDraft && (
            <div className="composer-api-doc-bar">
              <Plug size={12} />
              <span>这段像接口文档，可以一键变成模型连接</span>
              <button
                type="button"
                className="composer-api-doc-action"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent("xiaoluo:import-api-doc", {
                      detail: { text: apiDocDraft },
                    }),
                  );
                }}
              >
                导入 API
              </button>
            </div>
          )}
          <div className="intent-composer-editor">
            <NodePromptEditor
            value={draft}
            assets={composerMode === "quick" ? [] : mentionAssets}
            attachedSourceIds={
              composerMode === "quick" ? new Set<string>() : attachedSourceIds
            }
            onChange={setDraft}
            onAttach={attachCanvasAsset}
            onSubmitShortcut={submit}
            slashSkills={composerMode === "brain" ? slashSkillCatalog : []}
            onPasteFiles={addFilesAsAttachments}
            aria-label={
              composerMode === "quick"
                ? "输入你的愿望"
                : "描述你的创作目标"
            }
            placeholder={
              composerMode === "brain" || composerMode === "quick"
                ? brainBusy
                  ? "小逻正在执行，可继续添加新任务，执行完按序发送…"
                  : "让小逻写代码 / 做插件 / 或说出想要的成品…"
                : skillMode
                  ? "已选 Skill，输入素材后可直接执行（提示词可选）"
                  : "描述你想完成的目标…"
            }
          />
          </div>
          {quotedMessage && (
            <div className="composer-quote-bar">
              <span className="composer-quote-text" title={quotedMessage.content}>
                {quotedMessage.role === "assistant" ? "小逻: " : "我: "}
                {quotedMessage.content.replace(/\s+/g, " ").trim() ||
                  (quotedPreviews.length || quotedFiles.length
                    ? "（媒体消息）"
                    : "")}
              </span>
              {quotedPreviews.map((preview) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={preview.key}
                  className="composer-quote-thumb"
                  src={preview.url}
                  alt={preview.label}
                  title={preview.label}
                  width={30}
                  height={30}
                  draggable={false}
                />
              ))}
              {quotedFiles.map((attachment) => (
                <span
                  key={attachment.id}
                  className="composer-quote-file"
                  title={attachment.name}
                >
                  <Paperclip size={11} />
                </span>
              ))}
              <button
                type="button"
                className="composer-quote-close"
                aria-label="取消引用"
                title="取消引用"
                onClick={() => setQuotedMessage(null)}
              >
                <X size={12} />
              </button>
            </div>
          )}
          {pickedMcps.length > 0 && (
            <div className="composer-mcp-bar">
              <Plug size={12} />
              {pickedMcps.map((name) => (
                <span key={name} className="composer-mcp-chip">
                  {name}
                  <button
                    type="button"
                    aria-label={"取消引用 " + name}
                    onClick={() => onToggleMcp?.(name)}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {pickedMemoryIds.length > 0 && (
            <div className="composer-mcp-bar">
              <Sparkles size={12} />
              {memoryItems
                .filter((m) => pickedMemoryIds.includes(m.id))
                .map((m) => (
                  <span key={m.id} className="composer-mcp-chip">
                    {m.text.length > 18 ? m.text.slice(0, 18) + "…" : m.text}
                    <button
                      type="button"
                      aria-label={"取消引用记忆 " + m.text}
                      onClick={() => toggleMemoryPick(m.id)}
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
            </div>
          )}
          <div className="composer-footer">
            <div>
              <IconButton
                label={
                  uploading
                    ? "正在上传附件"
                    : canAddInputAsset
                      ? "添加附件"
                      : "当前模型不再接受更多输入素材"
                }
                disabled={uploading || !canAddInputAsset}
                onClick={() => attachmentRef.current?.click()}
              >
                <Paperclip size={17} />
              </IconButton>
            </div>
            <span>⌘ Enter 发送</span>
            {/* QUEUE-SUBMIT-BTN: 忙时输入了内容 → 只留「提交任务」，引导和停止收进排队条/清空输入后 */}
            {brainBusy && (composerMode === "brain" ? !!draft.trim() : !!draft.trim() || attachments.length > 0) ? (
              <button
                type="button"
                className="send-button"
                aria-label="提交任务"
                title="提交任务：当前任务结束后按序自动执行"
                onClick={submit}
              >
                <Send size={17} />
              </button>
            ) : null}
            {brainBusy && !draft.trim() && attachments.length === 0 ? (
              <button
                type="button"
                className="send-button send-button-stop"
                aria-label="停止"
                title="停止小逻当前回合"
                onClick={() => brainSendRef.current?.stop()}
              >
                <Square size={15} />
              </button>
            ) : !brainBusy ? (
              <button
                type="button"
                className="send-button"
                aria-label="发送意图"
                disabled={
                  isPlanning ||
                  isQuickAnswering ||
                  !generatorReady ||
                  !attachmentValidation.valid ||
                  (skillMode ? attachments.length === 0 : !draft.trim())
                }
                onClick={submit}
              >
                <Send size={17} />
              </button>
            ) : null}
          </div>
        </div>
        <div className="composer-options" aria-label="生成选项">
          <div className="composer-options-primary">
            <label className="composer-skill">
              <span>
                {composerMode === "brain" || composerMode === "quick"
                  ? "工作任务"
                  : composerMode === "text"
                      ? "文本节点"
                      : composerMode === "image"
                        ? "图片节点"
                        : composerMode === "video"
                          ? "视频节点"
                          : "音频节点"}
              </span>
              <SelectMenu
                ariaLabel="工作模式"
                value={composerMode}
                onChange={(nextMode) => {
                  const mode = nextMode as ComposerMode;
                  setComposerMode(mode);
                  if (mode === "quick") setAttachments([]);
                  setPreferredCapabilityId("none");
                  setPreferredModelId("");
                  setModelParameters({});
                  // 音频模式的风格标签为必填参数，默认展开高级选项
                  setShowAdvancedComposerOptions(mode === "audio");
                }}
                options={[
                  { value: "brain", label: "工作任务" },
                  { value: "text", label: "文本节点" },
                  { value: "image", label: "图片节点" },
                  { value: "video", label: "视频节点" },
                  { value: "audio", label: "音频节点" },
                ]}
              />
              <ChevronDown size={13} />
            </label>
            {(composerMode === "brain" || composerMode === "quick") && (
              <button
                type="button"
                className={
                  "composer-skill composer-model-config" +
                  (configuredBindingCount ? " is-configured" : "")
                }
                title={modelConfigTitle}
                onClick={() => setModelSettingsOpen(true)}
              >
                <Cpu size={15} />
                <span>
                  {configuredBindingCount
                    ? `多模态 · ${configuredBindingCount} 个模型`
                    : "配置模型"}
                </span>
                <Settings2 size={13} />
              </button>
            )}
            {professionalMode && (
              <>
                <label className="composer-skill composer-kind">
                  <MessageSquareText size={15} />
                  <span>
                    {preferredCapabilityId === "none"
                      ? "无"
                      : capabilities.find(
                          (capability) => capability.id === preferredCapabilityId,
                        )?.title ?? "无"}
                  </span>
                  <SelectMenu
                    ariaLabel="生成 Skill"
                    value={preferredCapabilityId}
                    onChange={(nextCapabilityId) => {
                      setPreferredCapabilityId(nextCapabilityId);
                      setPreferredModelId("");
                      setModelParameters({});
                      setShowAdvancedComposerOptions(false);
                    }}
                    options={[
                      { value: "none", label: "无" },
                      ...(professionalRules?.compatibleCapabilities ?? []).map(
                        (capability) => ({
                          value: capability.id,
                          label: capability.title,
                        }),
                      ),
                    ]}
                  />
                  <ChevronDown size={13} />
                </label>
                <label className="composer-skill composer-model">
                  <Cpu size={15} />
                  <span>
                    {professionalRules?.usesSkillRuntime
                      ? "Skill 内置执行服务"
                      : professionalRules?.model?.name ?? "暂无可用模型"}
                  </span>
                  <SelectMenu
                    ariaLabel="生成模型"
                    value={professionalRules?.model?.id ?? ""}
                    disabled={professionalRules?.usesSkillRuntime}
                    onChange={(nextModelId) => {
                      setPreferredModelId(nextModelId);
                      setShowAdvancedComposerOptions(false);
                    }}
                    options={[
                      ...(professionalRules?.usesSkillRuntime
                        ? [{ value: "", label: "Skill 内置执行服务" }]
                        : !professionalRules?.compatibleModels.length
                          ? [{ value: "", label: "暂无可用模型" }]
                          : []),
                      ...(professionalRules?.compatibleModels ?? []).map(
                        (model) => ({
                          value: model.id,
                          label: (model.capabilityTags ?? []).includes("local")
                            ? "💻 " + model.name
                            : model.name,
                        }),
                      ),
                    ]}
                  />
                  <ChevronDown size={13} />
                </label>
                {(composerModelParameterEntries.length > 0 || composerModelExtraSchema) && (
                  <button
                    type="button"
                    className="composer-more-options"
                    aria-expanded={showAdvancedComposerOptions}
                    onClick={() =>
                      setShowAdvancedComposerOptions((current) => !current)
                    }
                  >
                    <SlidersHorizontal size={14} />
                    <span>更多设置</span>
                    <ChevronDown
                      size={13}
                      className={showAdvancedComposerOptions ? "is-open" : ""}
                    />
                  </button>
                )}
              </>
            )}
            {composerMode === "brain" && (
              <label className="composer-skill composer-model" title="控制小逻文件通道的访问范围；命令风险分级不受影响，高风险仍会和你确认">
                <ShieldCheck size={15} />
                <span>
                  {permissionMode === "full"
                    ? "全部访问"
                    : permissionMode === "auto"
                      ? "自动审批"
                      : "默认"}
                </span>
                <SelectMenu
                  ariaLabel="权限范围"
                  value={permissionMode}
                  onChange={changePermissionMode}
                  options={[
                    { value: "default", label: "默认（仅工作区）" },
                    { value: "auto", label: "自动审批（越界只读放行）" },
                    { value: "full", label: "全部访问（本机任意读写）" },
                  ]}
                />
                <ChevronDown size={13} />
              </label>
            )}
          </div>
          {professionalMode &&
            showAdvancedComposerOptions &&
            (composerModelParameterEntries.length > 0 || composerModelExtraSchema) && (
              <div className="composer-options-advanced">
                {composerModelParameterEntries.map(([paramKey, paramSchema]) => {
                  const ps = paramSchema as {
                    type?: string;
                    title?: string;
                    enum?: string[];
                    default?: string;
                  };
                  const paramValue = String(
                    modelParameters[paramKey] ?? ps.default ?? ps.enum?.[0] ?? "",
                  );
                  return (
                    <label
                      key={paramKey}
                      className="composer-skill composer-model-param"
                    >
                      <span className="composer-option-label">
                        {ps.title ?? paramKey}
                      </span>
                      <span title={ps.title ?? paramKey}>{paramValue}</span>
                      <SelectMenu
                        ariaLabel={ps.title ?? paramKey}
                        value={paramValue}
                        onChange={(nextParamValue) =>
                          setModelParameters((prev) => ({
                            ...prev,
                            [paramKey]: nextParamValue,
                          }))
                        }
                        options={(ps.enum ?? []).map((option) => ({
                          value: String(option),
                          label: String(option),
                        }))}
                      />
                      <ChevronDown size={13} />
                    </label>
                  );
                })}
                {composerModelExtraSchema && (
                  <SchemaFields
                    title="模型参数"
                    schema={composerModelExtraSchema}
                    uiSchema={professionalRules?.model?.uiSchema ?? {}}
                    value={modelParameters}
                    onChange={setModelParameters}
                  />
                )}
              </div>
            )}
        </div>
        <input
          ref={attachmentRef}
          className="canvas-file-input"
          type="file"
          multiple
          disabled={uploading || !canAddInputAsset}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.currentTarget.value = "";
            if (!files.length) return;
            addFilesAsAttachments(files);
          }}
        />
        <small className="composer-note">
          {composerMode === "brain" || composerMode === "quick"
            ? "工作任务：小逻自动判断——直接干活，或先出计划与愿望单再组队执行。"
            : "专业生成会直接创建并运行当前画布节点，不经过 Agent 规划。"}
        </small>
      </div>
      </aside>
      <ModelSettingsPanel
        open={modelSettingsOpen}
        models={models}
        projectId={projectId}
        scopeLabel={projectName ? `项目：${projectName}` : undefined}
        onClose={() => setModelSettingsOpen(false)}
        onSave={() => {
          const next = resolveModelBindings(projectId);
          setModelBindings(next);
          if (next.chat?.modelId) setPreferredModelId(next.chat.modelId);
        }}
      />
      {viewerImage && (
        <MediaViewer
          url={viewerImage.url}
          kind="image"
          title={viewerImage.label}
          onClose={() => setViewerImage(null)}
        />
      )}
    </>
  );
}

const KIND_LABEL: Record<string, string> = {
  text: "文本",
  image: "图片",
  video: "视频",
  audio: "音频",
  document: "文档",
};

function MessageResultPreview({
  node,
  kind,
  snapshotUrl,
  onFocus,
}: {
  node: CanvasNode | undefined;
  kind?: NodeKind;
  snapshotUrl?: string;
  onFocus?: (nodeId: string) => void;
}) {
  // 节点已不在画布（被删除/未同步）：优先按结果快照渲染缩略图，
  // 无快照也给占位说明卡，缩略图不再凭空消失（2026-09-23）
  if (!node) {
    const archived = snapshotUrl?.trim();
    if (archived && (kind === "image" || kind === "video")) {
      return (
        <div className="message-result-card message-result-archived">
          {kind === "image" ? (
            <img
              src={archived}
              alt="结果快照缩略图"
              loading="lazy"
              decoding="async"
            />
          ) : (
            /* eslint-disable-next-line jsx-a11y/media-has-caption */
            <video
              src={`${archived}#t=0.1`}
              muted
              preload="metadata"
              aria-hidden="true"
            />
          )}
          <small>结果快照 · 节点已不在画布</small>
        </div>
      );
    }
    return (
      <div className="message-result-card message-result-gone">
        <small>结果节点已不在画布，缩略图不可用</small>
      </div>
    );
  }
  const kernelOutput = node.parameters?.kernelOutput as
    | { text?: string; assetUrl?: string; result?: string }
    | undefined;
  const assetUrl = kernelOutput?.assetUrl?.trim() || undefined;
  const textResult =
    node.result?.trim() ||
    kernelOutput?.text?.trim() ||
    kernelOutput?.result?.trim() ||
    "";
  const mediaKind = kind ?? node.kind;
  const kindLabel = KIND_LABEL[mediaKind] ?? "内容";
  const busy = ["draft", "queued", "waiting", "running", "paused"].includes(
    node.status,
  );
  const failed = ["failed", "canceled", "skipped"].includes(node.status);
  const locate = () => onFocus?.(node.id);

  if (busy) {
    return (
      <div className="message-result-card message-result-loading" role="status">
        <span className="message-result-spinner" aria-hidden="true" />
        <span>正在生成{kindLabel}结果…</span>
</div>
    );
  }
  if (failed) {
    return (
      <button
        type="button"
        className="message-result-card message-result-failed"
        onClick={locate}
        aria-label="定位到画布中的失败结果"
      >
        <AlertTriangle size={14} />
        <span>{node.result?.trim() || `生成失败：${kindLabel}节点未返回结果`}</span>
        <small>定位到画布</small>
      </button>
    );
  }
  if (mediaKind === "image" && assetUrl) {
    return (
      <button
        type="button"
        className="message-result-card"
        onClick={locate}
        aria-label="定位到画布中的图片结果"
        title="点击定位到画布结果"
      >
        <img src={assetUrl} alt={`结果缩略图：${node.title}`} loading="lazy" decoding="async" />
        <small>点击定位到画布</small>
      </button>
    );
  }
  if (mediaKind === "video" && assetUrl) {
    return (
      <button
        type="button"
        className="message-result-card"
        onClick={locate}
        aria-label="定位到画布中的视频结果"
        title="点击定位到画布结果"
      >
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video src={`${assetUrl}#t=0.1`} muted preload="metadata" aria-hidden="true" />
        <small>点击定位到画布</small>
      </button>
    );
  }
  if (textResult) {
    return (
      <button
        type="button"
        className="message-result-card message-result-text"
        onClick={locate}
        aria-label="定位到画布中的文本结果"
        title="点击定位到画布结果"
      >
        <p>
          {textResult.length > 140
            ? `${textResult.slice(0, 140)}…`
            : textResult}
        </p>
        <small>点击定位到画布</small>
      </button>
    );
  }
  return (
    <button
      type="button"
      className="message-result-card message-result-text"
      onClick={locate}
      aria-label="定位到画布中的结果节点"
      title="点击定位到画布结果"
    >
      <p>生成完成</p>
      <small>点击定位到画布</small>
    </button>
  );
}
