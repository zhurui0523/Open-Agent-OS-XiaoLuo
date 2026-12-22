/**
 * ExecPolicy 持久化（P0-4）：每个用户工作区一份 `.xiaoluo/exec-policy.json`。
 * 只保存声明式规则；默认权限不放宽，规则来自用户显式「始终允许/拒绝」。
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { brainWorkspaceRoot } from "./brain-sandbox";
import {
  buildAlwaysAllowRule,
  evaluateCommandWithPolicy,
  normalizeExecPolicyRules,
} from "../../shared/exec-policy.mjs";

export interface ExecPolicyRule {
  id: string;
  effect: "allow" | "ask" | "deny";
  command?: string;
  commandPrefix?: string;
  paths?: string[];
  hosts?: string[];
  scope?: string;
  note?: string;
  expiresAt?: number;
}

export interface ExecPolicyEvaluation {
  level: "safe" | "needs_approval" | "blocked";
  reasons: string[];
  matchedRules: string[];
  policyAction: string;
}

export function execPolicyFilePath(userId: string): string {
  return path.join(brainWorkspaceRoot(userId), ".xiaoluo", "exec-policy.json");
}

export async function readExecPolicyRules(userId: string): Promise<ExecPolicyRule[]> {
  try {
    const raw = await fs.readFile(execPolicyFilePath(userId), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return normalizeExecPolicyRules(parsed) as ExecPolicyRule[];
  } catch {
    return [];
  }
}

export async function saveExecPolicyRules(userId: string, rules: unknown): Promise<ExecPolicyRule[]> {
  const normalized = normalizeExecPolicyRules(rules) as ExecPolicyRule[];
  const file = execPolicyFilePath(userId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  await fs.writeFile(
    tmp,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), rules: normalized }, null, 2),
    "utf8",
  );
  await fs.rename(tmp, file);
  return normalized;
}

/** 老板点「始终允许」：把这一条完整命令持久化为精确放行规则（不支持前缀/通配） */
export async function addAlwaysAllowCommandRule(
  userId: string,
  command: string,
  note?: string,
): Promise<ExecPolicyRule | null> {
  const base = buildAlwaysAllowRule(command, { note }) as ExecPolicyRule;
  if (!base.command) return null;
  const existing = await readExecPolicyRules(userId);
  const duplicate = existing.find((rule) => rule.effect === "allow" && rule.command === base.command);
  if (duplicate) return duplicate;
  const id = "allow-" + createHash("sha1").update(base.command).digest("hex").slice(0, 12);
  const rule: ExecPolicyRule = { ...base, id };
  await saveExecPolicyRules(userId, [...existing, rule]);
  return rule;
}

export async function removeExecPolicyRule(userId: string, ruleId: string): Promise<ExecPolicyRule[]> {
  const existing = await readExecPolicyRules(userId);
  return await saveExecPolicyRules(
    userId,
    existing.filter((rule) => rule.id !== ruleId),
  );
}

/** 读取用户规则并合并内置风险分级，返回可解释判定 */
export async function evaluateUserCommandPolicy(
  userId: string,
  command: string,
  opts: { cwd?: string; now?: number } = {},
): Promise<ExecPolicyEvaluation> {
  const rules = await readExecPolicyRules(userId);
  return evaluateCommandWithPolicy(command, rules, opts) as ExecPolicyEvaluation;
}