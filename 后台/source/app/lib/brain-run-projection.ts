import type { ChatUIMessage } from "../xiaoluo-brain/hooks/use-chat-agent";

/** 小逻对话运行投影：AI Brain 与右侧 Intent Console 共用同一份事实。 */
export type BrainRunStatus =
  | "idle"
  | "running"
  | "waiting"
  | "completed"
  | "incomplete"
  | "interrupted"
  | "budget";

export type BrainRunStepStatus = "pending" | "running" | "complete" | "failed";

export interface BrainRunStep {
  id: string;
  title: string;
  status: BrainRunStepStatus;
  detail?: string;
}

export interface BrainRunEvent {
  id: string;
  label: string;
  tool?: string;
  target?: string;
  ok?: boolean;
  createdAt: number;
}

export interface BrainRunArtifact {
  id: string;
  kind: "code" | "preview" | "delivery" | "media";
  title: string;
  detail?: string;
  path?: string;
  url?: string;
  fileCount?: number;
  entryFile?: string;
  createdAt: number;
}

export interface BrainRunSnapshot {
  hasTask: boolean;
  status: BrainRunStatus;
  statusLabel: string;
  goal: string;
  startedAt?: number;
  updatedAt: number;
  steps: BrainRunStep[];
  done: number;
  total: number;
  events: BrainRunEvent[];
  artifacts: BrainRunArtifact[];
  summary?: string;
}

interface PlanTodoItem {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "complete";
}

export interface ProjectionTurn {
  budgetExhausted?: boolean;
  interrupted?: boolean;
  stopped?: boolean;
  closedBy?: "soft";
  progressed?: boolean;
}

/**
 * 宿主是否应在这一轮结束后自动续跑。
 * 关键：预算硬顶且软收尾成功时 closedBy 也是 "soft"，不能因此停下；
 * 只要运行投影仍显示任务未完成，就继续，直到 completed 或触达轮次上限。
 */
export function shouldAutoResumeRun(
  run: Pick<BrainRunSnapshot, "hasTask" | "status">,
  turn: ProjectionTurn | null | undefined,
  state: {
    sameConversation: boolean;
    count: number;
    max: number;
    /** 本任务里已经"空手续跑"过几次（没工具动作也续跑） */
    emptyCount?: number;
    /** 空手续跑上限，默认 2：给模型两次真正动手的机会，再不动就停 */
    emptyMax?: number;
  },
): boolean {
  if (!turn || turn.interrupted || turn.stopped) return false;
  if (!state.sameConversation || state.count >= state.max) return false;
  const softClose = turn.closedBy === "soft";
  const budgetStop = Boolean(turn.budgetExhausted);
  // 本轮没有任何工具动作就收口（模型只说了话）：软收尾/预算到顶仍算未完成，
  // 给有限次数的续跑把它拽回去真动手，不能直接断在这里。
  if (turn.progressed === false) {
    const emptyUsed = state.emptyCount ?? 0;
    const emptyMax = state.emptyMax ?? 2;
    return Boolean(softClose || budgetStop) && emptyUsed < emptyMax;
  }
  if (!run.hasTask || run.status === "completed") return false;
  const incompleteStop = run.status === "incomplete" || run.status === "budget";
  return Boolean(softClose || budgetStop || incompleteStop);
}

const STATUS_LABEL: Record<BrainRunStatus, string> = {
  idle: "等待任务",
  running: "执行中",
  waiting: "等待回答",
  completed: "已完成",
  incomplete: "未完成",
  interrupted: "已中断",
  budget: "预算中断",
};

const HEARTBEAT_WORDS = ["模型仍在生成", "已等待 15 秒", "心跳"];

function visibleAssistantText(content: string): string {
  return content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function metaOf(message: ChatUIMessage): Record<string, unknown> {
  return message.meta ?? {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 只投影最后一轮：历史轮次不能污染当前任务状态。 */
function latestTurn(messages: ChatUIMessage[]): ChatUIMessage[] {
  let start = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].kind === "user") {
      start = index;
      break;
    }
  }
  return start >= 0 ? messages.slice(start) : [];
}

