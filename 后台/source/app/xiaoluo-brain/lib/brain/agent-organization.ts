/**
 * 多 Agent 组织（第 7.10 A 档，学 Codex 的 agent-roles / message-board）
 *
 * 只做"够用"的一层：子 Agent 派发时带**角色**（研究员/实现者/审查者），
 * 并把派发与回填记到一块**协作板**（谁领了什么、结果是什么），让父线程一眼看到分工。
 *
 * 角色间辩论/投票由 debate.ts 的 runRoleCouncil 提供（经 debate_ideas 工具的 roles 模式接入）；跨进程 Agent 身份与图数据库仍不做。
 * 协作板只活在当前对话实例内，随本轮工具结果回流到模型；对话重启不保留。
 */

export type AgentRoleId = "coordinator" | "researcher" | "coder" | "reviewer";

export interface AgentRole {
  id: AgentRoleId;
  label: string;
  /** 写进子 Agent 系统提示词的角色约束 */
  prompt: string;
  /** 该角色默认是否允许写盘（实际还要宿主开写权限） */
  writeByDefault: boolean;
}

export const AGENT_ROLES: Record<AgentRoleId, AgentRole> = {
  coordinator: {
    id: "coordinator",
    label: "协调者",
    prompt: "你是协调者：只拆任务、判优先级、汇总结论，不亲自查细节。",
    writeByDefault: false,
  },
  researcher: {
    id: "researcher",
    label: "研究员",
    prompt: "你是研究员：把事实查清并给出处，不改文件、不跑命令，结论优先。",
    writeByDefault: false,
  },
  coder: {
    id: "coder",
    label: "实现者",
    prompt: "你是实现者：只改任务点名的位置，改动前先读上下文，改完说明改了什么、怎么验证。",
    writeByDefault: true,
  },
  reviewer: {
    id: "reviewer",
    label: "审查者",
    prompt: "你是审查者：找问题而不是改代码——指出风险、遗漏与反例，每条附文件与行号。",
    writeByDefault: false,
  },
};

/** 显式 role 优先；否则按任务措辞猜一个（猜错也只影响提示词，不影响权限） */
export function resolveAgentRole(raw: unknown, task: string): AgentRole {
  const explicit = String(raw ?? "").trim() as AgentRoleId;
  if (explicit && AGENT_ROLES[explicit]) return AGENT_ROLES[explicit];
  if (/审查|review|复核|找问题|风险/.test(task)) return AGENT_ROLES.reviewer;
  if (/实现|修改|改成|修复|写(?!清)|重构|implement|fix/i.test(task) && !/只读|不要改/.test(task)) return AGENT_ROLES.coder;
  if (/汇总|协调|拆任务|排期/.test(task)) return AGENT_ROLES.coordinator;
  return AGENT_ROLES.researcher;
}

export type BoardMessageKind = "assign" | "result" | "note" | "handoff" | "escalation";
export type BoardAddress = AgentRoleId | "boss" | "all";

export interface BoardMessage {
  id: string;
  at: number;
  from: AgentRoleId;
  /** 收件人：角色 / 老板 / 全体；缺省视为 root 协调者，兼容旧存档 */
  to?: BoardAddress;
  kind: BoardMessageKind;
  text: string;
  /** 交接的产物引用（文件路径、卡片 id、产物 URL 等） */
  artifactRef?: string;
  /** 已读回执：哪些角色/老板看过 */
  readBy?: Array<AgentRoleId | "boss">;
}

export interface BoardNode {
  id: string;
  role: AgentRoleId;
  task: string;
  status: "running" | "done" | "failed" | "cancelled";
  startedAt: number;
  endedAt?: number;
  /** P1-8 父子关系：缺省父节点为 root（兼容旧存档） */
  parentId?: string;
  /** 派发深度：直接子 Agent 为 1，防无限递归 */
  depth?: number;
}

/** 8.5 身份：每个节点有稳定 id、角色与父节点；根身份是本线程的小逻自己 */
export interface AgentIdentity {
  id: string;
  role: AgentRoleId;
  label: string;
  parentId?: string;
  createdAt: number;
  depth?: number;
}

export interface AssignAgentOptions {
  /** 父节点 id；缺省 root */
  parentId?: string;
  /** 显式深度；缺省按父节点深度 +1 */
  depth?: number;
  /** 最大嵌套深度（缺省 4） */
  maxDepth?: number;
  /** 同一父节点下最多同时 running 的子 Agent 数（缺省 30，与任务板上限一致；派发工具会显式收紧） */
  maxChildren?: number;
  /** 整个任务板最多同时 running 的 Agent 数（缺省 30；派发工具会显式收紧为 6） */
  maxConcurrent?: number;
}

export interface AgentGraphEdge {
  from: string;
  to: string;
  kind: "delegate";
}

