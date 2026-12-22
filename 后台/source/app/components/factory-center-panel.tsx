"use client";

import {
  AppWindow,
  Blocks,
  Bot,
  Boxes,
  CheckCircle2,
  ChevronDown,
  Clock3,
  ExternalLink,
  GitBranch,
  KeyRound,
  Loader2,
  PackageCheck,
  Rocket,
  RotateCcw,
  ShieldCheck,
  WandSparkles,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAppDialog } from "./app-dialog";
import type { FactoryKind, FactoryRun, FactoryStageKey } from "../lib/factory-contract";

interface FactoryListItem {
  id: string;
  factoryKey: string;
  kind: FactoryKind;
  name: string;
  status: FactoryRun["status"];
  createdAt: string;
  updatedAt: string;
  stage: FactoryStageKey | null;
  signature: string | null;
  publish: FactoryRun["publish"] | null;
  error: string | null;
}

interface FactoryOverview {
  workspaceId: string;
  pipeline: Array<{ key: string; title: string; description: string }>;
  kinds: FactoryKind[];
  counts: {
    total: number;
    building: number;
    awaitingApproval: number;
    published: number;
    failed: number;
  };
  runs: FactoryListItem[];
}

const KIND_META: Array<{
  key: FactoryKind;
  label: string;
  short: string;
  hint: string;
  icon: typeof Bot;
}> = [
  {
    key: "agent",
    label: "Agent Factory",
    short: "Agent",
    hint: "职责、指令、能力绑定与验收",
    icon: Bot,
  },
  {
    key: "skill",
    label: "Skill Factory",
    short: "Skill",
    hint: "专业方法、Schema 与执行规则",
    icon: Blocks,
  },
  {
    key: "plugin",
    label: "Plugin Factory",
    short: "Plugin",
    hint: "外部能力、Tool 节点与权限",
    icon: Boxes,
  },
  {
    key: "app",
    label: "App Factory",
    short: "App",
    hint: "UI、数据隔离、AppAPI 与事件",
    icon: AppWindow,
  },
  {
    key: "workflow",
    label: "Workflow Factory",
    short: "Workflow",
    hint: "步骤、检查点、重试与门禁",
    icon: GitBranch,
  },
];

const STAGE_ORDER: FactoryStageKey[] = [
  "spec",
  "scaffold",
  "build",
  "test",
  "security",
  "approval",
  "signature",
  "publish",
];

const STAGE_LABEL: Record<FactoryStageKey, string> = {
  spec: "生成规格",
  scaffold: "生成骨架",
  build: "隔离构建",
  test: "测试门禁",
  security: "安全扫描",
  approval: "人工审批",
  signature: "工厂签名",
  publish: "发布",
};

function statusLabel(status: FactoryRun["status"]) {
  const labels: Record<FactoryRun["status"], string> = {
    building: "构建中",
    awaiting_approval: "待审批",
    approved: "已审批",
    published: "已发布",
    failed: "失败",
    rolled_back: "已回滚",
  };
  return labels[status];
}

function statusClass(status: FactoryRun["status"]) {
  if (status === "published") return "is-good";
  if (status === "failed" || status === "rolled_back") return "is-bad";
  if (status === "building") return "is-wait";
  return "is-warn";
}

function stageClass(status: "pending" | "running" | "passed" | "failed") {
  return `is-${status}`;
}