function lastUserIndexBefore(messages: ChatUIMessage[], before: number): number {
  for (let index = before - 1; index >= 0; index -= 1) {
    if (messages[index].kind === "user") return index;
  }
  return -1;
}

/** “继续这个任务 / 继续补上…”是对上一轮任务的续跑，不是新任务：沿用原计划与原产物。 */
function isContinuation(content: string): boolean {
  return /^继续(这个任务|刚才|上一|当前|做|补|完成|$|[\s：:，,。])/.test(
    visibleAssistantText(content),
  );
}

/** 终态收尾时追加的旁路状态（记忆、计划同步、预算提示）不能把已经给出的最终答复判成没有答复。 */
const NON_BARRIER_STATUS_TOOLS = new Set([
  "add_memory",
  "todo_write",
  "save_skill",
  "turn_budget_close",
  "auto_resume",
  "session_restored",
  "llm_wait",
  "tool_wait",
  "result_evaluator",
]);

/** 计划步骤：先信 todo_write；模型漏更新时，用本轮真实产物/事件补齐能确认的步骤。 */
function projectSteps(
  todos: PlanTodoItem[],
  evidence: {
    wroteCode: boolean;
    previewed: boolean;
    reviewed: boolean;
    delivered: boolean;
    hasFinalReply: boolean;
    /** 真正面向老板的最终答复；系统兜底收尾不算完成“说明/汇报”步骤 */
    finalReportDelivered: boolean;
  },
): BrainRunStep[] {
  return todos.map((todo, index) => {
    let status: BrainRunStepStatus =
      todo.status === "complete"
        ? "complete"
        : todo.status === "in_progress"
          ? "running"
          : "pending";
    const text = todo.content;
    // “说明玩法/汇报结果”是面向老板的收尾步骤，只能由最终回复证明，不能被预览/审查证据误勾选。
    const isFinalReport = /说明|汇报|总结|操作方式|测试结果|答复/.test(text);
    // 最终答复步骤不能只信模型自报：没有面向用户的最终回复就不算完成。
    if (status === "complete" && isFinalReport && !evidence.finalReportDelivered) {
      status = "pending";
    }
    // 只做“有硬证据才勾选”的补齐，避免为了让进度好看而虚构完成。
    if (status === "pending" || status === "running") {
      if (isFinalReport) {
        if (evidence.finalReportDelivered) status = "complete";
      } else if (
        evidence.wroteCode &&
        /制作|实现|编写|创建|写入|开发|改造|修改/.test(text)
      ) {
        status = "complete";
      } else if (
        (evidence.previewed || evidence.reviewed) &&
        /预览|运行|审查|检查|验证|测试|自测/.test(text)
      ) {
        status = "complete";
      } else if (evidence.delivered && /交付|组包|打包|发布|部署/.test(text)) {
        status = "complete";
      }
    }
    return {
      id: todo.id || `step-${index + 1}`,
      title: todo.content,
      status,
      ...(todo.status === "in_progress" ? { detail: "小逻正在执行" } : {}),
    };
  });
}

/** 无计划卡时，从真实事件生成一条最小任务链，仍保证 AI Brain 有可追溯的步骤。 */
function stepsFromEvents(events: BrainRunEvent[], status: BrainRunStatus): BrainRunStep[] {
  if (!events.length) return [];
  const first = events[0];
  const last = events[events.length - 1];
  return [
    {
      id: "run-start",
      title: "接收任务",
      status: "complete",
      detail: first.label,
    },
    {
      id: "run-execute",
      title: "执行与交付",
      status: status === "running" ? "running" : status === "interrupted" || status === "budget" ? "failed" : "complete",
      detail: last.label,
    },
  ];
}

