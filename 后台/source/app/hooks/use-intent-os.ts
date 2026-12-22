"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  coreCapabilities,
  initialModels,
} from "../data";
import type { GenerateMediaArgs } from "../xiaoluo-brain/lib/brain/chat-tools";
import type { NodeRunResult } from "../xiaoluo-brain/lib/brain/types";
import type {
  AppView,
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  CanvasSummary,
  Capability,
  ChatAttachment,
  ChatMessage,
  FileSystemAsset,
  InstalledPackage,
  IntentPlan,
  KernelNodeOutput,
  WishSpec,
  WishAcceptanceItem,
  WishTeam,
  MediaPluginType,
  ModelProviderTemplate,
  ModelConnectionDraft,
  NodeKind,
  PackageInstallResult,
  GithubPackageImportResult,
  ProjectSummary,
  RegistryEvent,
  RegistrySnapshot,
  RunState,
  UserPreferences,
} from "../types";
import { messageTime } from "../lib/intent-plan";
import {
  rebuildContractPrompt,
  type RebuildOutputContract,
} from "../lib/rebuild-contracts";
import { createRuntimeId } from "../lib/runtime-id";
import {
  compatibleInputPorts,
  defaultOutputPort,
  portForNode,
  sanitizeCanvasEdges,
  validatePortCardinality,
} from "../lib/node-ports";
import {
  compileWorkflow,
  wouldCreateCycle,
} from "../lib/workflow-kernel";
import { roleForNode } from "../lib/node-role";
import {
  modelMatchesCapability,
  nodeCapabilitySnapshot,
  preferredCapability,
  preferredModel,
  snapshotCapability,
} from "../lib/capability-sync";
import { useAppDialog } from "../components/app-dialog";
import { assetUploadRequestInit } from "../lib/asset-upload";
import { arrangeNodesWithoutOverlap } from "../lib/node-layout";
import {
  normalizeModelInputConstraints,
  validateModelInputAssets,
} from "../lib/model-input-constraints";
import { resolveProfessionalGeneratorRules } from "../lib/professional-generator-rules";

interface CanvasHistoryEntry {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  groups: CanvasGroup[];
  selectedNodeIds: string[];
  arrangeMode: "free" | "time" | "type";
}

type NodePreset = Partial<
  Pick<
    CanvasNode,
    | "title"
    | "prompt"
    | "role"
    | "capabilityId"
    | "modelId"
    | "result"
    | "parameters"
  >
> & {
  inputAttachments?: ChatAttachment[];
};

interface ActiveKernelRun {
  id: string;
  targetNodeId?: string;
  /** 本轮占用的结果占位卡片；同一节点多轮并发时靠它避免两轮抢同一张卡 */
  resultNodeId?: string;
  status: RunState;
  paused: boolean;
  canceled: boolean;
  controllers: Map<string, AbortController>;
}

const GROUP_NODE_WIDTH = 264;
const GROUP_NODE_HEIGHT = 220;
const GROUP_PADDING = 48;
const DEFAULT_CANVAS_ZOOM = 100;
const CANVAS_DRAFT_PREFIX = "xiaoluo:canvas-draft:v1:";

interface CanvasSavePayload {
  id: string;
  revision: number;
  arrangeMode: "free" | "time" | "type";
  viewport: { x: number; y: number; zoom: number };
  groups: CanvasGroup[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

interface CanvasDraftRecord {
  payload: CanvasSavePayload;
  snapshotKey: string;
  updatedAt: number;
}

export interface ConversationSummary {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  canvasId?: string;
  canvasTitle?: string;
  projectId?: string;
  projectName?: string;
  projectUpdatedAt?: string;
}

function canvasDraftKey(canvasId: string) {
  return `${CANVAS_DRAFT_PREFIX}${canvasId}`;
}

function writeCanvasDraft(record: CanvasDraftRecord) {
  try {
    window.localStorage.setItem(
      canvasDraftKey(record.payload.id),
      JSON.stringify(record),
    );
  } catch {
    // The server save remains authoritative when storage is unavailable.
  }
}

function readCanvasDraft(canvasId: string) {
  try {
    const raw = window.localStorage.getItem(canvasDraftKey(canvasId));
    if (!raw) return null;
    const record = JSON.parse(raw) as CanvasDraftRecord;
    if (
      record?.payload?.id !== canvasId ||
      !Number.isSafeInteger(record.payload.revision) ||
      typeof record.snapshotKey !== "string"
    ) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

function acknowledgeCanvasDraft(canvasId: string, snapshotKey: string) {
  try {
    const record = readCanvasDraft(canvasId);
    if (record?.snapshotKey === snapshotKey) {
      window.localStorage.removeItem(canvasDraftKey(canvasId));
    }
  } catch {
    // A stale recovery draft is harmless and can be replaced by the next edit.
  }
}

type StoredKernelNodeOutput = KernelNodeOutput & { result?: string };

function hasKernelOutputValue(output: StoredKernelNodeOutput | null) {
  if (!output) return false;
  if (typeof output.result === "string" && output.result.trim()) return true;
  if (typeof output.text === "string" && output.text.trim()) return true;
  if (typeof output.assetUrl === "string" && output.assetUrl.trim()) return true;
  return output.data !== undefined && output.data !== null;
}

function nodeBelongsToGroup(node: CanvasNode, group: CanvasGroup) {
  const centerX = node.x + GROUP_NODE_WIDTH / 2;
  const centerY = node.y + GROUP_NODE_HEIGHT / 2;
  return (
    centerX >= group.x &&
    centerX <= group.x + group.width &&
    centerY >= group.y &&
    centerY <= group.y + group.height
  );
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const bodyIsFormData =
    typeof FormData !== "undefined" && init?.body instanceof FormData;
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body && !bodyIsFormData
        ? { "content-type": "application/json" }
        : {}),
      ...init?.headers,
    },
  });
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
    issues?: string[];
  } & T;
  if (!response.ok) {
    if (response.status === 413) {
      throw new Error("上传内容超过传输上限，单个文件最大支持 100 MB");
    }
    throw new Error(
      payload.issues?.length
        ? `${payload.error ?? "请求失败"}：${payload.issues.join("；")}`
        : payload.error ?? `请求失败（${response.status}）`,
    );
  }
  return payload;
}

/** 从消息 metadataJson.team 解析团队卡数据（缺字段时返回 undefined，不影响普通消息） */
function parseTeamMetadata(value: unknown): WishTeam | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.members)) return undefined;
  const members = raw.members
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object",
    )
    .map((item) => ({
      position: String(item.position ?? item.name ?? ""),
      name: String(item.name ?? ""),
      ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
      ...(typeof item.role === "string" ? { role: item.role } : {}),
      ...(typeof item.origin === "string" ? { origin: item.origin } : {}),
      ...(typeof item.responsibility === "string"
        ? { responsibility: item.responsibility }
        : {}),
      ...(typeof item.packageId === "string" ? { packageId: item.packageId } : {}),
      ...(typeof item.capabilityId === "string"
        ? { capabilityId: item.capabilityId }
        : {}),
      ...(item.authoring && typeof item.authoring === "object"
        ? {
            authoring: item.authoring as NonNullable<
              WishTeam["members"][number]["authoring"]
            >,
          }
        : {}),
      ...(typeof item.error === "string" ? { error: item.error } : {}),
    }))
    .filter((member) => member.name || member.position);
  if (!members.length) return undefined;
  return {
    company: String(raw.company ?? ""),
    ...(Array.isArray(raw.workflow)
      ? { workflow: raw.workflow.map((step) => String(step)).filter(Boolean) }
      : {}),
    members,
    ...(Array.isArray(raw.completionCriteria)
      ? {
          completionCriteria: raw.completionCriteria
            .map((item) => String(item))
            .filter(Boolean),
        }
      : {}),
    created: Number(raw.created ?? 0) || 0,
    reused: Number(raw.reused ?? 0) || 0,
  };
}

