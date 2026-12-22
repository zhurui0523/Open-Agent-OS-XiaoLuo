/**
 * L1 正式任务状态机
 *
 * 所有 run 状态变更都从这里走：先校验 from -> to 是否合法，再落库并写 run 事件。
 * 避免 worker、API、恢复流程各自直接 UPDATE，产生 succeeded 又被改回 running 这类脏状态。
 */

import type { RowDataPacket } from "mysql2/promise";
import { mysqlTransaction } from "./mysql";
import { mysqlNow } from "./mysql";

export type TaskState =
  | "queued"
  | "running"
  | "waiting"
  | "paused"
  | "succeeded"
  | "failed"
  | "canceled";

export const TASK_STATE_TRANSITIONS: Record<TaskState, TaskState[]> = {
  queued: ["running", "paused", "canceled"],
  running: ["waiting", "paused", "succeeded", "failed", "canceled"],
  waiting: ["running", "paused", "failed", "canceled"],
  paused: ["running", "canceled"],
  failed: ["running", "canceled"],
  succeeded: [],
  canceled: [],
};

export interface TaskTransitionPatch {
  error?: string | null;
  completedAt?: string | null;
  leaseOwner?: string | null;
  leaseExpiresAt?: string | null;
  heartbeatAt?: string | null;
}

interface RunStateRow extends RowDataPacket {
  id: string;
  status: TaskState;
  desiredStatus: string | null;
}

function desiredStatusFor(state: TaskState) {
  if (state === "paused" || state === "failed") return "paused";
  if (state === "canceled") return "canceled";
  return "running";
}

export function canTransitionTask(from: TaskState, to: TaskState) {
  if (from === to) return true;
  return TASK_STATE_TRANSITIONS[from]?.includes(to) ?? false;
}

export async function transitionKernelRun(input: {
  runId: string;
  to: TaskState;
  reason: string;
  actor?: string;
  patch?: TaskTransitionPatch;
}) {
  const result = await mysqlTransaction(async (connection) => {
    const [rows] = await connection.query<RunStateRow[]>(
      `SELECT id, status, desired_status AS desiredStatus
       FROM xiaoluo_v2_kernel_runs
       WHERE id = ?
       FOR UPDATE`,
      [input.runId],
    );
    const current = rows[0];
    if (!current) throw new Response("Run not found", { status: 404 });
    if (current.status === input.to) {
      return { changed: false, from: current.status, to: current.status };
    }
    if (!canTransitionTask(current.status, input.to)) {
      throw new Response(
        JSON.stringify({
          error: `非法任务状态迁移：${current.status} -> ${input.to}`,
          runId: input.runId,
          reason: input.reason,
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    }
    const patch = input.patch ?? {};
    const assignments = [
      "status = ?",
      "desired_status = ?",
      "updated_at = CURRENT_TIMESTAMP(3)",
    ];
    const values: Array<string | number | Date | null> = [
      input.to,
      desiredStatusFor(input.to),
    ];
    if ("error" in patch) {
      assignments.push("error = ?");
      values.push(patch.error ?? null);
    }
    if ("completedAt" in patch) {
      assignments.push("completed_at = ?");
      values.push(patch.completedAt ?? null);
    }
    if ("leaseOwner" in patch) {
      assignments.push("lease_owner = ?");
      values.push(patch.leaseOwner ?? null);
    }
    if ("leaseExpiresAt" in patch) {
      assignments.push("lease_expires_at = ?");
      values.push(patch.leaseExpiresAt ?? null);
    }
    if ("heartbeatAt" in patch) {
      assignments.push("heartbeat_at = ?");
      values.push(patch.heartbeatAt ?? null);
    }
    values.push(input.runId);
    await connection.execute(
      `UPDATE xiaoluo_v2_kernel_runs
       SET ${assignments.join(", ")}
       WHERE id = ?`,
      values,
    );
    await connection.execute(
      `INSERT INTO xiaoluo_v2_run_events
         (id, run_id, event_type, node_id, payload_json, created_at)
       VALUES (?, ?, 'run.state_changed', NULL, ?, ?)`,
      [
        `event_${crypto.randomUUID()}`,
        input.runId,
        JSON.stringify({
          from: current.status,
          to: input.to,
          reason: input.reason,
          actor: input.actor ?? "kernel",
        }),
        mysqlNow(),
      ],
    );
    return { changed: true, from: current.status, to: input.to };
  });
  return result;
}