function eventFromMessage(message: ChatUIMessage): BrainRunEvent | null {
  const meta = metaOf(message);
  if (message.kind === "status") {
    if (HEARTBEAT_WORDS.some((word) => message.content.includes(word))) return null;
    const tool = asString(meta.tool);
    // 纯旁白不是执行事实：日志只收带 tool 的结构化事件。
    if (!tool) return null;
    // 等待心跳只说明模型还在跑，不是任务事实。
    if (tool === "tool_wait") return null;
    return {
      id: message.id,
      label: message.content,
      tool,
      target: asString(meta.target) ?? asString(meta.path),
      ok: meta.ok !== false,
      createdAt: message.createdAt,
    };
  }
  if (message.kind === "code-card") {
    const artifact = message.artifact;
    return {
      id: message.id,
      label: artifact?.entryFile ? `写入 ${artifact.entryFile}` : "写入代码产物",
      tool: "write_code",
      target: artifact?.entryFile,
      ok: true,
      createdAt: message.createdAt,
    };
  }
  if (message.kind === "preview-card") {
    return {
      id: message.id,
      label: `预览 ${message.preview?.title || "运行结果"}`,
      tool: "preview_code",
      target: message.preview?.title,
      ok: true,
      createdAt: message.createdAt,
    };
  }
  if (message.kind === "delivery-card") {
    const delivery = meta.delivery as { dir?: string; mode?: string } | undefined;
    return {
      id: message.id,
      label: delivery?.mode === "package" ? `组包交付 ${delivery.dir || ""}` : `部署 ${delivery?.dir || ""}`,
      tool: delivery?.mode === "package" ? "package_program" : "deploy_program",
      target: delivery?.dir,
      ok: true,
      createdAt: message.createdAt,
    };
  }
  if (message.kind === "media-card") {
    return {
      id: message.id,
      label: message.content || "生成媒体结果",
      tool: "generate_media",
      ok: true,
      createdAt: message.createdAt,
    };
  }
  return null;
}

