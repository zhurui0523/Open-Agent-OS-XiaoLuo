/**
 * ExecPolicy 规则管理：按用户工作区读写 `.xiaoluo/exec-policy.json`。
 * GET    列出当前用户的声明式规则
 * POST   新增单条规则（或传 { rules: [...] } 整份替换）
 * DELETE ?id=<ruleId> 删除一条规则
 * 规则只允许显式命令/前缀/路径/主机，不支持裸 *；校验逻辑复用 shared/exec-policy.mjs。
 */
import { createHash } from "node:crypto";
import { jsonError, requireUser } from "../../../../lib/auth";
import {
  readExecPolicyRules,
  removeExecPolicyRule,
  saveExecPolicyRules,
  type ExecPolicyRule,
} from "../../../../lib/exec-policy-store";
import { normalizeExecPolicyRules } from "../../../../../shared/exec-policy.mjs";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const rules = await readExecPolicyRules(user.id);
    return Response.json({ rules });
  } catch (error) {
    return jsonError(error, "读取执行策略失败");
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json()) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json({ error: "请求体必须是 JSON 对象" }, { status: 400 });
    }
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.rules)) {
      const normalized = normalizeExecPolicyRules(record.rules) as ExecPolicyRule[];
      const saved = await saveExecPolicyRules(user.id, normalized);
      return Response.json({ rules: saved });
    }
    const normalized = normalizeExecPolicyRules([record]) as ExecPolicyRule[];
    if (normalized.length === 0) {
      return Response.json(
        { error: "规则无效：需要 effect（allow/ask/deny）与命令/前缀/路径/主机之一，且禁止裸通配或危险命令宽前缀" },
        { status: 400 },
      );
    }
    const rule = normalized[0];
    if (!rule.id || rule.id.startsWith("rule-")) {
      const seed = JSON.stringify([rule.effect, rule.command ?? "", rule.commandPrefix ?? "", rule.paths ?? [], rule.hosts ?? []]);
      rule.id = "rule-" + createHash("sha1").update(seed).digest("hex").slice(0, 12);
    }
    const existing = await readExecPolicyRules(user.id);
    const next = existing.filter((item) => item.id !== rule.id);
    const saved = await saveExecPolicyRules(user.id, [...next, rule]);
    return Response.json({ rule: saved.find((item) => item.id === rule.id) ?? rule, rules: saved });
  } catch (error) {
    return jsonError(error, "保存执行策略失败");
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser(request);
    const id = new URL(request.url).searchParams.get("id")?.trim();
    if (!id) return Response.json({ error: "id 必填" }, { status: 400 });
    const rules = await removeExecPolicyRule(user.id, id);
    return Response.json({ rules });
  } catch (error) {
    return jsonError(error, "删除执行策略失败");
  }
}