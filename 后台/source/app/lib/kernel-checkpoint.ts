/**
 * P3 — 检查点恢复服务：读取原运行状态，复用已成功节点输出，替换失败节点能力，
 * 创建一个新的 Kernel Run 并可选立即调度。
 */

import { and, eq } from "drizzle-orm";
import { getDb } from "../../db";
import {
  packageCapabilities,
  packages,
} from "../../db/schema";
import { readKernelRun } from "./kernel-worker";
import { packageAvailableToUser } from "./package-availability";
import { createKernelRun } from "./kernel-run-create";
import type { CanvasEdge, CanvasNode } from "../types";

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export interface CheckpointNodeOverride {
  nodeId?: string;
  capabilityId?: string;
  modelId?: string;
  prompt?: string;
  parameters?: Record<string, unknown>;
}

export async function resumeFromCheckpoint(input: {
  runId: string;
  userId: string;
  overrides?: CheckpointNodeOverride[];
  dispatch?: boolean;
}) {
  const snapshot = await readKernelRun(input.runId, input.userId);
  if (!snapshot.run.workspaceId) {
    throw new Error("运行记录缺少工作区");
  }
  const graph = parseJson<{ nodes?: CanvasNode[]; edges?: CanvasEdge[] }>(
    snapshot.run.graphJson,
    {},
  );
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new Error("检查点缺少有效任务图");
  }
  const overrides = Array.isArray(input.overrides) ? input.overrides : [];
  const db = await getDb();
  for (const override of overrides) {
    if (!override.capabilityId) continue;
    const [row] = await db
      .select({
        id: packageCapabilities.id,
        packageType: packages.packageType,
        packageEnabled: packages.enabled,
        contributionType: packageCapabilities.contributionType,
      })
      .from(packageCapabilities)
      .innerJoin(packages, eq(packages.id, packageCapabilities.packageId))
      .where(
        and(
          eq(packageCapabilities.id, override.capabilityId),
          packageAvailableToUser(snapshot.run.workspaceId, input.userId),
        ),
      )
      .limit(1);
    if (
      !row ||
      !row.packageEnabled ||
      !["skill", "agent"].includes(row.packageType) ||
      !["skill", "agent"].includes(row.contributionType)
    ) {
      throw new Error(
        `覆盖节点 ${override.nodeId ?? ""} 指定的能力不可用`,
      );
    }
  }
  const overrideByNode = new Map(
    overrides
      .filter((override) => override.nodeId)
      .map((override) => [override.nodeId as string, override]),
  );
  const reuseOutputs: Record<string, unknown> = {};
  for (const task of snapshot.tasks) {
    if (task.status !== "succeeded" || !task.outputJson) continue;
    reuseOutputs[task.nodeId] = parseJson<unknown>(task.outputJson, null);
  }
  const nodes = graph.nodes.map((node) => {
    const override = overrideByNode.get(node.id);
    if (!override) return node;
    return {
      ...node,
      ...(override.capabilityId ? { capabilityId: override.capabilityId } : {}),
      ...(override.modelId ? { modelId: override.modelId } : {}),
      ...(override.prompt ? { prompt: override.prompt } : {}),
      ...(override.parameters
        ? {
            parameters: {
              ...node.parameters,
              ...override.parameters,
            },
          }
        : {}),
    };
  });
  const created = await createKernelRun({
    workspaceId: snapshot.run.workspaceId,
    userId: input.userId,
    canvasId: null,
    idempotencyKey: `checkpoint:${snapshot.run.id}:${crypto.randomUUID()}`,
    nodes,
    edges: graph.edges,
    reuseOutputs,
    metadata: {
      kind: "checkpoint-resume",
      sourceRunId: snapshot.run.id,
      overrides,
    },
  });
  const dispatched = null;
  return {
    runId: created.runId,
    sourceRunId: snapshot.run.id,
    status: created.status,
    reusedNodeIds: Object.keys(reuseOutputs),
    dispatched,
    queued: true,
  };
}
