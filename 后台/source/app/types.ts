export type AppView =
  | "brain"
  | "tasks"
  | "abilities"
  | "agents"
  | "capabilities"
  | "apps"
  | "workflows"
  | "factory"
  | "developer"
  | "marketplace"
  | "canvas"
  | "assets"
  | "models"
  | "trash";

export interface AccountUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  phoneLast4: string | null;
  platformRole: "system_admin" | "user";
}

export interface OrganizationSummary {
  id: string;
  name: string;
  status: "pending" | "active" | "rejected" | "disabled";
  role: "admin" | "member" | null;
  membershipStatus: "active" | "disabled" | null;
  workspaceId: string | null;
  applicationStatus: "pending" | "approved" | "rejected" | null;
  createdAt: string;
  // 企业工作区（企业管理员空间）的存储用量
  storageUsedBytes: number;
  storageRemainingBytes: number;
}

export type NodeKind = "text" | "image" | "video" | "audio" | "document";

export type MediaPluginType = Extract<NodeKind, "image" | "video" | "audio">;

export interface PluginAssetContext {
  canvasId: string;
  nodeId: string;
  kind: ModelInputAssetKind;
  title: string;
  url: string;
  downloadUrl?: string;
  assetId?: string;
  mimeType?: string;
}

export interface PluginTextContext {
  canvasId: string;
  nodeId: string;
  kind: "text";
  title: string;
  content: string;
}

export type PortDataType =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "document"
  | "json"
  | "asset"
  | "asset_list"
  | "collection";

export interface NodePort {
  id: string;
  label: string;
  direction: "input" | "output";
  dataTypes: PortDataType[];
  required?: boolean;
  cardinality?: "one" | "many";
  maxConnections?: number;
}

export type CanvasNodeRole = "material" | "plugin" | "execution" | "result";
export type NodeBatchMode = "combine" | "each" | "broadcast" | "aggregate";

export type NodeStatus =
  | "draft"
  | "waiting"
  | "queued"
  | "running"
  | "paused"
  | "succeeded"
  | "failed"
  | "canceled"
  | "skipped";

export interface CanvasNode {
  id: string;
  title: string;
  prompt: string;
  kind: NodeKind;
  role?: CanvasNodeRole;
  status: NodeStatus;
  capabilityId: string;
  modelId: string;
  x: number;
  y: number;
  createdAt?: number;
  progress?: number;
  result?: string;
  parameters?: Record<string, unknown>;
  collapsed?: boolean;
  layer?: number;
}

export interface KernelNodeOutput {
  type: "text" | "image" | "video" | "audio" | "document" | "json";
  text?: string;
  assetUrl?: string;
  data?: unknown;
  executor: string;
  preview?: boolean;
}

export interface KernelUpstreamInput {
  nodeId: string;
  title?: string;
  kind?: NodeKind;
  output: unknown;
}

export interface KernelExecuteResult {
  runId: string;
  nodeId: string;
  result: string;
  output: KernelNodeOutput;
  executor: string;
}

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  sourcePort: string;
  targetPort: string;
  dataType: PortDataType;
}

export type CanvasGroupColor = "indigo" | "emerald" | "amber" | "rose";

export interface CanvasGroup {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: CanvasGroupColor;
  createdAt?: number;
}

export interface CanvasSummary {
  id: string;
  title: string;
  project: string;
  nodes: number;
  updatedAt: string;
  starred?: boolean;
  enterpriseShared?: boolean;
  canManage?: boolean;
}

export interface ProjectSummary {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  status: "active" | "archived" | "trashed";
  createdAt: string;
  updatedAt: string;
}

export interface Capability {
  id: string;
  capabilityKey?: string;
  title: string;
  description: string;
  modality: NodeKind;
  category: "系统" | "SKILL" | "Agent" | "Workflow" | "插件";
  enabled: boolean;
  packageVersion: string;
  parameterHint: string;
  packageId?: string;
  contributionType?: "skill" | "agent" | "workflow" | "node";
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  uiSchema?: Record<string, unknown>;
  ports?: NodePort[];
  executionMode?: "model" | "remote" | "builtin";
  modelRequirements?: {
    required?: boolean;
    protocols?: ModelProtocol[];
    capabilityTags?: string[];
    modelIds?: string[];
  };
  instructions?: string;
}

