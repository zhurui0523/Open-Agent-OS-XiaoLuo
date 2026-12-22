/**
 * L1 独立 Result Evaluator
 *
 * 执行器只负责产出；这里独立读取 run、task、graph，按结果契约判定是否通过。
 * 评估结果写 run 事件，并作为 run 进入 succeeded/failed 的门禁。
 */

import { and, eq } from "drizzle-orm";
import { getDb } from "../../db";
import { kernelRuns, kernelTasks, runEvents } from "../../db/schema";
import { pickWorkspaceTextModel } from "./text-model";
import { roleForNode } from "./node-role";
import { mysqlNow } from "./mysql";
import { executeModel } from "./kernel-executors";
import { checkWishDeterministically, collectDeliverableFacts } from "./wish-checks";
import { evaluateAcceptanceContract } from "./result-acceptance";
import { auditWorkspaceMediaVisuals } from "./media-quality-audit-server";
import {
  collectMediaVisualFailures,
  formatMediaVisualAuditSummary,
  type MediaVisualAuditResult,
} from "./media-quality-audit";
import type { CanvasNode, WishSpec } from "../types";

export interface ResultEvaluationIssue {
  code: string;
  message: string;
  nodeId?: string;
  severity: "error" | "warning";
}

export interface ResultEvaluation {
  runId: string;
  passed: boolean;
  score: number;
  checks: Array<{
    name: string;
    passed: boolean;
    detail: string;
  }>;
  issues: ResultEvaluationIssue[];
  /** 愿望单语义验收结果（无愿望单/无验收标准时缺省） */
  wish?: {
    goal: string;
    total: number;
    passed: number;
    failed: Array<{
      id: string;
      text: string;
      reason: string;
      via?: "deterministic" | "model";
    }>;
    verdict: string;
    verifierModelId?: string;
    /** 由确定性检查器直接判定的验收项数量 */
    deterministicCount?: number;
  };
  /** 媒体视觉质量抽检结果（交付物含图片时出现） */
  mediaAudit?: MediaVisualAuditResult;
  evaluatedAt: string;
}

function errorsCount(issues: ResultEvaluationIssue[]) {
  return issues.filter((issue) => issue.severity === "error").length;
}

