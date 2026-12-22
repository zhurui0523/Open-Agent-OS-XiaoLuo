/**
 * 普通工作任务目标合同存储：把前置注入大脑的轻量目标合同落库，供统计与追踪。
 */
import { mysqlExecute, mysqlNow, mysqlRows } from "./mysql";
import type { WorkGoalContract } from "./work-goal-contract";

export interface StoredWorkGoalContract {
  id: string;
  text: string;
  goal: string;
  deliverables: string[];
  constraints: string[];
  acceptance: string[];
  quantTargets: string[];
  createdAt: string;
}

let ensured: Promise<void> | null = null;

function ensureTable() {
  if (!ensured) {
    ensured = mysqlExecute(`
      CREATE TABLE IF NOT EXISTS xiaoluo_v2_work_goal_contracts (
        id varchar(120) NOT NULL PRIMARY KEY,
        workspace_id varchar(36) NOT NULL,
        user_id varchar(36) NOT NULL,
        source_text varchar(800) NOT NULL,
        goal varchar(300) NOT NULL,
        deliverables_json text NOT NULL,
        constraints_json text NOT NULL,
        acceptance_json text NOT NULL,
        quant_targets_json text NOT NULL,
        created_at datetime(3) NOT NULL,
        KEY work_goal_owner_idx (workspace_id, user_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `)
      .then(() => undefined)
      .catch((error) => {
        ensured = null;
        throw error;
      });
  }
  return ensured;
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export async function recordWorkGoalContract(input: {
  workspaceId: string;
  userId: string;
  text: string;
  contract: WorkGoalContract;
}): Promise<string | null> {
  try {
    await ensureTable();
    const id = `work_goal_${crypto.randomUUID()}`;
    await mysqlExecute(
      `INSERT INTO xiaoluo_v2_work_goal_contracts
        (id, workspace_id, user_id, source_text, goal, deliverables_json, constraints_json, acceptance_json, quant_targets_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.workspaceId,
        input.userId,
        input.text.slice(0, 800),
        input.contract.goal.slice(0, 300),
        JSON.stringify(input.contract.deliverables),
        JSON.stringify(input.contract.constraints),
        JSON.stringify(input.contract.acceptance),
        JSON.stringify(input.contract.quantTargets),
        mysqlNow(),
      ],
    );
    return id;
  } catch {
    return null;
  }
}

export async function listWorkGoalContracts(
  workspaceId: string,
  userId: string,
  limit = 12,
): Promise<StoredWorkGoalContract[]> {
  try {
    await ensureTable();
    const rows = await mysqlRows<
      {
        id: string;
        source_text: string;
        goal: string;
        deliverables_json: string;
        constraints_json: string;
        acceptance_json: string;
        quant_targets_json: string;
        created_at: Date | string;
      } & import("mysql2/promise").RowDataPacket
    >(
      `SELECT id, source_text, goal, deliverables_json, constraints_json, acceptance_json, quant_targets_json, created_at
         FROM xiaoluo_v2_work_goal_contracts
        WHERE workspace_id = ? AND user_id = ?
        ORDER BY created_at DESC
        LIMIT ?`,
      [workspaceId, userId, Math.max(1, Math.min(50, limit))],
    );
    return rows.map((row) => ({
      id: row.id,
      text: row.source_text,
      goal: row.goal,
      deliverables: parseStringArray(row.deliverables_json),
      constraints: parseStringArray(row.constraints_json),
      acceptance: parseStringArray(row.acceptance_json),
      quantTargets: parseStringArray(row.quant_targets_json),
      createdAt: String(row.created_at),
    }));
  } catch {
    return [];
  }
}