export function useIntentOS() {
  const dialog = useAppDialog();
  const [view, setView] = useState<AppView>("brain");
  const [nodes, setNodes] = useState<CanvasNode[]>([]);
  const [edges, setEdges] = useState<CanvasEdge[]>([]);
  const [groups, setGroups] = useState<CanvasGroup[]>([]);
  const [capabilities, setCapabilities] =
    useState<Capability[]>(coreCapabilities);
  const [models, setModels] = useState(initialModels);
  const [modelProviders, setModelProviders] = useState<ModelProviderTemplate[]>(
    [],
  );
  const [packages, setPackages] = useState<InstalledPackage[]>([]);
  const [registryEvents, setRegistryEvents] = useState<RegistryEvent[]>([]);
  const [registryStatus, setRegistryStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [registryError, setRegistryError] = useState("");
  const [selectedNodeId, setSelectedNodeIdState] = useState<string | null>(null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [activeCanvasId, setActiveCanvasIdState] = useState("");
  const [canvasRevision, setCanvasRevision] = useState(0);
  const [collaborationSessionId] = useState(createRuntimeId);
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [projectName, setProjectName] = useState("");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [cloudStatus, setCloudStatus] = useState<
    "loading" | "ready" | "saving" | "saved" | "conflict" | "error"
  >("loading");
  const [cloudError, setCloudError] = useState("");
  const clearCloudError = useCallback(() => setCloudError(""), []);
  const [cloudLoaded, setCloudLoaded] = useState(false);
  const [canvasViewport, setCanvasViewportState] = useState({
    x: 0,
    y: 0,
    zoom: DEFAULT_CANVAS_ZOOM,
  });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(true);
  const [activeTool, setActiveTool] = useState("select");
  const [arrangeMode, setArrangeMode] = useState<"free" | "time" | "type">(
    "free",
  );
  const [zoom, setZoom] = useState(DEFAULT_CANVAS_ZOOM);
  const [runState, setRunState] = useState<RunState>("ready");
  const [planApplied, setPlanApplied] = useState(false);
  /** 愿望单（交付物 / 约束 / 验收标准）：确认计划时记住，启动运行时随 run 下发给 Result Evaluator */
  const wishSpecRef = useRef<WishSpec | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences>({
    canvasBackground: "day",
    gesturePreset: "figma",
    invertZoom: false,
    zoomSensitivity: "normal",
    keyboardShortcuts: true,
  });
  const [isPlanning, setIsPlanning] = useState(false);
  const [isQuickAnswering, setIsQuickAnswering] = useState(false);
  const [plan, setPlan] = useState<IntentPlan | null>(null);
  const [activePlanId, setActivePlanId] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [conversationHistory, setConversationHistory] = useState<
    ConversationSummary[]
  >([]);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "msg_welcome",
      role: "assistant",
      content:
        "我已经读取当前画布。你可以直接描述目标，我会先生成可检查的计划，再写入画布。",
      time: "14:20",
      createdAt: 0,
    },
  ]);
  const activeRuns = useRef<Map<string, ActiveKernelRun>>(new Map());
  const startingRunTargets = useRef<Set<string>>(new Set());
  const reconciledKernelRuns = useRef(new Set<string>());
  const pendingDirectRunNodeId = useRef<string | null>(null);
  const canvasHistory = useRef<CanvasHistoryEntry[]>([]);
  const canvasFuture = useRef<CanvasHistoryEntry[]>([]);
  const canvasClipboard = useRef<CanvasHistoryEntry | null>(null);
  const [canPaste, setCanPaste] = useState(false);
  const [historyDepth, setHistoryDepth] = useState(0);
  const revisions = useRef(new Map<string, number>());
  const saveSequence = useRef(Promise.resolve());
  const saveEpoch = useRef(0);
  const skipNextCloudSave = useRef(true);
  const latestCanvasSave = useRef<CanvasDraftRecord | null>(null);
  // 记录最近一次保存的快照序列化结果，内容未变时跳过重复保存
  const lastSavedSnapshot = useRef("");

  useEffect(() => {
    let active = true;
    void requestJson<{ preferences: UserPreferences }>("/api/v2/preferences")
      .then((payload) => {
        if (active) setPreferences(payload.preferences);
      })
      .catch(() => {
        // Defaults remain available when preferences have not been migrated yet.
      });
    return () => {
      active = false;
    };
  }, []);

  const applyCloudCanvas = useCallback(
    (canvas: {
      id: string;
      revision: number;
      arrangeMode: "free" | "time" | "type";
      viewport: { x?: number; y?: number; zoom?: number };
      groups: CanvasGroup[];
      nodes: CanvasNode[];
      edges: CanvasEdge[];
    }) => {
      saveEpoch.current += 1;
      const draft = readCanvasDraft(canvas.id);
      const restoredDraft =
        draft && draft.payload.revision === canvas.revision ? draft : null;
      const source = restoredDraft?.payload ?? canvas;
      const viewport = {
        x: Number(source.viewport.x ?? 0),
        y: Number(source.viewport.y ?? 0),
        // Opening or refreshing a canvas always starts at the neutral scale.
        zoom: DEFAULT_CANVAS_ZOOM,
      };
      revisions.current.set(canvas.id, canvas.revision);
      setCanvasRevision(canvas.revision);
      setActiveCanvasIdState(canvas.id);
      const nextEdges = sanitizeCanvasEdges(source.nodes, source.edges);
      setNodes(source.nodes);
      setEdges(nextEdges);
      setGroups(source.groups ?? []);
      setArrangeMode(source.arrangeMode);
      setCanvasViewportState(viewport);
      setZoom(viewport.zoom);
      setSelectedNodeIdState(null);
      setSelectedNodeIds([]);
      canvasHistory.current = [];
      canvasFuture.current = [];
      setHistoryDepth(0);
      latestCanvasSave.current = restoredDraft;
      skipNextCloudSave.current = restoredDraft
        ? false
        : nextEdges.length === canvas.edges.length;
    },
    [],
  );

  const loadCanvasHome = useCallback(async () => {
    setCloudLoaded(false);
    setCloudStatus("loading");
    try {
      const payload = await requestJson<{
        dataScopeId: string;
        project: { id: string; name: string };
        projects: ProjectSummary[];
        canvases: CanvasSummary[];
        activeCanvas: {
          id: string;
          revision: number;
          arrangeMode: "free" | "time" | "type";
          viewport: { x?: number; y?: number; zoom?: number };
          groups: CanvasGroup[];
          nodes: CanvasNode[];
          edges: CanvasEdge[];
        };
      }>("/api/v2/bootstrap");
      setWorkspaceId(payload.dataScopeId);
      setProjectId(payload.project.id);
      setProjectName(payload.project.name);
      setProjects(payload.projects);
      setCanvases(payload.canvases);
      applyCloudCanvas(payload.activeCanvas);
      setCloudError("");
      setCloudStatus("ready");
      setCloudLoaded(true);
      // 重启恢复：优先回到最近使用的画布（对话按画布分区存档，回错画布会“对话消失”）
      void (async () => {
        try {
          const pref = await requestJson<{ preferences?: { lastCanvasId?: string } }>(
            "/api/v2/preferences",
          );
          const wanted = pref.preferences?.lastCanvasId;
          const hit =
            wanted && payload.canvases.some((c) => c.id === wanted)
              ? wanted
              : null;
          const fallback = [...payload.canvases].sort(
            (a, b) =>
              Date.parse(b.updatedAt || "0") - Date.parse(a.updatedAt || "0"),
          )[0]?.id;
          const target = hit ?? fallback;
          if (target && target !== payload.activeCanvas.id) {
            await loadCanvas(target);
          }
        } catch {
          /* 偏好不可用：维持 home 画布 */
        }
      })();
    } catch (error) {
      setCloudError(
        error instanceof Error ? error.message : "云画布加载失败",
      );
      setCloudStatus("error");
    }
  }, [applyCloudCanvas]);

  async function switchProject(nextProjectId: string) {
    if (!nextProjectId || nextProjectId === projectId) return;
    const project = projects.find((item) => item.id === nextProjectId);
    const payload = await requestJson<{ canvases: CanvasSummary[] }>(
      `/api/v2/canvases?projectId=${encodeURIComponent(nextProjectId)}`,
    );
    if (!payload.canvases.length) throw new Error("项目中没有可打开的画布");
    setProjectId(nextProjectId);
    setProjectName(project?.name ?? "项目");
    setCanvases(payload.canvases);
    await setActiveCanvasId(payload.canvases[0].id);
  }

  async function createProject(
    name?: string,
    canvasTitle?: string,
    autoName = false,
  ) {
    const requestedName = name?.trim();
    let resolvedName = requestedName ?? "";
    if (!resolvedName && !autoName) {
      resolvedName =
        (
          await dialog.prompt("为新项目设置一个名称。", {
            title: "新建项目",
            inputLabel: "项目名称",
            defaultValue: "新的项目",
            confirmText: "创建项目",
          })
        )?.trim() ?? "";
    }
    if (!resolvedName && !autoName) return null;
    const payload = await requestJson<{
      project: { id: string; name: string };
      canvasId: string;
    }>("/api/v2/projects", {
      method: "POST",
      body: JSON.stringify({
        workspaceId,
        ...(resolvedName ? { name: resolvedName } : {}),
        ...(canvasTitle ? { canvasTitle } : {}),
      }),
    });
    const list = await requestJson<{ projects: ProjectSummary[] }>(
      `/api/v2/projects?workspaceId=${encodeURIComponent(workspaceId)}`,
    );
    setProjects(list.projects);
    setProjectId(payload.project.id);
    setProjectName(payload.project.name);
    const canvasesPayload = await requestJson<{ canvases: CanvasSummary[] }>(
      `/api/v2/canvases?projectId=${encodeURIComponent(payload.project.id)}`,
    );
    setCanvases(canvasesPayload.canvases);
    await setActiveCanvasId(payload.canvasId);
    return payload;
  }

  /** 新建工作任务：新建一个独立项目 + 一张空白画布，并准备一条空白对话 */
  async function createTaskWorkspace(name?: string) {
    const payload = await createProject(name, undefined, !name?.trim());
    if (!payload) return null;
    const taskTitle = payload.project.name;
    const created = await requestJson<{ conversation?: { id: string } }>(
      "/api/v2/intent/conversations",
      {
        method: "POST",
        body: JSON.stringify({ canvasId: payload.canvasId, title: taskTitle }),
      },
    );
    setConversationId(created.conversation?.id ?? "");
    setMessages([]);
    setPlan(null);
    setActivePlanId("");
    setPlanApplied(false);
    setRunState("ready");
    await fetchConversationHistory(payload.canvasId);
    return payload.canvasId;
  }

  async function renameProject(id: string) {
    const current = projects.find((item) => item.id === id);
    const name = (
      await dialog.prompt("修改当前项目的显示名称。", {
        title: "修改项目名称",
        inputLabel: "项目名称",
        defaultValue: current?.name ?? "",
        confirmText: "保存名称",
      })
    )?.trim();
    if (!name || name === current?.name) return;
    await requestJson("/api/v2/projects", {
      method: "PATCH",
      body: JSON.stringify({ id, action: "update", name }),
    });
    setProjects((items) =>
      items.map((item) => (item.id === id ? { ...item, name } : item)),
    );
    if (id === projectId) setProjectName(name);
  }

  async function archiveProject(id: string) {
    if (projects.filter((item) => item.status === "active").length <= 1) {
      throw new Error("至少保留一个使用中的项目");
    }
    await requestJson("/api/v2/projects", {
      method: "PATCH",
      body: JSON.stringify({ id, action: "archive" }),
    });
    const remaining = projects.find(
      (item) => item.id !== id && item.status === "active",
    );
    setProjects((items) =>
      items.map((item) => (item.id === id ? { ...item, status: "archived" } : item)),
    );
    if (id === projectId && remaining) await switchProject(remaining.id);
  }

  const refreshRegistry = useCallback(async () => {
    if (!workspaceId) return;
    setRegistryStatus("loading");
    try {
      const snapshot = await requestJson<RegistrySnapshot>(
        `/api/v2/registry?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      setPackages(snapshot.packages);
      setCapabilities([...coreCapabilities, ...snapshot.capabilities]);
      setModels(snapshot.models);
      setModelProviders(snapshot.modelProviders ?? []);
      setRegistryEvents(snapshot.events);
      setRegistryStatus("ready");
      setRegistryError("");
    } catch (error) {
      setRegistryStatus("error");
      setRegistryError(
        error instanceof Error ? error.message : "注册表加载失败",
      );
    }
  }, [workspaceId]);

  useEffect(() => {
    if (registryStatus !== "ready") return;
    setNodes((current) => {
      let changed = false;
      const next = current.map((node) => {
        const hasNoCapability = node.capabilityId === "none";
        const capability = hasNoCapability
          ? undefined
          : capabilities.find((item) => item.id === node.capabilityId);
        if (!capability && !hasNoCapability) return node;
        const pinned = nodeCapabilitySnapshot(node);
        const currentModel = models.find((item) => item.id === node.modelId);
        const compatibleModel =
          currentModel &&
          modelMatchesCapability(currentModel, capability, node.kind)
            ? currentModel
            : (preferredModel(models, capability, node.kind) ??
              models.find((item) => item.state === "healthy") ??
              models[0]);
        const modelId =
          capability?.executionMode === "remote"
            ? "skill-runtime"
            : (compatibleModel?.id ?? "unconfigured");
        const constraints =
          roleForNode(node) === "execution" && node.kind === "audio"
            ? normalizeModelInputConstraints(
                compatibleModel?.inputConstraints,
                node.kind,
                compatibleModel?.protocol,
              )
            : undefined;
        const constraintsEqual =
          JSON.stringify(node.parameters?.inputConstraints ?? null) ===
          JSON.stringify(constraints ?? null);
        if (
          (hasNoCapability ||
            (pinned?.packageVersion === capability?.packageVersion &&
              pinned?.id === capability?.id)) &&
          modelId === node.modelId &&
          constraintsEqual
        ) {
          return node;
        }
        changed = true;
        const parameters = { ...node.parameters };
        if (capability) {
          parameters.capabilitySnapshot = snapshotCapability(capability);
        } else {
          delete parameters.capabilitySnapshot;
        }
        if (constraints) {
          parameters.inputConstraints = constraints;
        } else {
          delete parameters.inputConstraints;
        }
        return {
          ...node,
          modelId,
          parameters,
        };
      });
      return changed ? next : current;
    });
  }, [capabilities, models, registryStatus]);

  useEffect(() => {
    if (!workspaceId) return;
    const timer = setTimeout(() => void refreshRegistry(), 0);
    return () => clearTimeout(timer);
  }, [refreshRegistry, workspaceId]);

  useEffect(() => {
    const onRegistryChanged = () => {
      void refreshRegistry();
    };
    window.addEventListener("xiaoluo:registry-changed", onRegistryChanged);
    return () =>
      window.removeEventListener("xiaoluo:registry-changed", onRegistryChanged);
  }, [refreshRegistry]);

  useEffect(() => {
    const timer = setTimeout(() => void loadCanvasHome(), 0);
    return () => clearTimeout(timer);
  }, [loadCanvasHome]);

  useEffect(() => {
    if (
      !activeCanvasId ||
      !cloudLoaded
    ) {
      return;
    }
    if (skipNextCloudSave.current) {
      skipNextCloudSave.current = false;
      lastSavedSnapshot.current = "";
      return;
    }
    const canvasId = activeCanvasId;
    const sanitizedEdges = sanitizeCanvasEdges(nodes, edges);
    if (sanitizedEdges.length !== edges.length) {
      setEdges(sanitizedEdges);
    }
    const snapshot = {
      id: canvasId,
      arrangeMode,
      viewport: { ...canvasViewport, zoom },
      groups,
      nodes,
      edges: sanitizedEdges,
    };
    const initialRevision = revisions.current.get(canvasId);
    if (!initialRevision) return;
    const snapshotKey = `${canvasId}:${JSON.stringify(snapshot)}`;
    const initialDraft: CanvasDraftRecord = {
      payload: { ...snapshot, revision: initialRevision },
      snapshotKey,
      updatedAt: Date.now(),
    };
    latestCanvasSave.current = initialDraft;
    writeCanvasDraft(initialDraft);
    const snapshotEpoch = saveEpoch.current;
    const timer = setTimeout(() => {
      saveSequence.current = saveSequence.current
        .catch(() => undefined)
        .then(async () => {
          if (snapshotEpoch !== saveEpoch.current) return;
          if (snapshotKey === lastSavedSnapshot.current) return;
          const revision = revisions.current.get(canvasId);
          if (!revision) return;
          const draft: CanvasDraftRecord = {
            payload: { ...snapshot, revision },
            snapshotKey,
            updatedAt: Date.now(),
          };
          latestCanvasSave.current = draft;
          writeCanvasDraft(draft);
          setCloudStatus("saving");
          const putPayload = (revision: number) =>
            requestJson<{ revision: number; savedAt: string }>(
              "/api/v2/canvases",
              {
                method: "PUT",
                headers: {
                  "x-collaboration-session": collaborationSessionId,
                },
                body: JSON.stringify({ ...snapshot, revision }),
              },
            );
          try {
            let saved: { revision: number; savedAt: string };
            try {
              saved = await putPayload(draft.payload.revision);
            } catch (error) {
              // 单人使用却报冲突，多为本地 revision 落后（如切窗保存顶高了服务端版本）：
              // 自动拉最新 revision 重发一次，避免误报“其他位置更新”
              const conflictMessage =
                error instanceof Error ? error.message : "保存画布失败";
              if (!conflictMessage.includes("其他位置更新")) throw error;
              const latest = await requestJson<{
                canvas?: { revision?: number };
              }>(`/api/v2/canvases?id=${encodeURIComponent(canvasId)}`);
              const freshRevision = latest.canvas?.revision;
              if (typeof freshRevision !== "number") throw error;
              revisions.current.set(canvasId, freshRevision);
              saved = await putPayload(freshRevision);
            }
            revisions.current.set(canvasId, saved.revision);
            lastSavedSnapshot.current = snapshotKey;
            acknowledgeCanvasDraft(canvasId, snapshotKey);
            if (latestCanvasSave.current?.snapshotKey === snapshotKey) {
              latestCanvasSave.current = null;
            }
            setCanvasRevision(saved.revision);
            setCanvases((current) =>
              current.map((canvas) =>
                canvas.id === canvasId
                  ? {
                      ...canvas,
                      nodes: snapshot.nodes.length,
                      updatedAt: saved.savedAt,
                    }
                  : canvas,
              ),
            );
            setCloudError("");
            setCloudStatus("saved");
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "保存画布失败";
            setCloudError(message);
            setCloudStatus(
              message.includes("其他位置更新") ? "conflict" : "error",
            );
          }
        });
    }, 450);
    return () => clearTimeout(timer);
  }, [
    activeCanvasId,
    arrangeMode,
    canvasViewport,
    cloudLoaded,
    edges,
    groups,
    nodes,
    zoom,
    collaborationSessionId,
  ]);

  useEffect(() => {
    const flushLatestCanvasSave = () => {
      const draft = latestCanvasSave.current;
      if (!draft) return;
      writeCanvasDraft({ ...draft, updatedAt: Date.now() });
      void fetch("/api/v2/canvases", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-collaboration-session": collaborationSessionId,
        },
        body: JSON.stringify(draft.payload),
        keepalive: true,
      })
        .then(async (resp) => {
          if (!resp.ok) return;
          // 保存成功：把最新 revision 回写本地草稿与内存，避免下次保存带旧版本误报冲突
          const data = (await resp.json().catch(() => null)) as {
            revision?: number;
          } | null;
          if (typeof data?.revision !== "number") return;
          revisions.current.set(draft.payload.id, data.revision);
          if (latestCanvasSave.current?.snapshotKey === draft.snapshotKey) {
            latestCanvasSave.current = null;
          }
          writeCanvasDraft({
            ...draft,
            payload: { ...draft.payload, revision: data.revision },
            updatedAt: Date.now(),
          });
        })
        .catch(() => undefined);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushLatestCanvasSave();
      } else if (document.visibilityState === "visible") {
        // 切回窗口：把内存 revision 与本地草稿对齐（草稿 revision 只来自成功保存），
        // 防止内存落后服务端导致下一次保存误报冲突
        for (const canvasId of revisions.current.keys()) {
          const stored = readCanvasDraft(canvasId);
          const storedRevision = stored?.payload.revision;
          const inMemory = revisions.current.get(canvasId);
          if (
            typeof storedRevision === "number" &&
            typeof inMemory === "number" &&
            storedRevision > inMemory
          ) {
            revisions.current.set(canvasId, storedRevision);
          }
        }
      }
    };
    window.addEventListener("pagehide", flushLatestCanvasSave);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flushLatestCanvasSave);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [collaborationSessionId]);

  const setCanvasViewport = useCallback(
    (viewport: { x: number; y: number; zoom: number }) => {
      setCanvasViewportState(viewport);
      setZoom(viewport.zoom);
    },
    [],
  );

  async function loadCanvas(id: string) {
    if (!id) return;
    setCloudLoaded(false);
    setCloudStatus("loading");
    try {
      const payload = await requestJson<{
        canvas: {
          id: string;
          revision: number;
          arrangeMode: "free" | "time" | "type";
          viewport: { x?: number; y?: number; zoom?: number };
          groups: CanvasGroup[];
          nodes: CanvasNode[];
          edges: CanvasEdge[];
        };
      }>(`/api/v2/canvases?id=${encodeURIComponent(id)}`);
      applyCloudCanvas(payload.canvas);
      setCloudError("");
      setCloudStatus("ready");
      setCloudLoaded(true);
    } catch (error) {
      setCloudError(
        error instanceof Error ? error.message : "切换画布失败",
      );
      setCloudStatus("error");
      setCloudLoaded(true);
    }
  }

  async function setActiveCanvasId(id: string) {
    if (!id || id === activeCanvasId) return;
    await loadCanvas(id);
    // 记录最近画布：下次重启优先恢复（服务端合并保存，不覆盖其余偏好）
    void requestJson("/api/v2/preferences", {
      method: "PATCH",
      body: JSON.stringify({ preferences: { lastCanvasId: id } }),
    }).catch(() => {});
  }

  async function reloadActiveCanvas() {
    if (!activeCanvasId) return;
    await loadCanvas(activeCanvasId);
  }

  async function refreshCanvases() {
    const payload = await requestJson<{ canvases: CanvasSummary[] }>(
      "/api/v2/canvases",
    );
    setCanvases(payload.canvases);
    return payload.canvases;
  }

  async function createCanvas(title = "未命名画布") {
    if (!projectId) return;
    const payload = await requestJson<{ canvas: CanvasSummary }>(
      "/api/v2/canvases",
      {
        method: "POST",
        body: JSON.stringify({ projectId, title }),
      },
    );
    setCanvases((current) => [payload.canvas, ...current]);
    await setActiveCanvasId(payload.canvas.id);
  }

  async function duplicateCanvas(id: string, title: string) {
    if (!projectId) return;
    const payload = await requestJson<{ canvas: CanvasSummary }>(
      "/api/v2/canvases",
      {
        method: "POST",
        body: JSON.stringify({
          projectId,
          sourceCanvasId: id,
          title,
        }),
      },
    );
    setCanvases((current) => [payload.canvas, ...current]);
    await setActiveCanvasId(payload.canvas.id);
  }

  async function restoreCanvas(id: string) {
    await requestJson("/api/v2/canvases", {
      method: "PATCH",
      body: JSON.stringify({ id, action: "restore" }),
    });
    const payload = await requestJson<{ canvases: CanvasSummary[] }>(
      "/api/v2/canvases",
    );
    setCanvases(payload.canvases);
  }

  async function patchCanvas(
    id: string,
    action: "rename" | "archive" | "star",
    extra: Record<string, unknown> = {},
  ) {
    await requestJson("/api/v2/canvases", {
      method: "PATCH",
      body: JSON.stringify({ id, action, ...extra }),
    });
    if (action === "rename") {
      setCanvases((current) =>
        current.map((canvas) =>
          canvas.id === id
            ? { ...canvas, title: String(extra.title ?? canvas.title) }
            : canvas,
        ),
      );
      return;
    }
    if (action === "star") {
      setCanvases((current) =>
        current.map((canvas) =>
          canvas.id === id
            ? { ...canvas, starred: Boolean(extra.starred) }
            : canvas,
        ),
      );
      return;
    }
    const remaining = canvases.filter((canvas) => canvas.id !== id);
    setCanvases(remaining);
    if (id === activeCanvasId && remaining[0]) {
      await loadCanvas(remaining[0].id);
    }
  }

  async function renameCanvas(id: string, title: string) {
    await patchCanvas(id, "rename", { title });
  }

  async function archiveCanvas(id: string) {
    await patchCanvas(id, "archive");
  }

  async function toggleCanvasStar(id: string, starred: boolean) {
    await patchCanvas(id, "star", { starred });
  }

  async function deleteCanvas(id: string) {
    await requestJson(`/api/v2/canvases?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    const remaining = canvases.filter((canvas) => canvas.id !== id);
    setCanvases(remaining);
    if (id === activeCanvasId && remaining[0]) {
      await loadCanvas(remaining[0].id);
    }
  }

  async function createCanvasSnapshot(label?: string) {
    if (!activeCanvasId) return;
    await requestJson("/api/v2/canvases/snapshots", {
      method: "POST",
      body: JSON.stringify({ canvasId: activeCanvasId, label }),
    });
  }

  async function restoreCanvasSnapshot(snapshotId: string) {
    if (!activeCanvasId) return;
    await requestJson("/api/v2/canvases/snapshots", {
      method: "PATCH",
      body: JSON.stringify({ canvasId: activeCanvasId, snapshotId }),
    });
    await loadCanvas(activeCanvasId);
  }

  useEffect(
    () => () => {
      activeRuns.current.forEach((run) => {
        run.controllers.forEach((controller) => controller.abort());
      });
    },
    [],
  );

  useEffect(() => {
    if (!activeCanvasId || !cloudLoaded) return;
    let disposed = false;
    void requestJson<{
      conversation?: { id: string };
      messages: Array<{
        id: string;
        role: "user" | "assistant" | "system";
        content: string;
        metadataJson: string;
        createdAt: string;
      }>;
      plan: { id: string; status: string; planJson: string } | null;
    }>(
      `/api/v2/intent/messages?canvasId=${encodeURIComponent(activeCanvasId)}`,
    )
      .then((state) => {
        if (disposed) return;
        // 同一任务（项目）下的画布共享同一条对话，切画布时恢复同一份消息
        setConversationId(state.conversation?.id ?? "");
        const restored = state.messages
          .filter(
            (message): message is typeof message & {
              role: "user" | "assistant";
            } => message.role === "user" || message.role === "assistant",
          )
          .map((message) => {
            let attachments: ChatAttachment[] = [];
            let mode: ChatMessage["mode"];
            let resultNodeId: string | undefined;
            let resultKind: ChatMessage["resultKind"];
            let resultAssetUrl: string | undefined;
            let team: WishTeam | undefined;
            try {
              const metadata = JSON.parse(message.metadataJson) as {
                attachments?: ChatAttachment[];
                mode?: string;
                resultNodeId?: string;
                resultKind?: string;
                resultAssetUrl?: string;
                team?: unknown;
              };
              if (Array.isArray(metadata.attachments)) {
                attachments = metadata.attachments;
              }
              if (metadata.mode === "quick_answer") {
                mode = "quick_answer";
              }
              if (typeof metadata.resultNodeId === "string" && metadata.resultNodeId) {
                resultNodeId = metadata.resultNodeId;
              }
              if (typeof metadata.resultKind === "string" && metadata.resultKind) {
                resultKind = metadata.resultKind as ChatMessage["resultKind"];
              }
              if (typeof metadata.resultAssetUrl === "string" && metadata.resultAssetUrl) {
                resultAssetUrl = metadata.resultAssetUrl;
              }
              team = parseTeamMetadata(metadata.team);
            } catch {
              attachments = [];
            }
            return {
              id: message.id,
              role: message.role,
              content: message.content,
              time: messageTime(),
              createdAt: Date.now(),
              ...(mode ? { mode } : {}),
              ...(attachments.length ? { attachments } : {}),
              ...(resultNodeId ? { resultNodeId } : {}),
              ...(resultKind ? { resultKind } : {}),
              ...(resultAssetUrl ? { resultAssetUrl } : {}),
              ...(team ? { team } : {}),
            };
          });
        // 任务级对话：切换画布仍读取同一会话，消息、计划、运行状态随对话一起恢复
        setMessages(restored);
        setPlanApplied(false);
        setRunState("ready");
        if (state.plan?.status === "awaiting_confirmation") {
          try {
            setPlan(JSON.parse(state.plan.planJson) as IntentPlan);
            setActivePlanId(state.plan.id);
            setRunState("awaiting_confirmation");
          } catch {
            setPlan(null);
            setActivePlanId("");
          }
        } else {
          setPlan(null);
          setActivePlanId("");
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [activeCanvasId, cloudLoaded]);

  const selectedNode = useMemo(
    () => nodes.find((node) => node.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );

  function rememberCanvas() {
    canvasHistory.current = [
      ...canvasHistory.current.slice(-39),
      { nodes, edges, groups, selectedNodeIds, arrangeMode },
    ];
    canvasFuture.current = [];
    setHistoryDepth(canvasHistory.current.length);
  }

  function setSelectedNodeId(id: string | null) {
    setSelectedNodeIdState(id);
    setSelectedNodeIds(id ? [id] : []);
  }

  function selectNode(id: string, additive = false) {
    if (!additive && activeTool !== "multi-select") {
      setSelectedNodeIdState(id);
      setSelectedNodeIds([id]);
      return;
    }
    setSelectedNodeIds((current) => {
      const next = current.includes(id)
        ? current.filter((nodeId) => nodeId !== id)
        : [...current, id];
      setSelectedNodeIdState(next.at(-1) ?? null);
      return next;
    });
  }

  function selectNodes(ids: string[]) {
    const valid = [...new Set(ids)].filter((id) =>
      nodes.some((node) => node.id === id),
    );
    setSelectedNodeIds(valid);
    setSelectedNodeIdState(valid.at(-1) ?? null);
  }

  function beginNodeMove() {
    rememberCanvas();
    setArrangeMode("free");
  }

  function moveNode(id: string, x: number, y: number) {
    setNodes((current) =>
      current.map((node) => (node.id === id ? { ...node, x, y } : node)),
    );
  }

  function addGroup(position?: { x: number; y: number }) {
    rememberCanvas();
    const selected = nodes.filter((node) => selectedNodeIds.includes(node.id));
    const colors: CanvasGroup["color"][] = [
      "indigo",
      "emerald",
      "amber",
      "rose",
    ];
    const id = `group_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const bounds = selected.length
      ? {
          minX: Math.min(...selected.map((node) => node.x)),
          minY: Math.min(...selected.map((node) => node.y)),
          maxX: Math.max(
            ...selected.map((node) => node.x + GROUP_NODE_WIDTH),
          ),
          maxY: Math.max(
            ...selected.map((node) => node.y + GROUP_NODE_HEIGHT),
          ),
        }
      : null;
    const group: CanvasGroup = {
      id,
      title: `节点群 ${groups.length + 1}`,
      x: bounds ? bounds.minX - GROUP_PADDING : (position?.x ?? 240),
      y: bounds ? bounds.minY - GROUP_PADDING : (position?.y ?? 180),
      width: bounds
        ? Math.max(360, bounds.maxX - bounds.minX + GROUP_PADDING * 2)
        : 680,
      height: bounds
        ? Math.max(260, bounds.maxY - bounds.minY + GROUP_PADDING * 2)
        : 420,
      color: colors[groups.length % colors.length],
      createdAt: Date.now(),
    };
    setGroups((current) => [...current, group]);
    setArrangeMode("free");
    return id;
  }

  function beginGroupChange() {
    rememberCanvas();
    setArrangeMode("free");
  }

  function moveGroupBy(
    id: string,
    deltaX: number,
    deltaY: number,
    memberNodeIds: string[],
  ) {
    const memberSet = new Set(memberNodeIds);
    setGroups((current) =>
      current.map((group) =>
        group.id === id
          ? { ...group, x: group.x + deltaX, y: group.y + deltaY }
          : group,
      ),
    );
    if (memberSet.size) {
      setNodes((current) =>
        current.map((node) =>
          memberSet.has(node.id)
            ? { ...node, x: node.x + deltaX, y: node.y + deltaY }
            : node,
        ),
      );
    }
  }

  function resizeGroupBy(id: string, deltaWidth: number, deltaHeight: number) {
    setGroups((current) =>
      current.map((group) =>
        group.id === id
          ? {
              ...group,
              width: Math.min(4_000, Math.max(320, group.width + deltaWidth)),
              height: Math.min(
                4_000,
                Math.max(220, group.height + deltaHeight),
              ),
            }
          : group,
      ),
    );
  }

  function updateGroup(id: string, patch: Partial<CanvasGroup>) {
    rememberCanvas();
    setGroups((current) =>
      current.map((group) =>
        group.id === id ? { ...group, ...patch, id: group.id } : group,
      ),
    );
  }

  function deleteGroup(id: string) {
    if (!groups.some((group) => group.id === id)) return;
    rememberCanvas();
    setGroups((current) => current.filter((group) => group.id !== id));
  }

  function updateNode(id: string, patch: Partial<CanvasNode>) {
    setNodes((current) =>
      current.map((node) => (node.id === id ? { ...node, ...patch } : node)),
    );
  }

  function addNode(
    kind: NodeKind = "text",
    position?: { x: number; y: number },
    preset: NodePreset = {},
    connection?: { targetId: string; targetPortId?: string },
  ) {
    rememberCanvas();
    const id = `node_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inferredRole =
      preset.role ??
      (preset.parameters?.source === "asset-kernel"
        ? "material"
        : preset.parameters?.packageId && preset.parameters?.runtimeType
          ? "plugin"
          : preset.parameters?.resultSlot === true
            ? "result"
            : "execution");
    // 所有新建节点 skill 默认「无」：只认显式指定，不做自动匹配
    const capability =
      inferredRole === "execution" && preset.capabilityId !== "none"
        ? capabilities.find((item) => item.id === preset.capabilityId)
        : undefined;
    const requestedModel = models.find(
      (item) =>
        item.id === preset.modelId &&
        modelMatchesCapability(item, capability, kind),
    );
    const model =
      inferredRole === "execution"
        ? requestedModel ?? preferredModel(models, capability, kind)
        : undefined;
    const next: CanvasNode = {
      id,
      title:
        preset.title ??
        (kind === "image"
          ? "新图片节点"
          : kind === "video"
            ? "新视频节点"
            : kind === "audio"
              ? "新音频节点"
              : kind === "document"
                ? "新文档节点"
                : "新文本节点"),
      prompt: preset.prompt ?? "在这里描述这个节点需要完成的任务。",
      kind,
      role: inferredRole,
      status: "draft",
      capabilityId:
        inferredRole === "execution"
          ? preset.capabilityId ?? capability?.id ?? "none"
          : inferredRole === "plugin"
            ? preset.capabilityId ?? "core.plugin.runner"
            : inferredRole === "result"
              ? "core.result.placeholder"
              : "core.material.source",
      modelId:
        inferredRole === "plugin"
          ? "plugin-runtime"
          : inferredRole !== "execution"
            ? "none"
            : capability?.executionMode === "remote"
              ? "skill-runtime"
              : (preset.modelId ?? model?.id ?? "unconfigured"),
      x: position?.x ?? 320 + (nodes.length % 3) * 72,
      y: position?.y ?? 250 + (nodes.length % 2) * 110,
      createdAt: Date.now(),
      result: preset.result,
      parameters: {
        ...(preset.parameters ?? {}),
        nodeRole: inferredRole,
        ...(capability
          ? { capabilitySnapshot: snapshotCapability(capability) }
          : {}),
      },
    };
    const supplementalNodes: CanvasNode[] = [];
    const inputSourceNodes: CanvasNode[] = [];
    const seenInputSources = new Set<string>();
    for (const [index, attachment] of (preset.inputAttachments ?? []).entries()) {
      let sourceNode =
        (attachment.sourceNodeId
          ? nodes.find((node) => node.id === attachment.sourceNodeId)
          : undefined) ??
        nodes.find((node) => node.parameters?.assetId === attachment.id);
      if (!sourceNode) {
        const sourceId = `node_asset_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`;
        const sourceKind: NodeKind =
          attachment.kind === "image" ||
          attachment.kind === "video" ||
          attachment.kind === "audio"
            ? attachment.kind
            : "document";
        sourceNode = {
          id: sourceId,
          title: attachment.name,
          prompt: `输入素材：${attachment.name}`,
          kind: sourceKind,
          role: "material",
          status: "succeeded",
          capabilityId: "core.material.source",
          modelId: "none",
          x: next.x - 420 - Math.floor(index / 4) * 380,
          y: next.y + (index % 4) * 150,
          createdAt: Date.now() + index,
          result: "已加入画布输入素材",
          parameters: {
            nodeRole: "material",
            source: "asset-kernel",
            assetId: attachment.id,
            assetUri: attachment.uri,
            assetContentUrl: absoluteAssetContentUrl(
              attachment.previewUrl ??
                `/api/v2/files/content?assetId=${encodeURIComponent(attachment.id)}`,
            ),
            fileName: attachment.name,
            mimeType: attachment.mimeType,
            sourceType: "intent-attachment",
          },
        };
        supplementalNodes.push(sourceNode);
      }
      if (!seenInputSources.has(sourceNode.id)) {
        seenInputSources.add(sourceNode.id);
        inputSourceNodes.push(sourceNode);
      }
    }
    const inputEdges = inputSourceNodes.flatMap((sourceNode, index) => {
      const sourcePort = defaultOutputPort(sourceNode);
      const targetPort =
        portForNode(next, "reference", "input") ??
        sourcePort.dataTypes
          .flatMap((dataType) => compatibleInputPorts(next, dataType))
          .at(0);
      const dataType = sourcePort.dataTypes.find((candidate) =>
        targetPort?.dataTypes.includes(candidate),
      );
      if (!targetPort || !dataType) return [];
      return [
        {
          id: `edge_direct_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`,
          source: sourceNode.id,
          target: next.id,
          sourcePort: sourcePort.id,
          targetPort: targetPort.id,
          dataType,
        } satisfies CanvasEdge,
      ];
    });
    if (connection) {
      const targetNode = nodes.find((node) => node.id === connection.targetId);
      const sourcePort = defaultOutputPort(next);
      const dataType = sourcePort?.dataTypes[0];
      const targetPort =
        targetNode && dataType
          ? connection.targetPortId
            ? portForNode(targetNode, connection.targetPortId, "input")
            : compatibleInputPorts(targetNode, dataType)[0]
          : undefined;
      if (targetNode && sourcePort && dataType && targetPort) {
        setEdges((current) => [
          ...current,
          {
            id: `edge_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            source: id,
            target: targetNode.id,
            sourcePort: sourcePort.id,
            targetPort: targetPort.id,
            dataType,
          },
        ]);
      } else {
        setCloudError("上传素材已加入画布，但目标节点没有兼容的输入端口");
      }
    }
    if (inputEdges.length) {
      setEdges((current) => [
        ...current,
        ...inputEdges.filter(
          (edge) =>
            !current.some(
              (existing) =>
                existing.source === edge.source &&
                existing.target === edge.target &&
                existing.targetPort === edge.targetPort,
            ),
        ),
      ]);
    }
    setArrangeMode("free");
    setNodes((current) => [...current, ...supplementalNodes, next]);
    setSelectedNodeIdState(id);
    setSelectedNodeIds([id]);
    return id;
  }

  function addAssetToCanvas(
    asset: FileSystemAsset,
    position?: { x: number; y: number },
  ) {
    const kind: NodeKind =
      asset.kind === "image" ||
      asset.kind === "video" ||
      asset.kind === "audio" ||
      asset.kind === "text"
        ? asset.kind
        : "document";
    const sizeLabel =
      asset.size >= 1_048_576
        ? `${(asset.size / 1_048_576).toFixed(1)} MB`
        : `${Math.max(1, Math.round(asset.size / 1024))} KB`;
    setView("canvas");
    return addNode(kind, position, {
      role: "material",
      title: asset.name,
      prompt: asset.description || `使用资产 ${asset.name} 继续创作。`,
      result: `已引用 AI 文件系统资产 · ${sizeLabel}`,
      parameters: {
        source: "asset-kernel",
        assetId: asset.id,
        assetUri: asset.uri,
        assetContentUrl: asset.contentUrl,
        assetDownloadUrl: asset.downloadUrl,
        fileName: asset.name,
        mimeType: asset.mimeType,
        size: asset.size,
        sourceType: asset.sourceType,
        sourceRef: asset.sourceRef,
        sourceVersion: asset.currentVersion,
      },
    });
  }

  async function deleteSelected() {
    const ids = selectedNodeIds.length
      ? selectedNodeIds
      : selectedNodeId
        ? [selectedNodeId]
        : [];
    if (!ids.length) return;
    const selectedIds = new Set(ids);
    const downstream = new Set(
      edges
        .filter(
          (edge) =>
            selectedIds.has(edge.source) && !selectedIds.has(edge.target),
        )
        .map((edge) => edge.target),
    );
    const targetDescription =
      ids.length > 1 ? `选中的 ${ids.length} 个画布内容` : "这个画布内容";
    const impactDescription = downstream.size
      ? ` 删除后还会断开 ${downstream.size} 个下游节点的输入。`
      : "";
    if (
      !(await dialog.confirm(
        `确定要删除${targetDescription}吗？${impactDescription}`,
        {
          title: "确认删除",
          cancelText: "取消",
          confirmText: "确认删除",
          tone: "danger",
        },
      ))
    ) {
      return;
    }
    rememberCanvas();
    setNodes((current) => current.filter((node) => !selectedIds.has(node.id)));
    setEdges((current) =>
      current.filter(
        (edge) =>
          !selectedIds.has(edge.source) && !selectedIds.has(edge.target),
      ),
    );
    setSelectedNodeIdState(null);
    setSelectedNodeIds([]);
  }

  async function deleteNode(id: string) {
    const downstream = new Set(
      edges.filter((edge) => edge.source === id).map((edge) => edge.target),
    );
    const impactDescription = downstream.size
      ? ` 删除后还会断开 ${downstream.size} 个下游节点的输入。`
      : "";
    if (
      !(await dialog.confirm(
        `确定要删除这个画布内容吗？${impactDescription}`,
        {
          title: "确认删除",
          cancelText: "取消",
          confirmText: "确认删除",
          tone: "danger",
        },
      ))
    ) {
      return;
    }
    rememberCanvas();
    setNodes((current) => current.filter((node) => node.id !== id));
    setEdges((current) =>
      current.filter((edge) => edge.source !== id && edge.target !== id),
    );
    setSelectedNodeIdState((current) => (current === id ? null : current));
    setSelectedNodeIds((current) => current.filter((nodeId) => nodeId !== id));
  }

  function connectNodes(
    source: string,
    target: string,
    sourcePortId?: string,
    targetPortId?: string,
  ) {
    const sourceNode = nodes.find((node) => node.id === source);
    const targetNode = nodes.find((node) => node.id === target);
    const sourcePort = sourceNode
      ? sourcePortId
        ? portForNode(sourceNode, sourcePortId, "output")
        : defaultOutputPort(sourceNode)
      : undefined;
    const dataType = sourcePort?.dataTypes[0];
    const targetPort =
      targetNode && dataType
        ? targetPortId
          ? portForNode(targetNode, targetPortId, "input")
          : compatibleInputPorts(targetNode, dataType)[0]
        : undefined;
    if (
      source === target ||
      !sourceNode ||
      !targetNode ||
      !sourcePort ||
      !targetPort ||
      !dataType ||
      !targetPort.dataTypes.includes(dataType) ||
      edges.some((edge) => edge.source === source && edge.target === target)
    ) {
      setCloudError(
        source === target
          ? "节点不能连接自身"
          : !targetPort
            ? "目标节点没有兼容的输入端口"
            : "这条连接已经存在",
      );
      return false;
    }
    const cardinalityError = validatePortCardinality(
      {
        target,
        targetPort: targetPort.id,
      },
      edges,
      targetNode,
    );
    if (cardinalityError) {
      setCloudError(cardinalityError);
      return false;
    }
    if (wouldCreateCycle(nodes, edges, source, target)) {
      setCloudError("该连接会形成循环依赖，已阻止创建");
      return false;
    }
    rememberCanvas();
    setCloudError("");
    setEdges((current) => [
      ...current,
      {
        id: `edge_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        source,
        target,
        sourcePort: sourcePort.id,
        targetPort: targetPort.id,
        dataType,
      },
    ]);
    return true;
  }

  function deleteEdge(id: string) {
    if (!edges.some((edge) => edge.id === id)) return;
    rememberCanvas();
    setEdges((current) => current.filter((edge) => edge.id !== id));
  }

  // 输入素材拖拽排序：同目标边按新序写回全局数组原槽位，[图N] 编号随边序（2026-09-27）
  function reorderInputAssets(orderedEdgeIds: string[]) {
    if (orderedEdgeIds.length < 2) return;
    const positionById = new Map(orderedEdgeIds.map((id, index) => [id, index]));
    const slots: number[] = [];
    edges.forEach((edge, index) => {
      if (positionById.has(edge.id)) slots.push(index);
    });
    if (slots.length !== orderedEdgeIds.length) return;
    rememberCanvas();
    setEdges((current) => {
      const byId = new Map(current.map((edge) => [edge.id, edge]));
      const next = [...current];
      slots.forEach((slot, index) => {
        const edge = byId.get(orderedEdgeIds[index]);
        if (edge) next[slot] = edge;
      });
      return next;
    });
  }

  function undoCanvas() {
    const previous = canvasHistory.current.pop();
    if (!previous) return;
    canvasFuture.current.push({
      nodes,
      edges,
      groups,
      selectedNodeIds,
      arrangeMode,
    });
    setNodes(previous.nodes);
    setEdges(previous.edges);
    setGroups(previous.groups);
    setSelectedNodeIds(previous.selectedNodeIds);
    setSelectedNodeIdState(previous.selectedNodeIds.at(-1) ?? null);
    setArrangeMode(previous.arrangeMode);
    setHistoryDepth(canvasHistory.current.length);
  }

  function redoCanvas() {
    const next = canvasFuture.current.pop();
    if (!next) return;
    canvasHistory.current.push({
      nodes,
      edges,
      groups,
      selectedNodeIds,
      arrangeMode,
    });
    setNodes(next.nodes);
    setEdges(next.edges);
    setGroups(next.groups);
    setSelectedNodeIds(next.selectedNodeIds);
    setSelectedNodeIdState(next.selectedNodeIds.at(-1) ?? null);
    setArrangeMode(next.arrangeMode);
    setHistoryDepth(canvasHistory.current.length);
  }

  function copySelected(
    target: { groupId?: string | null; edgeId?: string | null } = {},
  ) {
    let ids = new Set(
      selectedNodeIds.length
        ? selectedNodeIds
        : selectedNodeId
          ? [selectedNodeId]
          : [],
    );
    let copiedGroups: CanvasGroup[] = [];
    let copiedEdges: CanvasEdge[] = [];

    if (target.groupId) {
      const group = groups.find((item) => item.id === target.groupId);
      if (group) {
        copiedGroups = [group];
        ids = new Set(
          nodes
            .filter((node) => nodeBelongsToGroup(node, group))
            .map((node) => node.id),
        );
      }
    } else if (target.edgeId) {
      const edge = edges.find((item) => item.id === target.edgeId);
      if (edge) {
        ids = new Set([edge.source, edge.target]);
        copiedEdges = [edge];
      }
    }

    if (!ids.size && !copiedGroups.length) return false;
    if (!copiedEdges.length) {
      copiedEdges = edges.filter(
        (edge) => ids.has(edge.source) && ids.has(edge.target),
      );
    }
    canvasClipboard.current = {
      nodes: nodes.filter((node) => ids.has(node.id)),
      edges: copiedEdges,
      groups: copiedGroups,
      selectedNodeIds: [...ids],
      arrangeMode: "free",
    };
    setCanPaste(true);
    return true;
  }

  function pasteCopied() {
    const copied = canvasClipboard.current;
    if (!copied || (!copied.nodes.length && !copied.groups.length)) return false;
    rememberCanvas();
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const idMap = new Map(
      copied.nodes.map((node, index) => [
        node.id,
        `${node.id}_copy_${suffix}_${index}`,
      ]),
    );
    const pastedNodes = copied.nodes.map((node) => ({
      ...node,
      id: idMap.get(node.id) as string,
      title: `${node.title} 副本`,
      x: node.x + 36,
      y: node.y + 36,
      createdAt: Date.now(),
      status: "draft" as const,
      progress: undefined,
    }));
    const pastedEdges = copied.edges.map((edge, index) => ({
      ...edge,
      id: `edge_copy_${suffix}_${index}`,
      source: idMap.get(edge.source) as string,
      target: idMap.get(edge.target) as string,
    }));
    const pastedGroups = copied.groups.map((group, index) => ({
      ...group,
      id: `${group.id}_copy_${suffix}_${index}`,
      title: `${group.title} 副本`,
      x: group.x + 36,
      y: group.y + 36,
      createdAt: Date.now(),
    }));
    const nextSelection = pastedNodes.map((node) => node.id);
    setNodes((current) => [...current, ...pastedNodes]);
    setEdges((current) => [...current, ...pastedEdges]);
    setGroups((current) => [...current, ...pastedGroups]);
    setSelectedNodeIds(nextSelection);
    setSelectedNodeIdState(nextSelection.at(-1) ?? null);
    setArrangeMode("free");
    return true;
  }

  function arrangeNodes(
    mode: "free" | "time" | "type",
    measuredHeights: Record<string, number> = {},
  ) {
    setArrangeMode(mode);
    if (mode === "free" || nodes.length < 2) return;
    rememberCanvas();
    setNodes((current) =>
      arrangeNodesWithoutOverlap(current, mode, measuredHeights),
    );
  }

  async function uploadIntentAttachments(files: File[]) {
    const uploaded: ChatAttachment[] = [];
    for (const file of files.slice(0, 100)) {
      const asset = await uploadAsset(file, {
        sourceType: "intent-attachment",
        sourceRef: activeCanvasId,
        tags: ["Intent 附件"],
      });
      uploaded.push({
        id: asset.id,
        uri: asset.uri,
        name: asset.name,
        kind: asset.kind,
        mimeType: asset.mimeType,
        previewUrl: asset.contentUrl,
      });
    }
    return uploaded;
  }


  async function deleteConversation(targetId?: string) {
    const deletedConversationId = targetId ?? conversationId;
    if (!activeCanvasId || !deletedConversationId) return;
    try {
      const response = await fetch("/api/v2/intent/conversations", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          canvasId: activeCanvasId,
          conversationId: deletedConversationId,
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? "删除对话失败");
      }
      const result = (await response.json()) as { conversation?: { id: string } };
      // 仅当删除的是当前对话时才切换并清空状态
      if (deletedConversationId === conversationId) {
        if (result.conversation?.id) setConversationId(result.conversation.id);
        setMessages([]);
        setPlan(null);
        setActivePlanId("");
        setRunState("ready");
        setPlanApplied(false);
      }
      setConversationHistory((current) =>
        current.filter((item) => item.id !== deletedConversationId),
      );
      await fetchConversationHistory();
    } catch (error) {
      console.error(error);
    }
  }

  /** 删除整个工作任务：项目软删除，画布与对话随任务一起从列表移除 */
  async function deleteTask(task: ConversationSummary) {
    const targetProjectId = task.projectId;
    if (!targetProjectId) {
      await deleteConversation(task.id);
      return;
    }
    const remainingTasks = conversationHistory.filter(
      (item) => item.projectId && item.projectId !== targetProjectId,
    );
    if (targetProjectId === projectId && remainingTasks.length === 0) {
      throw new Error("至少保留一个工作任务");
    }
    await requestJson(
      `/api/v2/projects?id=${encodeURIComponent(targetProjectId)}`,
      { method: "DELETE" },
    );
    setProjects((items) =>
      items.map((item) =>
        item.id === targetProjectId ? { ...item, status: "trashed" } : item,
      ),
    );
    setConversationHistory((items) =>
      items.filter((item) => item.projectId !== targetProjectId),
    );
    if (targetProjectId === projectId && remainingTasks[0]) {
      await openTask(remainingTasks[0]);
      return;
    }
    // 列表刷新必须使用仍然有效的画布；被删任务的画布已随项目一起不可访问，
    // 用它刷新会返回 403，进而把一次成功的删除误报成“删除失败”。
    await fetchConversationHistory(
      remainingTasks[0]?.canvasId ?? activeCanvasId,
    );
  }

  async function startNewConversation(title?: string) {
    if (!activeCanvasId) return;
    try {
      const response = await fetch("/api/v2/intent/conversations", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          canvasId: activeCanvasId,
          conversationId,
          action: "archive",
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? "新建对话失败");
      }
      const result = (await response.json()) as { conversation?: { id: string } };
      if (result.conversation?.id) setConversationId(result.conversation.id);
      setMessages([]);
      setPlan(null);
      setActivePlanId("");
      setPlanApplied(false);
    } catch (error) {
      console.error(error);
    }
  }


  async function fetchConversationHistory(canvasId = activeCanvasId) {
    if (!canvasId) {
      throw new Error("当前画布尚未准备完成，暂时无法读取历史记录。");
    }
    try {
      const response = await fetch(
        `/api/v2/intent/conversations?canvasId=${encodeURIComponent(canvasId)}&list=true`,
      );
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(result?.error || `历史记录请求失败（HTTP ${response.status}）`);
      }
      const result = (await response.json()) as {
        conversations?: ConversationSummary[];
      };
      if (result.conversations) setConversationHistory(result.conversations);
    } catch (error) {
      console.error(error);
      throw error;
    }
  }

  async function restoreConversation(
    id: string,
    targetCanvasId = activeCanvasId,
  ) {
    if (!targetCanvasId) return;
    try {
      const response = await fetch("/api/v2/intent/conversations", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          canvasId: targetCanvasId,
          conversationId: id,
          action: "restore",
        }),
      });
      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(errorBody?.error || "对话切换失败，请稍后重试。");
      }
      const result = (await response.json()) as {
        conversation?: { id: string };
        messages?: Array<{
          id: string;
          role: "user" | "assistant" | "system";
          content: string;
          metadataJson: string;
          createdAt: string;
        }>;
        plan?: { id: string; status: string; planJson: string } | null;
      };
      if (result.conversation?.id) setConversationId(result.conversation.id);
      if (result.messages) {
        const restored = result.messages
          .filter(
            (m): m is typeof m & { role: "user" | "assistant" } =>
              m.role === "user" || m.role === "assistant",
          )
          .map((m) => {
            let attachments: ChatAttachment[] = [];
            let mode: ChatMessage["mode"];
            let resultNodeId: string | undefined;
            let resultKind: ChatMessage["resultKind"];
            let resultAssetUrl: string | undefined;
            let team: WishTeam | undefined;
            try {
              const metadata = JSON.parse(m.metadataJson) as {
                attachments?: ChatAttachment[];
                mode?: string;
                resultNodeId?: string;
                resultKind?: string;
                resultAssetUrl?: string;
                team?: unknown;
              };
              if (Array.isArray(metadata.attachments)) {
                attachments = metadata.attachments;
              }
              if (metadata.mode === "quick_answer") {
                mode = "quick_answer";
              }
              if (typeof metadata.resultNodeId === "string" && metadata.resultNodeId) {
                resultNodeId = metadata.resultNodeId;
              }
              if (typeof metadata.resultKind === "string" && metadata.resultKind) {
                resultKind = metadata.resultKind as ChatMessage["resultKind"];
              }
              if (typeof metadata.resultAssetUrl === "string" && metadata.resultAssetUrl) {
                resultAssetUrl = metadata.resultAssetUrl;
              }
              team = parseTeamMetadata(metadata.team);
            } catch {
              attachments = [];
            }
            return {
              id: m.id,
              role: m.role,
              content: m.content,
              time: messageTime(),
              createdAt: Date.now(),
              ...(mode ? { mode } : {}),
              ...(attachments.length ? { attachments } : {}),
              ...(resultNodeId ? { resultNodeId } : {}),
              ...(resultKind ? { resultKind } : {}),
              ...(resultAssetUrl ? { resultAssetUrl } : {}),
              ...(team ? { team } : {}),
            };
          });
        setMessages(restored);
      }
      if (result.plan?.status === "awaiting_confirmation") {
        try {
          setPlan(JSON.parse(result.plan.planJson) as IntentPlan);
          setActivePlanId(result.plan.id);
          setRunState("awaiting_confirmation");
        } catch {
          setPlan(null);
          setActivePlanId("");
        }
      } else {
        setPlan(null);
        setActivePlanId("");
      }
      setPlanApplied(false);
      await fetchConversationHistory(targetCanvasId);
    } catch (error) {
      console.error(error);
      throw error;
    }
  }

  /** 切换整个工作任务：项目、画布、对话和对应工作区状态一起切换 */
  async function openTask(task: ConversationSummary) {
    const targetCanvasId = task.canvasId || activeCanvasId;
    if (!targetCanvasId) throw new Error("任务缺少可打开的画布");
    if (task.projectId && task.projectId !== projectId) {
      const targetProject = projects.find((item) => item.id === task.projectId);
      const payload = await requestJson<{ canvases: CanvasSummary[] }>(
        `/api/v2/canvases?projectId=${encodeURIComponent(task.projectId)}`,
      );
      setProjectId(task.projectId);
      setProjectName(
        task.projectName || targetProject?.name || "工作任务",
      );
      setCanvases(payload.canvases);
    }
    if (targetCanvasId !== activeCanvasId) {
      await setActiveCanvasId(targetCanvasId);
    }
    await restoreConversation(task.id, targetCanvasId);
  }

  async function renameConversation(id: string, title: string) {
    if (!activeCanvasId) return;
    try {
      const response = await fetch("/api/v2/intent/conversations", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          canvasId: activeCanvasId,
          conversationId: id,
          action: "rename",
          title,
        }),
      });
      if (!response.ok) return;
      await fetchConversationHistory();
    } catch (error) {
      console.error(error);
    }
  }

  async function submitIntentServer(
    value: string,
    attachments: ChatAttachment[] = [],
    preferredCapabilityId?: string,
    preferredModelId?: string,
  ) {
    const intent = value.trim();
    if (!intent || isPlanning || !activeCanvasId) return;
    setMessages((current) => [
      ...current,
      {
        id: `msg_${Date.now()}`,
        role: "user",
        content: intent,
        time: messageTime(),
        createdAt: Date.now(),
        attachments,
      },
    ]);
    setIsPlanning(true);
    setPlan(null);
    setActivePlanId("");
    setRunState("idle");
    try {
      const response = await fetch("/api/v2/intent/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          canvasId: activeCanvasId,
          content: intent,
          attachments,
          preferredCapabilityId,
          preferredModelId,
        }),
      });
      if (!response.ok || !response.body) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(payload.error ?? "Intent Planner 请求失败");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const lines = block.split("\n");
          const name = lines
            .find((line) => line.startsWith("event: "))
            ?.slice(7);
          const dataText = lines
            .filter((line) => line.startsWith("data: "))
            .map((line) => line.slice(6))
            .join("\n");
          if (!name || !dataText) continue;
          const data = JSON.parse(dataText) as Record<string, unknown>;
          if (name === "message.created") {
            const message = data as unknown as {
              id: string;
              role: "assistant";
              content: string;
              metadataJson?: string;
            };
            let team: WishTeam | undefined;
            if (typeof message.metadataJson === "string") {
              try {
                const metadata = JSON.parse(message.metadataJson) as {
                  team?: unknown;
                };
                team = parseTeamMetadata(metadata.team);
              } catch {
                team = undefined;
              }
            }
            setMessages((current) => [
              ...current,
              {
                id: message.id,
                role: "assistant",
                content: message.content,
                time: messageTime(),
                createdAt: Date.now(),
                ...(team ? { team } : {}),
              },
            ]);
          } else if (name === "plan.ready") {
            setPlan(data.plan as IntentPlan);
            setActivePlanId(String(data.id ?? ""));
            setRunState("awaiting_confirmation");
          } else if (name === "planner.questions") {
            setRunState("idle");
          } else if (name === "error") {
            throw new Error(String(data.error ?? "Intent Planner 执行失败"));
          }
        }
      }
    } catch (error) {
      setRunState("failed");
      setMessages((current) => [
        ...current,
        {
          id: `msg_error_${Date.now()}`,
          role: "assistant",
          content:
            error instanceof Error ? error.message : "Intent Planner 执行失败",
          time: messageTime(),
          createdAt: Date.now(),
        },
      ]);
    } finally {
      setIsPlanning(false);
    }
  }

  async function submitQuickAnswer(value: string, preferredModelId: string) {
    const question = value.trim();
    if (
      !question ||
      !preferredModelId ||
      isPlanning ||
      isQuickAnswering ||
      !activeCanvasId
    ) {
      return;
    }
    setMessages((current) => [
      ...current,
      {
        id: `msg_quick_${Date.now()}`,
        role: "user",
        content: question,
        time: messageTime(),
        createdAt: Date.now(),
        mode: "quick_answer",
      },
    ]);
    setIsQuickAnswering(true);
    try {
      const result = await requestJson<{
        message: {
          id: string;
          role: "assistant";
          content: string;
        };
      }>("/api/v2/intent/quick-answer", {
        method: "POST",
        body: JSON.stringify({
          canvasId: activeCanvasId,
          content: question,
          preferredModelId,
        }),
      });
      setMessages((current) => [
        ...current,
        {
          id: result.message.id,
          role: "assistant",
          content: result.message.content,
          time: messageTime(),
          createdAt: Date.now(),
          mode: "quick_answer",
        },
      ]);
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          id: `msg_quick_error_${Date.now()}`,
          role: "assistant",
          content:
            error instanceof Error ? error.message : "快速问答请求失败",
          time: messageTime(),
          createdAt: Date.now(),
          mode: "quick_answer",
        },
      ]);
    } finally {
      setIsQuickAnswering(false);
    }
  }

  function applyPlanToCanvas(wishOverride?: {
    deliverables?: string[];
    constraints?: string[];
    acceptance?: WishAcceptanceItem[];
  }) {
    if (!plan) return;
    rememberCanvas();
    const wishDeliverables = wishOverride?.deliverables ?? plan.deliverables ?? [];
    const wishConstraints = wishOverride?.constraints ?? plan.constraints ?? [];
    const wishAcceptance = wishOverride?.acceptance ?? plan.acceptance ?? [];
    const hasWishFields =
      Boolean(wishDeliverables.length) ||
      Boolean(wishConstraints.length) ||
      Boolean(wishAcceptance.length);
    wishSpecRef.current = hasWishFields
      ? {
          goal: plan.goal,
          deliverables: wishDeliverables,
          constraints: wishConstraints,
          acceptance: wishAcceptance,
        }
      : null;
    const startX = 122;
    const levelByTask = new Map<string, number>();
    const resolveLevel = (taskId: string, stack = new Set<string>()): number => {
      if (levelByTask.has(taskId)) return levelByTask.get(taskId) ?? 0;
      if (stack.has(taskId)) return 0;
      stack.add(taskId);
      const task = plan.tasks.find((item) => item.id === taskId);
      const level = task?.dependsOn.length
        ? 1 + Math.max(...task.dependsOn.map((id) => resolveLevel(id, stack)))
        : 0;
      stack.delete(taskId);
      levelByTask.set(taskId, level);
      return level;
    };
    plan.tasks.forEach((task) => resolveLevel(task.id));
    const rowByLevel = new Map<number, number>();
    const timestamp = Date.now();
    const nodeIdByTask = new Map<string, string>();
    const plannedNodes: CanvasNode[] = plan.tasks.map((task, index) => {
      const kind: NodeKind = task.kind;
      const contract = task.parameters?.outputContract as
        | RebuildOutputContract
        | null
        | undefined;
      const nodePrompt = [
        `${plan.goal}｜${task.title}`,
        rebuildContractPrompt(contract ?? null),
      ]
        .filter(Boolean)
        .join("\n\n");
      // 优先使用自动路由落到具体 DB 能力（Agent/Skill）；旧计划再按标题兼容匹配。
      const cap =
        capabilities.find((item) => item.id === task.capabilityId) ??
        capabilities.find(
          (item) =>
            item.enabled &&
            (item.category === "SKILL" || item.category === "Agent") &&
            item.title === task.capability,
        );
      const model =
        preferredModel(models, cap, kind) ??
        models.find((item) => item.state === "healthy") ??
        models[0];
      const level = levelByTask.get(task.id) ?? 0;
      const row = rowByLevel.get(level) ?? 0;
      rowByLevel.set(level, row + 1);
      const nodeId = `planned_${task.id}_${timestamp}`;
      nodeIdByTask.set(task.id, nodeId);
      return {
        id: nodeId,
        title: task.title,
        prompt: nodePrompt,
        kind,
        role: "execution",
        status: "draft",
        capabilityId: cap?.id ?? task.capabilityId ?? "none",
        modelId:
          cap?.executionMode === "remote"
            ? "skill-runtime"
            : (model?.id ?? "unconfigured"),
        x: startX + level * 760,
        y: 140 + row * 260,
        createdAt: timestamp + index,
        progress: 0,
        parameters: {
          ...(task.parameters ?? {}),
          nodeRole: "execution",
          ...(task.routing ? { routingDecision: task.routing } : {}),
          ...(task.agentPackageId ? { agentPackageId: task.agentPackageId } : {}),
          ...(cap ? { capabilitySnapshot: snapshotCapability(cap) } : {}),
        },
        layer: index,
      };
    });
    const nodeById = new Map(plannedNodes.map((node) => [node.id, node]));
    const plannedEdges = plan.tasks.flatMap((task) => {
      const targetId = nodeIdByTask.get(task.id);
      const target = targetId ? nodeById.get(targetId) : undefined;
      if (!target) return [];
      return task.dependsOn.flatMap((dependencyId, index) => {
        const sourceId = nodeIdByTask.get(dependencyId);
        const source = sourceId ? nodeById.get(sourceId) : undefined;
        if (!source) return [];
        const output = defaultOutputPort(source);
        const input = compatibleInputPorts(target, output.dataTypes[0])[0];
        if (!input) return [];
        return [{
          id: `planned_edge_${dependencyId}_${task.id}_${index}`,
          source: source.id,
          target: target.id,
          sourcePort: output.id,
          targetPort: input.id,
          dataType: output.dataTypes[0],
        }];
      });
    });
    // 每个执行节点右侧紧跟一张结果占位卡：布局为「节点 → 占位卡 → 下一步节点」，
    // 之前占位卡要等运行时才在右侧 +470 处新建，直接压到下一列的节点上，连线来回交叉。
    const plannedResultNodes: CanvasNode[] = [];
    const plannedResultEdges: CanvasEdge[] = [];
    plannedNodes.forEach((execNode, index) => {
      const resultId = `planned_result_${plan.tasks[index]?.id ?? index}_${timestamp}`;
      const resultNode: CanvasNode = {
        id: resultId,
        title: `${execNode.title}结果`,
        prompt: "等待生成结果",
        kind: execNode.kind,
        role: "result",
        status: "draft",
        capabilityId: "core.result.placeholder",
        modelId: "none",
        x: (execNode.x ?? startX) + 390,
        y: execNode.y ?? 140,
        createdAt: timestamp + index + 1000,
        progress: 0,
        parameters: {
          nodeRole: "result",
          resultSlot: true,
        },
        layer: index,
      };
      const output = defaultOutputPort(execNode);
      const resultInputPort = portForNode(resultNode, "result", "input");
      const resultDataType = output?.dataTypes.find((type) =>
        resultInputPort?.dataTypes.includes(type),
      );
      if (!output || !resultInputPort || !resultDataType) return;
      plannedResultNodes.push(resultNode);
      plannedResultEdges.push({
        id: `planned_result_edge_${plan.tasks[index]?.id ?? index}_${timestamp}`,
        source: execNode.id,
        target: resultId,
        sourcePort: output.id,
        targetPort: resultInputPort.id,
        dataType: resultDataType,
      });
    });
    setNodes([...plannedNodes, ...plannedResultNodes]);
    setEdges([...plannedEdges, ...plannedResultEdges]);
    setSelectedNodeIdState(plannedNodes[0]?.id ?? null);
    setSelectedNodeIds(plannedNodes[0] ? [plannedNodes[0].id] : []);
    setPlan(null);
    setRunState("ready");
    setPlanApplied(true);
  }

  async function confirmPlan(wishOverride?: {
    deliverables?: string[];
    constraints?: string[];
    acceptance?: WishAcceptanceItem[];
  }) {
    if (!plan) return;
    if (activePlanId) {
      await requestJson("/api/v2/intent/plans", {
        method: "PATCH",
        body: JSON.stringify({
          canvasId: activeCanvasId,
          planId: activePlanId,
          action: "confirm",
        }),
      });
    }
    applyPlanToCanvas(wishOverride);
    setActivePlanId("");
  }

  async function updatePlan(nextPlan: IntentPlan) {
    if (!activePlanId) return;
    await requestJson("/api/v2/intent/plans", {
      method: "PATCH",
      body: JSON.stringify({
        canvasId: activeCanvasId,
        planId: activePlanId,
        action: "update",
        plan: nextPlan,
      }),
    });
    setPlan(nextPlan);
  }

  async function rejectPlan() {
    if (activePlanId) {
      await requestJson("/api/v2/intent/plans", {
        method: "PATCH",
        body: JSON.stringify({
          canvasId: activeCanvasId,
          planId: activePlanId,
          action: "reject",
        }),
      });
    }
    setPlan(null);
    setActivePlanId("");
    setRunState("idle");
    wishSpecRef.current = null;
    setMessages((current) => [
      ...current,
      {
        id: `msg_${Date.now()}`,
        role: "assistant",
        content: "计划已取消。你可以修改目标后重新生成。",
        time: messageTime(),
        createdAt: Date.now(),
      },
    ]);
  }

  function graphForTarget(targetNodeId?: string) {
    if (!targetNodeId) return { nodes, edges };
    const included = new Set([targetNodeId]);

    // A node-level run is expected to fill its connected result card. Result
    // slots are passive sinks, so include them without pulling in arbitrary
    // downstream execution branches (those remain the explicit branch action).
    let addedResult = true;
    while (addedResult) {
      addedResult = false;
      edges.forEach((edge) => {
        const target = nodes.find((node) => node.id === edge.target);
        if (
          included.has(edge.source) &&
          target &&
          roleForNode(target) === "result" &&
          !included.has(edge.target)
        ) {
          included.add(edge.target);
          addedResult = true;
        }
      });
    }

    let changed = true;
    while (changed) {
      changed = false;
      edges.forEach((edge) => {
        if (included.has(edge.target) && !included.has(edge.source)) {
          included.add(edge.source);
          changed = true;
        }
      });
    }
    // 上游依赖一并带进图后，它们各自预置的结果占位卡也要带上：
    // 本轮直接复用这些占位卡，不再在运行时新建第二张结果卡。
    addedResult = true;
    while (addedResult) {
      addedResult = false;
      edges.forEach((edge) => {
        const target = nodes.find((node) => node.id === edge.target);
        if (
          included.has(edge.source) &&
          target &&
          roleForNode(target) === "result" &&
          !included.has(edge.target)
        ) {
          included.add(edge.target);
          addedResult = true;
        }
      });
    }
    return {
      nodes: nodes.filter((node) => included.has(node.id)),
      edges: edges.filter(
        (edge) => included.has(edge.source) && included.has(edge.target),
      ),
    };
  }

  function graphForBranch(sourceNodeId: string) {
    const descendants = new Set([sourceNodeId]);
    let changed = true;
    while (changed) {
      changed = false;
      edges.forEach((edge) => {
        if (descendants.has(edge.source) && !descendants.has(edge.target)) {
          descendants.add(edge.target);
          changed = true;
        }
      });
    }
    const included = new Set(descendants);
    changed = true;
    while (changed) {
      changed = false;
      edges.forEach((edge) => {
        if (included.has(edge.target) && !included.has(edge.source)) {
          included.add(edge.source);
          changed = true;
        }
      });
    }
    return {
      nodes: nodes.filter((node) => included.has(node.id)),
      edges: edges.filter(
        (edge) => included.has(edge.source) && included.has(edge.target),
      ),
    };
  }

  function graphForGroup(groupId: string) {
    const group = groups.find((item) => item.id === groupId);
    if (!group) return { nodes: [], edges: [] };
    const included = new Set(
      nodes
        .filter((node) => nodeBelongsToGroup(node, group))
        .map((node) => node.id),
    );
    let changed = true;
    while (changed) {
      changed = false;
      edges.forEach((edge) => {
        if (included.has(edge.target) && !included.has(edge.source)) {
          included.add(edge.source);
          changed = true;
        }
      });
    }
    return {
      nodes: nodes.filter((node) => included.has(node.id)),
      edges: edges.filter(
        (edge) => included.has(edge.source) && included.has(edge.target),
      ),
    };
  }

  async function readRunState(runId: string) {
    const result = await requestJson<{
      run: { status: RunState; error?: string | null };
      canvasRevision?: number | null;
      canvasPersistenceError?: string | null;
      canvasResultGraph?: {
        nodes: CanvasNode[];
        edges: CanvasEdge[];
      } | null;
      tasks: Array<{
        nodeId: string;
        status: CanvasNode["status"];
        outputJson: string | null;
        executor: string | null;
        error: string | null;
      }>;
    }>(`/api/v2/kernel/runs?runId=${encodeURIComponent(runId)}`);
    if (
      activeCanvasId &&
      typeof result.canvasRevision === "number" &&
      Number.isFinite(result.canvasRevision)
    ) {
      saveEpoch.current += 1;
      revisions.current.set(activeCanvasId, result.canvasRevision);
      setCanvasRevision(result.canvasRevision);
    }
    if (result.canvasPersistenceError) {
      setCloudError(`生成结果保存失败：${result.canvasPersistenceError}`);
      setCloudStatus("error");
    }
    const taskMap = new Map(result.tasks.map((task) => [task.nodeId, task]));
    // 同一节点可能同时有两轮在跑：先到终态的那轮不能把执行节点改回“已完成”，
    // 否则另一轮还在生成时按钮/状态就自相矛盾
    const targetsStillRunningElsewhere = new Set(
      [...activeRuns.current.values()]
        .filter(
          (run) =>
            run.id !== runId &&
            ["queued", "running", "waiting"].includes(run.status) &&
            typeof run.targetNodeId === "string",
        )
        .map((run) => run.targetNodeId as string),
    );
    // 本轮自己认领的那张结果卡。兜底复制只允许写它，否则同一节点上并发两轮时，
    // 先完成的一轮会把同一张图刷进所有空卡片，看起来像“不同模型出了同一张图”（2026-12-06 用户反馈）
    const assignedResultNodeId = activeRuns.current.get(runId)?.resultNodeId;
    const runTargetNodeId = activeRuns.current.get(runId)?.targetNodeId;
    setNodes((current) => {
      // First pass: update all nodes with tasks
      const updatedNodes = current.map((node) => {
        const task = taskMap.get(node.id);
        if (!task) return node;
        let output: StoredKernelNodeOutput | null = null;
        try {
          output = task.outputJson
            ? (JSON.parse(task.outputJson) as StoredKernelNodeOutput)
            : null;
        } catch {
          output = null;
        }
        const missingResultOutput =
          roleForNode(node) === "result" &&
          task.status === "succeeded" &&
          !hasKernelOutputValue(output);
        const blockedByFailedRun =
          result.run.status === "failed" &&
          ["queued", "waiting", "running"].includes(task.status);
        const nextStatus = missingResultOutput
          ? "failed"
          : blockedByFailedRun
            ? "skipped"
            : task.status;
        const nextError = missingResultOutput
          ? "上游节点已完成，但没有返回可写入占位卡片的结果"
          : blockedByFailedRun
            ? result.run.error || "上游节点执行失败，结果未生成"
            : task.error;
        // 结果卡片只有拿到新输出才改写。覆盖原图模式下这一轮还在跑或失败了，
        // 卡片必须留着上一版结果，不能先清空再让自动保存把旧图冲掉。
        const previousOutput = node.parameters?.kernelOutput as
          | StoredKernelNodeOutput
          | undefined;
        const keepsPreviousResult =
          roleForNode(node) === "result" &&
          !hasKernelOutputValue(output) &&
          (hasKernelOutputValue(previousOutput ?? null) ||
            Boolean(node.result?.trim()));
        const nextParameters = { ...node.parameters };
        if (!keepsPreviousResult) {
          delete nextParameters.kernelOutput;
          delete nextParameters.kernelExecutor;
        }
        if (output && !missingResultOutput && !keepsPreviousResult) {
          nextParameters.kernelOutput = output;
        }
        if (task.executor) nextParameters.kernelExecutor = task.executor;
        nextParameters.kernelRunId = runId;

        const outputResult =
          (typeof output?.result === "string" && output.result.trim()) ||
          (typeof output?.text === "string" && output.text.trim()) ||
          undefined;
        const keepGenerating = targetsStillRunningElsewhere.has(node.id);
        return {
          ...node,
          status: keepGenerating ? "waiting" : nextStatus,
          progress: keepGenerating
            ? 0
            : ["succeeded", "failed", "skipped", "canceled"].includes(nextStatus)
              ? 100
              : 0,
          result: keepsPreviousResult
            ? node.result
            : outputResult ?? (nextError ? `执行失败：${nextError}` : undefined),
          parameters: nextParameters,
        };
      });

      // Second pass: 兜底复制只在「本轮已经成功跑完、且执行节点上的输出就是本轮产物」时进行。
      // 否则新卡片会先把执行节点上一轮的旧图套上来，过一会再被真结果顶掉（2026-12-06 用户反馈）
      const propagatedNodes = updatedNodes.map((node) => {
        if (roleForNode(node) !== "result") return node;
        // 只认本轮分配到的结果卡；没有分配信息的老 run 不猜，结果由图上的持久化结果回灌
        if (!assignedResultNodeId || node.id !== assignedResultNodeId) return node;
        if (result.run.status !== "succeeded") return node;
        // Check if this result node already has output
        const kernelOutput = node.parameters?.kernelOutput as StoredKernelNodeOutput | undefined;
        const hasOwnOutput = Boolean(kernelOutput) || Boolean(node.result?.trim());

        // Find upstream execution node that has succeeded
        const upstreamEdge = edges.find((edge) => edge.target === node.id);
        if (!upstreamEdge) return node;
        const upstreamNode = updatedNodes.find((n) => n.id === upstreamEdge.source);
        if (!upstreamNode || upstreamNode.status !== "succeeded") return node;
        // 这张卡必须挂在本轮要跑的执行节点上，别拿旁边节点的输出凑数
        if (runTargetNodeId && upstreamNode.id !== runTargetNodeId) return node;
        // 执行节点上挂的输出必须属于本轮，不能是上一轮留在卡上的旧图
        if (upstreamNode.parameters?.kernelRunId !== runId) return node;

        // 覆盖原图：本轮跑的就是这张卡片，它上面的旧结果正是被替换的内容；
        // 其余情况（另存新图、或这张卡片本轮没参与）保留它已有结果
        const overwritesExisting =
          upstreamNode.parameters?.resultMode === "overwrite" &&
          taskMap.has(node.id) &&
          taskMap.has(upstreamNode.id);
        if (hasOwnOutput && !overwritesExisting) return node;

        // Copy result from upstream execution node
        const upstreamKernelOutput = upstreamNode.parameters?.kernelOutput as StoredKernelNodeOutput | undefined;
        const nextParameters = { ...node.parameters };
        if (upstreamKernelOutput) {
          nextParameters.kernelOutput = upstreamKernelOutput;
        }
        const outputResult =
          (typeof upstreamKernelOutput?.result === "string" && upstreamKernelOutput.result.trim()) ||
          (typeof upstreamKernelOutput?.text === "string" && upstreamKernelOutput.text.trim()) ||
          upstreamNode.result?.trim() ||
          undefined;
        return {
          ...node,
          status: "succeeded" as const,
          progress: 100,
          result: outputResult,
          parameters: nextParameters,
        };
      });

      // The worker persists terminal result nodes before returning this response.
      // Merge that authoritative result graph immediately so a newly completed
      // video/image/audio appears without requiring a manual canvas refresh.
      const persistedResultNodes = result.canvasResultGraph?.nodes ?? [];
      if (!persistedResultNodes.length) return propagatedNodes;
      const persistedById = new Map(
        persistedResultNodes.map((node) => [node.id, node]),
      );
      const merged = propagatedNodes.map((node) => {
        const persisted = persistedById.get(node.id);
        if (!persisted) return node;
        persistedById.delete(node.id);
        return {
          ...node,
          status: persisted.status,
          progress: persisted.progress,
          result: persisted.result,
          parameters: {
            ...node.parameters,
            ...persisted.parameters,
          },
        };
      });
      return [...merged, ...persistedById.values()];
    });
    const persistedResultEdges = result.canvasResultGraph?.edges ?? [];
    if (persistedResultEdges.length) {
      setEdges((current) => {
        const existingIds = new Set(current.map((edge) => edge.id));
        return [
          ...current,
          ...persistedResultEdges.filter((edge) => !existingIds.has(edge.id)),
        ];
      });
    }
    rememberRunStatus(runId, result.run.status);
    return result;  }

  useEffect(() => {
    const recoverableRunIds = new Set(
      nodes
        .filter((node) =>
          ["queued", "waiting", "running"].includes(node.status),
        )
        .map((node) => node.parameters?.kernelRunId)
        .filter((runId): runId is string => typeof runId === "string"),
    );

    recoverableRunIds.forEach((runId) => {
      if (reconciledKernelRuns.current.has(runId)) return;
      reconciledKernelRuns.current.add(runId);
      // 一轮 run 同步后可能仍在途（生成任务要几十秒），必须持续盯到终态；
      // 只读一次会让节点永久停在“生成中”，运行按钮再也点不动（2026-12-06）
      void (async () => {
        try {
          for (let attempt = 0; attempt < 900; attempt += 1) {
            const state = await readRunState(runId);
            if (!["queued", "running", "waiting"].includes(state.run.status)) {
              return;
            }
            await new Promise((resolve) => window.setTimeout(resolve, 2_000));
          }
        } catch {
          // 问不到就放开占位，节点下次变化时还能再收一次
        } finally {
          reconciledKernelRuns.current.delete(runId);
        }
      })();
    });
  }, [nodes]);

  // 并发运行时全局 runState 只能由所有槽位共同推导，否则轮询会互相盖掉状态（2026-10-27）
  function syncRunStateFromRuns() {
    const runs = [...activeRuns.current.values()];
    if (!runs.length) {
      setRunState("idle");
      return;
    }
    const live = runs.filter(
      (run) =>
        !run.paused &&
        !run.canceled &&
        ["queued", "running", "waiting"].includes(run.status),
    );
    if (live.length) {
      setRunState(live.some((run) => run.status === "waiting") ? "waiting" : "running");
      return;
    }
    if (runs.some((run) => run.paused)) {
      setRunState("paused");
      return;
    }
    setRunState(runs[runs.length - 1].status);
  }

  function rememberRunStatus(runId: string, status: RunState) {
    const run = activeRuns.current.get(runId);
    if (!run) {
      // 刷新后由节点回收的陌生 run：没有本地槽位，沿用服务端状态直显
      setRunState(status);
      return;
    }
    run.status = status;
    syncRunStateFromRuns();
  }

  // 同一目标节点（含无目标的整画布运行）只允许一个 run；不同节点互不阻塞
  function runForTarget(targetNodeId?: string) {
    for (const run of activeRuns.current.values()) {
      if (run.targetNodeId === targetNodeId) return run;
    }
    return undefined;
  }

  async function waitForRun(
    runId: string,
    initial: Awaited<ReturnType<typeof readRunState>>,
  ) {
    let result = initial;
    let queuedPolls = 0;
    while (["queued", "running", "waiting"].includes(result.run.status)) {
      const active = activeRuns.current.get(runId);
      if (!active || active.canceled || active.paused) {
        break;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 1_500));
      result = await readRunState(runId);
      if (result.run.status === "queued") {
        queuedPolls += 1;
        if (queuedPolls === 4) {
          // Recovery path for development sessions started without the
          // standalone Runtime Worker. The normal local launcher starts it.
          await requestJson("/api/v2/kernel/dispatch", {
            method: "POST",
            body: JSON.stringify({ runId }),
          });
          result = await readRunState(runId);
        }
      }
    }
    return result;
  }

  // 残锁回收：run 在服务端已终态但客户端槽位未清（轮询中断/异常）时，
  // 该节点会被永久视为“在跑”而再也点不动（2026-09-28 修复，2026-10-27 改为多槽遍历）
  async function reclaimStaleActiveRuns() {
    for (const run of [...activeRuns.current.values()]) {
      if (run.paused) continue;
      try {
        const state = await readRunState(run.id);
        if (
          ["succeeded", "failed", "canceled"].includes(state.run.status) &&
          activeRuns.current.get(run.id) === run
        ) {
          activeRuns.current.delete(run.id);
        }
      } catch {
        // 问不到就保留槽位：宁可少一次并发，也不让两个 run 抢同一节点
      }
    }
    syncRunStateFromRuns();
  }

  async function startRunServer(
    targetNodeId?: string,
    mode: "target" | "branch" | "group" = "target",
  ) {
    // 防重复提交只按目标节点判定，不同节点互不阻塞（2026-10-27 并发裁决）
    const key = targetNodeId ?? "*";
    if (startingRunTargets.current.has(key)) return;
    startingRunTargets.current.add(key);
    try {
      return await startRunServerInner(targetNodeId, mode);
    } finally {
      startingRunTargets.current.delete(key);
    }
  }

  async function startRunServerInner(
    targetNodeId?: string,
    mode: "target" | "branch" | "group" = "target",
  ) {
    setCloudError("");
    await reclaimStaleActiveRuns();
    const current = runForTarget(targetNodeId);
    if (current?.paused) {
      current.paused = false;
      current.status = "running";
      syncRunStateFromRuns();
      await requestJson("/api/v2/kernel/runs", {
        method: "PATCH",
        body: JSON.stringify({ runId: current.id, action: "resume" }),
      });
      const resumed = await readRunState(current.id);
      const completed = await waitForRun(current.id, resumed);
      if (!["paused", "waiting"].includes(completed.run.status)) {
        activeRuns.current.delete(current.id);
        syncRunStateFromRuns();
      }
      return;
    }
    // 同一节点已有 run 在跑时不再吞掉点击：允许边生成边追加一轮
    // （2026-12-06 用户裁决：正在生成中也必须能再点出新的生成）
    if (!nodes.length || !activeCanvasId) return;
    const graph =
      targetNodeId && mode === "branch"
        ? graphForBranch(targetNodeId)
        : targetNodeId && mode === "group"
          ? graphForGroup(targetNodeId)
          : graphForTarget(targetNodeId);
    if (!graph.nodes.length) {
      setCloudError(
        mode === "group"
          ? "该节点群区域内没有可执行节点"
          : "没有可执行节点",
      );
      return;
    }

    // 「覆盖原图」的执行节点：新结果写回它已有的一张结果卡片，而不是另建一张。
    // 只替换最新的那张，其余历史结果留在画布上；下游还有空占位时不用覆盖，
    // 新结果照常落进空占位。
    const overwriteResultIds = new Set<string>();
    graph.nodes.forEach((node) => {
      if (node.parameters?.resultMode !== "overwrite") return;
      const cards = graph.nodes.filter(
        (card) =>
          roleForNode(card) === "result" &&
          graph.edges.some(
            (edge) => edge.source === node.id && edge.target === card.id,
          ),
      );
      if (!cards.length) return;
      const hasGeneratedOutput = (card: CanvasNode) =>
        Boolean(card.parameters?.kernelOutput) ||
        Boolean(card.result?.trim()) ||
        card.status === "succeeded";
      if (cards.some((card) => !hasGeneratedOutput(card))) return;
      overwriteResultIds.add(
        cards.reduce((latest, card) =>
          (card.createdAt ?? 0) >= (latest.createdAt ?? 0) ? card : latest,
        ).id,
      );
    });

    // 已生成结果的结果资产不参与本次运行，避免重新生成时被覆盖：
    // 从运行图中剔除后，内核不会为它们创建任务，新结果只写入空占位或新建占位。
    // 例外：单节点运行时，位于目标节点上游、作为输入来源的结果卡片必须留在图中
    // （否则下游节点拿不到输入），它们随后会被标记复用、由服务端预植为已完成任务
    const downstreamOfTarget = new Set<string>();
    if (targetNodeId && mode === "target") {
      downstreamOfTarget.add(targetNodeId);
      let reachChanged = true;
      while (reachChanged) {
        reachChanged = false;
        graph.edges.forEach((edge) => {
          if (
            downstreamOfTarget.has(edge.source) &&
            !downstreamOfTarget.has(edge.target)
          ) {
            downstreamOfTarget.add(edge.target);
            reachChanged = true;
          }
        });
      }
    }
    // 别的在途轮次正在填充的结果卡不能被塞进本次运行图：内核会给图里每张空结果卡都建任务，
    // 两轮就会互相把结果写进同一张卡，卡片先显示一张图再被另一张顶掉（2026-12-06 用户反馈）
    const resultCardsInFlightElsewhere = new Set(
      [...activeRuns.current.values()]
        .filter((run) => ["queued", "running", "waiting"].includes(run.status))
        .map((run) => run.resultNodeId)
        .filter((id): id is string => typeof id === "string"),
    );
    const isGeneratedResultNode = (node: CanvasNode) =>
      roleForNode(node) === "result" &&
      (Boolean(node.parameters?.kernelOutput) ||
        Boolean(node.result?.trim()) ||
        node.status === "succeeded");
    const keptNodeIds = new Set(
      graph.nodes
        .filter(
          (node) =>
            !resultCardsInFlightElsewhere.has(node.id) &&
            (!isGeneratedResultNode(node) ||
              overwriteResultIds.has(node.id) ||
              (downstreamOfTarget.size > 0 && !downstreamOfTarget.has(node.id))),
        )
        .map((node) => node.id),
    );
    graph.nodes = graph.nodes.filter((node) => keptNodeIds.has(node.id));
    graph.edges = graph.edges.filter(
      (edge) => keptNodeIds.has(edge.source) && keptNodeIds.has(edge.target),
    );

    // 结果占位卡片规则：下游存在尚未生成结果的空占位时复用；
    // 若下游占位均已有结果（或没有占位），则新建占位卡片，避免覆盖已生成的结果。
    // 「覆盖原图」的卡片即使已有结果也直接复用，不再新建。
    const targetNode = targetNodeId ? graph.nodes.find((n) => n.id === targetNodeId) : undefined;
    let allocatedResultNodeId: string | null = null;
    if (targetNode && targetNode.role === "execution") {
      const downstreamResults = graph.edges
        .filter((edge) => edge.source === targetNode.id)
        .map((edge) => graph.nodes.find((node) => node.id === edge.target))
        .filter(
          (node): node is CanvasNode =>
            Boolean(node) && roleForNode(node!) === "result",
        );
      // 其它在途 run 已占用的占位卡片不能再被复用，否则两轮结果写进同一张卡互相覆盖
      const claimedResultNodeIds = new Set(
        [...activeRuns.current.values()]
          .filter(
            (run) =>
              run.targetNodeId === targetNodeId &&
              ["queued", "running", "waiting"].includes(run.status),
          )
          .map((run) => run.resultNodeId)
          .filter((id): id is string => typeof id === "string"),
      );
      const pendingResult = downstreamResults.find((node) => {
        const hasGeneratedOutput =
          Boolean(node.parameters?.kernelOutput) ||
          Boolean(node.result?.trim()) ||
          node.status === "succeeded";
        if (hasGeneratedOutput) return overwriteResultIds.has(node.id);
        return !claimedResultNodeIds.has(node.id);
      });
      allocatedResultNodeId = pendingResult?.id ?? null;
      if (!pendingResult) {
        const resultId = `node_result_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const resultNode: CanvasNode = {
          id: resultId,
          title: `${targetNode.title}结果`,
          prompt: "等待生成结果",
          kind: targetNode.kind,
          role: "result",
          status: "queued",
          capabilityId: "core.result.placeholder",
          modelId: "none",
          // 与许愿计划的列布局一致：占位卡紧贴执行节点右侧（列距 390），
          // 落在下一层节点列（+760）之前，不再压到下一步节点上
          x: (targetNode.x ?? 0) + 390,
          y: (targetNode.y ?? 0) + downstreamResults.length * 470,
          createdAt: Date.now(),
          parameters: {
            nodeRole: "result",
            resultSlot: true,
          },
        };
        const outputPort = defaultOutputPort(targetNode);
        const resultInputPort = portForNode(resultNode, "result", "input");
        const resultDataType = outputPort?.dataTypes.find((type) =>
          resultInputPort?.dataTypes.includes(type),
        );
        if (outputPort && resultInputPort && resultDataType) {
          const resultEdge: CanvasEdge = {
            id: `edge_result_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            source: targetNode.id,
            target: resultId,
            sourcePort: outputPort.id,
            targetPort: resultInputPort.id,
            dataType: resultDataType,
          };
          graph.nodes.push(resultNode);
          graph.edges.push(resultEdge);
          allocatedResultNodeId = resultId;
          // Also add to the main nodes/edges state so it appears on canvas
          setNodes((current) => [...current, resultNode]);
          setEdges((current) => [...current, resultEdge]);
        }
      }
    }

    // 单节点运行只执行点击的节点：已生成结果的上游节点附上复用标记与输出快照，
    // 服务端会将它们预植为已完成任务（下游照常读取其输出），不会再次执行
    if (targetNodeId && mode === "target") {
      graph.nodes = graph.nodes.map((node) => {
        if (node.id === targetNodeId) return node;
        // 覆盖原图的卡片本轮要接收新结果，不能把它的旧输出预植成已完成任务
        if (overwriteResultIds.has(node.id)) return node;
        const kernelOutput = node.parameters?.kernelOutput;
        const hasOutput =
          (kernelOutput &&
            typeof kernelOutput === "object" &&
            (Boolean(
              typeof (kernelOutput as { text?: unknown }).text === "string" &&
                (kernelOutput as { text?: string }).text?.trim(),
            ) ||
              Boolean((kernelOutput as { assetUrl?: unknown }).assetUrl) ||
              (kernelOutput as { data?: unknown }).data !== undefined)) ||
          Boolean(node.result?.trim());
        if (!hasOutput) return node;
        // 没有真实 kernelOutput 快照的素材节点（如对话器附件新建的素材）
        // 若回退为文本复用会丢失素材地址，导致下游模型报"参考素材无可用地址"；
        // 让它参与运行、由 kernel.material-source 内建执行产出含地址的正确输出
        if (
          roleForNode(node) === "material" &&
          !(kernelOutput && typeof kernelOutput === "object")
        ) {
          return node;
        }
        return {
          ...node,
          parameters: {
            ...node.parameters,
            reuseKernelOutput: true,
            ...(kernelOutput && typeof kernelOutput === "object"
              ? {}
              : {
                  kernelOutput: {
                    text: node.result ?? "",
                  },
                }),
          },
        };
      });
    }

    try {
      compileWorkflow(graph.nodes, graph.edges);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "工作流编译失败";
      setRunState("failed");
      setCloudError(message);
      setMessages((messages) => [
        ...messages,
        {
          id: `msg_${Date.now()}`,
          role: "assistant",
          content: message,
          time: messageTime(),
          createdAt: Date.now(),
        },
      ]);
      return;
    }
    const idempotencyKey = `${activeCanvasId}:${Date.now()}:${createRuntimeId()}`;
    let registeredRunId: string | null = null;
    try {
      const created = await requestJson<{ runId: string }>(
        "/api/v2/kernel/runs",
        {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKey },
          body: JSON.stringify({
            ...graph,
            canvasId: activeCanvasId,
            ...(wishSpecRef.current ? { wish: wishSpecRef.current } : {}),
          }),
        },
      );
      registeredRunId = created.runId;
      // 本节点其它在途 run 占用的节点不能再被本轮重置（否则会把别人的生成状态清掉）
      const claimedByOtherRuns = new Set(
        [...activeRuns.current.values()]
          .filter((run) => ["queued", "running", "waiting"].includes(run.status))
          .map((run) => run.resultNodeId)
          .filter((id): id is string => typeof id === "string"),
      );
      activeRuns.current.set(created.runId, {
        id: created.runId,
        targetNodeId,
        resultNodeId: allocatedResultNodeId ?? undefined,
        status: "queued",
        paused: false,
        canceled: false,
        controllers: new Map(),
      });
      const included = new Set(graph.nodes.map((node) => node.id));
      setNodes((currentNodes) =>
        currentNodes.map((node) => {
          if (!included.has(node.id)) return node;
          if (claimedByOtherRuns.has(node.id)) return node;
          const graphNode = graph.nodes.find((item) => item.id === node.id);
          if (graphNode?.parameters?.reuseKernelOutput) return node;
          // 覆盖原图的卡片点击后先留着旧图，等新结果回来再换
          const keepsPreviousResult = overwriteResultIds.has(node.id);
          const parameters = { ...node.parameters };
          if (!keepsPreviousResult) {
            delete parameters.kernelOutput;
            delete parameters.kernelExecutor;
          }
          delete parameters.kernelRunId;
          return {
            ...node,
            status: "queued",
            progress: 0,
            result: keepsPreviousResult ? node.result : undefined,
            parameters,
          };
        }),
      );
      setRunState("running");
      const initialDispatch = await readRunState(created.runId);
      // 轮询到终态这件事必须放到后台做：如果在这里 await，点击会被锁住整轮生成，
      // “生成中再点一次追加一轮”就永远点不动（2026-12-06）
      void (async () => {
        try {
          const dispatched = await waitForRun(created.runId, initialDispatch);
          if (dispatched.run.status === "succeeded") {
            setMessages((messages) => [
              ...messages,
              {
                id: `msg_${Date.now()}`,
                role: "assistant",
                content: targetNodeId
                  ? "目标节点及其依赖已经执行完成。"
                  : `工作流执行完成：${graph.nodes.length} 个节点已由服务端内核调度。`,
                time: messageTime(),
                createdAt: Date.now(),
              },
            ]);
          } else if (dispatched.run.status === "failed") {
            const message =
              dispatched.run.error ||
              dispatched.tasks.find((task) => task.error)?.error ||
              "节点运行失败";
            setCloudError(message);
          }
          if (!["paused", "waiting"].includes(dispatched.run.status)) {
            activeRuns.current.delete(created.runId);
          }
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "工作流执行失败";
          activeRuns.current.delete(created.runId);
          setCloudError(message);
        } finally {
          syncRunStateFromRuns();
        }
      })();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "工作流执行失败";
      if (registeredRunId) activeRuns.current.delete(registeredRunId);
      if (activeRuns.current.size) syncRunStateFromRuns();
      else setRunState("failed");
      setCloudError(message);
      setMessages((messages) => [
        ...messages,
        {
          id: `msg_${Date.now()}`,
          role: "assistant",
          content: message,
          time: messageTime(),
          createdAt: Date.now(),
        },
      ]);
    }
  }

  // 对话器生成的结果消息持久化到会话，切换画布/刷新后恢复时不丢失结果缩略图
  const persistedServerIds = useRef(new Map<string, string>());
  async function persistIntentMessage(
    clientId: string,
    content: string,
    metadata: Record<string, unknown>,
    serverMessageId?: string,
    role: "user" | "assistant" = "assistant",
  ) {
    if (!activeCanvasId) return;
    try {
      const result = await requestJson<{
        conversation?: { id: string };
        message?: { id?: string };
      }>("/api/v2/intent/messages", {
        method: "PATCH",
        body: JSON.stringify({
          canvasId: activeCanvasId,
          ...(serverMessageId ? { messageId: serverMessageId } : {}),
          content,
          metadata,
          role,
        }),
      });
      if (result.conversation?.id) setConversationId(result.conversation.id);
      if (!serverMessageId && result.message?.id) {
        persistedServerIds.current.set(clientId, result.message.id);
      }
    } catch {
      // 消息已在本地对话器展示，持久化失败不阻断生成流程
    }
  }

  // 结果资产快照：生成完成把 assetUrl 回写消息 metadata，
  // 节点被删/窗口重载后对话缩略图仍按快照渲染（2026-09-23）
  useEffect(() => {
    const targets = messages.filter(
      (message) => message.resultNodeId && !message.resultAssetUrl,
    );
    if (!targets.length) return;
    const hits: Array<{ id: string; url: string; kind?: NodeKind }> = [];
    for (const message of targets) {
      const node = nodes.find((item) => item.id === message.resultNodeId);
      const url = (
        node?.parameters?.kernelOutput as { assetUrl?: string } | undefined
      )?.assetUrl?.trim();
      if (node && url) hits.push({ id: message.id, url, kind: node.kind });
    }
    if (!hits.length) return;
    setMessages((current) =>
      current.map((message) => {
        const hit = hits.find((item) => item.id === message.id);
        return hit
          ? {
              ...message,
              resultAssetUrl: hit.url,
              resultKind: message.resultKind ?? hit.kind,
            }
          : message;
      }),
    );
    for (const hit of hits) {
      const message = messages.find((item) => item.id === hit.id);
      const serverId =
        persistedServerIds.current.get(hit.id) ??
        (hit.id.startsWith("message_") ? hit.id : undefined);
      void persistIntentMessage(
        hit.id,
        message?.content ?? "",
        {
          resultNodeId: message?.resultNodeId,
          resultKind: message?.resultKind ?? hit.kind,
          generator: true,
          resultAssetUrl: hit.url,
        },
        serverId,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, nodes]);

  async function generateDirectly(
    value: string,
    kind: Extract<NodeKind, "text" | "image" | "video" | "audio">,
    requestedCapabilityId?: string,
    requestedModelId?: string,
    attachments: ChatAttachment[] = [],
    modelParameters?: Record<string, unknown>,
  ) {
    const prompt = value.trim();
    await reclaimStaleActiveRuns();
    // 节点创建不受运行槽位阻挡：不同节点的 run 可并发，同节点由 startRunServer 去重
    // （2026-09-28 解除挡卡，2026-10-27 改为多槽并发）
    if (isPlanning) {
      setCloudError("上一单还在规划中，等它结束再提交");
      return null;
    }
    const rules = resolveProfessionalGeneratorRules({
      capabilities,
      models,
      kind,
      requestedCapabilityId,
      requestedModelId,
    });
    // 选中任意 Skill（含模型驱动型）允许空提示词，直接根据输入素材执行
    if (!prompt && !rules.capability) return null;
    if (!rules.model && !rules.usesSkillRuntime) {
      setCloudError(`当前没有可用的${kind === "text" ? "文本" : kind === "image" ? "图片" : kind === "video" ? "视频" : "音频"}模型`);
      return null;
    }
    const inputConstraints = normalizeModelInputConstraints(
      rules.model?.inputConstraints,
      kind,
      rules.model?.protocol,
      rules.model?.modelName ?? rules.model?.id,
    );
    const inputValidation = validateModelInputAssets(
      inputConstraints,
      attachments.map((attachment) => ({
        kind:
          attachment.kind === "image" ||
          attachment.kind === "video" ||
          attachment.kind === "audio"
            ? attachment.kind
            : "document",
      })),
    );
    if (!inputValidation.valid) {
      setCloudError(inputValidation.errors.join("；"));
      return null;
    }
    const title =
      kind === "image"
        ? "专业图片生成"
        : kind === "video"
          ? "专业视频生成"
          : kind === "audio"
            ? "专业音频生成"
            : "专业文本生成";

    // Pre-calculate positions so execution and result nodes are placed together
    const execX = 320 + (nodes.length % 3) * 72;
    const execY = 250 + (nodes.length % 2) * 110;
    const resultX = execX + 380;
    const resultY = execY;

    // Generate IDs upfront for both nodes
    const execId = `node_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const resultId = `node_result_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // Resolve capability and model for the execution node
    // skill 默认「无」：仅用户显式选择时挂载
    const execCapability =
      capabilities.find((item) => item.id === rules.capability?.id) ?? null;
    const execModel =
      models.find(
        (item) =>
          item.id === rules.model?.id &&
          modelMatchesCapability(item, execCapability, kind),
      ) ?? preferredModel(models, execCapability, kind);

    // Build the execution node
    const execNode: CanvasNode = {
      id: execId,
      title,
      prompt,
      kind,
      role: "execution",
      status: "draft",
      capabilityId: rules.capability?.id ?? execCapability?.id ?? "none",
      modelId:
        execCapability?.executionMode === "remote"
          ? "skill-runtime"
          : (rules.model?.id ?? execModel?.id ?? "unconfigured"),
      x: execX,
      y: execY,
      createdAt: Date.now(),
      parameters: {
        directGenerator: true,
        failurePolicy: "stop",
        nodeRole: "execution",
        ...(execCapability
          ? { capabilitySnapshot: snapshotCapability(execCapability) }
          : {}),
        ...(modelParameters && Object.keys(modelParameters).length > 0
          ? { modelParameters }
          : {}),
      },
    };

    // Build input source nodes from attachments
    const supplementalNodes: CanvasNode[] = [];
    const inputSourceNodes: CanvasNode[] = [];
    const seenInputSources = new Set<string>();
    for (const [index, attachment] of attachments.entries()) {
      let sourceNode =
        (attachment.sourceNodeId
          ? nodes.find((node) => node.id === attachment.sourceNodeId)
          : undefined) ??
        nodes.find((node) => node.parameters?.assetId === attachment.id);
      if (!sourceNode) {
        const sourceId = `node_asset_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`;
        const sourceKind: NodeKind =
          attachment.kind === "image" ||
          attachment.kind === "video" ||
          attachment.kind === "audio"
            ? attachment.kind
            : "document";
        sourceNode = {
          id: sourceId,
          title: attachment.name,
          prompt: `输入素材：${attachment.name}`,
          kind: sourceKind,
          role: "material",
          status: "succeeded",
          capabilityId: "core.material.source",
          modelId: "none",
          x: execX - 420 - Math.floor(index / 4) * 380,
          y: execY + (index % 4) * 150,
          createdAt: Date.now() + index,
          result: "已加入画布输入素材",
          parameters: {
            nodeRole: "material",
            source: "asset-kernel",
            assetId: attachment.id,
            assetUri: attachment.uri,
            assetContentUrl: absoluteAssetContentUrl(
              attachment.previewUrl ??
                `/api/v2/files/content?assetId=${encodeURIComponent(attachment.id)}`,
            ),
            fileName: attachment.name,
            mimeType: attachment.mimeType,
            sourceType: "intent-attachment",
          },
        };
        supplementalNodes.push(sourceNode);
      }
      if (!seenInputSources.has(sourceNode.id)) {
        seenInputSources.add(sourceNode.id);
        inputSourceNodes.push(sourceNode);
      }
    }

    // Build edges from input sources to execution node
    const inputEdges = inputSourceNodes.flatMap((sourceNode, index) => {
      const sourcePort = defaultOutputPort(sourceNode);
      const targetPort =
        portForNode(execNode, "reference", "input") ??
        sourcePort.dataTypes
          .flatMap((dataType) => compatibleInputPorts(execNode, dataType))
          .at(0);
      const dataType = sourcePort.dataTypes.find((candidate) =>
        targetPort?.dataTypes.includes(candidate),
      );
      if (!targetPort || !dataType) return [];
      return [
        {
          id: `edge_direct_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`,
          source: sourceNode.id,
          target: execId,
          sourcePort: sourcePort.id,
          targetPort: targetPort.id,
          dataType,
        } satisfies CanvasEdge,
      ];
    });

    // Build result placeholder node
    const resultNode: CanvasNode = {
      id: resultId,
      title: `${title}结果`,
      prompt: "等待生成结果",
      kind,
      role: "result",
      status: "queued",
      capabilityId: "core.result.placeholder",
      modelId: "none",
      x: resultX,
      y: resultY,
      createdAt: Date.now(),
      parameters: {
        nodeRole: "result",
        resultSlot: true,
      },
    };

    // Build edge from execution node to result node
    const outputPort = defaultOutputPort(execNode);
    const resultInputPort = portForNode(resultNode, "result", "input");
    const resultDataType = outputPort?.dataTypes.find((type) =>
      resultInputPort?.dataTypes.includes(type),
    );
    const resultEdge: CanvasEdge | null =
      outputPort && resultInputPort && resultDataType
        ? {
            id: `edge_result_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            source: execId,
            target: resultId,
            sourcePort: outputPort.id,
            targetPort: resultInputPort.id,
            dataType: resultDataType,
          }
        : null;

    // Commit all nodes and edges in a single batch to avoid race conditions
    rememberCanvas();
    setArrangeMode("free");
    setNodes((current) => [...current, ...supplementalNodes, execNode, resultNode]);
    setEdges((current) => [
      ...current,
      ...inputEdges.filter(
        (edge) =>
          !current.some(
            (existing) =>
              existing.source === edge.source &&
              existing.target === edge.target &&
              existing.targetPort === edge.targetPort,
          ),
      ),
      ...(resultEdge ? [resultEdge] : []),
    ]);
    setSelectedNodeIdState(execId);
    setSelectedNodeIds([execId]);

    pendingDirectRunNodeId.current = execId;
    const generatorNotice = `已创建${title}节点，正在使用 ${rules.usesSkillRuntime ? `${rules.capability?.title ?? "Skill"} 内置服务` : rules.model?.name ?? "模型"} 直接生成。`;
    const generatorMsgId = `msg_${Date.now()}_generator`;
    const directUserMsgId = `msg_${Date.now()}_user`;
    const directUserContent =
      prompt || `执行 Skill：${rules.capability?.title ?? "Skill"}（输入素材 ${attachments.length} 个）`;
    setMessages((current) => [
      ...current,
      {
        id: directUserMsgId,
        role: "user",
        content: directUserContent,
        time: messageTime(),
        createdAt: Date.now(),
        // 专业生成用户消息同带素材：旧版只存提示词，对话里看不到图片等附件（2026-09-28 用户裁决）
        ...(attachments.length ? { attachments } : {}),
      },
      {
        id: generatorMsgId,
        role: "assistant",
        content: generatorNotice,
        time: messageTime(),
        createdAt: Date.now(),
        resultNodeId: resultId,
        resultKind: kind,
      },
    ]);
    void persistIntentMessage(generatorMsgId, generatorNotice, {
      resultNodeId: resultId,
      resultKind: kind,
      generator: true,
    });
    // 专业生成用户消息落库：重载后按 metadata 恢复素材展示（2026-09-28）
    void persistIntentMessage(
      directUserMsgId,
      directUserContent,
      {
        directGeneration: true,
        ...(attachments.length ? { attachments } : {}),
      },
      undefined,
      "user",
    );
    return { execId, resultId };
  }

  // ---------- 小逻大脑 generate_media 直派桥接 ----------
  /** 等待结果占位卡跑完后 resolve generateForBrain 的 Promise */
  const brainMediaWaiters = useRef(new Map<string, (result: NodeRunResult) => void>());

  function nodeToBrainResult(node: CanvasNode): NodeRunResult {
    const output = node.parameters?.kernelOutput as StoredKernelNodeOutput | undefined;
    const assetUrl =
      typeof output?.assetUrl === "string" && output.assetUrl.trim()
        ? output.assetUrl
        : undefined;
    const summary = (
      node.result?.trim() ||
      output?.result?.trim() ||
      output?.text?.trim() ||
      ""
    ).slice(0, 500);
    return {
      stepId: node.id,
      nodeId: node.id,
      status:
        node.status === "succeeded"
          ? "succeeded"
          : node.status === "canceled"
            ? "cancelled"
            : "failed",
      outputSummary: summary || assetUrl || "",
      assetUrl,
      error:
        node.status === "succeeded"
          ? undefined
          : node.result?.trim() || (node.status === "skipped"
            ? "上游节点执行失败，当前节点未执行"
            : "画布节点执行失败"),
    };
  }

  // 结果占位卡到达终态时 resolve 对应 generateForBrain 的等待
  useEffect(() => {
    const waiters = brainMediaWaiters.current;
    if (waiters.size === 0) return;
    for (const node of nodes) {
      const waiter = waiters.get(node.id);
      if (!waiter) continue;
      if (
        node.status !== "succeeded" &&
        node.status !== "failed" &&
        node.status !== "canceled" &&
        node.status !== "skipped"
      )
        continue;
      waiters.delete(node.id);
      waiter(nodeToBrainResult(node));
    }
  }, [nodes]);

  function absoluteAssetContentUrl(url: string): string {
    const trimmed = url.trim();
    const assetUri = /^asset:\/\/workspace\/([^@?]+)/.exec(trimmed);
    const relative = assetUri
      ? `/api/v2/files/content?assetId=${encodeURIComponent(assetUri[1])}`
      : trimmed;
    if (relative.startsWith("/") && !relative.startsWith("//")) {
      return `${window.location.origin}${relative}`;
    }
    return relative;
  }

  /** generate_media 的 referenceAssets 必须变成画布输入节点，否则模型上游根本没有 imageUrls。 */
  async function referenceAssetsToAttachments(
    referenceAssets: string[] | undefined,
  ): Promise<ChatAttachment[]> {
    const resolveOne = async (
      reference: string,
      index: number,
    ): Promise<ChatAttachment> => {
      const raw = reference.trim();
      const parsedAssetId =
        /assetId=([^&]+)/.exec(raw)?.[1] ??
        /asset:\/\/workspace\/([^@?]+)/.exec(raw)?.[1];
      const directAssetId = parsedAssetId ? decodeURIComponent(parsedAssetId) : "";
      let fileName =
        (() => {
          try {
            return decodeURIComponent(
              new URL(raw, window.location.origin).pathname.split("/").pop() ?? "",
            );
          } catch {
            return "";
          }
        })() || `参考素材 ${index + 1}`;
      let assetId = directAssetId;
      let contentUrl = directAssetId
        ? absoluteAssetContentUrl(raw)
        : "";

      // 静态服务地址（如 http://127.0.0.1:8092/assets/x.png）不是工作区资产，
      // 先按文件名找现有资产，找不到再把图片导入资产库，避免把假 assetId 接到画布。
      if (!assetId) {
        const searchName = fileName;
        try {
          const response = await fetch(
            `/api/v2/files?q=${encodeURIComponent(searchName)}&kind=image&limit=20`,
          );
          if (response.ok) {
            const payload = (await response.json()) as {
              assets?: Array<{ id?: string; name?: string; contentUrl?: string }>;
            };
            const match = payload.assets?.find(
              (asset) =>
                asset.id &&
                (asset.name === searchName ||
                  asset.name?.toLowerCase() === searchName.toLowerCase()),
            );
            if (match?.id) {
              assetId = match.id;
              contentUrl = absoluteAssetContentUrl(
                match.contentUrl ??
                  `/api/v2/files/content?assetId=${encodeURIComponent(match.id)}`,
              );
              fileName = match.name || fileName;
            }
          }
        } catch {
          // 资产检索失败时继续尝试导入。
        }
      }

      if (!assetId) {
        const absoluteUrl = (() => {
          try {
            return new URL(raw, window.location.origin).toString();
          } catch {
            return "";
          }
        })();
        if (!absoluteUrl) throw new Error(`参考素材地址无效：${raw}`);
        const response = await fetch("/api/v2/files", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            assetUrl: absoluteUrl,
            kind: "image",
            title: fileName,
            sourceType: "brain-reference",
            sourceRef: raw,
          }),
        });
        const payload = (await response.json().catch(() => ({}))) as {
          asset?: { id?: string; name?: string; contentUrl?: string };
          error?: string;
        };
        if (!response.ok || !payload.asset?.id) {
          throw new Error(
            payload.error ||
              `参考素材未能导入工作区资产：${fileName}`,
          );
        }
        assetId = payload.asset.id;
        contentUrl = absoluteAssetContentUrl(
          payload.asset.contentUrl ??
            `/api/v2/files/content?assetId=${encodeURIComponent(assetId)}`,
        );
        fileName = payload.asset.name || fileName;
      }

      const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
      const kind: ChatAttachment["kind"] =
        extension === "mp4" || extension === "mov" || extension === "webm"
          ? "video"
          : extension === "mp3" || extension === "wav" || extension === "m4a"
            ? "audio"
            : "image";
      const mimeType =
        kind === "video"
          ? `video/${extension === "mov" ? "quicktime" : extension || "mp4"}`
          : kind === "audio"
            ? `audio/${extension || "mpeg"}`
            : `image/${extension === "jpg" || extension === "jpeg" ? "jpeg" : extension || "png"}`;
      return {
        id: assetId,
        uri: contentUrl,
        name: fileName,
        kind,
        mimeType,
        previewUrl: contentUrl,
      } satisfies ChatAttachment;
    };

    return await Promise.all(
      (referenceAssets ?? [])
        .map((reference, index) => ({ reference, index }))
        .filter(({ reference }) => Boolean(reference.trim()))
        .map(({ reference, index }) => resolveOne(reference, index)),
    );
  }

  /** 小逻大脑 generate_media：复用直派链路建节点并执行，等结果后返回（面板 ChatAdapters 用） */
  async function generateForBrain(args: GenerateMediaArgs): Promise<NodeRunResult> {
    const kind: Extract<NodeKind, "text" | "image" | "video" | "audio"> =
      args.modality === "document" ? "text" : args.modality;
    let referenceAttachments: ChatAttachment[];
    try {
      referenceAttachments = await referenceAssetsToAttachments(
        args.referenceAssets,
      );
    } catch (error) {
      return {
        stepId: "",
        nodeId: "",
        status: "failed",
        outputSummary: "",
        error:
          `参考图未接入，未创建生成节点：${
            error instanceof Error ? error.message : String(error)
          }`,
      };
    }
    const created = await generateDirectly(
      args.prompt,
      kind,
      args.skillId,
      args.modelId,
      referenceAttachments,
    );
    if (!created) {
      return {
        stepId: "",
        nodeId: "",
        status: "failed",
        outputSummary: "",
        error: "当前无法创建生成节点（可能正在规划或已有任务在跑）",
      };
    }
    return await new Promise<NodeRunResult>((resolve) => {
      brainMediaWaiters.current.set(created.resultId, resolve);
      window.setTimeout(() => {
        const waiter = brainMediaWaiters.current.get(created.resultId);
        if (!waiter) return;
        brainMediaWaiters.current.delete(created.resultId);
        waiter({
          stepId: created.resultId,
          nodeId: created.resultId,
          status: "failed",
          outputSummary: "",
          error: "生成超时（超过 10 分钟）",
        });
      }, 600_000);
    });
  }

  // Use a ref to track whether we have already scheduled the run for the current pending node.
  const directRunScheduledRef = useRef<string | null>(null);

  // 节点落画布即直接点火：旧版 setTimeout(0) 的定时器会被 nodes 再次变化时的 effect cleanup 清掉，
  // 且 scheduledRef 挡住重排，startRunServer 永不执行，运行请求静默丢失（2026-09-28 彻底修复）
  useEffect(() => {
    const nodeId = pendingDirectRunNodeId.current;
    if (!nodeId) return;
    if (!nodes.some((node) => node.id === nodeId)) return;
    pendingDirectRunNodeId.current = null;
    directRunScheduledRef.current = nodeId;
    void startRunServer(nodeId).catch((error) => {
      setCloudError(
        error instanceof Error ? error.message : "节点运行启动失败",
      );
    });
  }, [nodes]);

  // 孤儿补跑去重：同一节点每会话只补点火一次，失败后不无限重试（2026-09-28）
  const reignitedOrphans = useRef<Set<string>>(new Set());

  // 看门狗用 nodes 活快照：看门狗 deps 为 [] 否则闭包陈旧（2026-09-28）
  const nodesLiveRef = useRef(nodes);
  useEffect(() => {
    nodesLiveRef.current = nodes;
  }, [nodes]);

  // 看门狗：轮询循环意外死亡后残留槽位会永久吞掉该节点的新运行，定时问询回收（2026-09-28，2026-10-27 多槽）
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (activeRuns.current.size) {
        void reclaimStaleActiveRuns();
      }
      // 孤儿补跑：queued/running 却无 kernelRunId 的占位卡（客户端重启、静默吞残留）
      // 永远转圈无人跑；这里补点火，不同节点各自点火（2026-09-28 修复，2026-10-27 并发）
      if (pendingDirectRunNodeId.current) return;
      const orphan = nodesLiveRef.current.find(
        (node) =>
          ["queued", "running"].includes(node.status) &&
          typeof node.parameters?.kernelRunId !== "string" &&
          node.id !== directRunScheduledRef.current &&
          !reignitedOrphans.current.has(node.id) &&
          !runForTarget(node.id) &&
          !startingRunTargets.current.has(node.id),
      );
      if (!orphan) return;
      reignitedOrphans.current.add(orphan.id);
      void startRunServer(orphan.id).catch((error) => {
        setCloudError(
          error instanceof Error ? error.message : "孤儿任务自动补跑失败",
        );
      });
    }, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  function rerunBranchServer(nodeId: string) {
    return startRunServer(nodeId, "branch");
  }

  function startGroupRun(groupId: string) {
    return startRunServer(groupId, "group");
  }

  async function pauseRunServer() {
    // 并发运行时暂停按钮作用于全部在跑的 run（2026-10-27）
    const runs = [...activeRuns.current.values()].filter(
      (run) => !run.paused && !run.canceled,
    );
    if (!runs.length) return;
    runs.forEach((run) => {
      run.paused = true;
    });
    syncRunStateFromRuns();
    setNodes((current) =>
      current.map((node) =>
        node.status === "running" ? { ...node, status: "paused" } : node,
      ),
    );
    await Promise.all(
      runs.map((run) =>
        requestJson("/api/v2/kernel/runs", {
          method: "PATCH",
          body: JSON.stringify({ runId: run.id, action: "pause" }),
        }),
      ),
    );
  }

  async function cancelRunServer() {
    const runs = [...activeRuns.current.values()];
    if (!runs.length) return;
    runs.forEach((run) => {
      run.canceled = true;
      activeRuns.current.delete(run.id);
    });
    setRunState("canceled");
    setNodes((current) =>
      current.map((node) =>
        node.status === "running" ||
        node.status === "queued" ||
        node.status === "paused"
          ? { ...node, status: "canceled" }
          : node,
      ),
    );
    await Promise.all(
      runs.map((run) =>
        requestJson("/api/v2/kernel/runs", {
          method: "PATCH",
          body: JSON.stringify({ runId: run.id, action: "cancel" }),
        }),
      ),
    );
  }

  function toggleCapability(id: string) {
    setCapabilities((current) =>
      current.map((capability) =>
        capability.id === id
          ? { ...capability, enabled: !capability.enabled }
          : capability,
      ),
    );
  }

  async function testModel(id: string) {
    setModels((current) =>
      current.map((model) =>
        model.id === id ? { ...model, state: "checking" } : model,
      ),
    );
    try {
      const payload = await requestJson<{
        model: (typeof models)[number];
        probe: { ok: boolean; message: string; catalogCount?: number };
      }>("/api/v2/models/test", {
        method: "POST",
        body: JSON.stringify({ id, workspaceId }),
      });
      await refreshRegistry();
      return {
        ok: payload.probe.ok,
        message: payload.probe.catalogCount
          ? `${payload.probe.message}，已同步 ${payload.probe.catalogCount} 个可用模型。`
          : payload.probe.message,
      };
    } catch (error) {
      setModels((current) =>
        current.map((model) =>
          model.id === id ? { ...model, state: "attention" } : model,
        ),
      );
      throw error;
    }
  }

  async function installPackage(
    raw: string,
    options: { targetPackageId?: string } = {},
  ) {
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error("文件不是有效的 JSON Package");
    }
    const result = await requestJson<PackageInstallResult>("/api/v2/packages", {
      method: "POST",
      body: JSON.stringify({
        workspaceId,
        manifest: payload,
        ...(options.targetPackageId
          ? { targetPackageId: options.targetPackageId }
          : {}),
      }),
    });
    await refreshRegistry();
    return result;
  }

  async function addPackageToAvailable(packageId: string) {
    const result = await requestJson<{
      status: "available";
      alreadyAvailable: boolean;
      package: { id: string; name: string };
    }>("/api/v2/packages/availability", {
      method: "POST",
      body: JSON.stringify({ workspaceId, packageId }),
    });
    await refreshRegistry();
    return result;
  }

  async function removePackageFromAvailable(packageId: string) {
    const result = await requestJson<{
      status: "removed";
      package: { id: string; name: string };
    }>("/api/v2/packages/availability", {
      method: "DELETE",
      body: JSON.stringify({ workspaceId, packageId }),
    });
    await refreshRegistry();
    return result;
  }

  async function installPackageArchive(
    file: File,
    accessScope?: "personal" | "workspace" | "marketplace",
  ) {
    const form = new FormData();
    form.set("workspaceId", workspaceId);
    form.set("file", file);
    if (accessScope) form.set("accessScope", accessScope);
    const result = await requestJson<PackageInstallResult>(
      "/api/v2/packages/import/archive",
      {
        method: "POST",
        body: form,
      },
    );
    await refreshRegistry();
    return result;
  }

  async function installPackageFromGithub(input: {
    url: string;
    ref?: string;
    accessScope?: "personal" | "workspace" | "marketplace";
  }) {
    const result = await requestJson<GithubPackageImportResult>(
      "/api/v2/packages/import/github",
      {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          url: input.url,
          ...(input.ref?.trim() ? { ref: input.ref.trim() } : {}),
          ...(input.accessScope ? { accessScope: input.accessScope } : {}),
        }),
      },
    );
    if (result.status !== "needs_adaptation") {
      await refreshRegistry();
    }
    return result;
  }

  async function installWorkflow(
    listingId: string,
    version?: number,
    token?: string,
  ) {
    if (!projectId) throw new Error("请先选择项目");
    const result = await requestJson<{
      canvas: CanvasSummary;
      missing: {
        skills: string[];
        plugins: string[];
        models: string[];
      };
    }>("/api/v2/workflows/install", {
      method: "POST",
      body: JSON.stringify({
        listingId,
        projectId,
        ...(version ? { version } : {}),
        ...(token ? { token } : {}),
      }),
    });
    const canvasPayload = await requestJson<{ canvases: CanvasSummary[] }>(
      `/api/v2/canvases?projectId=${encodeURIComponent(projectId)}`,
    );
    setCanvases(canvasPayload.canvases);
    await loadCanvas(result.canvas.id);
    setView("canvas");
    return result;
  }

  async function setPackageEnabled(id: string, enabled: boolean) {
    await requestJson("/api/v2/packages", {
      method: "PATCH",
      body: JSON.stringify({ id, enabled, workspaceId }),
    });
    await refreshRegistry();
  }

  async function setPackageAccessScope(
    id: string,
    accessScope: "personal" | "marketplace",
  ) {
    return updatePackageSettings(id, { accessScope });
  }

  async function updatePackageSettings(
    id: string,
    settings: {
      accessScope?: "personal" | "marketplace";
      assetTypes?: MediaPluginType[];
    },
  ) {
    const result = await requestJson<{ package: InstalledPackage }>(
      "/api/v2/packages",
      {
        method: "PATCH",
        body: JSON.stringify({ id, ...settings, workspaceId }),
      },
    );
    await refreshRegistry();
    return result.package;
  }

  async function uninstallPackage(id: string) {
    await requestJson(
      `/api/v2/packages?id=${encodeURIComponent(id)}&workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: "DELETE" },
    );
    await refreshRegistry();
  }

  async function testPlugin(id: string) {
    return requestJson<{ ok: boolean; message: string; previewUrl?: string }>(
      "/api/v2/plugins/test",
      { method: "POST", body: JSON.stringify({ id, workspaceId }) },
    );
  }

  async function createModel(draft: ModelConnectionDraft) {
    const result = await requestJson<{ model: (typeof models)[number] }>(
      "/api/v2/models",
      {
        method: "POST",
        body: JSON.stringify({ ...draft, workspaceId }),
      },
    );
    await refreshRegistry();
    return result.model;
  }

  async function updateModel(id: string, draft: ModelConnectionDraft) {
    const result = await requestJson<{ model: (typeof models)[number] }>(
      "/api/v2/models",
      {
        method: "PATCH",
        body: JSON.stringify({ id, ...draft, workspaceId }),
      },
    );
    await refreshRegistry();
    return result.model;
  }

  async function setModelEnabled(id: string, enabled: boolean) {
    await requestJson<{ model: (typeof models)[number] }>("/api/v2/models", {
      method: "PATCH",
      body: JSON.stringify({ id, enabled, workspaceId }),
    });
    await refreshRegistry();
  }

  async function updatePreferences(next: UserPreferences) {
    const previous = preferences;
    setPreferences(next);
    try {
      const payload = await requestJson<{ preferences: UserPreferences }>(
        "/api/v2/preferences",
        {
          method: "PATCH",
          body: JSON.stringify({ preferences: next }),
        },
      );
      setPreferences(payload.preferences);
      return payload.preferences;
    } catch (error) {
      setPreferences(previous);
      throw error;
    }
  }

  async function uploadAsset(
    file: File,
    metadata: {
      sourceType?: string;
      sourceRef?: string | null;
      tags?: string[];
    } = {},
  ) {
    const result = await requestJson<{ asset: FileSystemAsset }>(
      `/api/v2/files?workspaceId=${encodeURIComponent(workspaceId)}`,
      assetUploadRequestInit(file, metadata),
    );
    return result.asset;
  }

  async function deleteModel(id: string) {
    await requestJson(
      `/api/v2/models?id=${encodeURIComponent(id)}&workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: "DELETE" },
    );
    await refreshRegistry();
  }

  return {
    view,
    setView,
    nodes,
    edges,
    groups,
    capabilities,
    models,
    modelProviders,
    packages,
    registryEvents,
    registryStatus,
    registryError,
    selectedNode,
    selectedNodeId,
    selectedNodeIds,
    setSelectedNodeId,
    selectNode,
    selectNodes,
    activeCanvasId,
    canvasRevision,
    collaborationSessionId,
    canvases,
    workspaceId,
    projectId,
    projectName,
    projects,
    switchProject,
    createProject,
    createTaskWorkspace,
    renameProject,
    archiveProject,
    cloudStatus,
    cloudError,
    clearCloudError,
    canvasViewport,
    setCanvasViewport,
    setActiveCanvasId,
    reloadActiveCanvas,
    refreshCanvases,
    // 跨机自动同步：本地脏态判定，有未落云端的改动时禁止自动重载（2026-09-24）
    hasUnsavedCanvasChanges: () => latestCanvasSave.current !== null,
    createCanvas,
    duplicateCanvas,
    restoreCanvas,
    renameCanvas,
    archiveCanvas,
    toggleCanvasStar,
    deleteCanvas,
    createCanvasSnapshot,
    restoreCanvasSnapshot,
    drawerOpen,
    setDrawerOpen,
    consoleOpen,
    setConsoleOpen,
    activeTool,
    setActiveTool,
    arrangeMode,
    zoom,
    setZoom,
    runState,
    planApplied,
    preferences,
    isPlanning,
    isQuickAnswering,
    plan,
    conversationId,
    conversationHistory,
    messages,
    canUndo: historyDepth > 0,
    canRedo: canvasFuture.current.length > 0,
    canPaste,
    beginNodeMove,
    moveNode,
    addGroup,
    beginGroupChange,
    moveGroupBy,
    resizeGroupBy,
    updateGroup,
    deleteGroup,
    updateNode,
    addNode,
    addAssetToCanvas,
    deleteSelected,
    deleteNode,
    connectNodes,
    deleteEdge,
    reorderInputAssets,
    undoCanvas,
    redoCanvas,
    copySelected,
    pasteCopied,
    arrangeNodes,
    deleteConversation,
    deleteTask,
    startNewConversation,
    fetchConversationHistory,
    restoreConversation,
    openTask,
    renameConversation,
    submitIntent: submitIntentServer,
    submitQuickAnswer,
    generateDirectly,
  generateForBrain,
    uploadIntentAttachments,
    confirmPlan,
    updatePlan,
    rejectPlan,
    startRun: startRunServer,
    startGroupRun,
    rerunBranch: rerunBranchServer,
    pauseRun: pauseRunServer,
    cancelRun: cancelRunServer,
    toggleCapability,
    testModel,
    refreshRegistry,
    installPackage,
    addPackageToAvailable,
    removePackageFromAvailable,
    installPackageArchive,
    installPackageFromGithub,
    installWorkflow,
    setPackageEnabled,
    setPackageAccessScope,
    updatePackageSettings,
    uninstallPackage,
    testPlugin,
    createModel,
    updateModel,
    setModelEnabled,
    deleteModel,
    updatePreferences,
    uploadAsset,
  };
}

export type IntentOSController = ReturnType<typeof useIntentOS>;