function parseJson(value: string | null | undefined) {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

/** 把各执行节点的产出压缩成给验收模型看的证据摘要（只读已成功的非素材节点） */
function buildWishEvidence(
  tasks: Array<{ nodeId: string; status: string; outputJson: string | null }>,
  nodeById: Map<string, CanvasNode>,
) {
  const parts: string[] = [];
  for (const task of tasks) {
    if (task.status !== "succeeded" || !task.outputJson) continue;
    const node = nodeById.get(task.nodeId);
    if (!node || roleForNode(node) === "material") continue;
    let text = task.outputJson;
    try {
      const parsed = JSON.parse(task.outputJson) as Record<string, unknown>;
      const output = (parsed.output ?? parsed) as Record<string, unknown>;
      const flat: Record<string, unknown> = {
        node: node.title,
        kind: node.kind,
        status: "succeeded",
      };
      if (typeof output.text === "string") flat.text = output.text.slice(0, 1200);
      if (typeof output.result === "string") flat.result = output.result.slice(0, 600);
      else if (typeof parsed.result === "string") flat.result = (parsed.result as string).slice(0, 600);
      if (output.url) flat.url = output.url;
      if (output.assetId) flat.assetId = output.assetId;
      if (output.data && typeof output.data === "object") {
        flat.data = JSON.stringify(output.data).slice(0, 800);
      }
      text = JSON.stringify(flat);
    } catch {
      text = text.slice(0, 1200);
    }
    parts.push(text.slice(0, 1800));
    if (parts.join("\n").length > 14000) break;
  }
  return parts.join("\n").slice(0, 15000);
}

/**
 * 按愿望单验收标准做语义验收：找当前工作区一个健康文本模型当独立验收员，
 * 逐条判定通过/不通过并给出理由。没有模型或调用失败时只给 warning，不阻断 run。
 */
async function verifyWish(input: {
  workspaceId: string;
  wish: WishSpec;
  tasks: Array<{ nodeId: string; status: string; outputJson: string | null }>;
  nodeById: Map<string, CanvasNode>;
  issues: ResultEvaluationIssue[];
  checks: ResultEvaluation["checks"];
}): Promise<{
  wish: NonNullable<ResultEvaluation["wish"]>;
  mediaAudit?: MediaVisualAuditResult;
}> {
  const { wish, issues, checks } = input;
  const facts = collectDeliverableFacts(input.tasks, input.nodeById);
  const deterministicIds = new Set(
    checkWishDeterministically(wish, facts).map((verdict) => verdict.id),
  );
  const needsModel = wish.acceptance.some((criterion) => !deterministicIds.has(criterion.id));
  const model = needsModel ? await pickWorkspaceTextModel(input.workspaceId) : null;
  const core = await evaluateAcceptanceContract({
    wish,
    facts,
    evidence: buildWishEvidence(input.tasks, input.nodeById),
    subject: "愿望单",
    ...(model
      ? {
          verifierModelId: model.id,
          verify: async (prompt: string) => {
            const result = await executeModel(
              model,
              {
                id: "wish_verifier",
                title: "按愿望单验收标准逐条验收",
                prompt,
                kind: "text",
                capabilityId: "system.wish-verifier",
                modelId: model.id,
              },
              [],
            );
            return result.output.text ?? result.result ?? "";
          },
        }
      : {}),
  });
  for (const failure of core.failed) {
    issues.push({
      code: "wish.criterion_failed",
      message: `验收未通过：${failure.text}（${failure.reason}）`,
      severity: "error",
    });
  }
  for (const item of core.items) {
    checks.push({
      name: `wish:${item.id}`,
      passed: item.passed,
      detail: item.detail,
    });
  }
  if (core.unavailable) {
    issues.push({
      code: "wish.verifier_unavailable",
      message: core.unavailable.message,
      severity: "warning",
    });
    checks.push({
      name: "wish:verifier",
      passed: false,
      detail: core.unavailable.detail,
    });
  }

  // 媒体视觉质量抽检：只要交付物里含可访问图片，就抽样交给具备图片输入能力的模型看画面
  let mediaAudit: MediaVisualAuditResult | undefined;
  if (facts.media.some((item) => item.kind === "image" && item.url?.trim())) {
    mediaAudit = await auditWorkspaceMediaVisuals({
      workspaceId: input.workspaceId,
      media: facts.media,
      criteria: wish.acceptance.map((item) => item.text),
      goal: wish.goal,
    });
    checks.push({
      name: "media:visual",
      passed: mediaAudit.ran ? mediaAudit.passed : false,
      detail: formatMediaVisualAuditSummary(mediaAudit),
    });
    if (mediaAudit.ran && !mediaAudit.passed) {
      for (const failure of collectMediaVisualFailures(mediaAudit)) {
        issues.push({
          code: "wish.media_visual_failed",
          message: `媒体视觉质量抽检未通过：${failure}`,
          severity: "error",
        });
      }
    } else if (!mediaAudit.ran) {
      issues.push({
        code: "wish.media_visual_unavailable",
        message: `媒体视觉质量抽检未执行：${mediaAudit.unavailableReason ?? "不可用"}`,
        severity: "warning",
      });
    }
  }

  return {
    wish: {
      goal: wish.goal,
      total: core.total,
      passed: core.passed,
      failed: core.failed.map((failure) => ({
        id: failure.id,
        text: failure.text,
        reason: failure.reason,
        via: failure.via,
      })),
      verdict: core.verdict,
      ...(core.verifierModelId ? { verifierModelId: core.verifierModelId } : {}),
      ...(core.deterministicCount > 0 ? { deterministicCount: core.deterministicCount } : {}),
    },
    ...(mediaAudit ? { mediaAudit } : {}),
  };
}
function hasRenderableContent(value: unknown) {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.error) return false;
    if (typeof record.text === "string" && record.text.trim()) return true;
    if (typeof record.url === "string" && record.url.trim()) return true;
    if (typeof record.assetId === "string" && record.assetId.trim()) return true;
    if (typeof record.path === "string" && record.path.trim()) return true;
    return Object.keys(record).length > 0;
  }
  return false;
}

