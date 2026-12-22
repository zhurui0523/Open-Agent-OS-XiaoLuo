// exec-policy —— 声明式执行策略（对齐 Codex execpolicy）
// 规则只有一份：命令前缀 / 精确命令 / 路径范围 / 网络主机 / 效果（allow|ask|deny）
// - 内置 risk 分类是兜底；规则优先匹配，且可解释命中哪条规则
// - 用户持久化规则只允许「精确命令/前缀 + 显式路径/主机」，不支持裸 * 放行
// - deny 永远优先于 allow；allow 不能覆盖内置 blocked 风险

import { classifyCommandRisk, extractNetworkTargets, isAllowlistedHost, normalizeCommandForRisk } from "./command-policy.mjs";

export const EXEC_POLICY_SCHEMA_VERSION = 1;
export const EXEC_POLICY_EFFECTS = ["allow", "ask", "deny"];

function cleanString(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function normalizePathValue(value) {
  return String(value ?? "").replace(/\\/g, "/").replace(/\/+$/g, "").trim();
}

function extractPaths(command) {
  const scan = normalizeCommandForRisk(String(command ?? ""));
  const out = [];
  const re = /(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])[^\s"'`;|&<>]+/g;
  let m;
  while ((m = re.exec(scan))) out.push(normalizePathValue(m[0]));
  return out;
}

function matchesPath(command, prefixes, cwd) {
  if (!Array.isArray(prefixes) || prefixes.length === 0) return true;
  const candidates = extractPaths(command);
  if (cwd) candidates.push(normalizePathValue(cwd));
  if (candidates.length === 0) return false;
  return prefixes.some((raw) => {
    const prefix = normalizePathValue(raw);
    if (!prefix) return false;
    return candidates.some((candidate) => candidate === prefix || candidate.startsWith(prefix + "/"));
  });
}

function matchesHosts(command, hosts) {
  if (!Array.isArray(hosts) || hosts.length === 0) return true;
  const targets = extractNetworkTargets(command);
  if (targets.length === 0) return false;
  return targets.every((host) => isAllowlistedHost(host, hosts));
}

/** 规则匹配：显式字段必须全部满足；至少有一个匹配字段 */
export function ruleMatchesCommand(rule, command, opts = {}) {
  const cmd = cleanString(command);
  const normalized = normalizeCommandForRisk(cmd);
  let matchedAny = false;
  if (rule.command) {
    if (normalizeCommandForRisk(rule.command) !== normalized) return false;
    matchedAny = true;
  }
  if (rule.commandPrefix) {
    const prefix = normalizeCommandForRisk(rule.commandPrefix);
    if (!prefix) return false;
    if (!(normalized === prefix || normalized.startsWith(prefix + " "))) return false;
    matchedAny = true;
  }
  if (rule.paths?.length) {
    if (!matchesPath(cmd, rule.paths, opts.cwd)) return false;
    matchedAny = true;
  }
  if (rule.hosts?.length) {
    if (!matchesHosts(cmd, rule.hosts)) return false;
    matchedAny = true;
  }
  return matchedAny;
}

/** 校验并归一化规则集；非法规则直接丢弃（fail-closed，不因脏配置放行） */
export function normalizeExecPolicyRules(input) {
  const rawList = Array.isArray(input) ? input : Array.isArray(input?.rules) ? input.rules : [];
  const rules = [];
  const ids = new Set();
  for (let i = 0; i < rawList.length; i++) {
    const raw = rawList[i] ?? {};
    const effect = String(raw.effect ?? "").toLowerCase();
    if (!EXEC_POLICY_EFFECTS.includes(effect)) continue;
    const command = raw.command !== undefined ? normalizeCommandForRisk(cleanString(raw.command)) : "";
    const commandPrefix = raw.commandPrefix !== undefined ? normalizeCommandForRisk(cleanString(raw.commandPrefix)) : "";
    const paths = Array.isArray(raw.paths)
      ? raw.paths.map(normalizePathValue).filter((p) => p && p !== "/" && p !== "*")
      : [];
    const hosts = Array.isArray(raw.hosts)
      ? raw.hosts.map((h) => String(h ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "")).filter((h) => h && h !== "*")
      : [];
    if (!command && !commandPrefix && paths.length === 0 && hosts.length === 0) continue;
    // 防误放行：裸通配/危险命令的宽前缀一律拒绝（精确 command 仍可由用户显式始终允许）
    if (commandPrefix && effect === "allow") {
      const base = commandPrefix.split(/\s+/)[0].toLowerCase();
      const dangerousBases = new Set([
        "*", "sudo", "su", "rm", "rmdir", "del", "erase", "format", "mkfs", "diskpart",
        "shutdown", "reboot", "reg", "sc", "powershell", "pwsh", "cmd", "bash", "sh",
      ]);
      if (dangerousBases.has(base)) continue;
    }
    let id = cleanString(raw.id) || "rule-" + (i + 1);
    while (ids.has(id)) id += "-" + (i + 1);
    ids.add(id);
    rules.push({
      id,
      effect,
      ...(command ? { command } : {}),
      ...(commandPrefix ? { commandPrefix } : {}),
      ...(paths.length ? { paths } : {}),
      ...(hosts.length ? { hosts } : {}),
      ...(raw.scope ? { scope: String(raw.scope) } : {}),
      ...(raw.note ? { note: String(raw.note).slice(0, 200) } : {}),
      ...(typeof raw.expiresAt === "number" ? { expiresAt: raw.expiresAt } : {}),
    });
  }
  return rules;
}

/**
 * 评估执行策略：deny 优先于 allow，ask 保持询问。
 * 返回 matchedRules / reasons 供审批前解释。
 */
export function evaluateExecPolicy(command, inputRules, opts = {}) {
  const rules = normalizeExecPolicyRules(inputRules).filter(
    (rule) => !rule.expiresAt || rule.expiresAt > (opts.now ?? Date.now()),
  );
  const hits = rules.filter((rule) => ruleMatchesCommand(rule, command, opts));
  const deny = hits.filter((rule) => rule.effect === "deny");
  if (deny.length) {
    return {
      action: "deny",
      matchedRules: deny.map((r) => r.id),
      reasons: deny.map((r) => `[策略] 命中拒绝规则 ${r.id}${r.note ? "：" + r.note : ""}`),
    };
  }
  const allow = hits.filter((rule) => rule.effect === "allow");
  if (allow.length) {
    return {
      action: "allow",
      matchedRules: allow.map((r) => r.id),
      reasons: allow.map((r) => `[策略] 命中放行规则 ${r.id}${r.note ? "：" + r.note : ""}`),
    };
  }
  const ask = hits.filter((rule) => rule.effect === "ask");
  if (ask.length) {
    return {
      action: "ask",
      matchedRules: ask.map((r) => r.id),
      reasons: ask.map((r) => `[策略] 命中询问规则 ${r.id}${r.note ? "：" + r.note : ""}`),
    };
  }
  return { action: "fallback", matchedRules: [], reasons: [] };
}

/**
 * 把「风险分级 + 规则」合成最终可解释判定：
 *  - 规则 deny → blocked
 *  - 内置 blocked → blocked（规则 allow 不能覆盖）
 *  - 规则 allow → allow（即使内置为 needs_approval）
 *  - 其余按内置 + ask 规则
 */
export function evaluateCommandWithPolicy(command, inputRules, opts = {}) {
  const risk = classifyCommandRisk(command);
  const policy = evaluateExecPolicy(command, inputRules, opts);
  const reasons = [...policy.reasons];
  if (risk.level === "blocked") {
    return {
      level: "blocked",
      reasons: [...reasons, ...risk.reasons.map((r) => "内置策略：" + r)],
      matchedRules: policy.matchedRules,
      policyAction: policy.action,
    };
  }
  if (policy.action === "deny") {
    return { level: "blocked", reasons: [...reasons, ...risk.reasons], matchedRules: policy.matchedRules, policyAction: policy.action };
  }
  if (policy.action === "allow") {
    return {
      level: "safe",
      reasons: [...reasons, ...(risk.reasons.length ? ["规则放行覆盖内置审批：" + risk.reasons.join("、")] : [])],
      matchedRules: policy.matchedRules,
      policyAction: policy.action,
    };
  }
  if (risk.level === "needs_approval" || policy.action === "ask") {
    return {
      level: "needs_approval",
      reasons: [...reasons, ...risk.reasons.map((r) => "内置策略：" + r)],
      matchedRules: policy.matchedRules,
      policyAction: policy.action,
    };
  }
  return { level: "safe", reasons, matchedRules: policy.matchedRules, policyAction: policy.action };
}

/** 从一次批准生成「始终允许」的精确规则：只允许这一条完整命令，不放宽前缀/通配 */
export function buildAlwaysAllowRule(command, opts = {}) {
  const normalized = normalizeCommandForRisk(cleanString(command));
  const id = cleanString(opts.id) || "allow-exact";
  return {
    id,
    effect: "allow",
    ...(normalized ? { command: normalized } : {}),
    scope: "always",
    ...(opts.note ? { note: String(opts.note).slice(0, 200) } : {}),
  };
}