/** 去掉内部里程碑代号（L5 / P6 等），界面只展示能力名称本身 */
function withoutMilestoneCodes(value: string) {
  return (
    value
      .replace(/\b(?:L\d+(?:\.\d+)?|P\d+(?:\.\d+)?)\b\s*/gi, "")
      .replace(/([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trim() || value
  );
}

function timeLabel(value: string) {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function kindMeta(kind: FactoryKind) {
  return KIND_META.find((item) => item.key === kind) ?? KIND_META[0];
}

export function FactoryCenterPanel({
  workspaceId,
  onPublished,
}: {
  workspaceId: string;
  onPublished?: () => void;
}) {
  const dialog = useAppDialog();
  const [overview, setOverview] = useState<FactoryOverview | null>(null);
  const [kind, setKind] = useState<FactoryKind>("agent");
  const [brief, setBrief] = useState("");
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<FactoryRun | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const [showManifest, setShowManifest] = useState(false);
  const [showStages, setShowStages] = useState(false);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    const response = await fetch(
      `/api/v2/factory?workspaceId=${encodeURIComponent(workspaceId)}`,
      { cache: "no-store" },
    );
    const payload = (await response.json()) as FactoryOverview & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? "Factory 读取失败");
    setOverview(payload);
    setSelectedId((current) => current || payload.runs[0]?.id || "");
  }, [workspaceId]);

  const loadDetail = useCallback(
    async (id: string) => {
      if (!workspaceId || !id) return;
      setLoadingDetail(true);
      try {
        const response = await fetch(
          `/api/v2/factory/${encodeURIComponent(id)}/action?workspaceId=${encodeURIComponent(workspaceId)}`,
          { cache: "no-store" },
        );
        const payload = (await response.json()) as { run?: FactoryRun; error?: string };
        if (!response.ok || !payload.run) {
          throw new Error(payload.error ?? "Factory 运行读取失败");
        }
        setDetail(payload.run);
      } catch (nextError) {
        setError(nextError instanceof Error ? nextError.message : "Factory 运行读取失败");
      } finally {
        setLoadingDetail(false);
      }
    },
    [workspaceId],
  );

  useEffect(() => {
    void load().catch((nextError) => {
      setError(nextError instanceof Error ? nextError.message : "Factory 读取失败");
    });
  }, [load]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  async function createRun() {
    const text = brief.trim();
    if (!text) {
      setError("先描述要创建什么");
      return;
    }
    setCreating(true);
    setError("");
    try {
      const response = await fetch("/api/v2/factory", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, kind, brief: text }),
      });
      const payload = (await response.json()) as {
        run?: FactoryRun;
        error?: string;
      };
      if (!response.ok && !payload.run) {
        throw new Error(payload.error ?? "Factory 创建失败");
      }
      if (payload.run) {
        setDetail(payload.run);
        setSelectedId(payload.run.id);
        if (payload.run.status === "failed") {
          setError(payload.run.error ?? "Factory 构建失败");
        } else {
          setBrief("");
        }
      }
      await load();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Factory 创建失败");
    } finally {
      setCreating(false);
    }
  }

  async function runAction(
    nextAction: "rerun" | "approve" | "publish" | "rollback",
  ) {
    if (!detail) return;
    if (nextAction === "publish") {
      const confirmed = await dialog.confirm(
        `发布 ${detail.spec.name} 会写入 Registry 并立即生效，继续？`,
        { title: "发布工厂产物", confirmText: "发布", tone: "warning" },
      );
      if (!confirmed) return;
    }
    if (nextAction === "rollback") {
      const confirmed = await dialog.confirm(
        `回滚 ${detail.spec.name} 会停用当前版本并恢复上一版（如有），继续？`,
        { title: "回滚工厂产物", confirmText: "回滚", tone: "danger" },
      );
      if (!confirmed) return;
    }
    setAction(nextAction);
    setError("");
    try {
      const response = await fetch(
        `/api/v2/factory/${encodeURIComponent(detail.id)}/action`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspaceId, action: nextAction }),
        },
      );
      const payload = (await response.json()) as { run?: FactoryRun; error?: string };
      if (!response.ok || !payload.run) {
        throw new Error(payload.error ?? "Factory 操作失败");
      }
      setDetail(payload.run);
      if (payload.run.error) setError(payload.run.error);
      await load();
      if (nextAction === "publish" && payload.run.status === "published") {
        onPublished?.();
      }
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Factory 操作失败");
    } finally {
      setAction("");
    }
  }

  const stats = overview?.counts ?? {
    total: 0,
    building: 0,
    awaitingApproval: 0,
    published: 0,
    failed: 0,
  };
  const selectedMeta = detail ? kindMeta(detail.kind) : null;
  const SelectedIcon = selectedMeta?.icon;
  const selectedStage = detail
    ? detail.stages.find((item) => item.status === "running")?.key ??
      [...detail.stages].reverse().find((item) => item.status === "passed")?.key
    : null;
  const passedStageCount = detail
    ? detail.stages.filter((item) => item.status === "passed").length
    : 0;
  const canApprove = detail?.status === "awaiting_approval";
  const canPublish = detail?.status === "approved";
  const canRollback = detail?.status === "published";
  const canRerun = detail?.status === "failed";
  const securityWarnings =
    detail?.security?.issues.filter((issue) => !issue.toLowerCase().startsWith("info:")) ?? [];
  const securityNotes =
    detail?.security?.issues.filter((issue) => issue.toLowerCase().startsWith("info:")) ?? [];
  const appHref =
    detail?.kind === "app" && detail.publish?.appId
      ? `/apps/reference-review?workspaceId=${encodeURIComponent(workspaceId)}&appId=${encodeURIComponent(detail.publish.appId)}`
      : null;
  const effectivePermissions =
    detail?.kind === "app"
      ? detail.appManifest?.permissions ?? []
      : detail?.manifest?.permissions ?? [];

  const sortedRuns = useMemo(() => overview?.runs ?? [], [overview]);

  if (!workspaceId) {
    return <div className="factory-empty">Factory 需要工作区上下文</div>;
  }

  return (
    <section className="factory-console" id="factory-console">
      <header className="factory-head">
        <div>
          <span className="eyebrow">CREATION FACTORY</span>
          <h2>创建工厂</h2>
          <p>自然语言 → 规格 → 隔离构建 → 测试门禁 → 审批签名 → 发布可回滚。</p>
        </div>
        <span className="factory-live"><i />已接入 Registry</span>
      </header>

      <div className="factory-metrics">
        <article><small>运行</small><b>{stats.total}</b><em>全部</em></article>
        <article><small>构建中</small><b>{stats.building}</b><em>隔离环境</em></article>
        <article><small>待审批</small><b>{stats.awaitingApproval}</b><em>需人工确认</em></article>
        <article><small>已发布</small><b>{stats.published}</b><em>可回滚</em></article>
        <article><small>失败</small><b>{stats.failed}</b><em>已隔离</em></article>
      </div>

      <div className="factory-create">
        <div className="factory-kinds" role="tablist" aria-label="工厂类型">
          {KIND_META.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={kind === item.key}
                className={kind === item.key ? "is-active" : ""}
                onClick={() => setKind(item.key)}
                title={item.hint}
              >
                <Icon size={15} />
                <span>{item.short}</span>
              </button>
            );
          })}
        </div>
        <div className="factory-brief">
          <textarea
            value={brief}
            onChange={(event) => setBrief(event.target.value)}
            placeholder={`用一句话描述要创建的 ${kindMeta(kind).short}，例如：${kindMeta(kind).hint}。可以补充输入、输出、权限边界和验收标准。`}
            rows={3}
          />
          <div className="factory-brief-actions">
            <span>{kindMeta(kind).label} · 需求会先生成规格，再进入隔离构建</span>
            <button type="button" disabled={creating} onClick={() => void createRun()}>
              {creating ? <Loader2 className="spin" size={15} /> : <WandSparkles size={15} />}
              {creating ? "正在隔离构建…" : "生成并构建"}
            </button>
          </div>
        </div>
      </div>

      {error && <div className="factory-error"><XCircle size={16} /><span>{error}</span></div>}

      <div className="factory-workbench">
        <aside className="factory-runs">
          <header><b>工厂运行</b><span>{sortedRuns.length}</span></header>
          {sortedRuns.length === 0 ? (
            <div className="factory-empty">还没有运行。先在上面描述一个组件。</div>
          ) : (
            sortedRuns.map((item) => {
              const meta = kindMeta(item.kind);
              const Icon = meta.icon;
              return (
                <button
                  type="button"
                  key={item.id}
                  className={selectedId === item.id ? "factory-run is-active" : "factory-run"}
                  onClick={() => setSelectedId(item.id)}
                >
                  <span className="factory-run-icon"><Icon size={15} /></span>
                  <span className="factory-run-copy">
                    <b>{withoutMilestoneCodes(item.name)}</b>
                    <small>{meta.short} · {item.stage ? STAGE_LABEL[item.stage] : "—"} · {timeLabel(item.createdAt)}</small>
                  </span>
                  <em className={statusClass(item.status)}>{statusLabel(item.status)}</em>
                </button>
              );
            })
          )}
        </aside>

        <div className="factory-detail">
          {!detail ? (
            <div className="factory-empty">{loadingDetail ? "读取运行…" : "选择一条运行查看流水线"}</div>
          ) : (
            <>
              <header className="factory-detail-head">
                <div>
                  <span className="factory-detail-kind">
                    {SelectedIcon && <SelectedIcon size={14} />}
                    {selectedMeta?.short}
                  </span>
                  <h3>{withoutMilestoneCodes(detail.spec.name)}</h3>
                  <p>{withoutMilestoneCodes(detail.spec.goal)}</p>
                </div>
                <div className="factory-detail-status">
                  <em className={statusClass(detail.status)}>{statusLabel(detail.status)}</em>
                  {detail.signature && (
                    <span title={detail.signature.digest}>
                      <KeyRound size={13} /> {detail.signature.digest.slice(0, 10)}…
                    </span>
                  )}
                </div>
              </header>

              <button
                type="button"
                className="factory-stage-toggle"
                aria-expanded={showStages}
                onClick={() => setShowStages((value) => !value)}
              >
                <span>构建门禁</span>
                <b>{passedStageCount}/{detail.stages.length}</b>
                <span>通过</span>
                <ChevronDown size={14} className={showStages ? "is-open" : ""} />
                <em>{showStages ? "收起明细" : "查看明细"}</em>
              </button>

              {showStages && (
                <div className="factory-stage-rail">
                  {STAGE_ORDER.map((key) => {
                    const item = detail.stages.find((stage) => stage.key === key);
                    if (!item) return null;
                    return (
                      <div
                        key={key}
                        className={`factory-stage ${stageClass(item.status)} ${selectedStage === key ? "is-current" : ""}`}
                        title={item.detail ?? item.description}
                      >
                        <span className="factory-stage-dot">
                          {item.status === "passed" ? (
                            <CheckCircle2 size={13} />
                          ) : item.status === "failed" ? (
                            <XCircle size={13} />
                          ) : item.status === "running" ? (
                            <Loader2 className="spin" size={13} />
                          ) : (
                            <Clock3 size={13} />
                          )}
                        </span>
                        <b>{item.title}</b>
                        <small>{item.status === "passed" ? "通过" : item.status === "failed" ? "失败" : item.status === "running" ? "执行中" : "待执行"}</small>
                      </div>
                    );
                  })}
                </div>
              )}

              {detail.publish && (
                <div className="factory-publish-strip">
                  <PackageCheck size={16} />
                  <span title={detail.publish.packageKey}>
                    已发布 <b>{detail.publish.version}</b>
                  </span>
                  {appHref && (
                    <a href={appHref} target="_blank" rel="noreferrer">
                      打开 App <ExternalLink size={13} />
                    </a>
                  )}
                </div>
              )}

              <div className="factory-detail-grid">
                <section className="factory-panel">
                  <header><b>测试门禁</b><span>{detail.tests.filter((test) => test.passed).length}/{detail.tests.length}</span></header>
                  {detail.tests.length === 0 ? (
                    <p className="factory-muted">尚未执行</p>
                  ) : (
                    detail.tests.map((test) => (
                      <div key={test.name} className="factory-test">
                        {test.passed ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                        <b>{test.name}</b>
                        <small>{test.detail}</small>
                      </div>
                    ))
                  )}
                </section>

                <section className="factory-panel">
                  <header><b>安全与权限</b><ShieldCheck size={14} /></header>
                  {detail.security ? (
                    <>
                      <div className="factory-security-row">
                        <span className={detail.security.passed ? "is-good" : "is-bad"}>
                          {detail.security.passed ? "通过" : "未通过"}
                        </span>
                        <small>riskScore {detail.security.score}</small>
                      </div>
                      {securityWarnings.length === 0 ? (
                        <p className="factory-muted">没有高风险声明</p>
                      ) : (
                        securityWarnings.slice(0, 5).map((issue) => (
                          <p key={issue} className="factory-security-issue">{issue}</p>
                        ))
                      )}
                      {securityNotes.slice(0, 2).map((issue) => (
                        <p key={issue} className="factory-security-note">{issue.replace(/^info:\s*/i, "")}</p>
                      ))}
                    </>
                  ) : (
                    <p className="factory-muted">尚未扫描</p>
                  )}
                  <div className="factory-permissions">
                    <small>权限</small>
                    <span>{effectivePermissions.join(" · ") || "无"}</span>
                  </div>
                </section>
              </div>

              {detail.error && <div className="factory-error"><XCircle size={16} /><span>{detail.error}</span></div>}

              <div className="factory-detail-actions">
                {canRerun && (
                  <button type="button" disabled={Boolean(action)} onClick={() => void runAction("rerun")}>
                    {action === "rerun" ? <Loader2 className="spin" size={14} /> : <RotateCcw size={14} />}
                    重新构建
                  </button>
                )}
                {canApprove && (
                  <button type="button" className="is-primary" disabled={Boolean(action)} onClick={() => void runAction("approve")}>
                    {action === "approve" ? <Loader2 className="spin" size={14} /> : <ShieldCheck size={14} />}
                    审批通过
                  </button>
                )}
                {canPublish && (
                  <button type="button" className="is-primary" disabled={Boolean(action)} onClick={() => void runAction("publish")}>
                    {action === "publish" ? <Loader2 className="spin" size={14} /> : <Rocket size={14} />}
                    签名并发布
                  </button>
                )}
                {canRollback && (
                  <button type="button" className="is-danger" disabled={Boolean(action)} onClick={() => void runAction("rollback")}>
                    {action === "rollback" ? <Loader2 className="spin" size={14} /> : <RotateCcw size={14} />}
                    回滚
                  </button>
                )}
                {!canRerun && !canApprove && !canPublish && !canRollback && (
                  <span className="factory-muted">
                    {detail.status === "building" ? "流水线执行中" : "没有可执行动作"}
                  </span>
                )}
                <button type="button" className="factory-manifest-toggle" onClick={() => setShowManifest((value) => !value)}>
                  {showManifest ? "收起 Manifest" : "查看 Manifest"}
                </button>
              </div>

              {showManifest && (
                <pre className="factory-manifest">{JSON.stringify(detail.manifest, null, 2)}</pre>
              )}
            </>
          )}
        </div>
      </div>

      {overview && overview.pipeline.length > 0 && (
        <footer className="factory-pipeline-legend">
          {overview.pipeline.map((step, index) => (
            <span key={step.key}>
              <i>{index + 1}</i>
              {step.title}
            </span>
          ))}
        </footer>
      )}
    </section>
  );
}