export interface ModelConnection {
  id: string;
  name: string;
  provider: string;
  createdAt?: string;
  modalities: NodeKind[];
  state: "healthy" | "checking" | "attention";
  latency: string;
  protocol?: ModelProtocol;
  baseUrl?: string;
  modelName?: string;
  credentialRef?: string;
  secretRefId?: string;
  priority: number;
  fallbackModelId?: string | null;
  maxConcurrency: number;
  retryLimit: number;
  circuitFailureThreshold: number;
  circuitCooldownSeconds: number;
  circuitState: "closed" | "open" | "half_open";
  activeRequests: number;
  catalogSyncedAt?: string | null;
  enabled?: boolean;
  lastCheckedAt?: string | null;
  parameterSchema?: Record<string, unknown>;
  uiSchema?: Record<string, unknown>;
  inputConstraints?: ModelInputConstraints;
  capabilityTags?: string[];
  createdBy?: string;
  ownerScope?: "personal" | "administrator";
  accessScope?: "personal" | "workspace";
  /** 小逻官方模型：由管理员在后台维护，所有用户可见可用 */
  official?: boolean;
  canManage?: boolean;
}

export type ModelInputAssetKind = "image" | "video" | "audio" | "document";

export interface ModelInputConstraints {
  maxTotal: number;
  maxByType: Record<ModelInputAssetKind, number>;
}

export interface CanvasAssetReference {
  sourceNodeId: string;
  assetId?: string;
  title: string;
  kind: ModelInputAssetKind;
  url?: string;
  mimeType?: string;
  status: NodeStatus;
}

export interface NodeInputAssetReference extends CanvasAssetReference {
  edgeId: string;
}

export type PackageType =
  | "skill"
  | "agent"
  | "workflow"
  | "plugin"
  | "model-provider"
  | "adapter";
export type PluginRuntimeType =
  | "declarative"
  | "sandbox-ui"
  | "remote-api"
  | "isolated-worker";
export type ModelProtocol =
  | "openai-compatible"
  | "openai-responses"
  | "anthropic-compatible"
  | "gemini"
  | "dall-e-3"
  | "runninghub-sparkvideo-mini-multimodal"
  | "runninghub-sparkvideo-multimodal"
  | "runninghub-minimax-h3"
  | "runninghub-seedance"
  | "runninghub-muse-video-economy"
  | "runninghub-wan-3-prime"
  | "runninghub-suno-v5"
  | "runninghub-rh-image-2"
  | "runninghub-nano-banana-2"
  | "ark"
  | "async-video"
  | "local-diffusion"
  | "generic-rest"
  | "doc-rest";

export interface InstalledPackage {
  id: string;
  packageKey?: string;
  name: string;
  version: string;
  description: string;
  packageType: PackageType;
  runtimeType: PluginRuntimeType;
  runtimeUrl?: string | null;
  permissions: string[];
  enabled: boolean;
  lifecycleState?: string;
  healthStatus?: string;
  trustState?: string;
  integritySha256?: string;
  installedAt: string;
  updatedAt: string;
  contributionCount: number;
  nodeContributions?: Array<{
    id: string;
    title: string;
    description: string;
    modality: NodeKind;
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    uiSchema: Record<string, unknown>;
    ports: NodePort[];
  }>;
  runtimeLanguage?: "node" | "python" | "cli";
  createdBy?: string;
  ownerScope?: "personal" | "administrator";
  accessScope?: "personal" | "workspace" | "marketplace";
  availabilitySource?: "owned" | "added";
  canManage?: boolean;
  manifest?: Record<string, unknown>;
  /** 插件三处存储落点（源码 / 运行程序 / 安装包），由服务端按当前机器目录算好 */
  storage?: {
    root: string;
    source?: string;
    build?: string;
    artifact?: string;
  };
}