export async function evaluateKernelRun(runId: string): Promise<ResultEvaluation> {
  const db = await getDb();
  const [run] = await db
    .select()
    .from(kernelRuns)
    .where(eq(kernelRuns.id, runId))
    .limit(1);
  if (!run) throw new Response("Run not found", { status: 404 });
  const tasks = await db
    .select()
    .from(kernelTasks)
    .where(eq(kernelTasks.runId, runId));
  const graph = parseJson(run.graphJson) as
    | { nodes?: CanvasNode[]; edges?: unknown[]; wish?: WishSpec | null }
    | null;
  const nodes = graph?.nodes ?? [];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));

  const issues: ResultEvaluationIssue[] = [];
  const checks: ResultEvaluation["checks"] = [];
  let evaluationWish: ResultEvaluation["wish"] | undefined;
  let evaluationMediaAudit: MediaVisualAuditResult | undefined;

  if (!tasks.length) {
    issues.push({
      code: "run.empty",
      message: "Run 没有任务",
      severity: "error",
    });
  }
  checks.push({
    name: "tasks-present",
    passed: tasks.length > 0,
    detail: `${tasks.length} 个任务`,
  });

  const failedTasks = tasks.filter((task) => task.status === "failed");
  for (const task of failedTasks) {
    issues.push({
      code: "task.failed",
      message: "任务执行失败",
      nodeId: task.nodeId,
      severity: "error",
    });
  }
  checks.push({
    name: "tasks-succeeded",
    passed: failedTasks.length === 0,
    detail: failedTasks.length ? `${failedTasks.length} 个失败任务` : "全部任务未失败",
  });

  const resultTasks = tasks.filter((task) => {
    const node = nodeById.get(task.nodeId);
    if (!node) return false;
    return roleForNode(node) === "result";
  });

  for (const task of resultTasks) {
    const output = parseJson(task.outputJson);
    const contentOk = task.status === "succeeded" && hasRenderableContent(output);
    if (!contentOk) {
      issues.push({
        code: "result.empty",
        message: "结果节点没有可渲染输出",
        nodeId: task.nodeId,
        severity: "error",
      });
    }
    checks.push({
      name: `result:${task.nodeId}`,
      passed: contentOk,
      detail: contentOk ? "有可渲染输出" : "输出为空或任务未成功",
    });
  }

  if (!resultTasks.length) {
    issues.push({
      code: "result.missing",
      message: "画布未声明结果节点，无法做结果验收",
      severity: "warning",
    });
    checks.push({
      name: "result-declared",
      passed: false,
      detail: "未找到结果节点",
    });
  } else {
    checks.push({
      name: "result-declared",
      passed: true,
      detail: `${resultTasks.length} 个结果节点`,
    });
  }

  for (const task of tasks) {
    if (task.status === "skipped") {
      issues.push({
        code: "task.skipped",
        message: "任务因上游失败被跳过",
        nodeId: task.nodeId,
        severity: "error",
      });
    }
  }

  // 愿望单语义验收：只有在计划声明了验收标准、且结构上没有失败任务时才调用模型逐条判定
  const wish =
    graph?.wish && Array.isArray(graph.wish.acceptance) && graph.wish.acceptance.length
      ? graph.wish
      : null;
  if (wish && errorsCount(issues) === 0) {
    const wishResult = await verifyWish({
      workspaceId: run.workspaceId,
      wish,
      tasks,
      nodeById,
      issues,
      checks,
    });
    if (wishResult) {
      evaluationWish = wishResult.wish;
      evaluationMediaAudit = wishResult.mediaAudit;
    }
  }

  const errors = issues.filter((issue) => issue.severity === "error");
  const warnings = issues.filter((issue) => issue.severity === "warning");
  const score = Math.max(0, 100 - errors.length * 20 - warnings.length * 5);
  const evaluation: ResultEvaluation = {
    runId,
    passed: errors.length === 0,
    score,
    checks,
    issues,
    ...(evaluationWish ? { wish: evaluationWish } : {}),
    ...(evaluationMediaAudit ? { mediaAudit: evaluationMediaAudit } : {}),
    evaluatedAt: new Date().toISOString(),
  };

  await db.insert(runEvents).values({
    id: `event_${crypto.randomUUID()}`,
    runId,
    eventType: "run.result_evaluated",
    nodeId: null,
    payloadJson: JSON.stringify(evaluation),
    createdAt: mysqlNow(),
  });

  return evaluation;
}

export async function evaluateKernelRunForUser(
  runId: string,
  userId: string,
): Promise<ResultEvaluation> {
  const db = await getDb();
  const [run] = await db
    .select({ id: kernelRuns.id })
    .from(kernelRuns)
    .where(and(eq(kernelRuns.id, runId), eq(kernelRuns.createdBy, userId)))
    .limit(1);
  if (!run) throw new Response("Run not found", { status: 404 });
  return evaluateKernelRun(runId);
}
