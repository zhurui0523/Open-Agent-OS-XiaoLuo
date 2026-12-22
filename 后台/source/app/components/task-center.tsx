"use client";

import {
  Clapperboard,
  FolderDown,
  LayoutTemplate,
  LoaderCircle,
  Package,
  RefreshCcw,
  RotateCcw,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

interface RuntimeTask {
  id: string;
  status: string;
  canvasId?: string | null;
  error?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  updatedAt?: string;
}

interface GenerationTask extends RuntimeTask {
  kind: string;
  progress: number;
  provider: string;
  providerStatus?: string | null;
  externalJobId?: string | null;
  pollCount?: number;
  maxPolls?: number;
  runId?: string | null;
  nodeId?: string | null;
}

interface TaskPayload {
  runs: RuntimeTask[];
  jobs: GenerationTask[];
  runTasks: Array<{
    id: string;
    runId: string;
    nodeId: string;
    status: string;
    attempt: number;
    maxAttempts: number;
    executor?: string | null;
    error?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  }>;
  summary: { running: number; queued: number; failed: number };
}

interface RunDetailPayload {
  run: RuntimeTask & {
    graphJson: string;
    createdAt?: string;
    desiredStatus?: string;
  };
  tasks: TaskPayload["runTasks"];
  events: Array<{
    id: string;
    eventType: string;
    nodeId?: string | null;
    payloadJson: string;
    createdAt: string;
  }>;
}

interface ArtifactExport {
  canvasId: string;
  dir: string;
  stages: Array<{
    stage: number;
    title: string;
    file: string | null;
    chars: number;
  }>;
  assets?: Array<{
    id: string;
    name: string;
    uri: string;
    size: number;
    path: string;
  }>;
}

interface SkillInstallResult {
  packageId: string;
  capabilityKey: string;
  name: string;
  installed: boolean;
  alreadyInstalled: boolean;
  packageName: string;
  stepCapabilities?: number;
}

interface CanvasTemplateResult {
  canvasId: string;
  title: string;
  revision: number;
  nodes: number;
  edges: number;
  unbound: string[];
  templateId: string;
  sourceRunId: string;
  defaultModelId?: string;
  stepCapabilities?: number;
}

interface AcceptanceResult {
  canvasId: string;
  status: "passed" | "failed" | "blocked";
  conclusion: string;
  checks: Array<{
    id: string;
    label: string;
    status: "passed" | "failed" | "blocked";
    detail: string;
  }>;
  tests: {
    command: string;
    exitCode: number | null;
    pass: number;
    fail: number;
  } | null;
  assets: Array<{ id: string; name: string; uri: string }>;
}

type StyleChoice = "1" | "2" | "3";

interface StyleSelectionPayload {
  canvasId: string;
  options: Array<{ id: StyleChoice; title: string; body: string }>;
  selection: {
    choice: StyleChoice | null;
    custom: string;
    selectedAt: string;
  };
}

interface SpecConfirmationPayload {
  canvasId: string;
  decision: "confirm" | "reject" | null;
  note: string;
  confirmedAt: string;
  hasSections: {
    style: boolean;
    cases: boolean;
    adapter: boolean;
    baseline: boolean;
  };
}

const statusLabels: Record<string, string> = {
  queued: "排队中",
  submitted: "已提交",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  canceled: "已取消",
  paused: "已暂停",
  skipped: "已跳过",
};

export function TaskCenter({
  workspaceId,
  onClose,
  inline = false,
}: {
  workspaceId: string;
  onClose: () => void;
  inline?: boolean;
}) {
  const [payload, setPayload] = useState<TaskPayload>({
    runs: [],
    jobs: [],
    runTasks: [],
    summary: { running: 0, queued: 0, failed: 0 },
  });
  const [status, setStatus] = useState("all");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [selectedRunId, setSelectedRunId] = useState("");
  const [runDetail, setRunDetail] = useState<RunDetailPayload | null>(null);
  const [artifactExport, setArtifactExport] = useState<ArtifactExport | null>(null);
  const [artifactBusy, setArtifactBusy] = useState(false);
  const [skillInstall, setSkillInstall] = useState<SkillInstallResult | null>(null);
  const [skillBusy, setSkillBusy] = useState(false);
  const [templateResult, setTemplateResult] = useState<CanvasTemplateResult | null>(null);
  const [templateBusy, setTemplateBusy] = useState(false);
  const [acceptanceResult, setAcceptanceResult] = useState<AcceptanceResult | null>(null);
  const [acceptanceBusy, setAcceptanceBusy] = useState(false);
  const [styleSelection, setStyleSelection] = useState<StyleSelectionPayload | null>(null);
  const [styleBusy, setStyleBusy] = useState(false);
  const [customStyle, setCustomStyle] = useState("");
  const [specConfirmation, setSpecConfirmation] = useState<SpecConfirmationPayload | null>(null);
  const [specBusy, setSpecBusy] = useState(false);
  const [specNote, setSpecNote] = useState("");
  const specSectionsReady = specConfirmation
    ? Object.values(specConfirmation.hasSections).every(Boolean)
    : false;
  const stage5Task = runDetail?.tasks.find((task) =>
    task.nodeId.includes("rebuild_05"),
  );
  const stage4Task = runDetail?.tasks.find((task) =>
    task.nodeId.includes("rebuild_04"),
  );

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  useEffect(() => {
    setArtifactExport(null);
    setSkillInstall(null);
    setTemplateResult(null);
    setAcceptanceResult(null);
    setStyleSelection(null);
    setCustomStyle("");
    setSpecConfirmation(null);
    setSpecNote("");
  }, [selectedRunId]);

  useEffect(() => {
    if (!selectedRunId) return;
    let active = true;
    void fetch(`/api/v2/kernel/runs?runId=${encodeURIComponent(selectedRunId)}`)
      .then(async (response) => {
        const next = (await response.json().catch(() => ({}))) as RunDetailPayload & { error?: string };
        if (!response.ok) throw new Error(next.error ?? "运行详情读取失败");
        if (active) setRunDetail(next);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : "运行详情读取失败");
      });
    return () => {
      active = false;
    };
  }, [selectedRunId, payload]);

  useEffect(() => {
    const canvasId = runDetail?.run.canvasId;
    if (!canvasId) return;
    let active = true;
    void fetch(
      `/api/v2/rebuild/style-selection?canvasId=${encodeURIComponent(canvasId)}`,
    )
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json().catch(() => null)) as StyleSelectionPayload | null;
      })
      .then((next) => {
        if (!active || !next) return;
        setStyleSelection(next);
        setCustomStyle(next.selection.custom ?? "");
      })
      .catch(() => {
        /* 非七站运行或第③站还没产物：不显示风格卡 */
      });
    return () => {
      active = false;
    };
  }, [runDetail?.run.canvasId]);

  useEffect(() => {
    const canvasId = runDetail?.run.canvasId;
    if (!canvasId) return;
    let active = true;
    void fetch(
      `/api/v2/rebuild/spec-confirmation?canvasId=${encodeURIComponent(canvasId)}`,
    )
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json().catch(() => null)) as SpecConfirmationPayload | null;
      })
      .then((next) => {
        if (!active || !next) return;
        setSpecConfirmation(next);
        setSpecNote(next.note ?? "");
      })
      .catch(() => {
        /* 非七站运行或第④站还没产物：不显示确认卡 */
      });
    return () => {
      active = false;
    };
  }, [runDetail?.run.canvasId]);

  const load = useCallback(async () => {
    const query = new URLSearchParams({ workspaceId });
    if (status !== "all") query.set("status", status);
    const response = await fetch(`/api/v2/tasks?${query}`);
    const next = (await response.json().catch(() => ({}))) as TaskPayload & {
      error?: string;
    };
    if (!response.ok) throw new Error(next.error ?? "任务读取失败");
    setPayload(next);
    setError("");
  }, [status, workspaceId]);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        await fetch(
          `/api/v2/tasks/poll?workspaceId=${encodeURIComponent(workspaceId)}`,
          { method: "POST" },
        );
        if (active) await load();
      } catch (cause) {
        if (active) {
          setError(cause instanceof Error ? cause.message : "任务刷新失败");
        }
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 4_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [load, workspaceId]);

  const tasks = useMemo(
    () => [
      ...payload.jobs.map((job) => ({ ...job, taskType: "generation" as const })),
      ...payload.runs.map((run) => ({
        ...run,
        taskType: "run" as const,
        kind: "workflow",
        progress:
          run.status === "succeeded"
            ? 100
            : run.status === "running"
              ? 50
              : 0,
        provider: "XiaoLuo Runtime",
      })),
    ].sort(
      (first, second) =>
        Date.parse(second.updatedAt ?? "") - Date.parse(first.updatedAt ?? ""),
    ),
    [payload.jobs, payload.runs],
  );

  async function act(
    task: (typeof tasks)[number],
    action: "cancel" | "retry",
  ) {
    setBusy(task.id);
    try {
      const response = await fetch("/api/v2/tasks", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          type: task.taskType,
          id: task.id,
          action,
        }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "任务操作失败");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "任务操作失败");
    } finally {
      setBusy("");
    }
  }

  async function retryNode(
    runId: string,
    nodeId: string,
    options?: { includeDownstream?: boolean },
  ) {
    const busyId = `${runId}:${nodeId}`;
    setBusy(busyId);
    try {
      const response = await fetch("/api/v2/tasks", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          type: "run",
          id: runId,
          action: "retry_task",
          nodeId,
          includeDownstream: options?.includeDownstream ?? true,
        }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "节点重跑失败");
      await load();
      if (selectedRunId === runId) {
        const detail = await fetch(
          `/api/v2/kernel/runs?runId=${encodeURIComponent(runId)}`,
        )
          .then(async (next) => {
            const payload = (await next.json().catch(() => ({}))) as RunDetailPayload;
            return next.ok ? payload : null;
          })
          .catch(() => null);
        if (detail) {
          setRunDetail(detail);
          const canvasId = detail.run.canvasId;
          if (canvasId) {
            const next = await fetch(
              `/api/v2/rebuild/spec-confirmation?canvasId=${encodeURIComponent(canvasId)}`,
            )
              .then(async (res) => {
                if (!res.ok) return null;
                return (await res.json().catch(() => null)) as
                  | SpecConfirmationPayload
                  | null;
              })
              .catch(() => null);
            if (next) {
              setSpecConfirmation(next);
              setSpecNote(next.note ?? "");
            }
          }
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "节点重跑失败");
    } finally {
      setBusy("");
    }
  }

  async function exportRebuildArtifacts(canvasId: string) {
    setArtifactBusy(true);
    try {
      const response = await fetch("/api/v2/rebuild/artifacts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ canvasId }),
      });
      const result = (await response.json().catch(() => ({}))) as
        | ArtifactExport
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          "error" in result && result.error ? result.error : "产物导出失败",
        );
      }
      setArtifactExport(result as ArtifactExport);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "产物导出失败");
    } finally {
      setArtifactBusy(false);
    }
  }

  async function installRebuildSkill(canvasId: string) {
    setSkillBusy(true);
    try {
      const response = await fetch("/api/v2/rebuild/skill-package", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ canvasId, workspaceId }),
      });
      const result = (await response.json().catch(() => ({}))) as
        | SkillInstallResult
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          "error" in result && result.error ? result.error : "Skill 安装失败",
        );
      }
      setSkillInstall(result as SkillInstallResult);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Skill 安装失败");
    } finally {
      setSkillBusy(false);
    }
  }

  async function importRebuildCanvasTemplate(canvasId: string) {
    setTemplateBusy(true);
    try {
      const response = await fetch("/api/v2/rebuild/canvas-template", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ canvasId }),
      });
      const result = (await response.json().catch(() => ({}))) as
        | CanvasTemplateResult
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          "error" in result && result.error
            ? result.error
            : "画布模板导入失败",
        );
      }
      setTemplateResult(result as CanvasTemplateResult);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "画布模板导入失败");
    } finally {
      setTemplateBusy(false);
    }
  }

  async function confirmRebuildSpec(
    canvasId: string,
    decision: "confirm" | "reject",
    note = "",
  ) {
    setSpecBusy(true);
    try {
      const response = await fetch("/api/v2/rebuild/spec-confirmation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ canvasId, decision, note }),
      });
      const result = (await response.json().catch(() => ({}))) as
        | SpecConfirmationPayload
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          "error" in result && result.error ? result.error : "规格确认保存失败",
        );
      }
      setSpecConfirmation({
        ...(specConfirmation as SpecConfirmationPayload),
        decision,
        note,
        confirmedAt: new Date().toISOString(),
      });
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "规格确认保存失败");
    } finally {
      setSpecBusy(false);
    }
  }

  async function selectRebuildStyle(
    canvasId: string,
    choice: StyleChoice,
    custom = "",
  ) {
    setStyleBusy(true);
    try {
      const response = await fetch("/api/v2/rebuild/style-selection", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ canvasId, choice, custom }),
      });
      const result = (await response.json().catch(() => ({}))) as
        | StyleSelectionPayload
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          "error" in result && result.error ? result.error : "风格选择保存失败",
        );
      }
      setStyleSelection({
        ...(result as StyleSelectionPayload),
        selection: {
          choice,
          custom,
          selectedAt: new Date().toISOString(),
        },
      });
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "风格选择保存失败");
    } finally {
      setStyleBusy(false);
    }
  }

  async function runRebuildAcceptance(canvasId: string) {
    setAcceptanceBusy(true);
    try {
      const response = await fetch("/api/v2/rebuild/acceptance", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ canvasId }),
      });
      const result = (await response.json().catch(() => ({}))) as
        | AcceptanceResult
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          "error" in result && result.error ? result.error : "验收执行失败",
        );
      }
      setAcceptanceResult(result as AcceptanceResult);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "验收执行失败");
    } finally {
      setAcceptanceBusy(false);
    }
  }

  return (
    <div
      className={"task-center-backdrop" + (inline ? " is-inline" : "")}
      role="presentation"
      onMouseDown={inline ? undefined : onClose}
    >
    <section
      className={"content-view task-center" + (inline ? " task-center-inline" : " task-center-modal")}
      role="dialog"
      aria-modal={inline ? undefined : true}
      aria-label="运行与日志"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <header className="content-header">
        <div>
          <span className="eyebrow">RUNTIME · GENERATION JOBS</span>
          <h1>运行与日志</h1>
          <p>异步视频和工作流在关闭页面后继续运行，状态完全来自服务端。</p>
        </div>
        <div className="task-center-header-actions">
          <button type="button" className="secondary-button" onClick={() => void load()}>
            <RefreshCcw size={15} /> 刷新
          </button>
          <button
            type="button"
            className="task-center-close"
            aria-label="关闭运行与日志"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
      </header>

      <div className="task-summary">
        <div><b>{payload.summary.running}</b><span>执行中</span></div>
        <div><b>{payload.summary.queued}</b><span>排队中</span></div>
        <div><b>{payload.summary.failed}</b><span>需要处理</span></div>
        <label>
          状态
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="all">全部</option>
            <option value="running">执行中</option>
            <option value="queued">排队中</option>
            <option value="failed">失败</option>
            <option value="succeeded">已完成</option>
            <option value="canceled">已取消</option>
          </select>
        </label>
      </div>

      {error && <div className="file-system-error" role="alert">{error}</div>}
      <div className="task-list">
        {runDetail && (() => {
          const graph = JSON.parse(runDetail.run.graphJson) as {
            nodes: Array<{ id: string; title: string; kind: string }>;
            edges: Array<{ id: string; source: string; target: string }>;
          };
          const taskByNode = new Map(runDetail.tasks.map((task) => [task.nodeId, task]));
          const isRebuild = graph.nodes.some((node) =>
            node.id.startsWith("planned_rebuild_"),
          );
          const canExport =
            isRebuild &&
            runDetail.run.status === "succeeded" &&
            Boolean(runDetail.run.canvasId);
          return (
            <section className="run-detail-page" aria-label="独立运行详情">
              <header>
                <div>
                  <span className="eyebrow">RUN DETAIL · DAG · EVENT LOG</span>
                  <h2>运行 {runDetail.run.id.slice(0, 18)}</h2>
                  <p>
                    {runDetail.run.startedAt ? new Date(runDetail.run.startedAt).toLocaleString("zh-CN") : "尚未开始"}
                    {" → "}
                    {runDetail.run.completedAt ? new Date(runDetail.run.completedAt).toLocaleString("zh-CN") : "进行中"}
                  </p>
                </div>
                <div className="run-detail-actions">
                  {canExport && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={acceptanceBusy}
                      onClick={() =>
                        void runRebuildAcceptance(
                          runDetail.run.canvasId ?? "",
                        )
                      }
                    >
                      <ShieldCheck size={15} />
                      {acceptanceBusy
                        ? "验收中…"
                        : acceptanceResult
                          ? `验收 ${acceptanceResult.status}`
                          : "跑第⑥站验收"}
                    </button>
                  )}
                  {canExport && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={artifactBusy}
                      onClick={() =>
                        void exportRebuildArtifacts(runDetail.run.canvasId ?? "")
                      }
                    >
                      <FolderDown size={15} />
                      {artifactBusy ? "导出中…" : "导出七站产物"}
                    </button>
                  )}
                  {canExport && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={skillBusy}
                      onClick={() =>
                        void installRebuildSkill(runDetail.run.canvasId ?? "")
                      }
                    >
                      <Package size={15} />
                      {skillBusy
                        ? "安装中…"
                        : skillInstall
                          ? "Skill 已安装"
                          : "安装为 Skill"}
                    </button>
                  )}
                  {canExport && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={templateBusy}
                      onClick={() =>
                        void importRebuildCanvasTemplate(
                          runDetail.run.canvasId ?? "",
                        )
                      }
                    >
                      <LayoutTemplate size={15} />
                      {templateBusy
                        ? "导入中…"
                        : templateResult
                          ? "适配画布已生成"
                          : "导入适配画布"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRunId("");
                      setRunDetail(null);
                    }}
                  >
                    关闭详情
                  </button>
                </div>
              </header>
              {artifactExport && (
                <div className="run-artifacts" role="status">
                  <b>已导出 {artifactExport.stages.length} 站</b>
                  <code>{artifactExport.dir}</code>
                  <div className="run-artifact-list">
                    {artifactExport.stages.map((stage) => (
                      <span key={stage.stage}>
                        {stage.stage}. {stage.title}
                        <small>{stage.file ?? "—"}</small>
                      </span>
                    ))}
                  </div>
                  {artifactExport.assets && (
                    <small>
                      已写入资产中心 {artifactExport.assets.length} 个文件
                    </small>
                  )}
                </div>
              )}
              {skillInstall && (
                <div className="run-artifacts" role="status">
                  <b>
                    {skillInstall.alreadyInstalled ? "Skill 已存在" : "已安装 Skill"}：{" "}
                    {skillInstall.name}
                  </b>
                  <code>{skillInstall.packageId}</code>
                  <small>{skillInstall.capabilityKey}</small>
                  {skillInstall.stepCapabilities ? (
                    <small>
                      已拆出 {skillInstall.stepCapabilities} 个单步骤能力，
                      导入画布时按步骤绑定。
                    </small>
                  ) : null}
                </div>
              )}
              {templateResult && (
                <div className="run-artifacts" role="status">
                  <b>
                    已生成适配画布《{templateResult.title}》：
                    {templateResult.nodes} 节点 / {templateResult.edges} 边
                  </b>
                  <code>{templateResult.canvasId}</code>
                  <small>
                    {templateResult.unbound.length} 个能力待绑定 ·
                    来源 {templateResult.templateId}
                  </small>
                  {templateResult.stepCapabilities ? (
                    <small>
                      {templateResult.stepCapabilities} 个 skill 步骤已绑定独立能力，
                      不再共用整包 Skill。
                    </small>
                  ) : null}
                  {templateResult.defaultModelId && (
                    <small>
                      已为模板节点预填模型，导入后可直接运行；需要换模型可在画布节点上改。
                    </small>
                  )}
                </div>
              )}
              {acceptanceResult && (
                <div className="run-artifacts" role="status">
                  <b>
                    验收 {acceptanceResult.status}：{acceptanceResult.conclusion}
                  </b>
                  {acceptanceResult.tests && (
                    <small>
                      行为单测 {acceptanceResult.tests.pass} 通过 /
                      {acceptanceResult.tests.fail} 失败 ·
                      exit {acceptanceResult.tests.exitCode}
                    </small>
                  )}
                  <div className="run-artifact-list">
                    {acceptanceResult.checks
                      .filter((check) => check.status !== "passed")
                      .slice(0, 6)
                      .map((check) => (
                        <span key={check.id}>
                          {check.label}
                          <small>
                            {check.status} · {check.detail}
                          </small>
                        </span>
                      ))}
                  </div>
                  {(() => {
                    const diffAsset = acceptanceResult.assets.find((asset) =>
                      /diff-.*\.png$/i.test(asset.name),
                    );
                    return diffAsset ? (
                      <a
                        className="run-diff"
                        href={`/api/v2/files/content?assetId=${encodeURIComponent(diffAsset.id)}&version=1`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <img
                          src={`/api/v2/files/content?assetId=${encodeURIComponent(diffAsset.id)}&version=1`}
                          alt="截图像素差异图"
                        />
                        <small>红色为差异像素 · 点击查看原图</small>
                      </a>
                    ) : null;
                  })()}
                  <small>
                    已写入资产中心 {acceptanceResult.assets.length} 个文件
                  </small>
                </div>
              )}
              {styleSelection && styleSelection.options.length > 0 && (
                <div className="run-style-select" aria-label="第③站风格选择">
                  <header>
                    <div>
                      <h3>第③站风格选择</h3>
                      <p>
                        先看文字方案。选 1 或 2 直接采用；选 3 在下面写你想要的感觉；没选默认方案一。
                      </p>
                    </div>
                    {styleSelection.selection.choice && (
                      <span className="style-selected-badge">
                        已选 {styleSelection.selection.choice}
                        {styleSelection.selection.choice === "3" ? " · 自定义" : ""}
                      </span>
                    )}
                  </header>
                  <div className="style-choice-grid">
                    {styleSelection.options
                      .filter((option) => option.id !== "3")
                      .map((option) => (
                        <button
                          type="button"
                          key={option.id}
                          className={
                            "style-choice-card" +
                            (styleSelection.selection.choice === option.id
                              ? " is-selected"
                              : "")
                          }
                          disabled={styleBusy}
                          onClick={() =>
                            void selectRebuildStyle(
                              styleSelection.canvasId,
                              option.id,
                            )
                          }
                        >
                          <b>{option.id === "1" ? "1 · 方案一" : "2 · 方案二"}</b>
                          <strong>{option.title}</strong>
                          <span>{option.body || "第③站未返回该方案文字"}</span>
                          <em>
                            {styleSelection.selection.choice === option.id
                              ? "已采用"
                              : "点击采用"}
                          </em>
                        </button>
                      ))}
                    <div
                      className={
                        "style-choice-card style-choice-custom" +
                        (styleSelection.selection.choice === "3" ? " is-selected" : "")
                      }
                    >
                      <b>3 · 自定义</b>
                      <strong>你定一个风格</strong>
                      <span>
                        {styleSelection.options.find((option) => option.id === "3")?.body ||
                          "写清你想要的感觉，例如“冷灰极简、细字重、低对比”。"}
                      </span>
                      <textarea
                        value={customStyle}
                        onChange={(event) => setCustomStyle(event.target.value)}
                        placeholder="例：暖白底、深墨绿点缀、圆角 8px、标题用衬线体"
                        rows={3}
                      />
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={styleBusy || customStyle.trim().length < 4}
                        onClick={() =>
                          void selectRebuildStyle(
                            styleSelection.canvasId,
                            "3",
                            customStyle.trim(),
                          )
                        }
                      >
                        {styleBusy ? "保存中…" : "用这个风格"}
                      </button>
                    </div>
                  </div>
                  <small>
                    选择会写进第③站产物和画布参数；重跑第④站后，规格、代码和验收都按这个风格走。
                  </small>
                </div>
              )}
              {specConfirmation && (
                <div className="run-spec-confirm" aria-label="第④站规格确认">
                  <header>
                    <div>
                      <h3>第④站规格确认</h3>
                      <p>
                        确认后第⑤站才能开始重开发；退回修改必须写原因。
                      </p>
                    </div>
                    <span
                      className={
                        "spec-confirm-badge" +
                        (specConfirmation.decision === "confirm"
                          ? " is-confirm"
                          : specConfirmation.decision === "reject"
                            ? " is-reject"
                            : "")
                      }
                    >
                      {specConfirmation.decision === "confirm"
                        ? "已确认"
                        : specConfirmation.decision === "reject"
                          ? "已退回"
                          : "未确认"}
                    </span>
                  </header>
                  <div className="spec-confirm-sections">
                    {[
                      ["style", "风格选择"],
                      ["cases", "行为用例"],
                      ["adapter", "宿主适配契约"],
                      ["baseline", "截图基线"],
                    ].map(([key, label]) => (
                      <span
                        key={key}
                        className={
                          specConfirmation.hasSections[
                            key as keyof SpecConfirmationPayload["hasSections"]
                          ]
                            ? "is-ok"
                            : "is-missing"
                        }
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                  <textarea
                    value={specNote}
                    onChange={(event) => setSpecNote(event.target.value)}
                    placeholder="退回原因或确认备注（退回时必填）"
                    rows={2}
                  />
                  <div className="spec-confirm-actions">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={specBusy || !specSectionsReady}
                      onClick={() =>
                        void confirmRebuildSpec(
                          specConfirmation.canvasId,
                          "confirm",
                          specNote.trim(),
                        )
                      }
                    >
                      {specBusy ? "保存中…" : "确认规格，允许第⑤站"}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={specBusy || specNote.trim().length < 4}
                      onClick={() =>
                        void confirmRebuildSpec(
                          specConfirmation.canvasId,
                          "reject",
                          specNote.trim(),
                        )
                      }
                    >
                      退回修改
                    </button>
                  </div>
                  {(specConfirmation.decision !== "confirm" ||
                    !specSectionsReady) && (
                    <div className="spec-confirm-rerun">
                      {stage4Task && runDetail && (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={
                            stage4Task.status === "running" ||
                            busy === `${runDetail.run.id}:${stage4Task.nodeId}`
                          }
                          onClick={() =>
                            void retryNode(runDetail.run.id, stage4Task.nodeId, {
                              includeDownstream: false,
                            })
                          }
                        >
                          {stage4Task.status === "running"
                            ? "第④站运行中…"
                            : "只重跑第④站"}
                        </button>
                      )}
                      <small className="spec-confirm-hint">
                        {specConfirmation.decision === "reject"
                          ? "已退回，按备注修改后只重跑第④站。"
                          : !specSectionsReady
                            ? "四个章节缺一不可；缺章节时先重跑第④站，不能直接签字确认。"
                            : ""}
                        {stage4Task
                          ? "该按钮只重跑第④站，不会连带触发第⑤站。"
                          : ""}
                      </small>
                    </div>
                  )}
                  {specConfirmation.decision === "confirm" &&
                    stage5Task &&
                    runDetail && (
                      <div className="spec-confirm-rerun">
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={
                            stage5Task.status === "running" ||
                            busy === `${runDetail.run.id}:${stage5Task.nodeId}`
                          }
                          onClick={() =>
                            void retryNode(runDetail.run.id, stage5Task.nodeId)
                          }
                        >
                          {stage5Task.status === "running"
                            ? "第⑤站运行中…"
                            : "重跑第⑤站"}
                        </button>
                        <small>
                          确认已记录。点这个按钮才会真正开始写代码，不会自动扣费。
                        </small>
                      </div>
                    )}
                </div>
              )}
              <div className="run-detail-grid">
                <div className="run-dag">
                  <h3>DAG 节点与依赖</h3>
                  {graph.nodes.map((node) => {
                    const task = taskByNode.get(node.id);
                    const upstream = graph.edges.filter((edge) => edge.target === node.id);
                    return (
                      <article key={node.id} className={`run-node status-${task?.status ?? "queued"}`}>
                        <b>{node.title}</b>
                        <small>{node.kind} · {statusLabels[task?.status ?? "queued"] ?? task?.status}</small>
                        <span>上游：{upstream.length ? upstream.map((edge) => edge.source).join("、") : "无"}</span>
                        <span>尝试：{task?.attempt ?? 0}/{task?.maxAttempts ?? 0}</span>
                        {task?.error && <code>{task.error}</code>}
                      </article>
                    );
                  })}
                </div>
                <div className="run-event-log">
                  <h3>事件与错误链</h3>
                  {runDetail.events.map((event) => (
                    <article key={event.id}>
                      <time>{new Date(event.createdAt).toLocaleString("zh-CN")}</time>
                      <b>{event.eventType}</b>
                      <small>{event.nodeId ?? "RUN"}</small>
                      <code>{event.payloadJson}</code>
                    </article>
                  ))}
                </div>
              </div>
            </section>
          );
        })()}
        {tasks.map((task) => {
          const active = ["queued", "submitted", "running"].includes(task.status);
          const generationTask = task.taskType === "generation" ? task : null;
          return (
            <article
              key={`${task.taskType}-${task.id}`}
              className="task-card"
              onDoubleClick={() => {
                if (task.taskType === "run") setSelectedRunId(task.id);
              }}
            >
              <span className={`task-icon kind-${task.kind}`}>
                {task.kind === "video" ? <Clapperboard size={19} /> : <LoaderCircle size={19} />}
              </span>
              <div className="task-copy">
                <div>
                  <strong>
                    {task.kind === "video" ? "异步视频生成" : "工作流运行"}
                  </strong>
                  <em className={`status-${task.status}`}>
                    {statusLabels[task.status] ?? task.status}
                  </em>
                </div>
                <p>{task.provider}{generationTask?.providerStatus ? ` · ${generationTask.providerStatus}` : ""}</p>
                <div className="task-progress">
                  <span style={{ width: `${Math.max(0, Math.min(100, task.progress))}%` }} />
                </div>
                <small>
                  {task.progress}% · {generationTask?.nodeId ? `节点 ${generationTask.nodeId}` : `任务 ${task.id.slice(0, 12)}`}
                  {generationTask?.pollCount ? ` · 已轮询 ${generationTask.pollCount} 次` : ""}
                </small>
                {task.error && <code>{task.error}</code>}
                {task.taskType === "run" && (
                  <details className="run-task-details">
                    <summary>
                      节点执行详情（
                      {payload.runTasks.filter((item) => item.runId === task.id).length}
                      ）
                    </summary>
                    {payload.runTasks
                      .filter((item) => item.runId === task.id)
                      .map((item) => (
                        <div key={item.id}>
                          <span>
                            <b>{item.nodeId}</b>
                            <small>
                              {statusLabels[item.status] ?? item.status} · 尝试{" "}
                              {item.attempt}/{item.maxAttempts}
                            </small>
                          </span>
                          <time>
                            {item.startedAt
                              ? new Date(item.startedAt).toLocaleTimeString("zh-CN")
                              : "未开始"}
                            {" → "}
                            {item.completedAt
                              ? new Date(item.completedAt).toLocaleTimeString("zh-CN")
                              : "进行中"}
                          </time>
                          {["failed", "succeeded"].includes(item.status) && (
                            <button
                              type="button"
                              disabled={busy === `${task.id}:${item.nodeId}`}
                              onClick={() => void retryNode(task.id, item.nodeId)}
                            >
                              <RotateCcw size={12} />
                              {item.status === "failed" ? "重试节点" : "重跑下游"}
                            </button>
                          )}
                          {item.error && <code>{item.error}</code>}
                        </div>
                      ))}
                  </details>
                )}
                {task.taskType === "run" && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setSelectedRunId(task.id)}
                  >
                    查看完整 DAG、事件与日志
                  </button>
                )}
              </div>
              <div className="task-actions">
                {active && (
                  <button type="button" disabled={busy === task.id} onClick={() => void act(task, "cancel")}>
                    <Square size={13} /> 取消
                  </button>
                )}
                {task.status === "failed" && (
                  <button type="button" disabled={busy === task.id} onClick={() => void act(task, "retry")}>
                    <RotateCcw size={13} /> 重试
                  </button>
                )}
              </div>
            </article>
          );
        })}
        {!tasks.length && <div className="empty-state"><h2>暂无任务</h2><p>画布运行和异步视频任务会出现在这里。</p></div>}
      </div>
    </section>
    </div>
  );
}