export interface PackageInstallResult {
  status?: "installed";
  package: InstalledPackage;
  action: "installed" | "updated";
  review?: {
    id: string;
    status: string;
    trustState: string;
    signatureVerified: boolean;
  };
  source?: {
    kind: "archive" | "github";
    archiveSha256: string;
    fileCount: number;
    checksumsVerified: boolean;
    fileName?: string;
    repository?: string;
    commit?: string;
    sourceKind?: "release" | "repository";
    runtimePreparation?: {
      prepared: boolean;
      reason: string;
    };
    generatedManifest?: boolean;
    executionReady?: boolean;
    compatibility?: GithubCompatibilityReport;
  };
}

export interface GithubCompatibilityReport {
  repository: string;
  commit: string;
  projectType:
    | "skill"
    | "static-web"
    | "frontend"
    | "node"
    | "python"
    | "mcp"
    | "openapi"
    | "docker"
    | "unknown";
  projectTypeLabel: string;
  adapterMode:
    | "declarative-skill"
    | "static-sandbox"
    | "isolated-build"
    | "remote-api"
    | "source-only";
  detectedEntrypoints: string[];
  detectedStack: string[];
  packageName: string | null;
  scripts: string[];
  hasServer: boolean;
  hasBuildOutput: boolean;
  issues: string[];
  requiredFiles: string[];
}

export type GithubPackageImportResult =
  | PackageInstallResult
  | {
      status: "needs_adaptation";
      compatibility: GithubCompatibilityReport;
      message: string;
    };

export interface MarketplacePackage {
  id: string;
  packageKey: string;
  name: string;
  version: string;
  description: string;
  packageType: "skill" | "plugin";
  runtimeType: PluginRuntimeType;
  permissions: string[];
  manifest: Record<string, unknown>;
  installed: boolean;
  publisher: {
    id: string;
    username: string;
    displayName: string;
    platformRole: "system_admin" | "user";
  };
  updatedAt: string;
}

