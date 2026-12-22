/**
 * 目标合同统计：汇总最近计划的目标合同质量，供面板展示与回归观察。
 */
import type { GoalContractCheck, IntentPlan } from "../types";

export interface GoalContractPlanRow {
  id: string;
  goal: string;
  status?: string;
  planJson: string;
  createdAt?: string | Date | null;
}

export interface GoalContractRecentItem {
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
}

export interface GoalContractWorkSummary {
  id: string;
  text: string;
  goal: string;
  deliverables: string[];
  constraints: string[];
  acceptance: string[];
  quantTargets: string[];
  createdAt: string;
}

export interface GoalContractStats {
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
  recent: GoalContractRecentItem[];
  recentWork: GoalContractWorkSummary[];
}

function percent(value: unknown) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(Math.max(0, Math.min(1, number)) * 100);
}

function parsePlan(planJson: string): Partial<IntentPlan> | null {
  try {
    const parsed = JSON.parse(planJson);
    return parsed && typeof parsed === "object" ? (parsed as Partial<IntentPlan>) : null;
  } catch {
    return null;
  }
}

export function summarizeGoalContractPlans(
  rows: GoalContractPlanRow[],
  workRows: GoalContractWorkSummary[] = [],
): GoalContractStats {
  const withContracts: Array<{
    row: GoalContractPlanRow;
    plan: Partial<IntentPlan>;
    contract: GoalContractCheck;
  }> = [];
  for (const row of rows) {
    const plan = parsePlan(row.planJson);
    if (!plan) continue;
    const contract = plan.goalContract;
    if (
      contract &&
      typeof contract === "object" &&
      typeof contract.deliverableCoverage === "number" &&
      typeof contract.acceptanceCoverage === "number"
    ) {
      withContracts.push({ row, plan, contract });
    }
  }
  const average = (pick: (entry: (typeof withContracts)[number]) => number) => {
    if (!withContracts.length) return 0;
    const sum = withContracts.reduce((total, entry) => total + pick(entry), 0);
    return Math.round(sum / withContracts.length);
  };
  const recent: GoalContractRecentItem[] = withContracts.slice(0, 8).map(({ row, plan, contract }) => ({
    id: row.id,
    goal: String(row.goal || plan.goal || "").slice(0, 120),
    createdAt: row.createdAt ? String(row.createdAt) : "",
    deliverables: Array.isArray(plan.deliverables) ? plan.deliverables.length : 0,
    acceptance: Array.isArray(plan.acceptance) ? plan.acceptance.length : 0,
    quantTargets: Array.isArray(plan.quantTargets) ? plan.quantTargets.slice(0, 6) : [],
    deliverableCoverage: percent(contract.deliverableCoverage),
    acceptanceCoverage: percent(contract.acceptanceCoverage),
    verifiableRate: percent(contract.verifiableRate),
    issues: Array.isArray(contract.issues) ? contract.issues.slice(0, 3) : [],
  }));
  return {
    totalPlans: rows.length,
    withContract: withContracts.length,
    avgDeliverableCoverage: average((entry) => percent(entry.contract.deliverableCoverage)),
    avgAcceptanceCoverage: average((entry) => percent(entry.contract.acceptanceCoverage)),
    avgTaskCoverage: average((entry) => percent(entry.contract.taskCoverage)),
    avgVerifiableRate: average((entry) => percent(entry.contract.verifiableRate)),
    quantTargetPlans: withContracts.filter(
      (entry) => Array.isArray(entry.plan.quantTargets) && entry.plan.quantTargets.length > 0,
    ).length,
    repairedPlans: withContracts.filter(
      (entry) =>
        Array.isArray(entry.contract.issues) && entry.contract.issues.length > 0,
    ).length,
    workContracts: workRows.length,
    quantTargetWorkContracts: workRows.filter((item) => item.quantTargets.length > 0).length,
    recent,
    recentWork: workRows.slice(0, 8),
  };
}