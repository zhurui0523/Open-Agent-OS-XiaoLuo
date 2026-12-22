/**
 * 内部内核运行创建器：供 Agent Runtime、Checkpoint 恢复、DCE 回填共用。
 * 只接收已校验的图，不再重复做 Canvas / Package 权限校验。
 */

import { and, eq } from "drizzle-orm";
import { getDb } from "../../db";
import {
  kernelRuns,
  kernelTasks,
  registryEvents,
  runEvents,
} from "../../db/schema";
import { mysqlNow } from "./mysql";
import { compileWorkflow } from "./workflow-kernel";
import type { CanvasEdge, CanvasNode } from "../types";

export interface CreateKernelRunInput {
  workspaceId: string;
  userId: string;
  canvasId?: string | null;
  idempotencyKey: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  /** nodeId -> 已成功输出；恢复时预植为 succeeded，不再重跑 */
  reuseOutputs?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export async function createKernelRun(input: CreateKernelRunInput) {
  const db = await getDb();
  const workflow = compileWorkflow(input.nodes, input.edges);
  const [existing] = await db
    .select()
    .from(kernelRuns)
    .where(
      and(
        eq(kernelRuns.createdBy, input.userId),
        eq(kernelRuns.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1);
  if (existing) {
    return {
      runId: existing.id,
      status: existing.status,
      levels: workflow.levels,
      dependencies: workflow.dependencies,
      replayed: true,
    };
  }

  const runId = `run_${crypto.randomUUID()}`;
  const now = mysqlNow();
    const nodes = input.nodes.map((node) => {
      const reuse = input.reuseOutputs?.[node.id];
      if (reuse === undefined) return node;
      return {
        ...node,
        parameters: {
          ...node.parameters,
          reuseKernelOutput: reuse,
        },
      };
    });
  const graphJson = JSON.stringify({
    nodes,
    edges: input.edges,
    ...(input.metadata ? { metadata: input.metadata } : {}),
  });

  await db.insert(kernelRuns).values({
    id: runId,
    workspaceId: input.workspaceId,
    createdBy: input.userId,
    canvasId: input.canvasId ?? null,
    idempotencyKey: input.idempotencyKey,
    status: "queued",
    desiredStatus: "running",
    graphJson,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(kernelTasks).values(
    input.nodes.map((node) => {
      const reuseOutput = input.reuseOutputs?.[node.id];
      if (reuseOutput !== undefined) {
        return {
          id: `${runId}:${node.id}`,
          runId,
          nodeId: node.id,
          status: "succeeded",
          dependenciesJson: JSON.stringify(workflow.dependencies[node.id]),
          outputJson: JSON.stringify(reuseOutput),
          executor: "checkpoint.reuse",
          attempt: 0,
          maxAttempts: 1,
          completedAt: now,
          updatedAt: now,
        };
      }
      return {
        id: `${runId}:${node.id}`,
        runId,
        nodeId: node.id,
        status: "queued",
        dependenciesJson: JSON.stringify(workflow.dependencies[node.id]),
        attempt: 0,
        maxAttempts: Math.min(
          5,
          Math.max(
            1,
            Number(
              node.parameters?.failurePolicy === "retry"
                ? node.parameters?.retryLimit ?? 3
                : 1,
            ) || 1,
          ),
        ),
        updatedAt: now,
      };
    }),
  );
  await Promise.all([
    db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      eventType: "kernel.run.created",
      entityId: runId,
      detailJson: JSON.stringify({
        nodes: input.nodes.length,
        edges: input.edges.length,
        levels: workflow.levels.length,
        metadata: input.metadata ?? {},
      }),
    }),
    db.insert(runEvents).values({
      id: `event_${crypto.randomUUID()}`,
      runId,
      eventType: "run.created",
      nodeId: null,
      payloadJson: JSON.stringify({
        nodes: input.nodes.length,
        levels: workflow.levels.length,
        metadata: input.metadata ?? {},
      }),
      createdAt: now,
    }),
  ]);
  return {
    runId,
    status: "queued",
    levels: workflow.levels,
    dependencies: workflow.dependencies,
    replayed: false,
  };
}