export interface RegistryEvent {
  id: string;
  eventType: string;
  entityId: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export type WorkflowVisibility = "private" | "workspace" | "link" | "public";

export interface WorkflowMarketplaceItem {
  id: string;
  workflowKey: string;
  title: string;
  description: string;
  category: string;
  tags: string[];
  visibility: WorkflowVisibility;
  status: "draft" | "published" | "unlisted" | "archived";
  version: number;
  author: {
    id: string;
    username: string;
    displayName: string;
  };
  workspaceId: string;
  sourceCanvasId?: string | null;
  nodeCount: number;
  materialCount: number;
  pluginCount: number;
  executionCount: number;
  resultCount: number;
  installCount: number;
  requirements: {
    skills: Array<{ key: string; version?: string }>;
    plugins: Array<{ key: string; version?: string }>;
    models: Array<{
      modality: NodeKind;
      protocols?: ModelProtocol[];
      capabilityTags?: string[];
    }>;
  };
  createdAt: string;
  updatedAt: string;
}

export interface RegistrySnapshot {
  packages: InstalledPackage[];
  capabilities: Capability[];
  models: ModelConnection[];
  modelProviders: ModelProviderTemplate[];
  events: RegistryEvent[];
}

export interface ModelProviderTemplate {
  id: string;
  packageId: string;
  packageVersion: string;
  title: string;
  protocol: ModelProtocol;
  baseUrl?: string;
  modalities: NodeKind[];
  parameterSchema?: Record<string, unknown>;
  uiSchema?: Record<string, unknown>;
  inputConstraints?: ModelInputConstraints;
  capabilityTags?: string[];
}

export interface ModelConnectionDraft {
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  modelName: string;
  modalities: NodeKind[];
  credentialRef?: string;
  secretRefId?: string;
  secretValue?: string;
  secretName?: string;
  priority?: number;
  fallbackModelId?: string | null;
  maxConcurrency?: number;
  retryLimit?: number;
  circuitFailureThreshold?: number;
  circuitCooldownSeconds?: number;
  parameterSchema?: Record<string, unknown>;
  uiSchema?: Record<string, unknown>;
  inputConstraints?: ModelInputConstraints;
  capabilityTags?: string[];
  accessScope?: "personal" | "workspace";
}

export interface ModelUsageSummary {
  text: {
    total: number;
    success: number;
    failure: number;
  };
  image: {
    total: number;
    success: number;
    failure: number;
  };
  video: {
    total: number;
    success: number;
    failure: number;
  };
  retryCount: number;
  fallbackCount: number;
}

export type GesturePreset = "figma" | "trackpad" | "zoom-wheel";
export type CanvasBackground = "day" | "night";

export interface UserPreferences {
  canvasBackground: CanvasBackground;
  gesturePreset: GesturePreset;
  invertZoom: boolean;
  zoomSensitivity: "slow" | "normal" | "fast";
  keyboardShortcuts: boolean;
  /** 最近使用的画布：重启后优先恢复，避免“对话消失” */
  lastCanvasId?: string;
}

export interface AssetItem {
  id: string;
  title: string;
  kind: "text" | "image" | "video" | "document";
  color: string;
  source: string;
  model: string;
  createdAt: string;
  tags: string[];
  description: string;
}

export type AssetKind =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "document"
  | "archive"
  | "project"
  | "other";

export interface FileSystemAsset {
  id: string;
  uri: string;
  name: string;
  kind: AssetKind;
  mimeType: string;
  size: number;
  tags: string[];
  description: string;
  sourceType: string;
  sourceRef: string | null;
  contentHash: string;
  favorite: boolean;
  currentVersion: number;
  versionCount: number;
  status: "ready" | "processing" | "failed" | "missing";
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
  contentUrl: string;
  downloadUrl: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  time: string;
  /** 毫秒时间戳：统一对话流严格混排用 */
  createdAt?: number;
  mode?: "xiaoluo" | "quick_answer";
  attachments?: ChatAttachment[];
  resultNodeId?: string;
  resultKind?: NodeKind;
  /** 结果资产快照地址：节点被删/重载后缩略图仍可渲染（2026-09-23） */
  resultAssetUrl?: string;
  /** 许愿式组队结果：团队卡展示用 */
  team?: WishTeam;
}

/** 许愿式组队：DCE 设计的团队成员（复用现成 Agent/Skill 或现场新建） */
export interface WishTeamMember {
  position: string;
  name: string;
  kind?: string;
  /** planning | execution | review */
  role?: string;
  /** reused | created | missing | failed */
  origin?: string;
  responsibility?: string;
  packageId?: string;
  capabilityId?: string | null;
  authoring?: { mode: "llm" | "template"; modelId?: string };
  error?: string;
}

export interface WishTeam {
  company: string;
  workflow?: string[];
  members: WishTeamMember[];
  completionCriteria?: string[];
  created: number;
  reused: number;
}

export interface ChatAttachment {
  id: string;
  uri: string;
  name: string;
  kind: AssetKind;
  mimeType: string;
  previewUrl?: string;
  sourceNodeId?: string;
}

export interface PlanTaskRouting {
  /** matched=复用已有 Agent；created=DCE 新建；unmatched=保留原生能力/待执行时再判定 */
  status: "matched" | "created" | "unmatched";
  policy: "agent-router.v1" | "dce.auto" | "dce.fallback" | "rebuild.exact" | "team.member";
  score?: number;
  reasons: string[];
  createdKind?: "agent" | "skill";
  createdPackageId?: string;
}

export interface PlanTask {
  id: string;
  title: string;
  capability: string;
  duration: string;
  kind: NodeKind;
  dependsOn: string[];
  parameters?: Record<string, unknown>;
  /** 路由出的可执行能力 DB id（Agent/Skill 均可） */
  capabilityId?: string;
  agentPackageId?: string;
  agentName?: string;
  routing?: PlanTaskRouting;
  /** 该任务产出哪几条交付物（1-based 序号，对应 IntentPlan.deliverables） */
  deliverableRefs?: number[];
  /** 该任务承接哪些验收标准（对应 IntentPlan.acceptance[].id） */
  acceptanceRefs?: string[];
}

/** 目标合同校验结果：交付物覆盖率 / 验收映射率 / 验收可判定率 */
export interface GoalContractCheck {
  deliverableCoverage: number;
  acceptanceCoverage: number;
  taskCoverage: number;
  verifiableRate: number;
  issues: string[];
  /** 自动拆解粗粒度任务后新增的任务数 */
  decomposedTasks?: number;
}

/** 结构化量化目标（时长、数量、尺寸、比例、预算、截止时间等） */
export type QuantTarget = string;

export interface IntentGap {
  id: string;
  field: "deliverable" | "audience" | "duration" | "format" | "constraints" | "source" | "platform";
  question: string;
  required: boolean;
}

export interface IntentPlanRoutingSummary {
  policy: "auto";
  matched: number;
  created: number;
  unmatched: number;
}

/** 愿望单验收项：执行后由 Result Evaluator 逐条判定 */
export interface WishAcceptanceItem {
  id: string;
  text: string;
  kind: "content" | "format" | "constraint";
}

/** 愿望单：把用户的一句话愿望固化为交付物 + 约束 + 验收标准（许愿式 AI 一等对象） */
export interface WishSpec {
  goal: string;
  deliverables: string[];
  constraints: string[];
  acceptance: WishAcceptanceItem[];
}

/** 用户表达的类型：聊天回应 / 讨论思路 / 要求执行 */
export type WishInteraction = "chat" | "think" | "execute";

/** 愿望理解槽位：把目标、交付物、约束等逐项标注来源与置信度，供用户确认 */
export interface WishSlot {
  field:
    | "goal"
    | "deliverable"
    | "audience"
    | "platform"
    | "duration"
    | "format"
    | "constraints"
    | "acceptance";
  value: string;
  source: "user" | "inferred" | "default";
  confidence: number;
  required: boolean;
}

/** 续聊修改：上一版与这一版计划逐项对比 */
export interface WishRevisionChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

/** 互斥约束冲突（时长 / 画幅 / 平台 / 受众） */
export interface WishConflict {
  field: string;
  label: string;
  before: string;
  after: string;
  question: string;
}

export interface WishRevisionInfo {
  /** 相对上一版计划发生变化的项 */
  changes: WishRevisionChange[];
  /** 检测到的互斥冲突 */
  conflicts: WishConflict[];
  /** 跨任务目标变更：任务新增/删除/改目标追溯 */
  taskChanges?: {
    added: string[];
    removed: string[];
    changed: Array<{ before: string; after: string }>;
  };
}

export interface IntentPlan {
  goal: string;
  tasks: PlanTask[];
  estimate: string;
  warning?: string;
  routing?: IntentPlanRoutingSummary;
  /** 愿望单：确认计划时一并展示并随运行下发给 Result Evaluator */
  deliverables?: string[];
  constraints?: string[];
  acceptance?: WishAcceptanceItem[];
  /** 愿望描述三件套：交互类型 / 理解置信度 / AI 推测的前提 / 待确认问题 */
  interaction?: WishInteraction;
  confidence?: number;
  assumptions?: string[];
  clarification?: IntentGap[];
  /** 愿望理解槽位（含来源与置信度） */
  slots?: WishSlot[];
  /** 续聊修改信息：与上一版计划的差异与冲突（只读展示） */
  revision?: WishRevisionInfo;
  /** 规划时参考过的历史经验摘要（只读展示，不参与执行） */
  experienceNotes?: string[];
  /** 本次计划继承的用户长期偏好（只读展示） */
  preferenceNotes?: string[];
  /** 用户在单轮表达里自我改口后的最终取值（只读展示） */
  corrections?: WishRevisionChange[];
  /** 置信度校准依据（模型置信度被下调时说明原因） */
  confidenceNotes?: string[];
  /** 目标合同硬性校验结果（交付物覆盖、验收映射、可判定率） */
  goalContract?: GoalContractCheck;
  /** 从目标/约束/验收中抽出的量化条件，避免只存在自由文本里 */
  quantTargets?: QuantTarget[];
}

export type RunState =
  | "idle"
  | "awaiting_confirmation"
  | "ready"
  | "queued"
  | "running"
  | "waiting"
  | "paused"
  | "succeeded"
  | "failed"
  | "canceled";
