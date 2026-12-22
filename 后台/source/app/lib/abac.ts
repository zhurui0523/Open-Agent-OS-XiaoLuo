/**
 * L0 ABAC 策略引擎
 *
 * RBAC 只回答“这个角色能不能访问这个工作区”；
 * ABAC 在此基础上继续判断资源密级、主体认证强度、动作风险和运行环境。
 * 策略保持纯函数，便于 API、单测和审计复用。
 */

export type AbacAction =
  | "read"
  | "write"
  | "manage"
  | "execute"
  | "export"
  | "delete";

export type ResourceClassification =
  | "public"
  | "internal"
  | "confidential"
  | "restricted";

export interface AbacSubject {
  userId: string;
  role?: "owner" | "admin" | "editor" | "viewer" | null;
  platformRole?: "system_admin" | "user";
  mfa?: boolean;
  authLevel?: "password" | "sso" | "mfa" | "service";
  department?: string;
  sessionAgeMinutes?: number;
}

export interface AbacResource {
  type: string;
  id: string;
  workspaceId?: string;
  ownerId?: string;
  classification?: ResourceClassification;
}

export interface AbacEnvironment {
  ip?: string;
  hour?: number;
  riskScore?: number;
  network?: "local" | "internal" | "external";
}

export interface AbacDecision {
  allowed: boolean;
  policyId: string;
  reason: string;
  obligations: string[];
  requiredRole: string | null;
  attributes: {
    subject: AbacSubject;
    resource: Required<Pick<AbacResource, "type" | "id" | "classification">> &
      AbacResource;
    action: AbacAction;
    environment: AbacEnvironment;
  };
}

const roleRank: Record<NonNullable<AbacSubject["role"]>, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const actionRole: Record<AbacAction, NonNullable<AbacSubject["role"]>> = {
  read: "viewer",
  write: "editor",
  execute: "editor",
  manage: "admin",
  export: "admin",
  delete: "admin",
};

function denied(
  policyId: string,
  reason: string,
  requiredRole: string | null,
  attributes: AbacDecision["attributes"],
): AbacDecision {
  return {
    allowed: false,
    policyId,
    reason,
    obligations: [],
    requiredRole,
    attributes,
  };
}

function allowed(
  policyId: string,
  reason: string,
  obligations: string[],
  attributes: AbacDecision["attributes"],
): AbacDecision {
  return {
    allowed: true,
    policyId,
    reason,
    obligations,
    requiredRole: null,
    attributes,
  };
}

export function evaluateAbac(input: {
  subject: AbacSubject;
  resource: AbacResource;
  action: AbacAction;
  environment?: AbacEnvironment;
}): AbacDecision {
  const subject = input.subject;
  const resource = {
    ...input.resource,
    classification: input.resource.classification ?? "internal",
  };
  const environment = input.environment ?? {};
  const attributes: AbacDecision["attributes"] = {
    subject,
    resource,
    action: input.action,
    environment,
  };
  const required = actionRole[input.action];

  if (!subject.userId) {
    return denied("subject.anonymous", "缺少主体身份", required, attributes);
  }

  if (resource.classification === "restricted" && !subject.mfa) {
    return denied(
      "security.mfa_required",
      "restricted 资源要求 MFA 认证",
      "admin + MFA",
      attributes,
    );
  }

  if (
    resource.classification === "confidential" &&
    input.action === "export" &&
    subject.role !== "admin" &&
    subject.role !== "owner"
  ) {
    return denied(
      "security.export_confidential",
      "confidential 资源只允许 owner/admin 导出",
      "admin",
      attributes,
    );
  }

  if (environment.riskScore !== undefined && environment.riskScore >= 80) {
    if (input.action !== "read") {
      return denied(
        "risk.high",
        `环境风险分 ${environment.riskScore} 过高，只允许只读`,
        "viewer",
        attributes,
      );
    }
  }

  const obligations: string[] = ["audit"];
  if (["write", "manage", "delete", "export"].includes(input.action)) {
    obligations.push("audit.before", "audit.after");
  }
  if (resource.classification === "confidential") {
    obligations.push("mask.sensitive_fields");
  }

  if (subject.platformRole === "system_admin") {
    return allowed(
      "platform.system_admin",
      "系统管理员跨工作区放行",
      obligations,
      attributes,
    );
  }

  if (resource.ownerId && resource.ownerId === subject.userId) {
    return allowed(
      "resource.owner",
      "资源所有者放行",
      obligations,
      attributes,
    );
  }

  if (!subject.role || roleRank[subject.role] < roleRank[required]) {
    return denied(
      "rbac.role",
      `角色 ${subject.role ?? "none"} 不足以执行 ${input.action}，需要 ${required}`,
      required,
      attributes,
    );
  }

  if (
    subject.sessionAgeMinutes !== undefined &&
    subject.sessionAgeMinutes > 720 &&
    ["manage", "delete", "export"].includes(input.action)
  ) {
    return denied(
      "session.reauth_required",
      "高风险动作要求 12 小时内重新认证",
      required,
      attributes,
    );
  }

  return allowed(
    "default.allow",
    `角色 ${subject.role} 允许 ${input.action} ${resource.classification} 资源`,
    obligations,
    attributes,
  );
}

export const ABAC_POLICY_CATALOG = [
  {
    id: "subject.anonymous",
    effect: "deny",
    description: "缺少主体身份",
  },
  {
    id: "security.mfa_required",
    effect: "deny",
    description: "restricted 资源要求 MFA",
  },
  {
    id: "security.export_confidential",
    effect: "deny",
    description: "confidential 资源仅 owner/admin 可导出",
  },
  {
    id: "risk.high",
    effect: "deny",
    description: "风险分 ≥ 80 时高风险动作拒绝，只读放行",
  },
  {
    id: "platform.system_admin",
    effect: "allow",
    description: "系统管理员放行，但保留审计义务",
  },
  {
    id: "resource.owner",
    effect: "allow",
    description: "资源所有者放行",
  },
  {
    id: "rbac.role",
    effect: "deny",
    description: "角色不足时拒绝",
  },
  {
    id: "session.reauth_required",
    effect: "deny",
    description: "高风险动作要求 12 小时内重新认证",
  },
  {
    id: "default.allow",
    effect: "allow",
    description: "满足角色与密级要求时放行",
  },
] as const;