/** 随线程快照落盘的协作图：身份、节点、边与消息板 */
export interface AgentGraphSnapshot {
  root: AgentIdentity;
  identities: AgentIdentity[];
  nodes: BoardNode[];
  edges: AgentGraphEdge[];
  messages: BoardMessage[];
}

const MAX_MESSAGES = 60;
const MAX_NODES = 30;
const TEXT_CAP = 120;

let seq = 0;

/** 一轮对话内的协作板：只记分工与结果摘要，不记消息全文 */
export class AgentBoard {
  private messages: BoardMessage[] = [];
  private nodes: BoardNode[] = [];
  private root: AgentIdentity = {
    id: "root",
    role: "coordinator",
    label: AGENT_ROLES.coordinator.label,
    createdAt: Date.now(),
  };
  private identities: AgentIdentity[] = [];
  private edges: AgentGraphEdge[] = [];

  assign(role: AgentRoleId, task: string, options: AssignAgentOptions = {}): string {
    const parentId = options.parentId?.trim() || this.root.id;
    if (parentId !== this.root.id && !this.nodes.some((node) => node.id === parentId)) {
      throw new Error(`父节点 ${parentId} 不存在，拒绝派发孤儿 Agent`);
    }
    const parent = this.nodes.find((node) => node.id === parentId);
    const depth = Math.max(1, Math.trunc(options.depth ?? (parent?.depth ?? 0) + 1));
    const maxDepth = Math.max(1, Math.trunc(options.maxDepth ?? 4));
    if (depth > maxDepth) throw new Error(`子 Agent 深度 ${depth} 超过上限 ${maxDepth}`);
    const maxChildren =
      options.maxChildren === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.trunc(options.maxChildren));
    if (
      this.nodes.filter((node) => (node.parentId ?? this.root.id) === parentId && node.status === "running").length >=
      maxChildren
    ) {
      throw new Error(`父节点 ${parentId} 同时运行的子 Agent 已达上限 ${maxChildren}`);
    }
    const maxConcurrent =
      options.maxConcurrent === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.trunc(options.maxConcurrent));
    if (this.nodes.filter((node) => node.status === "running").length >= maxConcurrent) {
      throw new Error(`同时运行的子 Agent 已达上限 ${maxConcurrent}`);
    }
    seq += 1;
    const id = "a" + seq;
    const text = task.replace(/\s+/g, " ").trim().slice(0, TEXT_CAP);
    this.nodes.push({ id, role, task: text, status: "running", startedAt: Date.now(), parentId, depth });
    if (this.nodes.length > MAX_NODES) this.nodes.shift();
    // 节点被上限挤掉时，身份与边一起清，避免图里留下孤儿
    const alive = new Set(this.nodes.map((n) => n.id));
    this.identities = this.identities.filter((identity) => alive.has(identity.id));
    this.edges = this.edges.filter((edge) => alive.has(edge.to));
    this.identities.push({
      id,
      role,
      label: AGENT_ROLES[role].label,
      parentId,
      createdAt: Date.now(),
      depth,
    });
    this.edges.push({ from: parentId, to: id, kind: "delegate" });
    this.push({ from: role, kind: "assign", text });
    return id;
  }

  complete(nodeId: string, summary: string, failed = false): void {
    const node = this.nodes.find((n) => n.id === nodeId);
    if (node && node.status !== "cancelled") {
      node.status = failed ? "failed" : "done";
      node.endedAt = Date.now();
    }
    this.push({ from: node?.role ?? "researcher", kind: "result", text: summary.replace(/\s+/g, " ").trim().slice(0, TEXT_CAP) });
  }

  /** 取消一个节点及其全部 running 后代（P1-8 取消级联），返回被取消的节点 id */
  cancelCascade(nodeId: string, reason = "已取消"): string[] {
    const found = this.nodes.find((node) => node.id === nodeId);
    if (!found) return [];
    const targets = new Set<string>([nodeId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const node of this.nodes) {
        if (node.parentId && targets.has(node.parentId) && !targets.has(node.id)) {
          targets.add(node.id);
          grew = true;
        }
      }
    }
    const cancelled: string[] = [];
    const now = Date.now();
    for (const node of this.nodes) {
      if (!targets.has(node.id)) continue;
      if (node.status === "done") continue;
      if (node.status !== "cancelled") {
        node.status = "cancelled";
        node.endedAt = now;
      }
      cancelled.push(node.id);
    }
    if (cancelled.length) {
      this.push({
        from: found.role,
        to: "coordinator",
        kind: "note",
        text: `取消 ${cancelled.join("、")}：${reason.replace(/\s+/g, " ").trim().slice(0, 80)}`,
      });
    }
    return cancelled;
  }

  /** 当前还在 running 的节点（供派发上限与回收检查） */
  activeNodes(): BoardNode[] {
    return this.nodes.filter((node) => node.status === "running").map((node) => ({ ...node }));
  }

  /** 定向留言 / 交接 / 升级（不改变节点状态，仅协作通信） */
  post(input: {
    from: AgentRoleId;
    to: BoardAddress;
    kind: "note" | "handoff" | "escalation";
    text: string;
    artifactRef?: string;
  }): string {
    const text = input.text.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!text) throw new Error("协作板留言不能为空");
    const artifactRef = input.artifactRef?.trim().slice(0, 200) || undefined;
    return this.push({
      from: input.from,
      to: input.to,
      kind: input.kind,
      text,
      ...(artifactRef ? { artifactRef } : {}),
    });
  }

  /**
   * 收件箱：发给指定角色 / 全体 / 老板的消息；默认只看未读，ack=true 才回执已读
   * （只读查看不会悄悄改状态，方便多个消费者重复读取同一批协作消息）。
   */
  inbox(address: BoardAddress, options: { unreadOnly?: boolean; ack?: boolean; limit?: number } = {}): BoardMessage[] {
    const unreadOnly = options.unreadOnly !== false;
    const limit = Math.min(MAX_MESSAGES, Math.max(1, Math.trunc(options.limit ?? 20)));
    const reader = address === "all" ? null : address === "boss" ? "boss" : address;
    const matched = this.messages.filter((message) => {
      const to = message.to ?? "coordinator";
      if (address === "boss" ? to !== "boss" : to !== address && to !== "all") return false;
      if (!unreadOnly || !reader) return true;
      return !(message.readBy ?? []).includes(reader);
    });
    const picked = matched.slice(-limit);
    if (options.ack && reader) {
      for (const message of picked) {
        const readBy = new Set<AgentRoleId | "boss">(message.readBy ?? []);
        readBy.add(reader);
        message.readBy = [...readBy];
      }
    }
    return picked.map((message) => ({ ...message, ...(message.readBy ? { readBy: [...message.readBy] } : {}) }));
  }

  /** 列出全部升级给老板/系统的待拍板事项 */
  escalations(limit = 10): BoardMessage[] {
    return this.messages
      .filter((message) => message.kind === "escalation")
      .slice(-Math.max(1, Math.min(MAX_MESSAGES, Math.trunc(limit))));
  }

  /** 回流给模型的紧凑视图（最多 limit 行，避免挤占上下文） */
  view(limit = 8): string {
    const recent = this.messages.slice(-limit);
    if (recent.length === 0) return "";
    const labelFor = (kind: BoardMessageKind) =>
      kind === "assign"
        ? "领任务"
        : kind === "result"
          ? "回结果"
          : kind === "note"
            ? "留言"
            : kind === "handoff"
              ? "交接"
              : "升级";
    const targetFor = (to?: BoardAddress) =>
      !to || to === "coordinator" ? "" : `→${to === "boss" ? "老板" : to === "all" ? "全体" : AGENT_ROLES[to].label} `;
    return recent
      .map((m) => `- ${AGENT_ROLES[m.from].label} ${labelFor(m.kind)}${targetFor(m.to)}：${m.text}${m.artifactRef ? `（产物：${m.artifactRef}）` : ""}`)
      .join("\n");
  }

  getGraph(): AgentGraphSnapshot {
    return {
      root: { ...this.root },
      identities: this.identities.map((identity) => ({ ...identity })),
      nodes: this.nodes.map((node) => ({ ...node })),
      edges: this.edges.map((edge) => ({ ...edge })),
      messages: this.messages.map((message) => ({ ...message })),
    };
  }

  restore(snapshot: AgentGraphSnapshot | null | undefined): void {
    if (!snapshot) return;
    this.root = { ...snapshot.root };
    this.nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes.map((node) => ({ ...node })).slice(-MAX_NODES) : [];
    this.identities = Array.isArray(snapshot.identities) ? snapshot.identities.map((identity) => ({ ...identity })) : [];
    this.edges = Array.isArray(snapshot.edges) ? snapshot.edges.map((edge) => ({ ...edge })) : [];
    this.messages = Array.isArray(snapshot.messages) ? snapshot.messages.map((message) => ({ ...message })).slice(-MAX_MESSAGES) : [];
    // 续号：新派发不能和恢复回来的 id 撞车
    seq = Math.max(seq, ...this.identities.map((identity) => Number(identity.id.replace(/^a/, "")) || 0));
  }

  snapshot(): AgentGraphSnapshot {
    return this.getGraph();
  }

  private push(msg: Omit<BoardMessage, "id" | "at">): string {
    seq += 1;
    const id = "m" + seq;
    this.messages.push({ ...msg, id, at: Date.now() });
    if (this.messages.length > MAX_MESSAGES) this.messages.shift();
    return id;
  }
}