function projectArtifacts(messages: ChatUIMessage[]): BrainRunArtifact[] {
  const artifacts: BrainRunArtifact[] = [];
  for (const message of messages) {
    const meta = metaOf(message);
    if (message.kind === "delivery-card") {
      const delivery = meta.delivery as
        | {
            dir?: string;
            fileCount?: number;
            entryFile?: string;
            mode?: "deploy" | "package";
            runHint?: string;
          }
        | undefined;
      if (!delivery?.dir) continue;
      artifacts.push({
        id: message.id,
        kind: "delivery",
        title:
          delivery.mode === "package"
            ? `交付包 · ${delivery.dir.split("/").filter(Boolean).at(-1) || delivery.dir}`
            : `本机部署 · ${delivery.dir}`,
        detail: [
          delivery.fileCount ? `${delivery.fileCount} 个文件` : "",
          delivery.entryFile ? `入口 ${delivery.entryFile}` : "",
          delivery.runHint || "",
        ]
          .filter(Boolean)
          .join(" · "),
        path: delivery.dir,
        fileCount: delivery.fileCount,
        entryFile: delivery.entryFile,
        createdAt: message.createdAt,
      });
    } else if (message.kind === "code-card" && message.artifact) {
      const artifact = message.artifact;
      artifacts.push({
        id: message.id,
        kind: "code",
        title: artifact.entryFile
          ? `代码产物 · ${artifact.entryFile}`
          : "代码产物",
        detail: `${artifact.files.length} 个文件` + (artifact.notes ? ` · ${artifact.notes.slice(0, 80)}` : ""),
        path: artifact.entryFile,
        createdAt: message.createdAt,
      });
    } else if (message.kind === "preview-card" && message.preview) {
      artifacts.push({
        id: message.id,
        kind: "preview",
        title: `预览 · ${message.preview.title || "运行结果"}`,
        detail: "可在对话中打开预览",
        createdAt: message.createdAt,
      });
    } else if (message.kind === "media-card" && message.result) {
      const result = message.result;
      artifacts.push({
        id: message.id,
        kind: "media",
        title: result.outputSummary ? `媒体结果 · ${result.outputSummary.slice(0, 32)}` : "媒体结果",
        detail: result.error || result.outputSummary,
        url: result.assetUrl,
        createdAt: message.createdAt,
      });
    }
  }
  // 只保留离当前最近的一条代码产物，避免旧修订塞满产出页；交付/预览全保留。
  const latestCode = [...artifacts].reverse().find((item) => item.kind === "code");
  const seen = new Set<string>();
  return artifacts
    .filter((item) => item.kind !== "code" || item.id === latestCode?.id)
    .filter((item) => {
      const key = `${item.kind}:${item.path || item.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(-16);
}

/**
 * 把一轮小逻对话投影成 AI Brain 可消费的单一 fact source。
 * 不读取 RegistryEvents，不再使用 canvas fallback 节点。
 */
export function projectBrainRun(
  messages: ChatUIMessage[],
  phase: "idle" | "thinking" | "waiting-ask",
  lastTurn: ProjectionTurn | null,
): BrainRunSnapshot {
  const currentTurn = latestTurn(messages);
  const user = currentTurn.find((message) => message.kind === "user");
  if (!user) {
    return {
      hasTask: false,
      status: "idle",
      statusLabel: STATUS_LABEL.idle,
      goal: "",
      updatedAt: 0,
      steps: [],
      done: 0,
      total: 0,
      events: [],
      artifacts: [],
    };
  }

  // 续跑回合要和被续的那一轮合并：沿用原计划、原产物、原日志，最终答复只认当前回合。
  const currentStart = messages.length - currentTurn.length;
  const previousStart = lastUserIndexBefore(messages, currentStart);
  const continuation = previousStart >= 0 && isContinuation(user.content);
  const taskTurn = continuation ? messages.slice(previousStart) : currentTurn;
  const goalUser =
    (continuation ? taskTurn.find((message) => message.kind === "user") : user) || user;

  const currentStatusEvents = currentTurn
    .map(eventFromMessage)
    .filter((event): event is BrainRunEvent => Boolean(event));
  const statusEvents = taskTurn
    .map(eventFromMessage)
    .filter((event): event is BrainRunEvent => Boolean(event));
  const currentPlanCard = [...currentTurn].reverse().find((message) => message.kind === "plan-card");
  const previousPlanCard = continuation
    ? [...messages.slice(previousStart, currentStart)].reverse().find((message) => message.kind === "plan-card")
    : undefined;
  const currentTodos = (Array.isArray(currentPlanCard?.meta?.todos)
    ? currentPlanCard.meta.todos
    : []) as PlanTodoItem[];
  const previousTodos = (Array.isArray(previousPlanCard?.meta?.todos)
    ? previousPlanCard.meta.todos
    : []) as PlanTodoItem[];
  // 续跑时模型常把原计划压缩成“接收/执行交付”两步；原计划更完整就以原计划为准，避免 AI Brain 退化成两列。
  const effectiveTodos =
    continuation && previousTodos.length > currentTodos.length ? previousTodos : currentTodos;
  const cards = taskTurn.filter((message) =>
    ["code-card", "preview-card", "delivery-card", "media-card"].includes(message.kind),
  );
  const assistantReplies = currentTurn.filter(
    (message) =>
      message.kind === "assistant" &&
      visibleAssistantText(message.content) &&
      // 回合边界有时先到、流的定稿事件后到；已经收口到 idle 时，带内容的最后一个流式气泡就是最终答复。
      (!Boolean((message.meta as { streaming?: boolean } | undefined)?.streaming) ||
        phase !== "thinking"),
  );
  const lastStatusAt = currentStatusEvents
    .filter((event) => !NON_BARRIER_STATUS_TOOLS.has(event.tool || ""))
    .reduce((max, event) => Math.max(max, event.createdAt), 0);
  const lastReply = assistantReplies.at(-1);
  const hasFinalReply = Boolean(lastReply && lastReply.createdAt >= lastStatusAt);
  const finalReportDelivered = Boolean(
    lastReply &&
      hasFinalReply &&
      lastReply.meta?.closing !== "fallback" &&
      !visibleAssistantText(lastReply.content).startsWith("【本轮收尾】"),
  );

  const wroteCode = cards.some((message) => message.kind === "code-card") ||
    statusEvents.some((event) =>
      /写入|写入了|write_code|write_file|patch_code|edit_file/.test(
        `${event.tool || ""} ${event.label}`,
      ),
    );
  const previewed = cards.some((message) => message.kind === "preview-card") ||
    statusEvents.some((event) => /预览|preview/.test(`${event.tool || ""} ${event.label}`));
  const reviewed = statusEvents.some((event) =>
    /审查|检查|review_code|review/.test(`${event.tool || ""} ${event.label}`),
  );
  const delivered = cards.some((message) => message.kind === "delivery-card") ||
    statusEvents.some((event) => /组包交付|package_program|deploy_program|交付/.test(
      `${event.tool || ""} ${event.label}`,
    ));

  const steps = effectiveTodos.length
    ? projectSteps(effectiveTodos, { wroteCode, previewed, reviewed, delivered, hasFinalReply, finalReportDelivered })
    : stepsFromEvents(statusEvents, phase === "thinking" ? "running" : "incomplete");
  const done = steps.filter((step) => step.status === "complete").length;
  const failedStep = steps.find((step) => step.status === "failed");
  const sawBudgetEvent = statusEvents.some((event) =>
    event.tool === "auto_resume" ||
    event.tool === "turn_budget_close" ||
    /预算已用尽|本轮预算|步数用尽/.test(event.label),
  );

  let status: BrainRunStatus;
  if (phase === "thinking") {
    status = "running";
  } else if (phase === "waiting-ask") {
    status = "waiting";
  } else if (lastTurn?.interrupted || lastTurn?.stopped) {
    status = "interrupted";
  } else if (hasFinalReply && steps.length > 0 && done === steps.length) {
    status = "completed";
  } else if (sawBudgetEvent && !hasFinalReply) {
    status = "budget";
  } else if (lastTurn?.budgetExhausted || lastTurn?.closedBy === "soft") {
    // 系统强停（步数/预算到顶）说明不是模型自然收口，即使它给了答复也不算"完成"
    status = "budget";
  } else if (hasFinalReply && !steps.length) {
    status = "completed";
  } else if (steps.length && done < steps.length) {
    status = "incomplete";
  } else if (hasFinalReply) {
    status = "completed";
  } else {
    status = failedStep ? "interrupted" : "incomplete";
  }

  const events = statusEvents
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-120);
  // 同一工具同一时间会同时产生 status 与 card：保留信息更完整的一条，避免日志重复。
  const dedupedEvents: BrainRunEvent[] = [];
  const eventIndex = new Map<string, number>();
  for (const event of events) {
    if (!event.tool) {
      dedupedEvents.push(event);
      continue;
    }
    const key = `${event.tool}|${Math.floor(event.createdAt / 1000)}|${event.target || ""}`;
    const existingIndex = eventIndex.get(key);
    if (existingIndex === undefined) {
      eventIndex.set(key, dedupedEvents.length);
      dedupedEvents.push(event);
      continue;
    }
    const existing = dedupedEvents[existingIndex];
    if (event.label.length > existing.label.length) {
      dedupedEvents[existingIndex] = event;
    }
  }
  const artifacts = projectArtifacts(taskTurn);
  const updatedAt = taskTurn.reduce((max, message) => Math.max(max, message.createdAt ?? 0), 0);

  return {
    hasTask: true,
    status,
    statusLabel: STATUS_LABEL[status],
    goal: goalUser.content,
    startedAt: goalUser.createdAt,
    updatedAt,
    steps,
    done,
    total: steps.length,
    events: dedupedEvents,
    artifacts,
    ...(hasFinalReply && lastReply ? { summary: visibleAssistantText(lastReply.content) } : {}),
  };
}
